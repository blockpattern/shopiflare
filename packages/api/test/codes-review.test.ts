import { beforeEach, describe, expect, it, vi } from "vitest";
import { quoteCart } from "../src/services/cart.ts";
import { minimumCharge, settleOverdue } from "../src/services/checkout-codes.ts";
import { handlePublicApi } from "../src/public/api.ts";
import { Shop } from "./money-harness.ts";
import { shop } from "./restore-harness.ts";

// Ways money could be given twice or a shopper stopped for no reason, each found in a review.

let s: Shop;
const MAX: [string, number][] = [["var_go_max", 1]]; // 199.99
const GIFT: [string, number][] = [["var_go_max_case", 1]]; // 25.99
const make = async (amountMinor: number) => { const r = await s.admin("POST", "/gift-cards", { currency: "AUD", amountMinor }); return { id: r.body.card.id as string, code: r.body.code as string }; };
const balance = (id: string) => s.row("SELECT balance_minor AS b FROM gift_cards WHERE id = ?", id).b;
const quote = async (codes: string[]) => (await quoteCart(s.env, { currency: "AUD", items: [{ variantId: "var_go_max", quantity: 1 }], codes })).codes!;
/** An order that bought a gift card, and that card. */
const sold = async () => {
  s.sql("UPDATE products SET gift_card = 1, requires_shipping = 0 WHERE id = 'prd_go_max_case'");
  const order = await s.pay((await s.checkout(GIFT)).sessionId);
  return { order, card: s.row("SELECT id, code FROM gift_cards WHERE order_id = ?", order.id) };
};
beforeEach(() => { s = new Shop(); vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("a card that is switched off", () => {
  it("cannot pay through a checkout that was open", async () => {
    const { order, card } = await sold();
    const r = await s.checkout(MAX, { codes: [card.code] });
    expect((await s.admin("GET", `/orders/${order.id}`)).body.giftCards.sold[0]).toMatchObject({ heldMinor: 2599, active: true });
    await s.admin("PATCH", `/gift-cards/${card.id}`, { active: false });
    expect([s.session(r.sessionId).status, s.row("SELECT state FROM gift_card_holds").state]).toEqual(["expired", "released"]);
  });
  it("says so when that checkout was paid a moment before, and the order is held for review", async () => {
    const { id, code } = await make(5000);
    const r = await s.checkout(MAX, { codes: [code] });
    s.session(r.sessionId).status = "complete"; // the event is on its way
    expect((await s.admin("PATCH", `/gift-cards/${id}`, { active: false })).body.stillOpen).toEqual({ paidMinor: 5000, unknownMinor: 0 });
    const o = await s.pay(r.sessionId);
    expect(o).toMatchObject({ needs_review: 1, gift_card_minor: 5000 });
    expect(o.note).toContain("was switched off before this order was paid with it");
    expect(balance(id)).toBe(0);
  });
  it("says so when Stripe cannot answer, and looks again when asked again", async () => {
    const { id, code } = await make(5000);
    await s.checkout(MAX, { codes: [code] });
    s.fail = () => "network";
    expect((await s.admin("PATCH", `/gift-cards/${id}`, { active: false })).body.stillOpen).toEqual({ paidMinor: 0, unknownMinor: 5000 });
    s.fail = null;
    expect((await s.admin("PATCH", `/gift-cards/${id}`, { active: false })).body.stillOpen).toBeUndefined();
  });
});

describe("a card whose own payment went back", () => {
  it("is not filled again without a yes, and the note says what it paid for", async () => {
    const { order, card } = await sold();
    const other = await s.pay((await s.checkout(MAX, { codes: [card.code] })).sessionId);
    await s.send("charge.dispute.created", { id: "dp_1", payment_intent: order.stripe_payment_intent_id, amount: 2599, currency: "aud", reason: "fraudulent" });
    expect(s.row("SELECT note FROM orders WHERE id = ?", order.id).note).toContain(`already paid for order ${other.number}.`);
    const no = await s.admin("POST", `/orders/${other.id}/gift-card-refund`, {});
    expect([no.status, no.body.error, no.body.orderNumber, balance(card.id)]).toEqual([409, "needs_confirmation", order.number, 0]);
    expect((await s.admin("POST", `/orders/${other.id}/gift-card-refund`, { confirm: true })).status).toBe(200);
    expect(balance(card.id)).toBe(2599);
  });
  it("the note of a refund names it too", async () => {
    const { order, card } = await sold();
    const other = await s.pay((await s.checkout(MAX, { codes: [card.code] })).sessionId);
    await s.send("charge.refunded", { payment_intent: order.stripe_payment_intent_id, amount_refunded: 2599, currency: "aud" });
    expect(s.row("SELECT note FROM orders WHERE id = ?", order.id).note).toContain(`already paid for order ${other.number}.`);
  });
});

it("staff get no way to the codes of an order that sold gift cards", async () => {
  const { order } = await sold();
  const plain = await s.pay((await s.checkout(MAX)).sessionId);
  const view = async (id: string, as?: string) => { const o = (await s.admin("GET", `/orders/${id}`, undefined, as)).body.order; return [o.public_token, o.stripe_session_id]; };
  expect(await view(order.id, "staff@example.com")).toEqual([null, null]);
  expect(await view(order.id)).toEqual([order.public_token, order.stripe_session_id]);
  expect(await view(plain.id, "staff@example.com")).toEqual([plain.public_token, plain.stripe_session_id]);
});

it("a refund that arrives before the order counts what a gift card paid", async () => {
  const { code } = await make(5000);
  const r = await s.checkout(MAX, { codes: [code] });
  await s.send("charge.refunded", { payment_intent: `pi_${r.sessionId}`, amount_refunded: 14999, currency: "aud" });
  expect(await s.pay(r.sessionId)).toMatchObject({ refunded_minor: 14999, gift_card_refunded_minor: 0, payment_status: "partially_refunded" });
});

it("a delayed payment that failed gives the card back", async () => {
  const { code } = await make(5000);
  const r = await s.checkout(MAX, { codes: [code] });
  s.session(r.sessionId).status = "complete";
  await s.send("checkout.session.completed", s.paidObject(r.sessionId, { payment_status: "unpaid" }));
  await settleOverdue(s.env, { fetchImpl: s.fetch });
  expect(s.row("SELECT state FROM gift_card_holds").state).toBe("held");
  await s.send("checkout.session.async_payment_failed", s.paidObject(r.sessionId, { payment_status: "unpaid" }));
  expect(s.row("SELECT state FROM gift_card_holds").state).toBe("released");
});

describe("the smallest payment", () => {
  it("keeps the discount and leaves out the card", async () => {
    await s.admin("POST", "/discounts", { code: "BIG", kind: "amount", amounts: { AUD: 19879 } }); // leaves exactly 1.20
    const { code } = await make(50);
    const q = await quote(["BIG", code]);
    expect(q).toMatchObject({ discountMinor: 19879, giftCardMinor: 0, totalMinor: 120 });
    expect(q.problems).toEqual([{ code, error: "not_needed", message: `The gift card ending ${code.slice(-4)} is not used, because the smallest card payment we can take is A$1.20.` }]);
  });
  it("a code that covers everything names the card that is not needed", async () => {
    await s.admin("POST", "/discounts", { code: "FREE", kind: "percent", percentBp: 10000 });
    const { code } = await make(5000);
    const q = await quote([code, "FREE"]);
    expect(q.applied.map((a) => a.code)).toEqual(["FREE"]);
    expect(q.problems[0]!.message).toContain(`the gift card ending ${code.slice(-4)} is not needed`);
  });
  it("sums agree for many carts, codes and cards, and none is too small to pay", async () => {
    let seed = 20261224;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return Math.floor((seed / 0x80000000) * n); };
    const min = minimumCharge("AUD", s.row("SELECT rate_micro AS r FROM brand_currencies WHERE currency = 'AUD'").r);
    for (let i = 0; i < 60; i++) {
      const kind = rnd(2) ? "percent" : "amount";
      await s.admin("POST", "/discounts", { code: `C${i}X`, kind, percentBp: kind === "percent" ? 1 + rnd(10000) : null, amounts: kind === "amount" ? { AUD: 1 + rnd(24000) } : {} });
      const codes = rnd(3) ? [`C${i}X`] : [];
      for (let k = rnd(4); k > 0; k--) codes.push((await make(1 + rnd(25000))).code);
      const items: [string, number][] = [["var_go_max", 1 + rnd(2)], ...(rnd(2) ? ([["var_go_max_case", 1 + rnd(3)]] as [string, number][]) : [])];
      const q = await quoteCart(s.env, { currency: "AUD", items: items.map(([variantId, quantity]) => ({ variantId, quantity })), ...(codes.length ? { codes } : {}) });
      const use = q.codes?.applied.map((a) => a.code) ?? [];
      const r = await s.checkout(items, use.length ? { codes: use } : {});
      const total = s.session(r.sessionId).total;
      expect(total).toBe(q.codes?.totalMinor ?? q.subtotalMinor);
      expect(total === 0 || total >= min).toBe(true);
      const o = await s.pay(r.sessionId);
      expect([o.needs_review, o.subtotal_minor - o.discount_minor - o.gift_card_minor]).toEqual([0, o.total_minor]);
    }
    expect(s.rows("SELECT g.id FROM gift_cards g WHERE g.balance_minor != (SELECT SUM(e.amount_minor) FROM gift_card_entries e WHERE e.card_id = g.id)")).toEqual([]);
  }, 60_000);
});

describe("the budget for wrong codes", () => {
  const ask = async (codes: string[], ip: string) => (await handlePublicApi(new Request("https://shop.example/api/cart/quote", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({ currency: "AUD", items: [{ variantId: "var_go_max", quantity: 1 }], codes }) }), s.env))!.status;
  it("counts codes, not requests, for a whole IPv6 network", async () => {
    let ok = 0;
    for (let i = 1; i <= 30; i++) if ((await ask(["NOPE1", "NOPE2", "NOPE3", "NOPE4"], `2001:db8:1:2::${i.toString(16)}`)) === 200) ok++;
    expect(ok).toBe(10); // 40 codes
    expect(await ask(["NOPE1"], "2001:db8:1:3::1")).toBe(200);
  });
  it("many at the same moment get no further", async () => {
    const got = await Promise.all(Array.from({ length: 60 }, () => ask(["NOPE"], "192.0.2.1")));
    expect(got.filter((x) => x === 200)).toHaveLength(40);
  });
  it("a code that works uses nothing up", async () => {
    const { code } = await make(5000);
    for (let i = 0; i < 60; i++) expect(await ask([code], "192.0.2.2")).toBe(200);
  });
});

describe("a card with money added to it", () => {
  const CARD = `INSERT INTO gift_cards (id, code, last4, currency, initial_minor, balance_minor, created_by) VALUES ('g1', 'ABCDEFGHJKMNPQRS', 'PQRS', 'USD', 1000, 2500, 'x');
    INSERT INTO gift_card_entries (id, card_id, kind, amount_minor, balance_minor, actor) VALUES ('e1', 'g1', 'issued', 1000, 1000, 'x'), ('e2', 'g1', 'adjust', 1500, 2500, 'x')`;
  it("comes back with a backup, in the same store and in a new one", async () => {
    const from = shop();
    from.db.raw.exec(CARD);
    const id = await from.backup();
    from.db.raw.exec("DELETE FROM gift_card_entries; DELETE FROM gift_cards");
    const file = from.file(id);
    await from.apply((await from.open(id)).id, ["orders"]);
    const to = shop();
    await to.apply((await to.openFile(file)).id, ["orders"]);
    for (const h of [from, to]) expect(h.rows("SELECT balance_minor AS b FROM gift_cards")).toEqual([{ b: 2500 }]);
  });
});

it("a new currency without two decimals is refused; one that is on already stays", async () => {
  const jpy = { rateMicro: 150_000_000, symbol: "\u00a5", roundStepMinor: 100, roundEndingMinor: 0, enabled: true };
  const no = await s.admin("PUT", "/currencies/JPY", jpy);
  expect([no.status, no.body.error]).toEqual([409, "currency_not_supported"]);
  s.sql("INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro, round_step_minor, round_ending_minor, enabled) VALUES (1, 'JPY', '\u00a5', 150000000, 100, 0, 1)");
  expect((await s.admin("PUT", "/currencies/JPY", { ...jpy, rateMicro: 151_000_000 })).status).toBe(200);
});
