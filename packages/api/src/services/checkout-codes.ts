import { formatMoney, getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { newId } from "./audit.ts";
import { MAX_GIFT_CARDS } from "../stripe/cart-metadata.ts";
import { CheckoutError } from "./checkout.ts";
import { cardCode } from "./gift-cards.ts";
import { tryCodes } from "./storefront-ratelimit.ts";
import { endSession, stripeCall } from "./stripe-sessions.ts";

// Codes at the checkout: what a discount code or a gift card takes off, holding it while Stripe's session is open, and turning that into a use when it is paid.
// The discount comes first; gift cards pay for what is left. Neither touches a gift card in the cart: those are always bought with a card payment.
//
// Stripe shows the reduction as a coupon made for this one session. Checked 2026-12-24:
//   docs.stripe.com/payments/checkout/discounts.md?ui=checkout-form: `discounts[0][coupon]` works with `ui_mode=form`; at most one coupon a session.
//   docs.stripe.com/api/coupons/create.md: `amount_off` with `currency`, `duration=once`, `max_redemptions`, `redeem_by`, `name` (40 characters at most).
//   docs.stripe.com/payments/checkout/no-cost-orders.md?ui=checkout-form: a coupon equal to the total makes the session free; Stripe then asks for no card,
//   still sends `checkout.session.completed`, and there is no PaymentIntent.
//   docs.stripe.com/currencies.md#minimum-and-maximum-charge-amounts: the smallest charge by currency, counted in the currency the store is paid out in.
// VERIFY with a test-mode session: how the coupon's name looks in the form, and `payment_status` of a free session (anything is taken as paid when the total is 0).
//
// The amounts travel in the session's metadata, like the cart (stripe/cart-metadata.ts), so the webhook can check Stripe's total against our own sum even if
// our row is gone. At most 28 of Stripe's 50 keys are used: 22 for a full cart, `an_sid`, `ck` and one per code.

/** Metadata: our id of the checkout, "<code id>:<amount off>:<code>", and for each gift card "<card id>:<amount>:<last four>" (never its code). */
const META_CHECKOUT = "ck";
const META_DISCOUNT = "dc";
const metaCard = (i: number): string => `g${i + 1}`;

const SESSION_GRACE_SECONDS = 86_400;

/** Smallest card charge in minor units where Stripe's list (see above) says more than its usual 0.50. */
const STRIPE_MINIMUM: Record<string, number> = { AED: 200, CZK: 1500, DKK: 250, HKD: 400, HUF: 17500, MXN: 1000, MYR: 200, NOK: 300, PLN: 200, RON: 200, SEK: 300, THB: 1000 };
/** Stripe applies the minimum of the store's payout currency after converting, and we do not know that currency. US$0.75 is above every one on the list. */
const SAFE_USD_MINOR = 75;
export function minimumCharge(currency: string, rateMicro: number): number {
  return Math.max(STRIPE_MINIMUM[currency] ?? 50, Math.ceil((SAFE_USD_MINOR * rateMicro) / 1_000_000 / 10) * 10);
}

/** Upper case, no spaces around or inside: what people type or paste. */
export const normalizeCode = (raw: string): string => raw.trim().replace(/\s+/g, "").toUpperCase();

export interface CodeCartLine {
  variantId: string;
  totalMinor: number;
}
export type CodeError = "not_found" | "not_started" | "ended" | "used_up" | "currency" | "items" | "minimum" | "one_discount" | "too_small" | "already_used" | "too_many" | "empty" | "in_use" | "not_needed";
export interface CodeProblem {
  code: string;
  error: CodeError;
  /** Ready to show to the shopper. */
  message: string;
}
export interface AppliedCode {
  kind: "discount" | "gift_card";
  id: string;
  /** What the shopper typed, tidied. The browser sends it back. */
  code: string;
  label: string;
  amountMinor: number;
}
export interface CodeTotals {
  applied: AppliedCode[];
  problems: CodeProblem[];
  discountMinor: number;
  giftCardMinor: number;
  /** What is left to pay. */
  totalMinor: number;
  /** Something the shopper should know although every code works. */
  note?: string;
}

export interface DiscountRow {
  id: string;
  code: string;
  kind: "percent" | "amount";
  percent_bp: number | null;
  amounts_json: string | null;
  minimums_json: string | null;
  scope: "all" | "chosen";
  product_ids_json: string | null;
  collection_ids_json: string | null;
  starts_at: string | null;
  ends_at: string | null;
  max_uses: number | null;
  once_per_customer: number;
  active: number;
  uses: number;
}

const list = (json: string | null): string[] => (json ? (JSON.parse(json) as string[]) : []);
export const amountIn = (json: string | null, currency: string): number | null => {
  const v = json ? (JSON.parse(json) as Record<string, unknown>)[currency] : undefined;
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
};
const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Percentages round half up on the sum of the items they apply to, never per item. */
export const percentOf = (minor: number, bp: number): number => Math.floor((minor * bp + 5_000) / 10_000);

export interface PriceInput {
  codes: string[];
  currency: string;
  /** Lines that can be bought, with the prices the server just read. */
  lines: CodeCartLine[];
  nowMs: number;
  /** The shopper's own earlier checkout: what it holds does not count against them. */
  checkoutId?: string | null;
  /** Known only for a signed-in customer. */
  customerEmail?: string | null;
  /** Count only what is free on a gift card, leaving alone what other checkouts hold. Otherwise its whole balance: whoever has the code may take it over. */
  strict?: boolean;
}

interface CardRow {
  id: string;
  code: string;
  last4: string;
  currency: string;
  balance_minor: number;
  active: number;
  held: number;
}

const IN_USE = "That gift card is being used for another payment right now. Try again in a few minutes.";

/** Works out what the codes take off. Writes nothing. Four queries at most. */
export async function priceCodes(env: Env, input: PriceInput): Promise<CodeTotals> {
  const brandId = getBrandId(env);
  const now = sqlTime(input.nowMs);
  const subtotal = input.lines.reduce((s, l) => s + l.totalMinor, 0);
  const problems: CodeProblem[] = [];
  const typed = [...new Set(input.codes.map(normalizeCode))].filter(Boolean);
  if (typed.length === 0 || input.lines.length === 0) return { applied: [], problems, discountMinor: 0, giftCardMinor: 0, totalMinor: subtotal };

  const [curRes, codeRes, prodRes, cardRes] = await env.DB.batch([
    env.DB.prepare("SELECT symbol, rate_micro FROM brand_currencies WHERE brand_id = ? AND currency = ?").bind(brandId, input.currency),
    env.DB.prepare(
      "SELECT c.*, (SELECT COUNT(*) FROM discount_uses u WHERE u.brand_id = c.brand_id AND u.code_id = c.id AND u.state = 'held' AND u.expires_at > ? AND u.checkout_id != ?) AS held " +
        "FROM discount_codes c WHERE c.brand_id = ? AND c.code IN (SELECT value FROM json_each(?))",
    ).bind(Math.floor(input.nowMs / 1000), input.checkoutId ?? "", brandId, JSON.stringify(typed)),
    env.DB.prepare(
      "SELECT v.id, v.product_id, p.collection_id, p.gift_card FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id WHERE v.brand_id = ? AND v.id IN (SELECT value FROM json_each(?))",
    ).bind(brandId, JSON.stringify(input.lines.map((l) => l.variantId))),
    env.DB.prepare(
      "SELECT g.id, g.code, g.last4, g.currency, g.balance_minor, g.active, (SELECT COALESCE(SUM(h.amount_minor), 0) FROM gift_card_holds h WHERE h.brand_id = g.brand_id AND h.card_id = g.id AND h.state = 'held' AND h.checkout_id != ?) AS held " +
        "FROM gift_cards g WHERE g.brand_id = ? AND g.code IN (SELECT value FROM json_each(?))",
    ).bind(input.checkoutId ?? "", brandId, JSON.stringify(typed.map(cardCode).filter(Boolean))),
  ]);
  const cur = (curRes as D1Result<{ symbol: string; rate_micro: number }>).results[0] ?? { symbol: `${input.currency} `, rate_micro: 1_000_000 };
  const money = (minor: number): string => formatMoney(minor, cur.symbol);
  const discounts = new Map((codeRes as D1Result<DiscountRow & { held: number }>).results.map((r) => [r.code, r]));
  const products = new Map((prodRes as D1Result<{ id: string; product_id: string; collection_id: string | null; gift_card: number }>).results.map((r) => [r.id, r]));
  const cards = new Map((cardRes as D1Result<CardRow>).results.map((r) => [r.code, r]));
  // Everything but gift cards: what codes can be used on.
  const goods = input.lines.filter((l) => products.get(l.variantId)?.gift_card !== 1);
  const goodsTotal = goods.reduce((s, l) => s + l.totalMinor, 0);

  let discount: AppliedCode | null = null;
  const typedCards: { code: string; row: CardRow }[] = [];
  for (const code of typed) {
    const say = (error: CodeError, message: string): void => void problems.push({ code, error, message });
    const row = discounts.get(code);
    const card = row ? undefined : cards.get(cardCode(code) ?? "");
    if (card && card.active === 1) {
      if (typedCards.some((c) => c.row.id === card.id)) continue; // the same card, typed in two ways
      if (card.currency !== input.currency) say("currency", `That gift card is in ${card.currency}, so it only works for prices in ${card.currency}.`);
      else if (card.balance_minor === 0) say("empty", "There is nothing left on that gift card.");
      else if (goodsTotal === 0) say("items", "A gift card cannot buy a gift card.");
      else if (typedCards.length >= MAX_GIFT_CARDS) say("too_many", `Up to ${MAX_GIFT_CARDS} gift cards per order.`);
      else typedCards.push({ code, row: card });
      continue;
    }
    // A code that is off and one that never existed get the same answer.
    if (!row || row.active !== 1) { say("not_found", "That code did not work. Check it and try again."); continue; }
    if (discount) { say("one_discount", `Only one discount code per order. Remove ${discount.code} to use another.`); continue; }
    if (row.starts_at && row.starts_at > now) { say("not_started", "That code does not work yet."); continue; }
    if (row.ends_at && row.ends_at <= now) { say("ended", "That code has ended."); continue; }
    if (row.max_uses !== null && row.uses + row.held >= row.max_uses) { say("used_up", row.uses >= row.max_uses ? "That code has been used up." : "Others are using the last of that code right now. Try again in an hour."); continue; }
    const amount = row.kind === "amount" ? amountIn(row.amounts_json, input.currency) : null;
    if (row.kind === "amount" && amount === null) { say("currency", `That code does not work in ${input.currency}.`); continue; }
    const chosenProducts = list(row.product_ids_json);
    const chosenCollections = list(row.collection_ids_json);
    const covered = goods
      .filter((l) => {
        const p = products.get(l.variantId);
        return row.scope === "all" || (p !== undefined && (chosenProducts.includes(p.product_id) || (p.collection_id !== null && chosenCollections.includes(p.collection_id))));
      })
      .reduce((s, l) => s + l.totalMinor, 0);
    if (covered === 0) { say("items", "That code does not work with the items in your cart."); continue; }
    const minimum = amountIn(row.minimums_json, input.currency);
    if (minimum !== null && goodsTotal < minimum) { say("minimum", `Spend ${money(minimum)} or more to use that code.`); continue; }
    // By email, which a guest gives only while paying: then the order is flagged instead (see codesPlan).
    if (row.once_per_customer === 1 && input.customerEmail && (await usedBefore(env, row.id, input.customerEmail))) { say("already_used", "You have used that code already."); continue; }
    const off = Math.min(covered, amount ?? percentOf(covered, row.percent_bp ?? 0));
    if (off < 1) { say("items", "That code takes nothing off this cart."); continue; }
    discount = { kind: "discount", id: row.id, code, label: `Discount (${code})`, amountMinor: off };
  }

  const smallest = minimumCharge(input.currency, cur.rate_micro);
  const why = `the smallest card payment we can take is ${money(smallest)}`;
  /**
   * Gift cards pay for the goods after the discount, in the order they were typed. A card payment cannot be tiny, so a little stays on the last cards when that
   * makes what is left big enough. Null when no choice of cards does.
   */
  const pay = (off: number): { paying: AppliedCode[]; problems: CodeProblem[]; note?: string } | null => {
    const paying: AppliedCode[] = [];
    const wrong: CodeProblem[] = [];
    let due = goodsTotal - off;
    for (const { code, row } of typedCards) {
      const free = input.strict ? Math.max(0, row.balance_minor - row.held) : row.balance_minor;
      const amountMinor = Math.min(free, due);
      if (due === 0) wrong.push({ code, error: "not_needed", message: `Your order is covered already, so the gift card ending ${row.last4} is not needed.` });
      else if (amountMinor === 0) wrong.push({ code, error: "in_use", message: IN_USE });
      else {
        paying.push({ kind: "gift_card", id: row.id, code, label: `Gift card ending ${row.last4}`, amountMinor });
        due -= amountMinor;
      }
    }
    const byCards = paying.reduce((s, a) => s + a.amountMinor, 0);
    const left = subtotal - off - byCards;
    let short = left > 0 && left < smallest ? smallest - left : 0;
    if (short === 0) return { paying, problems: wrong };
    if (short > byCards) return null;
    const stays = short;
    for (let i = paying.length - 1; short > 0; i--) {
      const less = Math.min(short, paying[i]!.amountMinor);
      paying[i]!.amountMinor -= less;
      short -= less;
      if (paying[i]!.amountMinor === 0) wrong.push({ code: paying[i]!.code, error: "not_needed", message: `The ${paying.pop()!.label.replace("Gift", "gift")} is not used, because ${why}.` });
    }
    return { paying, problems: wrong, ...(paying.length > 0 ? { note: `${money(stays)} stays on your gift card, because ${why}.` } : {}) };
  };
  let found = pay(discount?.amountMinor ?? 0);
  if (!found && discount) {
    problems.push({ code: discount.code, error: "too_small", message: `With that code too little is left to pay: ${why}. Add something to your cart to use it.` });
    discount = null;
    found = pay(0);
  }
  if (!found) for (const c of typedCards) problems.push({ code: c.code, error: "too_small", message: `With that gift card too little is left to pay: ${why}. Add something to your cart to use it.` });
  const { paying, note } = found ?? { paying: [], note: undefined };
  problems.push(...(found?.problems ?? []));
  const discountMinor = (discount as AppliedCode | null)?.amountMinor ?? 0;
  const giftCardMinor = paying.reduce((s, a) => s + a.amountMinor, 0);
  return { applied: [...(discount ? [discount as AppliedCode] : []), ...paying], problems, discountMinor, giftCardMinor, totalMinor: subtotal - discountMinor - giftCardMinor, ...(note ? { note } : {}) };
}

/** Codes somebody could be guessing at. A real code that just does not fit this cart is not one. */
export const failedCodes = (problems: readonly CodeProblem[]): number => problems.filter((p) => p.error === "not_found" || p.error === "not_started" || p.error === "ended" || p.error === "used_up").length;

async function usedBefore(env: Env, codeId: string, email: string): Promise<{ order_id: string; number: number | null } | null> {
  return env.DB.prepare(
    "SELECT u.order_id, o.number FROM discount_uses u LEFT JOIN orders o ON o.id = u.order_id AND o.brand_id = u.brand_id WHERE u.brand_id = ? AND u.code_id = ? AND u.customer_email = ? AND u.state = 'used' LIMIT 1",
  )
    .bind(getBrandId(env), codeId, email.trim().toLowerCase())
    .first<{ order_id: string; number: number | null }>();
}

// ------------------------------------------------------------------ while the session is open

/** Discount codes and gift cards are held in tables of the same shape. */
const HOLDS = ["discount_uses", "gift_card_holds"] as const;
const releaseStatements = (env: Env, where: "checkout_id" | "stripe_session_id", value: string): D1PreparedStatement[] =>
  HOLDS.map((t) => env.DB.prepare(`UPDATE ${t} SET state = 'released' WHERE brand_id = ? AND ${where} = ? AND state = 'held'`).bind(getBrandId(env), value));

/** Ends a session at Stripe and, only when it can no longer be paid, gives back what it held. */
async function settle(env: Env, sessionId: string, fetchImpl?: typeof fetch): Promise<"expired" | "complete" | "unknown"> {
  const end = await endSession(env, sessionId, fetchImpl);
  if (end === "expired") await env.DB.batch(releaseStatements(env, "stripe_session_id", sessionId));
  return end; // complete: its webhook turns the hold into a use, however late it comes
}

/**
 * The shopper starts over: their earlier session is closed first, so they are never locked out by their own hold. If that one was paid after all,
 * the shopper is sent to their order instead of paying twice.
 */
async function replaceCheckout(env: Env, checkoutId: string, fetchImpl?: typeof fetch): Promise<void> {
  const brandId = getBrandId(env);
  const held = await env.DB.prepare(`${HOLDS.map((t) => `SELECT stripe_session_id AS s FROM ${t} WHERE brand_id = ? AND checkout_id = ? AND state = 'held'`).join(" UNION ALL ")} LIMIT 1`).bind(brandId, checkoutId, brandId, checkoutId).first<{ s: string | null }>();
  if (!held) return;
  // No session yet: another tab is making one right now. It finds its hold gone (attach) and does not go on.
  if (!held.s) return void (await env.DB.batch(releaseStatements(env, "checkout_id", checkoutId)));
  if ((await settle(env, held.s, fetchImpl)) === "complete") throw new CheckoutError("already_paid", 409, "the earlier checkout was paid", { sessionId: held.s });
}

/** Sessions that ended but whose end we never heard about (the event is not switched on, or got lost). Asks Stripe, never guesses. */
export async function settleOverdue(env: Env, opts: { limit?: number; codeId?: string; fetchImpl?: typeof fetch; nowSeconds?: number } = {}): Promise<number> {
  if (!env.STRIPE_SECRET_KEY) return 0;
  const brandId = getBrandId(env);
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  // `expires_at` moves on with each try, so one session that Stripe cannot tell us about does not keep the others waiting.
  const one = (t: string, id: string): string => `SELECT checkout_id AS c, stripe_session_id AS s, expires_at AS e FROM ${t} WHERE brand_id = ? AND state = 'held' AND expires_at < ? AND (? IS NULL OR ${id} = ?)`;
  const bound = [brandId, now - 60, opts.codeId ?? null, opts.codeId ?? null] as const;
  const rows = (
    await env.DB.prepare(`SELECT c, s, MIN(e) AS e FROM (${one("discount_uses", "code_id")} UNION ALL ${one("gift_card_holds", "card_id")}) GROUP BY c, s ORDER BY e LIMIT ?`)
      .bind(...bound, ...bound, opts.limit ?? 5)
      .all<{ c: string; s: string | null }>()
  ).results;
  for (const r of rows) {
    // Without a session the shopper never got a form to pay in.
    if (!r.s) await env.DB.batch(releaseStatements(env, "checkout_id", r.c));
    else if ((await settle(env, r.s, opts.fetchImpl)) !== "expired") await env.DB.batch(HOLDS.map((t) => env.DB.prepare(`UPDATE ${t} SET expires_at = ? WHERE brand_id = ? AND checkout_id = ? AND state = 'held'`).bind(now + 3600, brandId, r.c)));
  }
  return rows.length;
}

/**
 * Somebody with the code of a gift card wants to pay with it, and other open checkouts hold too much of it. The code is the key to the card, so the
 * newest checkout wins: the others are closed at Stripe first, and only those that can no longer be paid give their part back.
 */
async function takeOver(env: Env, cardId: string, fetchImpl?: typeof fetch): Promise<void> {
  const rows = (await env.DB.prepare("SELECT checkout_id AS c, stripe_session_id AS s FROM gift_card_holds WHERE brand_id = ? AND card_id = ? AND state = 'held' ORDER BY rowid LIMIT 3").bind(getBrandId(env), cardId).all<{ c: string; s: string | null }>()).results;
  for (const r of rows) {
    if (r.s) await settle(env, r.s, fetchImpl);
    else await env.DB.batch(releaseStatements(env, "checkout_id", r.c));
  }
}

/**
 * A card was switched off: checkouts that hold money of it are closed at Stripe, so they cannot pay with it any more. The answer is what is still held after
 * that: `paid` in checkouts that Stripe says are complete (their order is on its way), `unknown` where Stripe could not say or there were too many to ask.
 */
export async function closeCardCheckouts(env: Env, cardId: string, fetchImpl?: typeof fetch): Promise<{ paidMinor: number; unknownMinor: number }> {
  const held = env.DB.prepare("SELECT checkout_id AS c, stripe_session_id AS s, amount_minor AS a FROM gift_card_holds WHERE brand_id = ? AND card_id = ? AND state = 'held' ORDER BY rowid LIMIT 100").bind(getBrandId(env), cardId);
  const rows = (await held.all<{ c: string; s: string | null; a: number }>()).results;
  const paid = new Set<string>();
  for (const r of rows.slice(0, 10)) {
    if (!r.s) await env.DB.batch(releaseStatements(env, "checkout_id", r.c)); // it finds its hold gone, and gets no payment form
    else if ((await settle(env, r.s, fetchImpl)) === "complete") paid.add(r.c);
  }
  if (rows.length === 0) return { paidMinor: 0, unknownMinor: 0 };
  const still = (await held.all<{ c: string; a: number }>()).results;
  const sum = (list: { a: number }[]): number => list.reduce((n, x) => n + x.a, 0);
  return { paidMinor: sum(still.filter((x) => paid.has(x.c))), unknownMinor: sum(still.filter((x) => !paid.has(x.c))) };
}

export interface CheckoutCodes {
  checkoutId: string;
  /** Adds the coupon and our metadata to the session's parameters. */
  addTo(body: URLSearchParams): void;
  /** Ties the holds to the session. Throws when they are gone: then the shopper must not get this session. */
  attach(sessionId: string): Promise<void>;
  release(): Promise<void>;
}

/** Holds the codes for one new Checkout Session. Null when there is nothing to take off. */
export async function startCodes(env: Env, input: PriceInput & { replaces?: string | null; expiresAt: number; /** Given for a shopper's own request: wrong codes are then counted. */ request?: Request | undefined; fetchImpl?: typeof fetch }): Promise<CheckoutCodes | null> {
  if (input.replaces) await replaceCheckout(env, input.replaces, input.fetchImpl);
  if (input.codes.length === 0) return null;
  const brandId = getBrandId(env);
  const checkoutId = crypto.randomUUID();
  const refuse = (p: CodeProblem): never => {
    throw new CheckoutError("code_problem", 409, p.message, { code: p.code, message: p.message });
  };

  const tries = input.request ? await tryCodes(env, input.request, input.codes.length) : null;
  if (input.request && !tries) throw new CheckoutError("rate_limited", 429, "too many tries");
  let totals = await priceCodes(env, input);
  await tries?.giveBack(input.codes.length - failedCodes(totals.problems));
  for (let attempt = 0; ; attempt++) {
    if (totals.problems[0]) refuse(totals.problems[0]);
    // The condition is part of the insert, so two shoppers cannot both take the last use.
    const got = await env.DB.batch(
      totals.applied.map((a) => a.kind === "gift_card"
        ? env.DB.prepare(
          "INSERT INTO gift_card_holds (id, brand_id, card_id, checkout_id, currency, amount_minor, expires_at) SELECT ?, g.brand_id, g.id, ?, g.currency, ?, ? FROM gift_cards g WHERE g.brand_id = ? AND g.id = ? AND g.active = 1 AND g.currency = ? " +
            "AND g.balance_minor - (SELECT COALESCE(SUM(h.amount_minor), 0) FROM gift_card_holds h WHERE h.brand_id = g.brand_id AND h.card_id = g.id AND h.state = 'held') >= ? RETURNING id",
        ).bind(newId("gfh"), checkoutId, a.amountMinor, input.expiresAt, brandId, a.id, input.currency, a.amountMinor)
        : env.DB.prepare(
          "INSERT INTO discount_uses (id, brand_id, code_id, code, checkout_id, currency, amount_minor, expires_at) SELECT ?, c.brand_id, c.id, c.code, ?, ?, ?, ? FROM discount_codes c WHERE c.brand_id = ? AND c.id = ? AND c.active = 1 " +
            "AND (c.max_uses IS NULL OR c.uses + (SELECT COUNT(*) FROM discount_uses u WHERE u.brand_id = c.brand_id AND u.code_id = c.id AND u.state = 'held') < c.max_uses) RETURNING id",
        ).bind(newId("dus"), checkoutId, input.currency, a.amountMinor, input.expiresAt, brandId, a.id),
      ),
    );
    const missed = totals.applied.filter((_, i) => (got[i]!.results?.length ?? 0) === 0);
    if (missed.length === 0) break;
    await env.DB.batch(releaseStatements(env, "checkout_id", checkoutId));
    if (attempt > 0) {
      const card = missed[0]!.kind === "gift_card";
      refuse({ code: missed[0]!.code, error: card ? "in_use" : "used_up", message: card ? IN_USE : "Others are using the last of that code right now. Try again in an hour." });
    }
    for (const m of missed) {
      if (m.kind === "gift_card") await takeOver(env, m.id, input.fetchImpl);
      // Perhaps only sessions that ended long ago are in the way.
      else await settleOverdue(env, { codeId: m.id, nowSeconds: Math.floor(input.nowMs / 1000), ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
    }
    const shown = totals.totalMinor;
    totals = await priceCodes(env, { ...input, strict: true });
    // Less on the card than the shopper was shown: say so, rather than quietly charge them more.
    if (totals.problems.length === 0 && totals.totalMinor !== shown) refuse({ code: missed[0]!.code, error: "in_use", message: "Part of that gift card is being used for another payment right now. Try again in a few minutes." });
  }

  const release = async (): Promise<void> => void (await env.DB.batch(releaseStatements(env, "checkout_id", checkoutId)));
  const off = totals.discountMinor + totals.giftCardMinor;
  const couponId = `sf_${checkoutId}`;
  const coupon = new URLSearchParams({
    id: couponId, amount_off: String(off), currency: input.currency.toLowerCase(), duration: "once", max_redemptions: "1",
    // Longer than the session: a payment in its last second must still find its coupon.
    redeem_by: String(input.expiresAt + SESSION_GRACE_SECONDS),
    name: totals.applied.length === 1 ? totals.applied[0]!.label.slice(0, 40) : totals.discountMinor > 0 ? "Discount and gift card" : "Gift cards",
  });
  const made = await stripeCall(env, "POST", "/v1/coupons", coupon, input.fetchImpl);
  if (made.status !== 200) {
    await release();
    console.error("checkout: Stripe refused the coupon", made.status, (made.data?.["error"] as { message?: unknown } | undefined)?.message);
    throw new CheckoutError("stripe_error", 502, "payment provider error");
  }

  return {
    checkoutId,
    addTo(body) {
      body.set("discounts[0][coupon]", couponId);
      body.set(`metadata[${META_CHECKOUT}]`, checkoutId);
      const cards = totals.applied.filter((a) => a.kind === "gift_card");
      for (const a of totals.applied) if (a.kind === "discount") body.set(`metadata[${META_DISCOUNT}]`, `${a.id}:${a.amountMinor}:${a.code}`);
      cards.forEach((a, i) => body.set(`metadata[${metaCard(i)}]`, `${a.id}:${a.amountMinor}:${a.label.slice(-4)}`));
    },
    async attach(sessionId) {
      const kept = await env.DB.batch(HOLDS.map((t) => env.DB.prepare(`UPDATE ${t} SET stripe_session_id = ? WHERE brand_id = ? AND checkout_id = ? AND state = 'held' RETURNING id`).bind(sessionId, brandId, checkoutId)));
      if (kept.reduce((n, k) => n + (k.results?.length ?? 0), 0) === totals.applied.length) return;
      if ((await endSession(env, sessionId, input.fetchImpl)) === "expired") await release();
      throw new CheckoutError("stripe_error", 409, "this checkout was replaced by a newer one");
    },
    release,
  };
}

// ------------------------------------------------------------------ paid

interface MetaCode {
  id: string;
  amountMinor: number;
  code: string;
}
function readMeta(raw: unknown): MetaCode | null {
  const m = typeof raw === "string" ? /^([A-Za-z0-9_-]{1,64}):([1-9][0-9]{0,12}):([A-Z0-9_-]{1,64})$/.exec(raw) : null;
  return m ? { id: m[1]!, amountMinor: Number(m[2]), code: m[3]! } : null;
}

export interface CodesPlan {
  reasons: string[];
  /** Run after the order's own insert, in the same batch. */
  statements: D1PreparedStatement[];
}

/**
 * What a paid session used. The order is always made; whatever does not add up is a reason to review it. A session without codes only has its total checked.
 */
export async function codesPlan(env: Env, order: { id: string; metadata: unknown; currency: string; subtotalMinor: number | null; totalMinor: number | null; email: string | null }): Promise<CodesPlan> {
  const meta = (typeof order.metadata === "object" && order.metadata !== null ? order.metadata : {}) as Record<string, unknown>;
  const reasons: string[] = [];
  const statements: D1PreparedStatement[] = [];
  const brandId = getBrandId(env);
  const money = (minor: number): string => formatMoney(minor, `${order.currency} `);
  const checkoutId = typeof meta[META_CHECKOUT] === "string" ? (meta[META_CHECKOUT] as string) : "";
  const discount = readMeta(meta[META_DISCOUNT]);
  const cards = Array.from({ length: MAX_GIFT_CARDS }, (_, i) => meta[metaCard(i)]).filter((v) => v !== undefined).map(readMeta);
  if ((checkoutId && !discount && cards.length === 0) || cards.includes(null)) reasons.push("a code was used, but which one cannot be read");
  let off = 0;

  if (discount) {
    off += discount.amountMinor;
    const [row, before] = await Promise.all([
      env.DB.prepare(
        "SELECT max_uses, uses, once_per_customer FROM discount_codes WHERE brand_id = ? AND id = ?",
      ).bind(brandId, discount.id).first<{ max_uses: number | null; uses: number; once_per_customer: number }>(),
      order.email ? usedBefore(env, discount.id, order.email) : null,
    ]);
    if (row?.once_per_customer === 1 && before) reasons.push(`this customer already used the code ${discount.code}${before.number ? ` (order ${before.number})` : ""}, which is once per customer`);
    // Only when the hold was gone by the time the payment came (for example after a restored backup).
    if (row && row.max_uses !== null && row.uses >= row.max_uses) reasons.push(`the code ${discount.code} was used more often than its limit of ${row.max_uses}`);
    statements.push(
      env.DB.prepare("UPDATE orders SET discount_minor = ?, discount_code = ? WHERE brand_id = ? AND id = ?").bind(discount.amountMinor, discount.code, brandId, order.id),
      env.DB.prepare(
        "INSERT INTO discount_uses (id, brand_id, code_id, code, checkout_id, state, currency, amount_minor, expires_at, order_id, customer_email) VALUES (?, ?, ?, ?, ?, 'used', ?, ?, 0, ?, ?) " +
          "ON CONFLICT (checkout_id, code_id) DO UPDATE SET state = 'used', order_id = excluded.order_id, customer_email = excluded.customer_email",
      ).bind(newId("dus"), brandId, discount.id, discount.code, checkoutId || order.id, order.currency, discount.amountMinor, order.id, order.email?.trim().toLowerCase() ?? null),
      env.DB.prepare("UPDATE discount_codes SET uses = uses + 1 WHERE brand_id = ? AND id = ?").bind(brandId, discount.id),
      env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'discount', ?, 'stripe')").bind(newId("oev"), order.id, brandId, `The code ${discount.code} took off ${money(discount.amountMinor)}.`),
    );
  }
  const giftCards = cards.filter((c): c is MetaCode => c !== null);
  if (giftCards.length > 0) {
    const paid = giftCards.reduce((s, c) => s + c.amountMinor, 0);
    off += paid;
    statements.push(env.DB.prepare("UPDATE orders SET gift_card_minor = ? WHERE brand_id = ? AND id = ?").bind(paid, brandId, order.id));
    const rows = new Map(
      (
        await env.DB.prepare(
          "SELECT g.id, g.balance_minor, g.active, (SELECT h.state FROM gift_card_holds h WHERE h.checkout_id = ? AND h.card_id = g.id) AS state, " +
            "(SELECT COALESCE(SUM(h.amount_minor), 0) FROM gift_card_holds h WHERE h.brand_id = g.brand_id AND h.card_id = g.id AND h.state = 'held' AND h.checkout_id != ?) AS others FROM gift_cards g WHERE g.brand_id = ? AND g.id IN (SELECT value FROM json_each(?))",
        ).bind(checkoutId, checkoutId, brandId, JSON.stringify(giftCards.map((c) => c.id))).all<{ id: string; balance_minor: number; active: number; state: string | null; others: number }>()
      ).results.map((r) => [r.id, r]),
    );
    for (const c of giftCards) {
      const row = rows.get(c.id);
      // Normally the money was held for this payment. If the hold was gone (it should not be, except after a restored backup), take what nobody else holds.
      if (row && row.active !== 1) reasons.push(`the gift card ending ${c.code} was switched off before this order was paid with it`);
      const free = !row ? 0 : row.state === "held" ? row.balance_minor : Math.max(0, row.balance_minor - row.others);
      const take = Math.min(c.amountMinor, free);
      if (take < c.amountMinor) reasons.push(`the gift card ending ${c.code} was to pay ${money(c.amountMinor)}, but only ${money(take)} could be taken from it`);
      // Should the balance change between our look and this batch, its CHECK fails, nothing is written, and Stripe's next try looks again.
      if (take > 0) {
        statements.push(
          env.DB.prepare("UPDATE gift_cards SET balance_minor = balance_minor - ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(take, brandId, c.id),
          env.DB.prepare("INSERT INTO gift_card_entries (id, brand_id, card_id, kind, amount_minor, balance_minor, order_id, actor) SELECT ?, brand_id, id, 'used', ?, balance_minor, ?, 'stripe' FROM gift_cards WHERE brand_id = ? AND id = ?").bind(newId("gfe"), -take, order.id, brandId, c.id),
        );
      }
      statements.push(
        env.DB.prepare(
          "INSERT INTO gift_card_holds (id, brand_id, card_id, checkout_id, state, currency, amount_minor, expires_at, order_id) VALUES (?, ?, ?, ?, 'used', ?, ?, 0, ?) ON CONFLICT (checkout_id, card_id) DO UPDATE SET state = 'used', order_id = excluded.order_id",
        ).bind(newId("gfh"), brandId, c.id, checkoutId || order.id, order.currency, c.amountMinor, order.id),
      );
    }
    statements.push(env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'gift_card', ?, 'stripe')").bind(newId("oev"), order.id, brandId, `Paid ${giftCards.map((c) => `${money(c.amountMinor)} with the gift card ending ${c.code}`).join(" and ")}.`));
  }
  if (order.subtotalMinor !== null && order.totalMinor !== null && order.subtotalMinor - off !== order.totalMinor) {
    reasons.push(`Stripe took ${money(order.totalMinor)} but this order should come to ${money(order.subtotalMinor - off)}`);
  }
  return { reasons, statements };
}

/** `checkout.session.expired` and `checkout.session.async_payment_failed`: nobody can pay it any more. */
export function expiredStatements(env: Env, sessionId: string): D1PreparedStatement[] {
  return releaseStatements(env, "stripe_session_id", sessionId);
}

/** Whether the checkout shows its code field: the store has something that could be used. */
export async function codesOffered(env: Env): Promise<boolean> {
  const brandId = getBrandId(env);
  const row = await env.DB.prepare(
    "SELECT EXISTS (SELECT 1 FROM discount_codes WHERE brand_id = ? AND active = 1 AND (ends_at IS NULL OR ends_at > datetime('now'))) OR EXISTS (SELECT 1 FROM gift_cards WHERE brand_id = ? AND active = 1 AND balance_minor > 0) AS ok",
  ).bind(brandId, brandId).first<{ ok: number }>();
  return row?.ok === 1;
}
