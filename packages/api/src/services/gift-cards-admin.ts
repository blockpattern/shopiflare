import { formatMoney, getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, auditStatement, bumpVersionStatement, loadBrand, newId, notFound } from "./audit.ts";
import { closeCardCheckouts } from "./checkout-codes.ts";
import { emailConfigured, flushOutbox, queueEmailStatement } from "./email.ts";
import { cardCode, issueStatements, orderGiftCards, showCode } from "./gift-cards.ts";
import { syncOrderStatement } from "./refunds.ts";

// Gift cards for the admin. The full code is answered once, to the owner who makes a card by hand; after that only its last four characters.
// Logs and events never hold a code.

const MONEY_MAX = 99_999_999;
const Id = z.string().min(1).max(120);
const Reason = z.string().trim().min(3, "say why, in a few words").max(300);
const money = (minor: number, currency: string): string => formatMoney(minor, `${currency} `);

interface Row {
  id: string;
  last4: string;
  currency: string;
  initial_minor: number;
  balance_minor: number;
  active: number;
  order_id: string | null;
  recipient_email: string | null;
  message: string | null;
  created_by: string;
  created_at: string;
  held: number;
  order_number: number | null;
}
const SELECT =
  "SELECT g.rowid AS _r, g.id, g.last4, g.currency, g.initial_minor, g.balance_minor, g.active, g.order_id, g.recipient_email, g.message, g.created_by, g.created_at, " +
  "(SELECT COALESCE(SUM(h.amount_minor), 0) FROM gift_card_holds h WHERE h.brand_id = g.brand_id AND h.card_id = g.id AND h.state = 'held') AS held, " +
  "(SELECT o.number FROM orders o WHERE o.id = g.order_id AND o.brand_id = g.brand_id) AS order_number FROM gift_cards g";

const toView = (r: Row, prefix: string) => ({
  id: r.id, last4: r.last4, currency: r.currency, initialMinor: r.initial_minor, balanceMinor: r.balance_minor, /** In checkouts that are open right now. */ heldMinor: r.held, active: r.active === 1,
  recipientEmail: r.recipient_email, message: r.message, order: r.order_id ? { id: r.order_id, reference: r.order_number === null ? "" : `${prefix}${r.order_number}` } : null, createdBy: r.created_by, createdAt: r.created_at,
});
export type GiftCardView = ReturnType<typeof toView>;

/** Newest first. `q`: the last four characters, or the start of the recipient's email. */
export async function listGiftCards(env: Env, raw: unknown) {
  const input = z.object({ q: z.string().trim().max(120).optional(), state: z.enum(["usable", "empty", "off"]).optional(), cursor: z.number().int().positive().optional(), limit: z.number().int().min(1).max(100).default(50) }).parse(raw ?? {});
  const brandId = getBrandId(env);
  const where = ["g.brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.q) {
    if (/^[A-Za-z0-9]{4}$/.test(input.q)) (where.push("g.last4 = ?"), params.push(input.q.toUpperCase()));
    else (where.push("g.recipient_email >= ? AND g.recipient_email < ?"), params.push(input.q.toLowerCase(), `${input.q.toLowerCase()}\u{10FFFF}`));
  }
  if (input.state === "usable") where.push("g.active = 1 AND g.balance_minor > 0");
  if (input.state === "empty") where.push("g.active = 1 AND g.balance_minor = 0");
  if (input.state === "off") where.push("g.active = 0");
  if (input.cursor !== undefined) (where.push("g.rowid < ?"), params.push(input.cursor));
  const [{ order_prefix: prefix }, res] = await Promise.all([
    loadBrand(env),
    env.DB.batch([
      env.DB.prepare(`${SELECT} WHERE ${where.join(" AND ")} ORDER BY g.rowid DESC LIMIT ?`).bind(...params, input.limit + 1),
      env.DB.prepare("SELECT currency, COUNT(*) AS cards, SUM(balance_minor) AS balance FROM gift_cards WHERE brand_id = ? AND active = 1 AND balance_minor > 0 GROUP BY currency ORDER BY currency").bind(brandId),
    ]),
  ]);
  const rows = (res[0] as D1Result<Row & { _r: number }>).results;
  const page = rows.slice(0, input.limit);
  return {
    cards: page.map((r) => toView(r, prefix)),
    nextCursor: rows.length > input.limit ? page[page.length - 1]!._r : null,
    /** What customers can still spend, by currency. */
    outstanding: (res[1] as D1Result<{ currency: string; cards: number; balance: number }>).results.map((o) => ({ currency: o.currency, cards: o.cards, balanceMinor: o.balance })),
  };
}

/** By the whole code, which a customer reads out. Sent in the body, so it is in no address and no log. */
export async function findGiftCard(env: Env, raw: unknown): Promise<{ id: string }> {
  const { code } = z.strictObject({ code: z.string().max(80) }).parse(raw);
  const c = cardCode(code);
  const row = c ? await env.DB.prepare("SELECT id FROM gift_cards WHERE brand_id = ? AND code = ?").bind(getBrandId(env), c).first<{ id: string }>() : null;
  if (!row) throw notFound("gift card");
  return row;
}

export async function getGiftCard(env: Env, id: string) {
  const brandId = getBrandId(env);
  const { order_prefix: prefix } = await loadBrand(env);
  const row = await env.DB.prepare(`${SELECT} WHERE g.brand_id = ? AND g.id = ?`).bind(brandId, id).first<Row>();
  if (!row) throw notFound("gift card");
  const entries = (
    await env.DB.prepare(
      "SELECT e.kind, e.amount_minor, e.balance_minor, e.order_id, e.reason, e.actor, e.created_at, o.number FROM gift_card_entries e LEFT JOIN orders o ON o.id = e.order_id AND o.brand_id = e.brand_id WHERE e.brand_id = ? AND e.card_id = ? ORDER BY e.rowid DESC LIMIT 200",
    ).bind(brandId, id).all<{ kind: string; amount_minor: number; balance_minor: number; order_id: string | null; reason: string | null; actor: string; created_at: string; number: number | null }>()
  ).results;
  return {
    card: toView(row, prefix),
    entries: entries.map((e) => ({ kind: e.kind, amountMinor: e.amount_minor, balanceMinor: e.balance_minor, order: e.order_id ? { id: e.order_id, reference: e.number === null ? "" : `${prefix}${e.number}` } : null, reason: e.reason, actor: e.actor, createdAt: e.created_at })),
  };
}

/** An entry that says what is on the card now. Put it after the statement that changed the balance. */
const entry = (env: Env, e: { cardId: string; kind: string; amountMinor?: number; orderId?: string | null; reason?: string | null; actor: string }, when = "", ...params: (string | number)[]): D1PreparedStatement =>
  env.DB.prepare(`INSERT INTO gift_card_entries (id, brand_id, card_id, kind, amount_minor, balance_minor, order_id, reason, actor) SELECT ?, g.brand_id, g.id, ?, ?, g.balance_minor, ?, ?, ? FROM gift_cards g WHERE g.brand_id = ? AND g.id = ?${when}`).bind(
    newId("gfe"), e.kind, e.amountMinor ?? 0, e.orderId ?? null, e.reason ?? null, e.actor, getBrandId(env), e.cardId, ...params,
  );

export async function createGiftCard(env: Env, raw: unknown) {
  const input = z.strictObject({
    actor: Actor, currency: z.string().regex(/^[A-Z]{3}$/), amountMinor: z.number().int().min(1).max(MONEY_MAX), recipientEmail: z.email().max(254).transform((e) => e.toLowerCase()).nullable().default(null),
    message: z.string().trim().max(500).nullable().default(null), reason: z.string().trim().max(300).nullable().default(null),
  }).parse(raw);
  const enabled = await env.DB.prepare("SELECT 1 AS ok FROM brand_currencies WHERE brand_id = ? AND currency = ? AND enabled = 1").bind(getBrandId(env), input.currency).first();
  if (!enabled) throw new ServiceError("invalid_input", "the store does not sell in that currency", 400);
  if (input.recipientEmail && !emailConfigured(env)) throw new ServiceError("email_not_configured", "email is not set up, so the card cannot be sent: leave the address empty and pass the code on yourself", 409);
  const { cards, statements } = issueStatements(env, [{ currency: input.currency, amountMinor: input.amountMinor, recipientEmail: input.recipientEmail, message: input.message || null, reason: input.reason || null }], input.actor);
  const { id, code } = cards[0]!;
  await env.DB.batch([
    ...statements,
    auditStatement(env, input.actor, "gift_card.create", "gift_cards", id, { currency: input.currency, amountMinor: input.amountMinor, recipientEmail: input.recipientEmail }),
    bumpVersionStatement(env),
  ]);
  const email = input.recipientEmail ? await send(env, id, input.recipientEmail, input.actor) : null;
  return { ...(await getGiftCard(env, id)), code: showCode(code), email };
}

async function send(env: Env, id: string, to: string, actor: string): Promise<{ status: string; error?: string }> {
  await env.DB.batch([queueEmailStatement(env, { kind: "gift_card", ref: id, to }), entry(env, { cardId: id, kind: "sent", reason: `To ${to}`, actor }), auditStatement(env, actor, "gift_card.send", "gift_cards", id, { to })]);
  const row = await env.DB.prepare("SELECT id FROM email_outbox WHERE brand_id = ? AND kind = 'gift_card' AND ref = ? ORDER BY rowid DESC LIMIT 1").bind(getBrandId(env), id).first<{ id: string }>();
  const [out] = row ? await flushOutbox(env, { onlyId: row.id }) : [];
  return { status: out?.status ?? "queued", ...(out?.error ? { error: out.error } : {}) };
}

/** Sends the code to somebody. The address stays with the card. */
export async function sendGiftCard(env: Env, raw: unknown) {
  const input = z.strictObject({ actor: Actor, id: Id, email: z.email().max(254).transform((e) => e.toLowerCase()) }).parse(raw);
  const { card } = await getGiftCard(env, input.id);
  if (!card.active) throw new ServiceError("gift_card_off", "this gift card is switched off", 409);
  if (!emailConfigured(env)) throw new ServiceError("email_not_configured", "email is not set up", 409);
  await env.DB.prepare("UPDATE gift_cards SET recipient_email = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(input.email, getBrandId(env), input.id).run();
  const email = await send(env, input.id, input.email, input.actor);
  return { ...(await getGiftCard(env, input.id)), email };
}

/**
 * Off: nobody can pay with it. Checkouts that are open are closed at Stripe too. `stillOpen` is there only when that did not work for some of the money: `paidMinor`
 * was paid just now, `unknownMinor` could not be checked. Switching off again looks again. What is on the card stays until somebody changes it.
 */
export async function setGiftCardActive(env: Env, raw: unknown, deps: { fetchImpl?: typeof fetch } = {}) {
  const input = z.strictObject({ actor: Actor, id: Id, active: z.boolean(), reason: z.string().trim().max(300).optional() }).parse(raw);
  const { card } = await getGiftCard(env, input.id);
  if (card.active !== input.active) {
    await env.DB.batch([
      env.DB.prepare("UPDATE gift_cards SET active = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(input.active ? 1 : 0, getBrandId(env), input.id),
      entry(env, { cardId: input.id, kind: input.active ? "on" : "off", reason: input.reason || null, actor: input.actor }),
      auditStatement(env, input.actor, input.active ? "gift_card.on" : "gift_card.off", "gift_cards", input.id, { last4: card.last4, reason: input.reason ?? null }),
      bumpVersionStatement(env),
    ]);
  }
  // After the card is off, so no new checkout can take hold of it in between.
  const left = input.active ? null : await closeCardCheckouts(env, input.id, deps.fetchImpl);
  return { ...(await getGiftCard(env, input.id)), ...(left && left.paidMinor + left.unknownMinor > 0 ? { stillOpen: left } : {}) };
}

/** Puts money on a card or takes it off, with a reason. Money that an open checkout holds cannot be taken. */
export async function adjustGiftCard(env: Env, raw: unknown) {
  const input = z.strictObject({ actor: Actor, id: Id, amountMinor: z.number().int().min(-MONEY_MAX).max(MONEY_MAX).refine((n) => n !== 0, "type an amount"), reason: Reason }).parse(raw);
  const { card } = await getGiftCard(env, input.id);
  const brandId = getBrandId(env);
  const free = "balance_minor + ? >= (SELECT COALESCE(SUM(h.amount_minor), 0) FROM gift_card_holds h WHERE h.brand_id = gift_cards.brand_id AND h.card_id = gift_cards.id AND h.state = 'held') AND balance_minor + ? <= ?";
  const op = newId("gfe");
  // The entry is written only if the card changed, and only by this request: `updated_at` alone could be another's.
  const res = await env.DB.batch([
    env.DB.prepare(`INSERT INTO gift_card_entries (id, brand_id, card_id, kind, amount_minor, balance_minor, reason, actor) SELECT ?, brand_id, id, 'adjust', ?, balance_minor + ?, ?, ? FROM gift_cards WHERE brand_id = ? AND id = ? AND ${free} RETURNING id`).bind(
      op, input.amountMinor, input.amountMinor, input.reason, input.actor, brandId, input.id, input.amountMinor, input.amountMinor, MONEY_MAX,
    ),
    env.DB.prepare("UPDATE gift_cards SET balance_minor = balance_minor + ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ? AND EXISTS (SELECT 1 FROM gift_card_entries WHERE id = ?)").bind(input.amountMinor, brandId, input.id, op),
    env.DB.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) SELECT ?, ?, ?, 'gift_card.adjust', 'gift_cards', ?, ? WHERE EXISTS (SELECT 1 FROM gift_card_entries WHERE id = ?)").bind(
      newId("aud"), brandId, input.actor, input.id, JSON.stringify({ last4: card.last4, amountMinor: input.amountMinor, reason: input.reason }), op,
    ),
    bumpVersionStatement(env),
  ]);
  if ((res[0]!.results?.length ?? 0) === 0) {
    const most = Math.max(0, card.balanceMinor - card.heldMinor);
    throw new ServiceError("not_enough", card.heldMinor > 0 ? `at most ${money(most, card.currency)} can be taken off now: the rest is in a checkout that is open` : `there is ${money(most, card.currency)} on this card`, 409, { availableMinor: most });
  }
  return getGiftCard(env, input.id);
}

// ------------------------------------------------------------------ an order's gift cards

/**
 * Puts the gift card part of an order back on the card it came from. With several cards, the first one used gets its money back first. Never more
 * than was taken from each. The part that was paid by card goes back through Stripe (services/refunds.ts).
 */
export async function refundToGiftCards(env: Env, raw: unknown) {
  const input = z.strictObject({ actor: Actor, orderId: Id, amountMinor: z.number().int().min(1).max(MONEY_MAX).optional(), note: z.string().trim().max(500).optional(), /** Needed when the payment that bought the card went back or is disputed. */ confirm: z.boolean().optional() }).parse(raw);
  const brandId = getBrandId(env);
  const order = await env.DB.prepare("SELECT currency, gift_card_minor, gift_card_refunded_minor FROM orders WHERE brand_id = ? AND id = ?").bind(brandId, input.orderId).first<{ currency: string; gift_card_minor: number; gift_card_refunded_minor: number }>();
  if (!order) throw notFound("order");
  const used = (await orderGiftCards(env, input.orderId))?.used ?? [];
  // What was really taken from the cards; less than the order says only when it was flagged for that.
  const left = Math.min(order.gift_card_minor - order.gift_card_refunded_minor, used.reduce((s, u) => s + u.amountMinor - u.refundedMinor, 0));
  if (left <= 0) throw new ServiceError("fully_refunded", "nothing of this order is left to put back on a gift card", 409);
  const amount = input.amountMinor ?? left;
  if (amount > left) throw new ServiceError("amount_exceeds_refundable", `at most ${money(left, order.currency)} can go back on the gift card`, 409, { refundableMinor: left });

  // Every statement looks at the total from before; the last one moves it. So of two refunds at the same moment, one changes nothing at all.
  const same = "EXISTS (SELECT 1 FROM orders WHERE brand_id = ? AND id = ? AND gift_card_refunded_minor = ?)";
  const guard = [brandId, input.orderId, order.gift_card_refunded_minor] as const;
  const statements: D1PreparedStatement[] = [];
  const parts: string[] = [];
  const doubtful = input.confirm ? [] : (
    await env.DB.prepare(
      "SELECT g.id, g.last4, o.number, o.payment_status FROM gift_cards g JOIN orders o ON o.id = g.order_id AND o.brand_id = g.brand_id WHERE g.brand_id = ? AND g.id IN (SELECT value FROM json_each(?)) AND o.payment_status IN ('refunded', 'partially_refunded', 'disputed')",
    ).bind(brandId, JSON.stringify(used.map((u) => u.id))).all<{ id: string; last4: string; number: number; payment_status: string }>()
  ).results;
  let todo = amount;
  for (const u of used) {
    const back = Math.min(todo, u.amountMinor - u.refundedMinor);
    if (back <= 0) continue;
    todo -= back;
    const bad = doubtful.find((d) => d.id === u.id);
    if (bad) {
      throw new ServiceError("needs_confirmation", `the gift card ending ${bad.last4} was bought with order ${bad.number}, whose payment ${bad.payment_status === "disputed" ? "is disputed" : "was refunded"}: money you put back on it may never have been paid to you`, 409, { last4: bad.last4, orderNumber: bad.number, paymentStatus: bad.payment_status });
    }
    parts.push(`${money(back, order.currency)} on the card ending ${u.last4}`);
    statements.push(
      env.DB.prepare(`UPDATE gift_cards SET balance_minor = balance_minor + ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ? AND ${same}`).bind(back, brandId, u.id, ...guard),
      entry(env, { cardId: u.id, kind: "refund", amountMinor: back, orderId: input.orderId, reason: input.note || null, actor: input.actor }, ` AND ${same}`, ...guard),
    );
  }
  const text = `Put back ${parts.join(" and ")}${input.note ? `; ${input.note}` : ""}`;
  const res = await env.DB.batch([
    ...statements,
    env.DB.prepare(`INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT ?, ?, ?, 'refund', ?, ? WHERE ${same}`).bind(newId("oev"), input.orderId, brandId, text, input.actor, ...guard),
    env.DB.prepare(`INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) SELECT ?, ?, ?, 'order.gift_card_refund', 'orders', ?, ? WHERE ${same}`).bind(newId("aud"), brandId, input.actor, input.orderId, JSON.stringify({ amountMinor: amount, currency: order.currency, note: input.note ?? null }), ...guard),
    env.DB.prepare("UPDATE orders SET gift_card_refunded_minor = gift_card_refunded_minor + ? WHERE brand_id = ? AND id = ? AND gift_card_refunded_minor = ? RETURNING id").bind(amount, ...guard),
    syncOrderStatement(env, input.orderId, "max"),
    bumpVersionStatement(env),
  ]);
  if ((res[res.length - 3]!.results?.length ?? 0) === 0) throw new ServiceError("refund_in_progress", "the order changed while you were refunding it; reload and try again", 409);
  const after = await env.DB.prepare("SELECT payment_status, gift_card_refunded_minor FROM orders WHERE brand_id = ? AND id = ?").bind(brandId, input.orderId).first<{ payment_status: string; gift_card_refunded_minor: number }>();
  return { amountMinor: amount, order: { giftCardRefundedMinor: after!.gift_card_refunded_minor, giftCardRefundableMinor: left - amount, paymentStatus: after!.payment_status } };
}
