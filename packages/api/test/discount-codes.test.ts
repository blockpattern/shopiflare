import { beforeEach, describe, expect, it, vi } from "vitest";
import { minimumCharge, percentOf, settleOverdue } from "../src/services/checkout-codes.ts";
import { startOfDay } from "../src/services/discounts-admin.ts";
import { quoteCart } from "../src/services/cart.ts";
import { Shop } from "./money-harness.ts";
import { makeHarness } from "./storefront-harness.ts";

// AUD prices in the fixture: var_go_max 199.99, var_go_max_case 25.99.
let s: Shop;
const MAX: [string, number][] = [["var_go_max", 1]];
const make = async (over: Record<string, unknown> = {}): Promise<any> => {
  const r = await s.admin("POST", "/discounts", { code: "welcome10", kind: "percent", percentBp: 1000, ...over });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.discount;
};
const refused = async (p: Promise<unknown>): Promise<any> => p.then(() => { throw new Error("was not refused"); }, (e) => e);
const uses = () => s.rows("SELECT state, amount_minor, order_id FROM discount_uses ORDER BY rowid");
const quote = (codes: string[], over: Record<string, unknown> = {}) => quoteCart(s.env, { currency: "AUD", items: [{ variantId: "var_go_max", quantity: 1 }], codes, ...over });

beforeEach(() => { s = new Shop(); vi.spyOn(console, "error").mockImplementation(() => {}); });

describe("sums", () => {
  it("rounds a percentage half up on the whole, with whole numbers only", () => {
    expect([percentOf(19999, 1000), percentOf(5, 1000), percentOf(4, 1000), percentOf(19999, 10_000), percentOf(1999, 3333)]).toEqual([2000, 1, 0, 19999, 666]);
  });
  it("keeps what is left above Stripe's smallest charge, also after converting", () => {
    expect(minimumCharge("USD", 1_000_000)).toBe(80);
    expect(minimumCharge("GBP", 800_000)).toBe(60);
    expect(minimumCharge("HUF", 1_000_000)).toBe(17500);
  });
  it("starts a day at midnight in the store's time zone", () => {
    expect(new Date(startOfDay("2026-12-24", "Australia/Sydney")).toISOString()).toBe("2026-12-23T13:00:00.000Z");
    expect(new Date(startOfDay("2026-06-01", "Asia/Kolkata")).toISOString()).toBe("2026-05-31T18:30:00.000Z");
    expect(new Date(startOfDay("2026-03-08", "America/New_York")).toISOString()).toBe("2026-03-08T05:00:00.000Z");
    expect(new Date(startOfDay("2026-03-09", "America/New_York")).toISOString()).toBe("2026-03-09T04:00:00.000Z");
  });
});

describe("a checkout without a code", () => {
  it("sends Stripe exactly what it did before, and makes no other call", async () => {
    await make();
    const r = await s.checkout(MAX, {}, { nowSeconds: 1_800_000_000 });
    expect(Object.keys(r).sort()).toEqual(["clientSecret", "sessionId"]);
    expect(s.calls).toHaveLength(1);
    const { form } = s.calls[0]!;
    form.set("client_reference_id", "x");
    expect(form.toString()).toBe(
      "mode=payment&line_items%5B0%5D%5Bprice_data%5D%5Bcurrency%5D=aud&line_items%5B0%5D%5Bprice_data%5D%5Bunit_amount%5D=19999&line_items%5B0%5D%5Bprice_data%5D%5Bproduct_data%5D%5Bname%5D=Sample+GO+MAX&line_items%5B0%5D%5Bquantity%5D=1" +
        "&shipping_address_collection%5Ballowed_countries%5D%5B0%5D=US&shipping_address_collection%5Ballowed_countries%5D%5B1%5D=AU&shipping_address_collection%5Ballowed_countries%5D%5B2%5D=NZ&shipping_address_collection%5Ballowed_countries%5D%5B3%5D=GB" +
        "&ui_mode=form&return_url=https%3A%2F%2Fshop.example%2Fcheckout%2Fsuccess%3Fsession_id%3D%7BCHECKOUT_SESSION_ID%7D&client_reference_id=x&expires_at=1800003600&adaptive_pricing%5Benabled%5D=false&allowed_payment_method_types%5B0%5D=card" +
        "&phone_number_collection%5Benabled%5D=true&customer_creation=always&metadata%5Bbrand_id%5D=1&metadata%5Bcart_v%5D=1&metadata%5Bl1%5D=var_go_max%3A1%3A19999",
    );
    const o = await s.pay(r.sessionId);
    expect(o).toMatchObject({ total_minor: 19999, discount_minor: 0, discount_code: null, needs_review: 0 });
    expect(uses()).toEqual([]);
  });
});

describe("paying with a code", () => {
  it("takes it off through a coupon for this session only, and the order agrees to the cent", async () => {
    await make();
    const r = await s.checkout(MAX, { codes: [" Welcome10 "] }, { nowSeconds: 1_800_000_000 });
    const [coupon, session] = s.calls;
    expect(coupon!.path).toBe("/v1/coupons");
    expect(Object.fromEntries(coupon!.form)).toEqual({ id: `sf_${r.checkoutId}`, amount_off: "2000", currency: "aud", duration: "once", max_redemptions: "1", redeem_by: String(1_800_003_600 + 86_400), name: "Discount (WELCOME10)" });
    expect(session!.form.get("discounts[0][coupon]")).toBe(`sf_${r.checkoutId}`);
    expect(session!.form.get("metadata[dc]")).toMatch(/^dsc_[0-9a-f-]+:2000:WELCOME10$/);
    expect(uses()).toEqual([{ state: "held", amount_minor: 2000, order_id: null }]);

    const o = await s.pay(r.sessionId);
    expect(o).toMatchObject({ subtotal_minor: 19999, discount_minor: 2000, discount_code: "WELCOME10", total_minor: 17999, needs_review: 0, note: null });
    expect(uses()).toEqual([{ state: "used", amount_minor: 2000, order_id: o.id }]);
    expect(s.row("SELECT uses FROM discount_codes").uses).toBe(1);
    expect(s.row("SELECT revenue_minor FROM daily_stats").revenue_minor).toBe(17999);
  });
  it("counts a payment once, however often and in whatever way Stripe tells us", async () => {
    await make();
    const r = await s.checkout(MAX, { codes: ["WELCOME10"] });
    await s.pay(r.sessionId);
    await s.send("checkout.session.completed", s.paidObject(r.sessionId), "evt_1");
    await s.send("checkout.session.async_payment_succeeded", s.paidObject(r.sessionId));
    expect(s.row("SELECT uses FROM discount_codes").uses).toBe(1);
    expect(s.row("SELECT COUNT(*) AS n FROM orders").n).toBe(1);
  });
  it("a code that covers everything makes a free order, also if Stripe calls it unpaid", async () => {
    await make({ percentBp: 10_000 });
    const r = await s.checkout(MAX, { codes: ["WELCOME10"] });
    const o = await s.pay(r.sessionId, { payment_status: "unpaid" });
    expect(o).toMatchObject({ total_minor: 0, discount_minor: 19999, needs_review: 0, stripe_payment_intent_id: null });
  });
  it("flags, and never loses, an order whose total is not what we expect", async () => {
    await make();
    const r = await s.checkout(MAX, { codes: ["WELCOME10"] });
    const o = await s.pay(r.sessionId, { amount_total: 19999 });
    expect(o.needs_review).toBe(1);
    expect(o.note).toContain("Stripe took AUD 199.99 but this order should come to AUD 179.99");
  });
  it("still makes the order when our own rows are gone", async () => {
    await make();
    const r = await s.checkout(MAX, { codes: ["WELCOME10"] });
    s.sql("DELETE FROM discount_uses; DELETE FROM discount_codes");
    expect(await s.pay(r.sessionId)).toMatchObject({ discount_minor: 2000, discount_code: "WELCOME10", total_minor: 17999, needs_review: 0 });
    expect(uses()).toHaveLength(1);
  });
  it("forged or broken metadata cannot take anything off unnoticed", async () => {
    const r = await s.checkout(MAX);
    const o = await s.pay(r.sessionId, { metadata: { brand_id: "1", cart_v: "1", l1: "var_go_max:1:19999", ck: "x", dc: "a:-5:B" } });
    expect(o).toMatchObject({ discount_minor: 0, needs_review: 1 });
  });
  it("keeps the total when the whole cart, analytics and a code are in the metadata", async () => {
    await make();
    await s.checkout(MAX, { codes: ["WELCOME10"] });
    expect([...s.calls[1]!.form.keys()].filter((k) => k.startsWith("metadata[")).map((k) => k.slice(9, -1))).toEqual(["brand_id", "cart_v", "l1", "ck", "dc"]);
  });
});

describe("what a code allows", () => {
  const error = async (codes: string[] = ["WELCOME10"], over: Record<string, unknown> = {}) => (await quote(codes, over)).codes!.problems.map((p) => p.error);
  it("the same answer for a code that never was and one that is off", async () => {
    const d = await make();
    await s.admin("PATCH", `/discounts/${d.id}`, { active: false });
    const [off, none] = [(await quote(["WELCOME10"])).codes!.problems[0]!, (await quote(["NOSUCH"])).codes!.problems[0]!];
    expect({ ...off, code: "" }).toEqual({ ...none, code: "" });
    expect((await refused(s.checkout(MAX, { codes: ["NOSUCH"] })))).toMatchObject({ code: "code_problem", status: 409, extra: { code: "NOSUCH" } });
    expect(s.calls).toHaveLength(0);
  });
  it("start and end", async () => {
    await make({ startsOn: "2999-01-01" });
    await make({ code: "GONE", endsOn: "2020-01-01" });
    expect([await error(), await error(["GONE"])]).toEqual([["not_started"], ["ended"]]);
  });
  it("an amount works only in the currencies the owner typed one for", async () => {
    await make({ kind: "amount", percentBp: null, amounts: { USD: 500 } });
    expect(await error()).toEqual(["currency"]);
    s.sql("UPDATE product_variants SET in_stock = 1");
    const q = await quote(["WELCOME10"], { currency: "USD" });
    expect(q.codes).toMatchObject({ discountMinor: 500, totalMinor: q.subtotalMinor - 500, problems: [] });
  });
  it("an amount never takes off more than the items it is for", async () => {
    await make({ kind: "amount", percentBp: null, amounts: { AUD: 9900 }, scope: "chosen", productIds: ["prd_go_max_case"] });
    const items = [{ variantId: "var_go_max", quantity: 1 }, { variantId: "var_go_max_case", quantity: 1 }];
    expect((await quote(["WELCOME10"], { items })).codes).toMatchObject({ discountMinor: 2599, totalMinor: 19999 });
    expect(await error()).toEqual(["items"]);
  });
  it("chosen categories", async () => {
    await make({ scope: "chosen", collectionIds: ["col_loot"] });
    const items = [{ variantId: "var_go_max", quantity: 1 }, { variantId: "var_go_max_case", quantity: 2 }];
    expect((await quote(["WELCOME10"], { items })).codes!.discountMinor).toBe(520);
  });
  it("a minimum spend, by currency", async () => {
    await make({ minimums: { AUD: 20000 } });
    expect((await quote(["WELCOME10"])).codes!.problems[0]!.message).toBe("Spend A$200.00 or more to use that code.");
    expect(await error(["WELCOME10"], { items: [{ variantId: "var_go_max", quantity: 2 }] })).toEqual([]);
  });
  it("one per order, and the first one stays", async () => {
    await make();
    await make({ code: "OTHER" });
    const c = (await quote(["WELCOME10", "OTHER"])).codes!;
    expect([c.applied.map((a) => a.code), c.problems.map((p) => p.error)]).toEqual([["WELCOME10"], ["one_discount"]]);
    expect((await refused(s.checkout(MAX, { codes: ["WELCOME10", "OTHER"] }))).extra.code).toBe("OTHER");
  });
  it("never leaves less to pay than a card can take", async () => {
    await make({ kind: "amount", percentBp: null, amounts: { AUD: 19950 } });
    const c = (await quote(["WELCOME10"])).codes!;
    expect(c).toMatchObject({ applied: [], discountMinor: 0, totalMinor: 19999 });
    expect(c.problems[0]!.message).toContain("the smallest card payment we can take is A$1.20");
  });
  it("a price is read again at the checkout: what the browser saw does not matter", async () => {
    await make();
    await quote(["WELCOME10"]);
    s.sql("UPDATE discount_codes SET percent_bp = 100");
    const r = await s.checkout(MAX, { codes: ["WELCOME10"], discountMinor: 19999, totalMinor: 1 });
    expect(s.session(r.sessionId).total).toBe(19999 - 200);
  });
});

describe("limits", () => {
  it("hold for people who are paying at the same moment", async () => {
    await make({ maxUses: 1 });
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] });
    expect((await quote(["WELCOME10"])).codes!.problems[0]!.error).toBe("used_up");
    expect((await refused(s.checkout(MAX, { codes: ["WELCOME10"] }))).code).toBe("code_problem");
    await s.pay(a.sessionId);
    expect((await quote(["WELCOME10"])).codes!.problems[0]!.message).toBe("That code has been used up.");
  });
  it("the hold itself is decided by the database, not by what was read before", async () => {
    await make({ maxUses: 1 });
    const batch = s.h.db.batch.bind(s.h.db);
    let raced = false;
    // Another shopper takes the last use between our look and our hold.
    s.h.db.batch = async (list) => {
      if (!raced && /^INSERT INTO discount_uses/.test(list[0]!.sql)) {
        raced = true;
        s.sql("INSERT INTO discount_uses (id, code_id, code, checkout_id, currency, amount_minor, expires_at) SELECT 'x', id, code, 'other', 'AUD', 1, 4000000000 FROM discount_codes");
      }
      return batch(list);
    };
    expect((await refused(s.checkout(MAX, { codes: ["WELCOME10"] }))).code).toBe("code_problem");
    expect(s.sessions.size).toBe(0);
    expect(uses().filter((u) => u.state === "held")).toHaveLength(1);
  });
  it("an expired session gives its use back", async () => {
    await make({ maxUses: 1 });
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] });
    s.session(a.sessionId).status = "expired";
    await s.send("checkout.session.expired", { id: a.sessionId });
    expect(uses()[0].state).toBe("released");
    await s.checkout(MAX, { codes: ["WELCOME10"] });
  });
  it("without that event, Stripe is asked before anything is given back", async () => {
    await make({ maxUses: 1 });
    const now = Math.floor(Date.now() / 1000);
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] }, { nowSeconds: now - 7200 });
    s.session(a.sessionId).status = "expired";
    await s.checkout(MAX, { codes: ["WELCOME10"] }); // asks, frees, holds
    expect(uses().map((u) => u.state)).toEqual(["released", "held"]);
  });
  it("a payment in the last second whose webhook is late keeps its use", async () => {
    await make({ maxUses: 1 });
    const now = Math.floor(Date.now() / 1000);
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] }, { nowSeconds: now - 7200 });
    s.session(a.sessionId).status = "complete";
    expect((await refused(s.checkout(MAX, { codes: ["WELCOME10"] }))).code).toBe("code_problem");
    expect(await settleOverdue(s.env, { fetchImpl: s.fetch })).toBe(0); // looked at already; again in an hour
    expect(uses()[0].state).toBe("held");
    expect(await s.pay(a.sessionId)).toMatchObject({ needs_review: 0, discount_minor: 2000 });
  });
  it("Stripe out of reach: nothing is given back", async () => {
    await make({ maxUses: 1 });
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] }, { nowSeconds: Math.floor(Date.now() / 1000) - 7200 });
    s.fail = (_m, path) => (path.includes(a.sessionId) ? "network" : undefined);
    expect(await settleOverdue(s.env, { fetchImpl: s.fetch })).toBe(1);
    expect(uses()[0].state).toBe("held");
  });
  it("a use past the limit after all is made and flagged", async () => {
    await make({ maxUses: 1 });
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] });
    s.sql("UPDATE discount_uses SET state = 'released'; UPDATE discount_codes SET uses = 1");
    const o = await s.pay(a.sessionId);
    expect(o).toMatchObject({ needs_review: 1, discount_minor: 2000 });
    expect(o.note).toContain("more often than its limit of 1");
  });
  it("once per customer: a signed-in customer is told, a guest's order is flagged", async () => {
    await make({ oncePerCustomer: true });
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] });
    expect((await s.pay(a.sessionId)).needs_review).toBe(0);
    expect((await refused(s.checkout(MAX, { codes: ["WELCOME10"] }, { customerEmail: "BUYER@example.com" }))).extra.message).toBe("You have used that code already.");
    const b = await s.checkout(MAX, { codes: ["WELCOME10"] });
    const o = await s.pay(b.sessionId, { customer_details: { email: "Buyer@Example.com", name: "Bea" } });
    expect(o.needs_review).toBe(1);
    expect(o.note).toContain("already used the code WELCOME10 (order 1001)");
  });
});

describe("starting over", () => {
  it("closes the shopper's earlier checkout first, so they never lock themselves out", async () => {
    await make({ maxUses: 1 });
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] });
    const b = await s.checkout(MAX, { codes: ["WELCOME10"], replaces: a.checkoutId });
    expect([s.session(a.sessionId).status, s.session(b.sessionId).status]).toEqual(["expired", "open"]);
    expect(uses().map((u) => u.state)).toEqual(["released", "held"]);
    // Removing the code closes it too, and the new session is an ordinary one.
    const c = await s.checkout(MAX, { replaces: b.checkoutId });
    expect(c.checkoutId).toBeUndefined();
    expect(uses().map((u) => u.state)).toEqual(["released", "released"]);
  });
  it("sends them to their order when the earlier one was paid after all", async () => {
    await make({ maxUses: 1 });
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] });
    s.session(a.sessionId).status = "complete";
    expect(await refused(s.checkout(MAX, { codes: ["WELCOME10"], replaces: a.checkoutId }))).toMatchObject({ code: "already_paid", status: 409, extra: { sessionId: a.sessionId } });
    expect(uses()[0].state).toBe("held");
    expect(await s.pay(a.sessionId)).toMatchObject({ needs_review: 0 });
  });
  it("an unknown or made up id closes nothing", async () => {
    await make();
    const a = await s.checkout(MAX, { codes: ["WELCOME10"] });
    await s.checkout(MAX, { replaces: crypto.randomUUID() });
    expect(s.session(a.sessionId).status).toBe("open");
  });
  it("two tabs at once: the one that lost its hold does not get a form", async () => {
    await make({ maxUses: 1 });
    // The hold is taken away while Stripe is making the session.
    s.fail = (_m, path) => { if (path === "/v1/checkout/sessions") s.sql("UPDATE discount_uses SET state = 'released'"); return undefined; };
    expect((await refused(s.checkout(MAX, { codes: ["WELCOME10"] }))).code).toBe("stripe_error");
    expect([...s.sessions.values()].map((x) => x.status)).toEqual(["expired"]);
  });
  it("a refusal or an outage at Stripe leaves nothing held", async () => {
    await make();
    for (const [where, how] of [["/v1/coupons", 400], ["/v1/coupons", "network"], ["/v1/checkout/sessions", 500], ["/v1/checkout/sessions", "network"]] as const) {
      s.fail = (_m, path) => (path === where ? how : undefined);
      expect((await refused(s.checkout(MAX, { codes: ["WELCOME10"] }))).code).toBe("stripe_error");
    }
    expect(uses().every((u) => u.state === "released")).toBe(true);
  });
});

describe("the admin", () => {
  it("says what each code did, and only the owner may change one", async () => {
    const d = await make();
    await s.pay((await s.checkout(MAX, { codes: ["WELCOME10"] })).sessionId);
    await s.checkout(MAX, { codes: ["WELCOME10"] });
    const { body } = await s.admin("GET", "/discounts");
    expect(body.discounts[0]).toMatchObject({ code: "WELCOME10", state: "on", uses: 1, held: 1, takenOff: [{ currency: "AUD", orders: 1, amountMinor: 2000 }] });
    expect((await s.admin("GET", `/discounts/${d.id}`)).body.orders).toMatchObject([{ reference: "RM-1001", amountMinor: 2000 }]);
    const staff = "staff@example.com";
    expect((await s.admin("GET", "/discounts", undefined, staff)).status).toBe(200);
    for (const [m, p] of [["POST", "/discounts"], ["PATCH", `/discounts/${d.id}`], ["DELETE", `/discounts/${d.id}`]] as const) expect((await s.admin(m, p, {}, staff)).status).toBe(403);
  });
  it("checks what is typed", async () => {
    const bad = async (over: Record<string, unknown>) => (await s.admin("POST", "/discounts", { code: "GOOD", kind: "percent", percentBp: 1000, ...over })).status;
    for (const over of [{ code: "A" }, { code: "A:B:C" }, { code: "ABCD-EFGH-JKMN-PQRS" }, { percentBp: null }, { percentBp: 10_001 }, { percentBp: 12.5 }, { kind: "amount" }, { kind: "amount", amounts: { AUD: -1 } }, { scope: "chosen" }, { startsOn: "2026-02-01", endsOn: "2026-01-01" }, { maxUses: 0 }, { surprise: 1 }]) expect(await bad(over)).toBe(400);
    expect(await bad({})).toBe(200);
    expect((await s.admin("POST", "/discounts", { code: "good", kind: "percent", percentBp: 1 })).body.error).toBe("code_taken");
  });
  it("keeps days in the store's time zone both ways, and the last day counts", async () => {
    s.sql("UPDATE brands SET timezone = 'Australia/Sydney'");
    const d = await make({ startsOn: "2026-12-01", endsOn: "2026-12-31" });
    expect(s.row("SELECT starts_at, ends_at FROM discount_codes")).toEqual({ starts_at: "2026-11-30 13:00:00", ends_at: "2026-12-31 13:00:00" });
    expect(d).toMatchObject({ startsOn: "2026-12-01", endsOn: "2026-12-31" });
    expect((await s.admin("PATCH", `/discounts/${d.id}`, { maxUses: 5 })).body.discount).toMatchObject({ startsOn: "2026-12-01", endsOn: "2026-12-31", maxUses: 5, percentBp: 1000 });
  });
  it("a used code keeps its name and cannot be deleted; an unused one can", async () => {
    const d = await make();
    const other = await make({ code: "UNUSED" });
    await s.pay((await s.checkout(MAX, { codes: ["WELCOME10"] })).sessionId);
    expect((await s.admin("PATCH", `/discounts/${d.id}`, { code: "NEWNAME" })).body.error).toBe("code_in_use");
    expect((await s.admin("DELETE", `/discounts/${d.id}`)).body.error).toBe("code_in_use");
    expect((await s.admin("DELETE", `/discounts/${other.id}`)).body).toEqual({ ok: true });
    expect(s.rows("SELECT action FROM audit_log WHERE entity = 'discount_codes' ORDER BY rowid").map((r) => r.action)).toEqual(["discount.create", "discount.create", "discount.delete"]);
  });
  it("another store's codes do not exist here", async () => {
    await make();
    s.sql("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'B', 'b.example', 'B-', 'USD', '[]', 'b@b.example'); UPDATE discount_codes SET brand_id = 2");
    expect((await s.admin("GET", "/discounts")).body.discounts).toEqual([]);
    expect((await quote(["WELCOME10"])).codes!.problems[0]!.error).toBe("not_found");
  });
  it("shows the code in the list export, the refund limit stays what Stripe took", async () => {
    await make();
    const o = await s.pay((await s.checkout(MAX, { codes: ["WELCOME10"] })).sessionId);
    const csv = await (await s.h.call("GET", "/api/admin/order-export")).text();
    expect(csv.split("\r\n")[0]).toMatch(/Tracking carrier,Subtotal \(minor units\),Discount code,Discount \(minor units\),Gift card \(minor units\),Put back on gift card \(minor units\)$/);
    expect(csv.split("\r\n")[1]).toMatch(/,19999,WELCOME10,2000,0,0$/);
    expect((await s.admin("GET", `/orders/${o.id}/refunds`)).body.refundableMinor).toBe(17999);
  });
});

describe("in public", () => {
  it("the checkout page says there is a code field only while a code works, and a new code shows at once", async () => {
    const h = makeHarness();
    const codes = async () => { await h.site("/checkout", { useCache: false }); return h.theme.last().data.codes; };
    expect(await codes()).toBeUndefined();
    h.db.raw.exec("INSERT INTO discount_codes (id, code, kind, percent_bp, created_by) VALUES ('d', 'A10', 'percent', 1000, 'x')");
    expect(await codes()).toBe(true);
    h.db.raw.exec("UPDATE discount_codes SET ends_at = '2020-01-01 00:00:00'");
    expect(await codes()).toBeUndefined();
  });
  it("trying codes in bulk is stopped; plain prices are not counted", async () => {
    const h = makeHarness();
    h.db.raw.exec("UPDATE products SET status = 'active'"); // codes are looked at only for things that can be bought
    const ask = (codes?: string[]) => h.json("/api/cart/quote", { currency: "USD", items: [{ variantId: "var_go_max", quantity: 1 }], ...(codes ? { codes } : {}) });
    for (let i = 0; i < 40; i++) expect((await ask([`GUESS${i}`]))!.status).toBe(200);
    expect((await ask(["GUESS"]))!.status).toBe(429);
    expect((await ask())!.status).toBe(200);
  });
  it("a quote without codes has no new field", async () => {
    expect(await quoteCart(s.env, { currency: "AUD", items: [{ variantId: "var_go_max", quantity: 1 }] })).not.toHaveProperty("codes");
  });
  it("the confirmation email and the order page show what came off", async () => {
    await make();
    s.env.RESEND_API_KEY = "re_x";
    s.env.EMAIL_FROM = "Shop <a@shop.example>";
    const mails: any[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => { mails.push(JSON.parse(String(init.body))); return Response.json({ id: "m" }); });
    try { await s.pay((await s.checkout(MAX, { codes: ["WELCOME10"] })).sessionId); } finally { vi.unstubAllGlobals(); }
    expect(mails[0].text).toContain("Subtotal: AUD 199.99\nDiscount (WELCOME10): -AUD 20.00");
    expect(mails[0].text).toContain("AUD 179.99");
  });
});
