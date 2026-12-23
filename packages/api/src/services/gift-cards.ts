import { formatMoney, getBrandId } from "@shopiflare/shared";
import type { OrderPublicView } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { newId } from "./audit.ts";

// Gift cards: their codes, making them, and what a buyer sees. Paying with one is in services/checkout-codes.ts; the owner's screens use
// services/gift-cards-admin.ts. The balance and its entries are only ever changed together, in one batch.

/** No 0, O, 1, I or L: they get mixed up when somebody reads a code out or copies it from paper. */
const LETTERS = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const LENGTH = 16; // 31^16 is about 79 bits, far beyond guessing
const SHAPE = /^[2-9A-HJKMNP-Z]{16}$/;

export function newCardCode(): string {
  let out = "";
  while (out.length < LENGTH) for (const b of crypto.getRandomValues(new Uint8Array(LENGTH * 2))) if (b < 248 && out.length < LENGTH) out += LETTERS[b % 31]; // 248 = 8 * 31: every letter is as likely
  return out;
}
/** What somebody typed, as it is stored, or null when it cannot be a gift card code. */
export function cardCode(raw: string): string | null {
  const c = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return SHAPE.test(c) ? c : null;
}
/** ABCD-EFGH-JKMN-PQRS */
export const showCode = (code: string): string => code.replace(/(.{4})(?=.)/g, "$1-");

export interface NewCard {
  currency: string;
  amountMinor: number;
  orderId?: string | null;
  recipientEmail?: string | null;
  message?: string | null;
  active?: boolean;
  reason?: string | null;
}

/** Makes cards: two statements, however many. The full codes are in the answer and nowhere else. */
export function issueStatements(env: Env, cards: NewCard[], actor: string): { cards: { id: string; code: string }[]; statements: D1PreparedStatement[] } {
  if (cards.length === 0) return { cards: [], statements: [] };
  const brandId = getBrandId(env);
  const made = cards.map((c) => ({ i: newId("gft"), e: newId("gfe"), c: newCardCode(), m: c.currency, a: c.amountMinor, o: c.orderId ?? null, r: c.recipientEmail ?? null, t: c.message ?? null, on: c.active === false ? 0 : 1, y: c.reason ?? null }));
  const json = JSON.stringify(made);
  const at = (k: string): string => `json_extract(j.value, '$.${k}')`;
  return {
    cards: made.map((m) => ({ id: m.i, code: m.c })),
    statements: [
      env.DB.prepare(
        "INSERT INTO gift_cards (id, brand_id, code, last4, currency, initial_minor, balance_minor, active, order_id, recipient_email, message, created_by) " +
          `SELECT ${at("i")}, ?, ${at("c")}, substr(${at("c")}, 13), ${at("m")}, ${at("a")}, ${at("a")}, ${at("on")}, ${at("o")}, ${at("r")}, ${at("t")}, ? FROM json_each(?) j`,
      ).bind(brandId, actor, json),
      env.DB.prepare(
        "INSERT INTO gift_card_entries (id, brand_id, card_id, kind, amount_minor, balance_minor, order_id, reason, actor) " +
          `SELECT ${at("e")}, ?, ${at("i")}, 'issued', ${at("a")}, ${at("a")}, ${at("o")}, ${at("y")}, ? FROM json_each(?) j`,
      ).bind(brandId, actor, json),
    ],
  };
}

/** The cards a paid order bought, one for each unit. `active` is false when Stripe already reported the payment as refunded or disputed. */
export function soldCards(env: Env, order: { id: string; currency: string; active: boolean }, items: { quantity: number; unitMinor: number }[]): D1PreparedStatement[] {
  const cards = items.flatMap((i) => Array.from({ length: i.quantity }, () => ({ currency: order.currency, amountMinor: i.unitMinor, orderId: order.id, active: order.active })));
  const { statements } = issueStatements(env, cards, "stripe");
  if (statements.length > 0) {
    statements.push(
      env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'gift_card', ?, 'stripe')").bind(
        newId("oev"), order.id, getBrandId(env), `${cards.length === 1 ? "A gift card was made" : `${cards.length} gift cards were made`}${order.active ? "." : ", switched off: look at the payment first."}`,
      ),
    );
  }
  return statements;
}

interface SoldRow {
  code: string;
  last4: string;
  currency: string;
  initial_minor: number;
  active: number;
}
const soldRows = async (env: Env, orderId: string): Promise<SoldRow[]> =>
  (await env.DB.prepare("SELECT code, last4, currency, initial_minor, active FROM gift_cards WHERE brand_id = ? AND order_id = ? ORDER BY rowid LIMIT 200").bind(getBrandId(env), orderId).all<SoldRow>()).results;

/** For the buyer's own order page. */
export async function publicGiftCards(env: Env, orderId: string): Promise<NonNullable<OrderPublicView["giftCards"]>> {
  return (await soldRows(env, orderId)).map((c) => (c.active === 1 ? { code: showCode(c.code), amountMinor: c.initial_minor, note: null } : { code: null, amountMinor: c.initial_minor, note: `The gift card ending ${c.last4} is switched off. Contact us if you need help.` }));
}

/**
 * The same page for somebody who only typed an order number and an email. That is enough to see where a parcel is, not to be handed money: the
 * codes stay out, and so does everything with the order's own secret link in it.
 */
export function withoutSecrets(order: OrderPublicView): OrderPublicView {
  return {
    ...order,
    token: "",
    giftCards: (order.giftCards ?? []).map((c) => (c.code ? { code: null, amountMinor: c.amountMinor, note: "For safety the code is not shown here. Open the order from your email, or contact us." } : c)),
    ...(order.downloads ? { downloads: order.downloads.map((d) => (d.url ? { ...d, url: null, note: "Open the order from your email to download this, or contact us." } : d)) } : {}),
  };
}

/** The codes as text for the order's confirmation email. */
export async function giftCardsText(env: Env, orderId: string): Promise<string> {
  const cards = (await soldRows(env, orderId)).filter((c) => c.active === 1);
  if (cards.length === 0) return "";
  return [cards.length === 1 ? "Your gift card" : "Your gift cards", ...cards.map((c) => `${showCode(c.code)}\n${formatMoney(c.initial_minor, `${c.currency} `)}`), "Type the code at the checkout to pay with it. Whoever has the code can spend it, so keep it safe."].join("\n\n");
}

/** The email for a card the owner made or sends again. Null when the card is gone or off. */
export async function giftCardEmail(env: Env, cardId: string): Promise<{ subject: string; text: string; replyTo: string } | null> {
  const c = await env.DB.prepare(
    "SELECT g.code, g.currency, g.balance_minor, g.message, b.name, b.domain, b.support_email FROM gift_cards g JOIN brands b ON b.id = g.brand_id WHERE g.brand_id = ? AND g.id = ? AND g.active = 1",
  ).bind(getBrandId(env), cardId).first<{ code: string; currency: string; balance_minor: number; message: string | null; name: string; domain: string; support_email: string }>();
  if (!c) return null;
  const amount = formatMoney(c.balance_minor, `${c.currency} `);
  return {
    subject: `Your ${amount} gift card for ${c.name}`,
    text: [c.message, `Here is a gift card for ${c.name}.`, `Code: ${showCode(c.code)}\nOn the card: ${amount}`, `Type the code at the checkout to pay with it, in one go or bit by bit. It works for prices in ${c.currency} and has no end date. Whoever has the code can spend it, so keep it safe.`, `https://${c.domain}`].filter(Boolean).join("\n\n"),
    replyTo: c.support_email,
  };
}

/** Which orders each of these cards paid for, by card. */
async function spentOn(env: Env, orderId: string): Promise<Map<string, { id: string; number: number }[]>> {
  const rows = (
    await env.DB.prepare(
      "SELECT DISTINCT e.card_id AS c, o.id, o.number FROM gift_cards g JOIN gift_card_entries e ON e.brand_id = g.brand_id AND e.card_id = g.id AND e.kind = 'used' JOIN orders o ON o.id = e.order_id AND o.brand_id = e.brand_id " +
        "WHERE g.brand_id = ? AND g.order_id = ? ORDER BY o.number LIMIT 50",
    ).bind(getBrandId(env), orderId).all<{ c: string; id: string; number: number }>()
  ).results;
  const by = new Map<string, { id: string; number: number }[]>();
  for (const r of rows) by.set(r.c, [...(by.get(r.c) ?? []), { id: r.id, number: r.number }]);
  return by;
}

/** Words for a note when an order that sold gift cards is refunded or disputed: which can still be spent, and which orders they paid. */
export async function soldCardsNote(env: Env, orderId: string): Promise<string> {
  const rows = (await env.DB.prepare("SELECT id, last4, currency, balance_minor, active FROM gift_cards WHERE brand_id = ? AND order_id = ? ORDER BY active DESC, balance_minor DESC LIMIT 5").bind(getBrandId(env), orderId).all<{ id: string; last4: string; currency: string; balance_minor: number; active: number }>()).results;
  if (rows.length === 0) return "";
  const spent = await spentOn(env, orderId);
  const open = rows.filter((r) => r.active === 1 && r.balance_minor > 0);
  const used = rows.filter((r) => spent.has(r.id));
  return [
    open.length > 0 ? `This order sold ${open.length === 1 ? "a gift card" : "gift cards"} that can still be spent (${open.map((r) => `ending ${r.last4}, ${formatMoney(r.balance_minor, `${r.currency} `)}`).join("; ")}): switch ${open.length === 1 ? "it" : "them"} off if the money goes back.` : "",
    ...used.map((r) => `The gift card ending ${r.last4} from this order already paid for ${spent.get(r.id)!.map((o) => `order ${o.number}`).join(", ")}.`),
  ].filter(Boolean).join(" ");
}

/** For the order page of the admin, or null when it has nothing to do with gift cards. */
export async function orderGiftCards(env: Env, orderId: string) {
  const brandId = getBrandId(env);
  const [used, sold] = (await env.DB.batch([
    env.DB.prepare(
      "SELECT g.id, g.last4, g.currency, g.active, -SUM(CASE WHEN e.kind = 'used' THEN e.amount_minor ELSE 0 END) AS used, SUM(CASE WHEN e.kind = 'refund' THEN e.amount_minor ELSE 0 END) AS back, MIN(e.rowid) AS r " +
        "FROM gift_card_entries e JOIN gift_cards g ON g.id = e.card_id AND g.brand_id = e.brand_id WHERE e.brand_id = ? AND e.order_id = ? AND e.kind IN ('used', 'refund') GROUP BY g.id ORDER BY r",
    ).bind(brandId, orderId),
    env.DB.prepare(
      "SELECT g.id, g.last4, g.currency, g.initial_minor, g.balance_minor, g.active, (SELECT COALESCE(SUM(h.amount_minor), 0) FROM gift_card_holds h WHERE h.brand_id = g.brand_id AND h.card_id = g.id AND h.state = 'held') AS held FROM gift_cards g WHERE g.brand_id = ? AND g.order_id = ? ORDER BY g.rowid LIMIT 200",
    ).bind(brandId, orderId),
  ])) as [D1Result<{ id: string; last4: string; currency: string; active: number; used: number; back: number }>, D1Result<{ id: string; last4: string; currency: string; initial_minor: number; balance_minor: number; active: number; held: number }>];
  if (used.results.length === 0 && sold.results.length === 0) return null;
  const spent = sold.results.length > 0 ? await spentOn(env, orderId) : new Map<string, { id: string; number: number }[]>();
  return {
    used: used.results.map((u) => ({ id: u.id, last4: u.last4, currency: u.currency, active: u.active === 1, amountMinor: u.used, refundedMinor: u.back })),
    sold: sold.results.map((s) => ({ id: s.id, last4: s.last4, currency: s.currency, initialMinor: s.initial_minor, balanceMinor: s.balance_minor, active: s.active === 1, /** In checkouts that are open right now. */ heldMinor: s.held, spentOn: spent.get(s.id) ?? [] })),
  };
}
