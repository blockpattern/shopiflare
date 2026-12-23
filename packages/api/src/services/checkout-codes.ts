import { formatMoney, getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { newId } from "./audit.ts";
import { CheckoutError } from "./checkout.ts";
import { endSession, stripeCall } from "./stripe-sessions.ts";

// Codes at the checkout: what a code takes off, holding it while Stripe's session is open, and turning that into a use when it is paid.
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

/** Metadata: our id of the checkout, and "<code id>:<amount off>:<code>". */
const META_CHECKOUT = "ck";
const META_DISCOUNT = "dc";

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
export type CodeError = "not_found" | "not_started" | "ended" | "used_up" | "currency" | "items" | "minimum" | "one_discount" | "too_small" | "already_used";
export interface CodeProblem {
  code: string;
  error: CodeError;
  /** Ready to show to the shopper. */
  message: string;
}
export interface AppliedCode {
  kind: "discount";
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
  /** What is left to pay. */
  totalMinor: number;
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
}

/** Works out what the codes take off. Writes nothing. Four queries at most. */
export async function priceCodes(env: Env, input: PriceInput): Promise<CodeTotals> {
  const brandId = getBrandId(env);
  const now = sqlTime(input.nowMs);
  const subtotal = input.lines.reduce((s, l) => s + l.totalMinor, 0);
  const problems: CodeProblem[] = [];
  const typed = [...new Set(input.codes.map(normalizeCode))].filter(Boolean);
  if (typed.length === 0 || input.lines.length === 0) return { applied: [], problems, discountMinor: 0, totalMinor: subtotal };

  const [curRes, codeRes, prodRes] = await env.DB.batch([
    env.DB.prepare("SELECT symbol, rate_micro FROM brand_currencies WHERE brand_id = ? AND currency = ?").bind(brandId, input.currency),
    env.DB.prepare(
      "SELECT c.*, (SELECT COUNT(*) FROM discount_uses u WHERE u.brand_id = c.brand_id AND u.code_id = c.id AND u.state = 'held' AND u.expires_at > ? AND u.checkout_id != ?) AS held " +
        "FROM discount_codes c WHERE c.brand_id = ? AND c.code IN (SELECT value FROM json_each(?))",
    ).bind(Math.floor(input.nowMs / 1000), input.checkoutId ?? "", brandId, JSON.stringify(typed)),
    env.DB.prepare(
      "SELECT v.id, v.product_id, p.collection_id FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id WHERE v.brand_id = ? AND v.id IN (SELECT value FROM json_each(?))",
    ).bind(brandId, JSON.stringify(input.lines.map((l) => l.variantId))),
  ]);
  const cur = (curRes as D1Result<{ symbol: string; rate_micro: number }>).results[0] ?? { symbol: `${input.currency} `, rate_micro: 1_000_000 };
  const money = (minor: number): string => formatMoney(minor, cur.symbol);
  const discounts = new Map((codeRes as D1Result<DiscountRow & { held: number }>).results.map((r) => [r.code, r]));
  const products = new Map((prodRes as D1Result<{ id: string; product_id: string; collection_id: string | null }>).results.map((r) => [r.id, r]));

  let discount: AppliedCode | null = null;
  for (const code of typed) {
    const say = (error: CodeError, message: string): void => void problems.push({ code, error, message });
    const row = discounts.get(code);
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
    const covered = input.lines
      .filter((l) => {
        const p = products.get(l.variantId);
        return row.scope === "all" || (p !== undefined && (chosenProducts.includes(p.product_id) || (p.collection_id !== null && chosenCollections.includes(p.collection_id))));
      })
      .reduce((s, l) => s + l.totalMinor, 0);
    if (covered === 0) { say("items", "That code does not work with the items in your cart."); continue; }
    const minimum = amountIn(row.minimums_json, input.currency);
    if (minimum !== null && subtotal < minimum) { say("minimum", `Spend ${money(minimum)} or more to use that code.`); continue; }
    // By email, which a guest gives only while paying: then the order is flagged instead (see codesPlan).
    if (row.once_per_customer === 1 && input.customerEmail && (await usedBefore(env, row.id, input.customerEmail))) { say("already_used", "You have used that code already."); continue; }
    const off = Math.min(covered, amount ?? percentOf(covered, row.percent_bp ?? 0));
    if (off < 1) { say("items", "That code takes nothing off this cart."); continue; }
    discount = { kind: "discount", id: row.id, code, label: `Discount (${code})`, amountMinor: off };
  }

  const smallest = minimumCharge(input.currency, cur.rate_micro);
  const applied = [discount].filter((a): a is AppliedCode => a !== null);
  let total = subtotal - applied.reduce((s, a) => s + a.amountMinor, 0);
  if (discount && total > 0 && total < smallest) {
    problems.push({ code: discount.code, error: "too_small", message: `That code would leave ${money(total)} to pay, and card payments start at ${money(smallest)}. Add something to your cart to use it.` });
    applied.length = 0;
    total = subtotal;
  }
  return { applied, problems, discountMinor: applied.reduce((s, a) => s + a.amountMinor, 0), totalMinor: total };
}

async function usedBefore(env: Env, codeId: string, email: string): Promise<{ order_id: string; number: number | null } | null> {
  return env.DB.prepare(
    "SELECT u.order_id, o.number FROM discount_uses u LEFT JOIN orders o ON o.id = u.order_id AND o.brand_id = u.brand_id WHERE u.brand_id = ? AND u.code_id = ? AND u.customer_email = ? AND u.state = 'used' LIMIT 1",
  )
    .bind(getBrandId(env), codeId, email.trim().toLowerCase())
    .first<{ order_id: string; number: number | null }>();
}

// ------------------------------------------------------------------ while the session is open

const releaseStatement = (env: Env, where: "checkout_id" | "stripe_session_id", value: string): D1PreparedStatement =>
  env.DB.prepare(`UPDATE discount_uses SET state = 'released' WHERE brand_id = ? AND ${where} = ? AND state = 'held'`).bind(getBrandId(env), value);

/** Ends a session at Stripe and, only when it can no longer be paid, gives back what it held. */
async function settle(env: Env, sessionId: string, fetchImpl?: typeof fetch): Promise<"expired" | "complete" | "unknown"> {
  const end = await endSession(env, sessionId, fetchImpl);
  if (end === "expired") await env.DB.batch([releaseStatement(env, "stripe_session_id", sessionId)]);
  return end; // complete: its webhook turns the hold into a use, however late it comes
}

/**
 * The shopper starts over: their earlier session is closed first, so they are never locked out by their own hold. If that one was paid after all,
 * the shopper is sent to their order instead of paying twice.
 */
async function replaceCheckout(env: Env, checkoutId: string, fetchImpl?: typeof fetch): Promise<void> {
  const held = await env.DB.prepare("SELECT stripe_session_id AS s FROM discount_uses WHERE brand_id = ? AND checkout_id = ? AND state = 'held' LIMIT 1").bind(getBrandId(env), checkoutId).first<{ s: string | null }>();
  if (!held) return;
  // No session yet: another tab is making one right now. It finds its hold gone (attach) and does not go on.
  if (!held.s) return void (await env.DB.batch([releaseStatement(env, "checkout_id", checkoutId)]));
  if ((await settle(env, held.s, fetchImpl)) === "complete") throw new CheckoutError("already_paid", 409, "the earlier checkout was paid", { sessionId: held.s });
}

/** Sessions that ended but whose end we never heard about (the event is not switched on, or got lost). Asks Stripe, never guesses. */
export async function settleOverdue(env: Env, opts: { limit?: number; codeId?: string; fetchImpl?: typeof fetch; nowSeconds?: number } = {}): Promise<number> {
  if (!env.STRIPE_SECRET_KEY) return 0;
  const brandId = getBrandId(env);
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  // `expires_at` moves on with each try, so one session that Stripe cannot tell us about does not keep the others waiting.
  const rows = (
    await env.DB.prepare("SELECT DISTINCT checkout_id AS c, stripe_session_id AS s FROM discount_uses WHERE brand_id = ? AND state = 'held' AND expires_at < ? AND (? IS NULL OR code_id = ?) ORDER BY expires_at LIMIT ?")
      .bind(brandId, now - 60, opts.codeId ?? null, opts.codeId ?? null, opts.limit ?? 5)
      .all<{ c: string; s: string | null }>()
  ).results;
  for (const r of rows) {
    // Without a session the shopper never got a form to pay in.
    if (!r.s) await env.DB.batch([releaseStatement(env, "checkout_id", r.c)]);
    else if ((await settle(env, r.s, opts.fetchImpl)) !== "expired") await env.DB.prepare("UPDATE discount_uses SET expires_at = ? WHERE brand_id = ? AND checkout_id = ? AND state = 'held'").bind(now + 3600, brandId, r.c).run();
  }
  return rows.length;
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
export async function startCodes(env: Env, input: PriceInput & { replaces?: string | null; expiresAt: number; fetchImpl?: typeof fetch }): Promise<CheckoutCodes | null> {
  if (input.replaces) await replaceCheckout(env, input.replaces, input.fetchImpl);
  if (input.codes.length === 0) return null;
  const brandId = getBrandId(env);
  const checkoutId = crypto.randomUUID();
  const refuse = (p: CodeProblem): never => {
    throw new CheckoutError("code_problem", 409, p.message, { code: p.code, message: p.message });
  };

  let totals = await priceCodes(env, input);
  for (let attempt = 0; ; attempt++) {
    if (totals.problems[0]) refuse(totals.problems[0]);
    // The condition is part of the insert, so two shoppers cannot both take the last use.
    const got = await env.DB.batch(
      totals.applied.map((a) =>
        env.DB.prepare(
          "INSERT INTO discount_uses (id, brand_id, code_id, code, checkout_id, currency, amount_minor, expires_at) SELECT ?, c.brand_id, c.id, c.code, ?, ?, ?, ? FROM discount_codes c WHERE c.brand_id = ? AND c.id = ? AND c.active = 1 " +
            "AND (c.max_uses IS NULL OR c.uses + (SELECT COUNT(*) FROM discount_uses u WHERE u.brand_id = c.brand_id AND u.code_id = c.id AND u.state = 'held') < c.max_uses) RETURNING id",
        ).bind(newId("dus"), checkoutId, input.currency, a.amountMinor, input.expiresAt, brandId, a.id),
      ),
    );
    const missed = totals.applied.find((_, i) => (got[i]!.results?.length ?? 0) === 0);
    if (!missed) break;
    await env.DB.batch([releaseStatement(env, "checkout_id", checkoutId)]);
    if (attempt > 0) refuse({ code: missed.code, error: "used_up", message: "Others are using the last of that code right now. Try again in an hour." });
    // Perhaps only sessions that ended long ago are in the way.
    await settleOverdue(env, { codeId: missed.id, nowSeconds: Math.floor(input.nowMs / 1000), ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
    totals = await priceCodes(env, input);
  }

  const release = async (): Promise<void> => void (await env.DB.batch([releaseStatement(env, "checkout_id", checkoutId)]));
  const off = totals.discountMinor;
  const couponId = `sf_${checkoutId}`;
  const coupon = new URLSearchParams({
    id: couponId, amount_off: String(off), currency: input.currency.toLowerCase(), duration: "once", max_redemptions: "1",
    // Longer than the session: a payment in its last second must still find its coupon.
    redeem_by: String(input.expiresAt + SESSION_GRACE_SECONDS),
    name: totals.applied.map((a) => a.label).join(", ").slice(0, 40),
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
      for (const a of totals.applied) body.set(`metadata[${META_DISCOUNT}]`, `${a.id}:${a.amountMinor}:${a.code}`);
    },
    async attach(sessionId) {
      const kept = await env.DB.prepare("UPDATE discount_uses SET stripe_session_id = ? WHERE brand_id = ? AND checkout_id = ? AND state = 'held' RETURNING id").bind(sessionId, brandId, checkoutId).all<{ id: string }>();
      if (kept.results.length === totals.applied.length) return;
      await endSession(env, sessionId, input.fetchImpl);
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
  if (checkoutId && !discount) reasons.push("a code was used, but which one cannot be read");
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
  if (order.subtotalMinor !== null && order.totalMinor !== null && order.subtotalMinor - off !== order.totalMinor) {
    reasons.push(`Stripe took ${money(order.totalMinor)} but this order should come to ${money(order.subtotalMinor - off)}`);
  }
  return { reasons, statements };
}

/** `checkout.session.expired`: nobody can pay it any more. */
export function expiredStatements(env: Env, sessionId: string): D1PreparedStatement[] {
  return [releaseStatement(env, "stripe_session_id", sessionId)];
}

/** Whether the checkout shows its code field: the store has something that could be used. */
export async function codesOffered(env: Env): Promise<boolean> {
  return (await env.DB.prepare("SELECT 1 AS ok FROM discount_codes WHERE brand_id = ? AND active = 1 AND (ends_at IS NULL OR ends_at > datetime('now')) LIMIT 1").bind(getBrandId(env)).first()) !== null;
}
