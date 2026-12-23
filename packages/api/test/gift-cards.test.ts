import { beforeEach, describe, expect, it, vi } from "vitest";
import { quoteCart } from "../src/services/cart.ts";
import { settleOverdue } from "../src/services/checkout-codes.ts";
import { cardCode, newCardCode, showCode } from "../src/services/gift-cards.ts";
import { Shop } from "./money-harness.ts";
import { makeHarness } from "./storefront-harness.ts";

// AUD prices in the fixture: var_go_max 199.99, var_go_max_case 25.99. The case is turned into a gift card where one is sold.
let s: Shop;
const MAX: [string, number][] = [["var_go_max", 1]];
const GIFT: [string, number][] = [["var_go_max_case", 1]];
const make = async (amountMinor: number, over: Record<string, unknown> = {}): Promise<{ id: string; code: string }> => {
  const r = await s.admin("POST", "/gift-cards", { currency: "AUD", amountMinor, ...over });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return { id: r.body.card.id, code: r.body.code };
};
const refused = async (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error("was not refused"); }, (e) => e);
const balance = (id: string): number => s.row("SELECT balance_minor AS b FROM gift_cards WHERE id = ?", id).b;
const quote = (codes: string[], items = MAX, currency = "AUD") => quoteCart(s.env, { currency, items: items.map(([variantId, quantity]) => ({ variantId, quantity })), codes });
/** The entries of a card always add up to its balance, whatever happened. */
const addsUp = () => expect(s.rows("SELECT g.id FROM gift_cards g WHERE g.balance_minor != (SELECT SUM(e.amount_minor) FROM gift_card_entries e WHERE e.card_id = g.id)")).toEqual([]);
const sellGift = () => s.sql("UPDATE products SET gift_card = 1, requires_shipping = 0 WHERE id = 'prd_go_max_case'");

beforeEach(() => { s = new Shop(); vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("codes", () => {
  it("are 16 random characters that cannot be mixed up, in groups of four", () => {
    const all = Array.from({ length: 300 }, newCardCode);
    expect(new Set(all).size).toBe(300);
    for (const c of all) expect(c).toMatch(/^[2-9A-HJKMNP-Z]{16}$/);
    expect(new Set(all.join("")).size).toBe(31);
    expect(showCode("ABCDEFGHJKMNPQRS")).toBe("ABCD-EFGH-JKMN-PQRS");
    expect(cardCode(" abcd efgh-jkmn pqrs ")).toBe("ABCDEFGHJKMNPQRS");
    expect([cardCode("ABCD-EFGH-JKMN-PQR0"), cardCode("SHORT")]).toEqual([null, null]);
  });
  it("are shown to the owner once, and never kept in a log", async () => {
    const { id, code } = await make(5000, { reason: "Raffle prize" });
    const plain = code.replace(/-/g, "");
    for (const path of ["/gift-cards", `/gift-cards/${id}`]) expect(JSON.stringify((await s.admin("GET", path)).body)).not.toMatch(new RegExp(`${code}|${plain}`));
    expect(JSON.stringify([s.rows("SELECT * FROM audit_log"), s.rows("SELECT * FROM gift_card_entries")])).not.toMatch(new RegExp(`${code}|${plain}`));
    expect((await s.admin("POST", "/gift-cards/find", { code: code.toLowerCase() })).body).toEqual({ id });
    expect((await s.admin("POST", "/gift-cards/find", { code: newCardCode() })).status).toBe(404);
  });
});

describe("paying with a gift card", () => {
  it("covers part of an order: held first, taken when it is paid, Stripe takes the rest", async () => {
    const { id, code } = await make(5000);
    const r = await s.checkout(MAX, { codes: [code.toLowerCase()] });
    expect(balance(id)).toBe(5000);
    expect((await s.admin("GET", `/gift-cards/${id}`)).body.card).toMatchObject({ balanceMinor: 5000, heldMinor: 5000 });
    const form = s.session(r.sessionId).form;
    expect(form.get("metadata[g1]")).toBe(`${id}:5000:${code.slice(-4)}`);
    expect(form.toString()).not.toContain(code.replace(/-/g, ""));
    const o = await s.pay(r.sessionId);
    expect(o).toMatchObject({ subtotal_minor: 19999, gift_card_minor: 5000, discount_minor: 0, total_minor: 14999, needs_review: 0 });
    expect(balance(id)).toBe(0);
    expect((await s.admin("GET", `/gift-cards/${id}`)).body.entries.map((e: any) => [e.kind, e.amountMinor, e.balanceMinor])).toEqual([["used", -5000, 0], ["issued", 5000, 5000]]);
    expect(s.row("SELECT revenue_minor AS r FROM daily_stats").r).toBe(14999);
    addsUp();
  });
  it("covers all of it: no card payment, the rest stays on the card", async () => {
    const { id, code } = await make(30000);
    const r = await s.checkout(MAX, { codes: [code] });
    expect(s.session(r.sessionId).total).toBe(0);
    expect(await s.pay(r.sessionId, { payment_status: "unpaid" })).toMatchObject({ total_minor: 0, gift_card_minor: 19999, stripe_payment_intent_id: null, needs_review: 0 });
    expect(balance(id)).toBe(10001);
    addsUp();
  });
  it("one discount code and three cards: the discount first, the cards on what is left", async () => {
    await s.admin("POST", "/discounts", { code: "TEN", kind: "percent", percentBp: 1000 });
    const cards = [await make(3000), await make(4000), await make(50000)];
    const codes = [cards[0]!.code, "ten", cards[1]!.code, cards[2]!.code];
    const q = (await quote(codes)).codes!;
    expect(q).toMatchObject({ discountMinor: 2000, giftCardMinor: 17999, totalMinor: 0, problems: [] });
    expect(q.applied.map((a) => [a.kind, a.amountMinor])).toEqual([["discount", 2000], ["gift_card", 3000], ["gift_card", 4000], ["gift_card", 10999]]);
    const r = await s.checkout(MAX, { codes });
    expect(s.calls.find((c) => c.path === "/v1/coupons")!.form.get("name")).toBe("Discount and gift card");
    expect(await s.pay(r.sessionId)).toMatchObject({ discount_minor: 2000, gift_card_minor: 17999, total_minor: 0, needs_review: 0 });
    expect(cards.map((c) => balance(c.id))).toEqual([0, 0, 39001]);
    expect((await quote([...codes, (await make(1)).code])).codes!.problems.at(-1)!.error).toBe("not_needed");
    addsUp();
  });
  it("leaves enough to pay for a card payment, and says so", async () => {
    const { id, code } = await make(19980);
    const q = (await quote([code])).codes!;
    expect(q).toMatchObject({ giftCardMinor: 19879, totalMinor: 120, note: "A$1.01 stays on your gift card, because the smallest card payment we can take is A$1.20.", problems: [] });
    await s.pay((await s.checkout(MAX, { codes: [code] })).sessionId);
    expect(balance(id)).toBe(101);
    addsUp();
  });
  it("only in its own currency, only while it is on, and not when it is empty", async () => {
    const a = await make(5000);
    expect((await quote([a.code], MAX, "USD")).codes!.problems[0]!.error).toBe("currency");
    await s.pay((await s.checkout(MAX, { codes: [a.code] })).sessionId);
    expect((await quote([a.code])).codes!.problems[0]!.error).toBe("empty");
    const b = await make(5000);
    await s.admin("PATCH", `/gift-cards/${b.id}`, { active: false });
    const [off, none] = [(await quote([b.code])).codes!.problems[0]!, (await quote([showCode(newCardCode())])).codes!.problems[0]!];
    expect({ ...off, code: "" }).toEqual({ ...none, code: "" });
  });
  it("the same card typed twice counts once", async () => {
    const { code } = await make(5000);
    expect((await quote([code, code.replace(/-/g, " ").toLowerCase()])).codes!).toMatchObject({ giftCardMinor: 5000, problems: [] });
  });
  it("stays inside Stripe's metadata limits with a full cart", async () => {
    const cards = [await make(100), await make(100), await make(100)];
    await s.admin("POST", "/discounts", { code: "X".repeat(40), kind: "percent", percentBp: 100 });
    const r = await s.checkout(MAX, { codes: ["x".repeat(40), ...cards.map((c) => c.code)] });
    const meta = [...s.session(r.sessionId).form].filter(([k]) => k.startsWith("metadata["));
    expect(meta.length - 1 + 20 + 1).toBeLessThanOrEqual(50); // 20 lines instead of 1, and the analytics id
    for (const [, v] of meta) expect(v.length).toBeLessThanOrEqual(500);
  });
});

describe("one balance, many payments", () => {
  it("two checkouts share a card while there is enough on it", async () => {
    const { id, code } = await make(6000);
    const a = await s.checkout([["var_go_max_case", 1]], { codes: [code] });
    const b = await s.checkout([["var_go_max_case", 1]], { codes: [code] });
    await s.pay(b.sessionId);
    await s.pay(a.sessionId);
    expect(balance(id)).toBe(6000 - 2 * 2599);
    addsUp();
  });
  it("the newest checkout wins; the older one is closed at Stripe before its money is free", async () => {
    const { id, code } = await make(5000);
    const a = await s.checkout(MAX, { codes: [code] });
    const b = await s.checkout(MAX, { codes: [code] });
    expect([s.session(a.sessionId).status, s.session(b.sessionId).status]).toEqual(["expired", "open"]);
    expect(s.row("SELECT SUM(amount_minor) AS n FROM gift_card_holds WHERE state = 'held'").n).toBe(5000);
    await s.pay(b.sessionId);
    expect(balance(id)).toBe(0);
  });
  it("not if the older one was paid a moment ago: its money is spent, though we have not heard yet", async () => {
    const { id, code } = await make(5000);
    const a = await s.checkout(MAX, { codes: [code] });
    s.session(a.sessionId).status = "complete";
    expect((await refused(s.checkout(MAX, { codes: [code] }))).extra.message).toContain("being used for another payment");
    expect(await s.pay(a.sessionId)).toMatchObject({ gift_card_minor: 5000, needs_review: 0 });
    expect(balance(id)).toBe(0);
  });
  it("nor when Stripe cannot say", async () => {
    const { code } = await make(5000);
    const a = await s.checkout(MAX, { codes: [code] });
    s.fail = (_m, path) => (path.includes(a.sessionId) ? 500 : undefined);
    expect((await refused(s.checkout(MAX, { codes: [code] }))).code).toBe("code_problem");
    expect(s.row("SELECT state FROM gift_card_holds ORDER BY rowid LIMIT 1").state).toBe("held");
  });
  it("never charges more by card than the shopper was shown", async () => {
    const { code } = await make(8000);
    const a = await s.checkout(GIFT, { codes: [code] }); // holds 25.99
    s.session(a.sessionId).status = "complete";
    expect((await refused(s.checkout(MAX, { codes: [code] }))).extra.message).toContain("Part of that gift card");
  });
  it("the hold is decided by the database, not by what was read before", async () => {
    const { id, code } = await make(5000);
    const batch = s.h.db.batch.bind(s.h.db);
    let raced = false;
    s.h.db.batch = async (list) => {
      if (!raced && /^INSERT INTO gift_card_holds/.test(list[0]!.sql)) {
        raced = true;
        s.sql(`INSERT INTO gift_card_holds (id, card_id, checkout_id, stripe_session_id, currency, amount_minor, expires_at) VALUES ('x', '${id}', 'other', 'cs_test_unknown', 'AUD', 5000, 4000000000)`);
        s.fail = (_m, path) => (path.includes("cs_test_unknown") ? 500 : undefined);
      }
      return batch(list);
    };
    expect((await refused(s.checkout(MAX, { codes: [code] }))).code).toBe("code_problem");
    expect(s.sessions.size).toBe(0);
  });
  it("starting over frees the shopper's own hold, and an expired session frees it by event or by asking", async () => {
    const { code } = await make(5000);
    const a = await s.checkout(MAX, { codes: [code] });
    const b = await s.checkout(MAX, { replaces: a.checkoutId });
    expect(b.checkoutId).toBeUndefined();
    const states = () => s.rows("SELECT state FROM gift_card_holds ORDER BY rowid").map((r) => r.state);
    expect(states()).toEqual(["released"]);
    const c = await s.checkout(MAX, { codes: [code] }, { nowSeconds: Math.floor(Date.now() / 1000) - 7200 });
    s.session(c.sessionId).status = "expired";
    expect(await settleOverdue(s.env, { fetchImpl: s.fetch })).toBe(1);
    const d = await s.checkout(MAX, { codes: [code] });
    s.session(d.sessionId).status = "expired";
    await s.send("checkout.session.expired", { id: d.sessionId });
    expect(states()).toEqual(["released", "released", "released"]);
  });
  it("a payment whose hold was gone still takes the money while it is there", async () => {
    const { id, code } = await make(5000);
    const a = await s.checkout(MAX, { codes: [code] });
    s.sql("DELETE FROM gift_card_holds");
    expect(await s.pay(a.sessionId)).toMatchObject({ needs_review: 0 });
    expect(balance(id)).toBe(0);
    addsUp();
  });
  it("and is flagged, not lost, when it is not", async () => {
    const { id, code } = await make(5000);
    const a = await s.checkout(MAX, { codes: [code] });
    s.sql("UPDATE gift_card_holds SET state = 'released'; UPDATE gift_cards SET balance_minor = 2000; UPDATE gift_card_entries SET amount_minor = 2000");
    const o = await s.pay(a.sessionId);
    expect(o).toMatchObject({ gift_card_minor: 5000, total_minor: 14999, needs_review: 1 });
    expect(o.note).toContain("was to pay AUD 50.00, but only AUD 20.00 could be taken");
    expect(balance(id)).toBe(0);
    addsUp();
    // Only what was taken can go back.
    expect((await s.admin("POST", `/orders/${o.id}/gift-card-refund`, {})).body).toMatchObject({ amountMinor: 2000 });
  });
  it("a balance that changes under the webhook makes Stripe try again, with nothing half done", async () => {
    const { id, code } = await make(5000);
    const a = await s.checkout(MAX, { codes: [code] });
    const batch = s.h.db.batch.bind(s.h.db);
    s.h.db.batch = async (list) => {
      if (/^INSERT INTO orders/.test(list[0]!.sql)) { s.h.db.batch = batch; s.sql("UPDATE gift_cards SET balance_minor = 1000"); }
      return batch(list);
    };
    const res = await s.send("checkout.session.completed", s.paidObject(a.sessionId), "evt_x");
    expect(res.status).toBe(500);
    expect(s.row("SELECT COUNT(*) AS n FROM orders").n).toBe(0);
    expect((await s.send("checkout.session.completed", s.paidObject(a.sessionId), "evt_x")).status).toBe(200);
    expect(s.order(a.sessionId)).toMatchObject({ needs_review: 1 });
    expect(balance(id)).toBe(0);
  });
  it("replays and a second event take the money once", async () => {
    const { id, code } = await make(9000);
    const a = await s.checkout(GIFT, { codes: [code] });
    await s.pay(a.sessionId);
    await s.send("checkout.session.completed", s.paidObject(a.sessionId), "evt_1");
    await s.send("checkout.session.async_payment_succeeded", s.paidObject(a.sessionId));
    expect(balance(id)).toBe(9000 - 2599);
    addsUp();
  });
});

describe("selling gift cards", () => {
  beforeEach(sellGift);
  const buy = async (items = GIFT, over: Record<string, unknown> = {}) => s.pay((await s.checkout(items)).sessionId, over);

  it("makes one card for each unit, worth what was paid; nothing is posted and no file is missing", async () => {
    const o = await buy([["var_go_max_case", 3]], { collected_information: null });
    expect(o).toMatchObject({ total_minor: 7797, requires_shipping: 0, fulfillment_status: "delivered", needs_review: 0 });
    expect(s.rows("SELECT currency, initial_minor, balance_minor, active, order_id FROM gift_cards")).toEqual(Array.from({ length: 3 }, () => ({ currency: "AUD", initial_minor: 2599, balance_minor: 2599, active: 1, order_id: o.id })));
    const { body } = await s.admin("GET", `/orders/${o.id}`);
    expect(body.files).toBeUndefined();
    expect(body.giftCards.sold).toHaveLength(3);
    expect(JSON.stringify(body)).not.toContain(s.row("SELECT code FROM gift_cards").code);
    addsUp();
  });
  it("a retried webhook makes no second card", async () => {
    const r = await s.checkout(GIFT);
    await s.pay(r.sessionId);
    await s.send("checkout.session.async_payment_succeeded", s.paidObject(r.sessionId));
    expect(s.row("SELECT COUNT(*) AS n FROM gift_cards").n).toBe(1);
  });
  it("neither a discount nor another gift card touches it", async () => {
    await s.admin("POST", "/discounts", { code: "HALF", kind: "percent", percentBp: 5000 });
    const { code } = await make(50000);
    expect((await quote([code], GIFT)).codes!.problems[0]!.message).toBe("A gift card cannot buy a gift card.");
    expect((await quote(["HALF"], GIFT)).codes!.problems[0]!.error).toBe("items");
    const q = (await quote(["HALF", code], [["var_go_max", 1], ["var_go_max_case", 1]])).codes!;
    expect(q).toMatchObject({ discountMinor: 10000, giftCardMinor: 9999, totalMinor: 2599 });
  });
  it("sends the code in the confirmation email and shows it on the order's own page", async () => {
    s.env.RESEND_API_KEY = "re_x";
    s.env.EMAIL_FROM = "Shop <a@shop.example>";
    const mails: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { mails.push(JSON.parse(String(init.body))); return Response.json({ id: "m" }); });
    try { await buy(); } finally { vi.unstubAllGlobals(); }
    const code = showCode(s.row("SELECT code FROM gift_cards").code);
    expect(mails[0].text).toContain(`Your gift card\n\n${code}\nAUD 25.99`);
    expect(mails[0].subject).not.toContain(code);
  });
  it("money that already went back buys a card that is off", async () => {
    const r = await s.checkout(GIFT);
    await s.send("charge.dispute.created", { id: "dp_1", payment_intent: `pi_${r.sessionId}`, amount: 2599, currency: "aud", reason: "fraudulent" });
    expect(await s.pay(r.sessionId)).toMatchObject({ needs_review: 1 });
    expect(s.row("SELECT active FROM gift_cards").active).toBe(0);
  });
  it("a dispute, and a refund made in the Stripe Dashboard, say which cards can still be spent", async () => {
    const a = await buy();
    await s.send("charge.dispute.created", { id: "dp_1", payment_intent: a.stripe_payment_intent_id, amount: 2599, currency: "aud", reason: "fraudulent" });
    expect(s.row("SELECT note FROM orders WHERE id = ?", a.id).note).toMatch(/sold a gift card that can still be spent \(ending \w{4}, AUD 25\.99\)/);
    const b = await buy();
    await s.send("charge.refunded", { payment_intent: b.stripe_payment_intent_id, amount_refunded: 2599, currency: "aud" });
    expect(s.row("SELECT note, needs_review FROM orders WHERE id = ?", b.id)).toMatchObject({ needs_review: 1, note: expect.stringContaining("can still be spent") });
  });
  it("is not sent to Google and needs no file or supplier to be published", async () => {
    s.sql("UPDATE products SET status = 'draft', title = 'Gift card', subtitle = null, description_html = '<p>A gift card.</p>', specs_json = null WHERE id = 'prd_go_max_case'");
    const { body } = await s.admin("GET", "/products/prd_go_max_case");
    expect(body.product).toMatchObject({ giftCard: true, requiresShipping: false });
    expect(body.publish.problems.filter((p: string) => /file/.test(p))).toEqual([]);
    expect(body.flags).not.toContain("missing_source");
  });
});

describe("the order page", () => {
  it("shows the code to somebody with the order's link, not to somebody who typed a number and an email", async () => {
    const h = makeHarness();
    h.db.raw.exec(`INSERT INTO orders (id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor, gift_card_minor, public_token, requires_shipping)
      VALUES ('o1', 1001, 'cs_test_00000001', 'bea@example.com', 'Bea', '', '', '', '', 'USD', 5000, 4000, 1000, 'tok_abcdefghijklmnop', 0);
      INSERT INTO order_items (id, order_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor, requires_shipping, gift_card) VALUES ('i1', 'o1', 'p', 'v', 'G', 'Gift card', '50', 1, 5000, 0, 1);
      INSERT INTO gift_cards (id, code, last4, currency, initial_minor, balance_minor, order_id, created_by) VALUES ('g1', 'ABCDEFGHJKMNPQRS', 'PQRS', 'USD', 5000, 5000, 'o1', 'stripe')`);
    await h.site("/order/tok_abcdefghijklmnop");
    expect(h.theme.last().data.order).toMatchObject({ giftCards: [{ code: "ABCD-EFGH-JKMN-PQRS", amountMinor: 5000 }], adjustments: [{ label: "Paid with gift card", amountMinor: -1000 }] });
    const res = await h.site("/track", { method: "POST", body: new URLSearchParams({ reference: "1001", email: "bea@example.com" }), headers: { "content-type": "application/x-www-form-urlencoded" } });
    expect([res.status, res.headers.get("location"), res.headers.get("cache-control")]).toEqual([200, null, "private, no-store"]);
    expect(JSON.stringify(h.theme.last().data)).not.toMatch(/ABCD|tok_abc/);
    h.db.raw.exec("UPDATE gift_cards SET active = 0");
    await h.site("/order/tok_abcdefghijklmnop");
    expect(h.theme.last().data.order.giftCards[0]).toMatchObject({ code: null, note: expect.stringContaining("PQRS is switched off") });
  });
});

describe("refunds", () => {
  const paid = async () => {
    const cards = [await make(3000), await make(4000)];
    const o = await s.pay((await s.checkout(MAX, { codes: cards.map((c) => c.code) })).sessionId);
    return { cards, o, path: `/orders/${o.id}` };
  };
  const refundFetch = () => { s.fail = null; const inner = s.fetch; (s as any).fetch = async (u: string, init: RequestInit) => (String(u).endsWith("/v1/refunds") ? Response.json({ id: `re_${Math.random()}`, status: "succeeded", amount: Number(new URLSearchParams(String(init.body)).get("amount")) }) : (inner as any)(u, init)); };

  it("the card payment goes back through Stripe up to what Stripe took, the gift card part goes back on the cards", async () => {
    const { cards, o, path } = await paid();
    refundFetch();
    expect((await s.admin("GET", `${path}/refunds`)).body).toMatchObject({ totalMinor: 12999, refundableMinor: 12999, giftCardMinor: 7000, giftCardRefundableMinor: 7000 });
    expect((await s.admin("POST", `${path}/refunds`, { amountMinor: 13000 })).body.error).toBe("amount_exceeds_refundable");
    expect((await s.admin("POST", `${path}/refunds`, {})).body.order).toMatchObject({ refundedMinor: 12999, paymentStatus: "partially_refunded" });
    // First used, first back.
    expect((await s.admin("POST", `${path}/gift-card-refund`, { amountMinor: 3500 })).body.order).toMatchObject({ giftCardRefundableMinor: 3500, paymentStatus: "partially_refunded" });
    expect(cards.map((c) => balance(c.id))).toEqual([3000, 500]);
    expect((await s.admin("POST", `${path}/gift-card-refund`, { amountMinor: 3501 })).body.error).toBe("amount_exceeds_refundable");
    expect((await s.admin("POST", `${path}/gift-card-refund`, {})).body.order).toMatchObject({ giftCardRefundableMinor: 0, paymentStatus: "refunded" });
    expect((await s.admin("POST", `${path}/gift-card-refund`, {})).body.error).toBe("fully_refunded");
    expect(cards.map((c) => balance(c.id))).toEqual([3000, 4000]);
    expect(s.row("SELECT refunded_minor, gift_card_refunded_minor, total_minor FROM orders WHERE id = ?", o.id)).toEqual({ refunded_minor: 12999, gift_card_refunded_minor: 7000, total_minor: 12999 });
    addsUp();
  });
  it("two at the same moment put the money back once", async () => {
    const { cards, path } = await paid();
    const both = await Promise.all([s.admin("POST", `${path}/gift-card-refund`, {}), s.admin("POST", `${path}/gift-card-refund`, {})]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(cards.map((c) => balance(c.id))).toEqual([3000, 4000]);
    addsUp();
  });
  it("an order without a card payment says so, and becomes refunded through the gift card alone", async () => {
    const { id, code } = await make(20000);
    const o = await s.pay((await s.checkout(MAX, { codes: [code] })).sessionId);
    expect((await s.admin("GET", `/orders/${o.id}/refunds`)).body).toMatchObject({ canRefund: false, cannotRefundReason: "nothing_paid", giftCardRefundableMinor: 19999 });
    expect((await s.admin("POST", `/orders/${o.id}/gift-card-refund`, {})).body.order.paymentStatus).toBe("refunded");
    expect(balance(id)).toBe(20000);
  });
  it("only for the owner", async () => {
    const { path } = await paid();
    expect((await s.admin("POST", `${path}/gift-card-refund`, {}, "staff@example.com")).status).toBe(403);
  });
});

describe("the owner's side", () => {
  it("changes a balance with a reason, never below what an open checkout holds", async () => {
    const { id, code } = await make(5000);
    expect((await s.admin("POST", `/gift-cards/${id}/adjust`, { amountMinor: 500 })).status).toBe(400);
    expect((await s.admin("POST", `/gift-cards/${id}/adjust`, { amountMinor: 500, reason: "Late parcel" })).body.card.balanceMinor).toBe(5500);
    await s.checkout(GIFT, { codes: [code] }); // holds 25.99
    const no = await s.admin("POST", `/gift-cards/${id}/adjust`, { amountMinor: -5500, reason: "Sold in error" });
    expect([no.status, no.body.error, no.body.availableMinor]).toEqual([409, "not_enough", 2901]);
    expect((await s.admin("POST", `/gift-cards/${id}/adjust`, { amountMinor: -2901, reason: "Sold in error" })).body.card.balanceMinor).toBe(2599);
    expect(s.rows("SELECT action FROM audit_log WHERE entity = 'gift_cards'").map((r) => r.action)).toEqual(["gift_card.create", "gift_card.adjust", "gift_card.adjust"]);
    addsUp();
  });
  it("switching a card off closes the checkout that holds it, and keeps the balance", async () => {
    const { id, code } = await make(5000);
    const r = await s.checkout(MAX, { codes: [code] });
    const off = await s.admin("PATCH", `/gift-cards/${id}`, { active: false, reason: "Lost" });
    expect([off.body.card.active, off.body.card.heldMinor, off.body.stillOpen]).toEqual([false, 0, undefined]);
    expect(s.session(r.sessionId).status).toBe("expired");
    expect(balance(id)).toBe(5000);
    expect((await s.admin("GET", "/gift-cards?state=off")).body.cards).toHaveLength(1);
    addsUp();
  });
  it("emails a card, and refuses to when email is not set up", async () => {
    expect((await s.admin("POST", "/gift-cards", { currency: "AUD", amountMinor: 1000, recipientEmail: "a@b.co" })).body.error).toBe("email_not_configured");
    s.env.RESEND_API_KEY = "re_x";
    s.env.EMAIL_FROM = "Shop <a@shop.example>";
    const mails: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { mails.push(JSON.parse(String(init.body))); return Response.json({ id: "m" }); });
    try {
      const { body } = await s.admin("POST", "/gift-cards", { currency: "AUD", amountMinor: 1000, recipientEmail: "Kim@Example.com", message: "Happy birthday <Kim>" });
      expect(body.email).toEqual({ status: "sent" });
      expect(mails[0].to).toEqual(["kim@example.com"]);
      expect(mails[0].text).toContain(`Happy birthday <Kim>`);
      expect(mails[0].text).toContain(body.code);
      expect(mails[0].html).toContain("&lt;Kim&gt;");
      await s.admin("POST", `/gift-cards/${body.card.id}/send`, { email: "other@example.com" });
      expect(mails).toHaveLength(2);
      expect((await s.admin("GET", "/gift-cards?q=other@")).body.cards).toHaveLength(1);
    } finally { vi.unstubAllGlobals(); }
  });
  it("lists what customers can still spend, finds by the last four, and keeps staff from changing anything", async () => {
    const { id, code } = await make(5000);
    await make(2500);
    const { body } = await s.admin("GET", "/gift-cards");
    expect(body.outstanding).toEqual([{ currency: "AUD", cards: 2, balanceMinor: 7500 }]);
    expect((await s.admin("GET", `/gift-cards?q=${code.slice(-4).toLowerCase()}`)).body.cards.map((c: any) => c.id)).toEqual([id]);
    const staff = "staff@example.com";
    expect((await s.admin("GET", `/gift-cards/${id}`, undefined, staff)).status).toBe(200);
    for (const [m, p] of [["POST", ""], ["PATCH", `/${id}`], ["POST", `/${id}/adjust`], ["POST", `/${id}/send`]] as const) expect((await s.admin(m, `/gift-cards${p}`, {}, staff)).status).toBe(403);
  });
});
