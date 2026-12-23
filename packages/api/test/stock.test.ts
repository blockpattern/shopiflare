import { beforeEach, describe, expect, it } from "vitest";
import { handleAdmin } from "../src/admin/routes.ts";
import type { Env } from "../src/env.ts";
import { getContentVersion, resetContentVersionCache } from "../src/public/cache.ts";
import { quoteCart } from "../src/services/cart.ts";
import { createCheckoutSession } from "../src/services/checkout.ts";
import { flushOutbox } from "../src/services/email.ts";
import { handleCheckoutPaid } from "../src/services/orders.ts";
import { pruneStockHistory } from "../src/services/stock.ts";
import type { ShimD1, ShimStatement } from "./d1-shim.ts";
import { type Harness, makeHarness } from "./storefront-harness.ts";

const HOST = "admin.example.test";
let h: Harness;
let db: ShimD1;
let env: Env;

/** The in-memory database has one connection, so batches take turns, as they do on D1. */
function serialise(d: ShimD1): void {
  const batch = d.batch.bind(d);
  let turn: Promise<unknown> = Promise.resolve();
  d.batch = (list) => { const next = turn.then(() => batch(list)); turn = next.catch(() => {}); return next; };
}
const one = <T = any>(sql: string, ...p: (string | number)[]): T => db.raw.prepare(sql).get(...p) as T;
const all = (sql: string, ...p: (string | number)[]): any[] => db.raw.prepare(sql).all(...p);
const v = (id = "var_b1") => one("SELECT in_stock, stock_count, stock_backorder, stock_low_at FROM product_variants WHERE id = ?", id);
const ledger = (id = "var_b1") => all("SELECT delta, count_after, reason, actor FROM stock_changes WHERE variant_id = ? ORDER BY seq", id);
const version = () => one("SELECT content_version AS n FROM brands WHERE id = 1").n as number;

async function admin(method: string, path: string, body?: unknown, as = "owner@example.com"): Promise<{ status: number; body: any }> {
  env.DEV_ADMIN_EMAIL = as;
  const res = await handleAdmin(new Request(`https://${HOST}/api/admin${path}`, { method, headers: { "x-shopiflare": "1", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), env);
  return { status: res.status, body: await res.json() };
}
const set = (variantId: string, stockCount: number | null, more: object = {}) => admin("POST", "/inventory", { items: [{ variantId, stockCount, ...more }] });
const seqOf = async (id: string): Promise<number> => (await admin("GET", "/inventory?limit=100")).body.items.find((i: any) => i.variantId === id).stockSeq;

const session = (id: string, lines: [string, number, number][]) => {
  const total = lines.reduce((n, [, q, p]) => n + q * p, 0);
  return {
    id: `evt_${id}`, type: "checkout.session.completed",
    data: { object: {
      id: `cs_test_${id}`, payment_status: "paid", payment_intent: `pi_${id}`, currency: "aud", amount_subtotal: total, amount_total: total,
      metadata: Object.fromEntries([["brand_id", "1"], ["cart_v", "1"], ...lines.map(([vid, q, p], i) => [`l${i + 1}`, `${vid}:${q}:${p}`])]),
      customer_details: { email: "b@example.com", name: "Buyer", phone: null },
      collected_information: { shipping_details: { name: "Buyer", address: { line1: "1 St", city: "Sydney", state: "NSW", postal_code: "2000", country: "AU" } } },
    } },
  };
};
/** What the webhook does with a paid session. */
async function pay(id: string, lines: [string, number, number][] = [["var_b1", 1, 22599]]): Promise<string> {
  const statements = await handleCheckoutPaid(session(id, lines) as never, env);
  await db.batch(statements as unknown as ShimStatement[]);
  return one("SELECT id FROM orders WHERE stripe_session_id = ?", `cs_test_${id}`)?.id;
}

beforeEach(() => {
  h = makeHarness();
  db = h.db;
  serialise(db);
  env = h.env;
  Object.assign(env, { ADMIN_HOSTNAME: HOST, ENVIRONMENT: "development", STRIPE_SECRET_KEY: "sk_test_x" });
  db.raw.exec("INSERT INTO staff (brand_id, email, role) VALUES (1, 'owner@example.com', 'owner'), (1, 'staff@example.com', 'staff'); INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_t', 1, 'S', 'other'); INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, unit_cost_usd_minor) SELECT 'src_' || id, 1, id, 'sup_t', 100 FROM product_variants");
});

describe("a store that does not count", () => {
  it("sells, quotes and shows exactly what it did before", async () => {
    const before = version();
    const id = await pay("1");
    expect(v()).toEqual({ in_stock: 1, stock_count: null, stock_backorder: 0, stock_low_at: null });
    expect(ledger()).toEqual([]);
    expect(version()).toBe(before);
    expect(one("SELECT needs_review, note FROM orders WHERE id = ?", id)).toEqual({ needs_review: 0, note: null });
    const q = await quoteCart(env, { currency: "AUD", items: [{ variantId: "var_b1", quantity: 9 }] });
    expect(q.lines[0]).toMatchObject({ available: true, reason: null });
    expect(q.lines[0]).not.toHaveProperty("left");
    await h.site("/products/bravo?currency=AUD");
    expect(h.theme.last().data.variants[0]).toEqual({ id: "var_b1", sku: "T-B1", title: "Default", options: [], inStock: true, amountMinor: 22599 });
    expect((await admin("GET", "/dashboard")).body.attention.some((a: any) => a.key === "stock_low")).toBe(false);
  });
});

describe("a sale", () => {
  it("takes the quantity off with the order, once, and writes it down", async () => {
    await set("var_b1", 5);
    const id = await pay("1", [["var_b1", 2, 22599], ["var_c1", 1, 3999]]);
    expect(v()).toMatchObject({ in_stock: 1, stock_count: 3 });
    expect(v("var_c1").stock_count).toBeNull();
    expect(ledger()).toEqual([{ delta: 5, count_after: 5, reason: "correction", actor: "owner@example.com" }, { delta: -2, count_after: 3, reason: "sale", actor: "stripe" }]);
    expect(all("SELECT stock_taken FROM order_items WHERE order_id = ? ORDER BY sku", id).map((r) => r.stock_taken)).toEqual([2, 0]);
    // The same session again, and a race that gets past the check.
    expect(await handleCheckoutPaid(session("1", [["var_b1", 2, 22599]]) as never, env)).toEqual([]);
    expect(v().stock_count).toBe(3);
  });
  it("two deliveries of one session at the same moment count once", async () => {
    await set("var_b1", 5);
    const [a, b] = await Promise.all([handleCheckoutPaid(session("1", [["var_b1", 1, 22599]]) as never, env), handleCheckoutPaid(session("1", [["var_b1", 1, 22599]]) as never, env)]);
    const done = await Promise.allSettled([db.batch(a as never), db.batch(b as never)]);
    expect(done.map((d) => d.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(v().stock_count).toBe(4);
    expect(ledger()).toHaveLength(2);
  });
  it("sells out at zero, and only then drops the cached pages", async () => {
    await set("var_b1", 5);
    let n = version();
    await pay("1");
    expect(version()).toBe(n);
    await pay("2", [["var_b1", 4, 22599]]);
    expect(v()).toMatchObject({ in_stock: 0, stock_count: 0 });
    expect(version()).toBe(n + 1);
    n = version();
    await admin("PUT", "/settings/stock", { lowAt: 3, showLeft: true, showLeftAt: 3 });
    await set("var_b1", 6);
    n = version();
    await pay("3"); // 5 left: nothing on the page changes
    expect(version()).toBe(n);
    await pay("4", [["var_b1", 2, 22599]]); // "Only 3 left" appears
    expect(version()).toBe(n + 1);
    await pay("5"); // and becomes "Only 2 left"
    expect(version()).toBe(n + 2);
  });
  it("records an oversell: both paid for the last one", async () => {
    await set("var_a1", 1);
    const [a, b] = await Promise.all([handleCheckoutPaid(session("1", [["var_a1", 1, 15099]]) as never, env), handleCheckoutPaid(session("2", [["var_a1", 1, 15099]]) as never, env)]);
    await Promise.all([db.batch(a as never), db.batch(b as never)]);
    expect(v("var_a1")).toMatchObject({ in_stock: 0, stock_count: -1 });
    const [first, second] = all("SELECT id, needs_review, note FROM orders ORDER BY number");
    expect(first).toMatchObject({ needs_review: 0, note: null });
    expect(second.needs_review).toBe(1);
    expect(second.note).toBe("Needs review: more sold than you had in stock: Alpha <b>One</b> (Black / 64 GB), 1 too many. Get more, or refund what you cannot send");
    expect(all("SELECT type FROM order_events WHERE order_id = ?", second.id).map((e) => e.type)).toContain("oversold");
    expect(all("SELECT kind, ref FROM email_outbox WHERE kind = 'oversold'")).toEqual([{ kind: "oversold", ref: second.id }]);
    // The owner's email.
    Object.assign(env, { RESEND_API_KEY: "re_x", EMAIL_FROM: "Shop <a@shop.test>" });
    const sent: any[] = [];
    await flushOutbox(env, { fetchImpl: (async (_u: string, i: RequestInit) => { sent.push(JSON.parse(String(i.body))); return new Response('{"id":"x"}'); }) as never });
    const mail = sent.find((m) => m.subject.startsWith("Not enough stock"));
    expect(mail.text).toContain("1 too many");
    expect(mail.text).toContain(`https://${HOST}/#/orders/`);
    // Shown as 0, never as a minus number, to shoppers.
    expect((await quoteCart(env, { currency: "AUD", items: [{ variantId: "var_a1", quantity: 1 }] })).lines[0]).toMatchObject({ available: false, reason: "sold_out" });
  });
  it("does not ask for a supplier for what the owner has in stock", async () => {
    db.raw.exec("DELETE FROM variant_sources");
    await pay("1");
    expect(one("SELECT note FROM orders").note).toMatch(/has no supplier source/);
    await set("var_b1", 5);
    const id = await pay("2");
    expect(one("SELECT needs_review FROM orders WHERE id = ?", id).needs_review).toBe(0);
  });
  it("adds its reason to the others when the order already needs a review", async () => {
    await set("var_b1", 1);
    const ev = session("1", [["var_b1", 3, 22599]]);
    (ev.data.object as any).customer_details.email = null;
    await db.batch((await handleCheckoutPaid(ev as never, env)) as never);
    expect(one("SELECT note FROM orders").note).toMatch(/^Needs review: no customer email; more sold than you had in stock: Bravo Two, 2 too many/);
  });
  it("keeps selling on back order when the owner wants that", async () => {
    await set("var_b1", 1, { stockBackorder: true });
    await pay("1", [["var_b1", 3, 22599]]);
    expect(v()).toMatchObject({ in_stock: 1, stock_count: -2 });
    expect(one("SELECT needs_review FROM orders").needs_review).toBe(0);
    await h.site("/products/bravo?currency=AUD");
    expect(h.theme.last().data.variants[0]).toMatchObject({ inStock: true, backorder: true });
    expect(JSON.stringify(h.theme.last().data.meta.jsonLd)).toContain("schema.org/BackOrder");
    expect((await quoteCart(env, { currency: "AUD", items: [{ variantId: "var_b1", quantity: 5 }] })).allAvailable).toBe(true);
    await admin("PATCH", "/variants/var_b1", { stockBackorder: false });
    expect(v().in_stock).toBe(0);
  });
});

describe("cart, checkout and product page", () => {
  const stripe = (async () => new Response('{"id":"cs_1","client_secret":"cs_secret_123456"}')) as unknown as typeof fetch;
  const buy = (quantity: number) => createCheckoutSession(env, { currency: "AUD", items: [{ variantId: "var_b1", quantity }] }, { fetchImpl: stripe });
  it("refuses more than there is, also when it is asked for in two lines", async () => {
    await set("var_b1", 2);
    await expect(buy(3)).rejects.toMatchObject({ code: "not_enough_stock", status: 409 });
    await expect(createCheckoutSession(env, { currency: "AUD", items: [{ variantId: "var_b1", quantity: 2 }, { variantId: "var_b1", quantity: 1 }] }, { fetchImpl: stripe })).rejects.toMatchObject({ code: "not_enough_stock" });
    await expect(buy(2)).resolves.toMatchObject({ sessionId: "cs_1" });
    expect(v().stock_count).toBe(2); // a checkout holds nothing
    await set("var_b1", 0);
    await expect(buy(1)).rejects.toMatchObject({ code: "unavailable_item" });
  });
  it("the cart says how many there are and leaves the line out of the sum", async () => {
    await set("var_b1", 2);
    const q = await quoteCart(env, { currency: "AUD", items: [{ variantId: "var_b1", quantity: 5 }, { variantId: "var_c1", quantity: 1 }] });
    expect(q.lines[0]).toMatchObject({ available: false, reason: "not_enough", left: 2 });
    expect(q).toMatchObject({ allAvailable: false, subtotalMinor: 3999 });
    await set("var_b1", 500);
    expect((await quoteCart(env, { currency: "AUD", items: [{ variantId: "var_b1", quantity: 5 }] })).lines[0]).not.toHaveProperty("left");
  });
  it("says 'only 3 left' only when it is true and the owner switched it on", async () => {
    await set("var_b1", 3);
    const page = async () => { await h.site("/products/bravo?currency=AUD", { useCache: false }); return h.theme.last().data.variants[0]; };
    expect(await page()).toMatchObject({ inStock: true, maxQuantity: 3 });
    expect(await page()).not.toHaveProperty("onlyLeft");
    expect((await admin("PUT", "/settings/stock", { lowAt: 3, showLeft: true, showLeftAt: 3 }, "staff@example.com")).status).toBe(403);
    await admin("PUT", "/settings/stock", { lowAt: 3, showLeft: true, showLeftAt: 3 });
    h = Object.assign(h, {}); // same store, fresh read below
    const { resetStoreBaseMemo } = await import("../src/services/storefront-context.ts");
    resetStoreBaseMemo(env);
    expect(await page()).toMatchObject({ onlyLeft: 3 });
    await set("var_b1", 4);
    expect(await page()).not.toHaveProperty("onlyLeft");
  });
  it("a page made before the last sale is not served after it", async () => {
    await set("var_b1", 1);
    resetContentVersionCache();
    await h.site("/products/bravo?currency=AUD");
    const before = await getContentVersion(env);
    await pay("1");
    resetContentVersionCache(); // what 30 seconds do
    expect(await getContentVersion(env)).toBe(before + 1);
    await h.site("/products/bravo?currency=AUD");
    expect(h.theme.last().data.variants[0].inStock).toBe(false);
  });
});

describe("a person sets the count", () => {
  it("does not undo a sale that happened meanwhile", async () => {
    await set("var_b1", 10);
    const seq = await seqOf("var_b1");
    await pay("1");
    const r = await set("var_b1", 12, { stockSeq: seq });
    expect(r.body.items[0]).toMatchObject({ status: "saved", stockCount: 11 });
    expect(ledger().map((l) => [l.reason, l.delta, l.count_after])).toEqual([["correction", 10, 10], ["sale", -1, 9], ["correction", 2, 11]]);
  });
  it("a sale at the very same moment is safe whichever goes first", async () => {
    await set("var_b1", 10);
    const seq = await seqOf("var_b1");
    const sale = await handleCheckoutPaid(session("1", [["var_b1", 1, 22599]]) as never, env);
    await Promise.all([set("var_b1", 12, { stockSeq: seq }), db.batch(sale as never)]);
    expect(v().stock_count).toBe(11);
  });
  it("does not overwrite another person: the second is told", async () => {
    await set("var_b1", 10);
    const seq = await seqOf("var_b1");
    await set("var_b1", 20, { stockSeq: seq });
    const second = await admin("POST", "/inventory", { items: [{ variantId: "var_b1", stockCount: 15, stockSeq: seq }, { variantId: "var_c1", stockCount: 4, stockSeq: 0 }] }, "staff@example.com");
    expect(second.body.items.map((i: any) => [i.status, i.stockCount])).toEqual([["conflict", 20], ["saved", 4]]);
    const patch = await admin("PATCH", "/variants/var_b1", { title: "New name", stockCount: 15, stockSeq: seq });
    expect(patch).toMatchObject({ status: 409, body: { error: "stock_changed", stockCount: 20 } });
    expect(one("SELECT title FROM product_variants WHERE id = 'var_b1'").title).toBe("Default");
    // Without having seen the count (an import), it becomes what is given.
    expect((await admin("PATCH", "/variants/var_b1", { stockCount: 15 })).body.variant).toMatchObject({ stockCount: 15, inStock: true });
  });
  it("adds and takes off, and starts and stops counting", async () => {
    expect((await admin("POST", "/inventory", { items: [{ variantId: "var_b1", add: 5 }] })).body.error).toBe("not_counted");
    await set("var_b1", 0);
    expect(v()).toMatchObject({ in_stock: 0, stock_count: 0 });
    await admin("POST", "/inventory", { items: [{ variantId: "var_b1", add: 5 }] });
    expect(v()).toMatchObject({ in_stock: 1, stock_count: 5 });
    await set("var_b1", null);
    expect(v()).toMatchObject({ in_stock: 1, stock_count: null });
    expect(ledger().at(-1)).toMatchObject({ delta: -5, count_after: null });
    await admin("POST", "/inventory", { items: [{ variantId: "var_b1", inStock: false }] });
    expect(v().in_stock).toBe(0);
  });
  it("keeps the switch honest while counted, and a rename does not touch the stock", async () => {
    await set("var_b1", 2);
    expect(await admin("PATCH", "/variants/var_b1", { inStock: false })).toMatchObject({ status: 409, body: { error: "stock_is_counted" } });
    expect((await admin("PATCH", "/variants/var_b1", { inStock: true, title: "Renamed" })).status).toBe(200);
    expect(v()).toMatchObject({ in_stock: 1, stock_count: 2 });
  });
  it("goes from 0 to more by setting in_stock and dropping the cached pages, which is what add-ons and Google look at", async () => {
    await set("var_b1", 0);
    const n = version();
    await set("var_b1", 7, { stockSeq: await seqOf("var_b1") });
    expect(v().in_stock).toBe(1);
    expect(version()).toBe(n + 1);
  });
  it("checks what it is given and writes the audit log", async () => {
    for (const bad of [{ stockCount: -1 }, { stockCount: 1.5 }, { stockCount: "3" }, { stockCount: 2_000_000 }, { stockLowAt: -1 }, { stockCount: 1, add: 1 }]) {
      expect((await admin("POST", "/inventory", { items: [{ variantId: "var_b1", ...bad }] })).status).toBe(400);
    }
    expect((await set("var_nope", 1)).status).toBe(404);
    expect((await admin("POST", "/inventory", { items: [{ variantId: "var_b1", stockCount: 1 }, { variantId: "var_b1", stockCount: 2 }] })).status).toBe(400);
    await set("var_b1", 1);
    expect(all("SELECT actor FROM audit_log WHERE action = 'stock.save'")).toHaveLength(1);
  });
  it("a new variant can start with a count; a copy and a digital product are not counted", async () => {
    const made = await admin("POST", "/products/prd_c/variants", { sku: "NEW-1", title: "New", baseUsdMinor: 1000, stockCount: 4, stockLowAt: 1 });
    expect(made.body.variant).toMatchObject({ stockCount: 4, inStock: true, stockLowAt: 1 });
    expect(ledger(made.body.variant.id)).toHaveLength(1);
    const copy = await admin("POST", "/products/prd_c/duplicate", {});
    expect(copy.body.variants.map((x: any) => x.stockCount)).toEqual([null, null, null]);
    await admin("PATCH", "/products/prd_c", { requiresShipping: false });
    expect(v(made.body.variant.id).stock_count).toBeNull();
    expect((await set("var_c1", 3)).body.error).toBe("digital_not_counted");
    expect((await admin("PATCH", "/variants/var_c1", { stockCount: 3 })).body.error).toBe("digital_not_counted");
  });
});

describe("items that come back", () => {
  it("a cancelled order gives them back when asked, once", async () => {
    await set("var_b1", 5);
    const id = await pay("1", [["var_b1", 2, 22599]]);
    expect((await admin("POST", `/orders/${id}/transition`, { to: "cancelled", restock: true })).status).toBe(200);
    expect(v().stock_count).toBe(5);
    expect(ledger().at(-1)).toMatchObject({ delta: 2, reason: "returned", actor: "owner@example.com" });
    expect((await admin("POST", `/orders/${id}/restock`, {})).body.error).toBe("nothing_to_return");
    expect(v().stock_count).toBe(5);
    expect(all("SELECT message FROM order_events WHERE type = 'restocked'")).toEqual([{ message: "Back in stock: 2 x Bravo Two" }]);
    // Opened again: they are sold again.
    await admin("POST", `/orders/${id}/transition`, { to: "unfulfilled", allowBackward: true });
    expect(v().stock_count).toBe(3);
    await admin("POST", `/orders/${id}/transition`, { to: "cancelled", restock: true });
    expect(v().stock_count).toBe(5);
  });
  it("a cancelled order keeps them off when not asked", async () => {
    await set("var_b1", 5);
    const id = await pay("1");
    await admin("POST", `/orders/${id}/transition`, { to: "cancelled" });
    expect(v().stock_count).toBe(4);
    expect((await admin("POST", `/orders/${id}/restock`, {})).status).toBe(200);
    expect(v().stock_count).toBe(5);
  });
  it("some of them, never more than were taken, and two people at once count once", async () => {
    await set("var_b1", 5);
    const id = await pay("1", [["var_b1", 3, 22599]]);
    const itemId = one("SELECT id FROM order_items").id;
    expect((await admin("POST", `/orders/${id}/restock`, { items: [{ itemId, quantity: 4 }] })).body.error).toBe("too_many");
    await admin("POST", `/orders/${id}/restock`, { items: [{ itemId, quantity: 1 }] });
    expect(v().stock_count).toBe(3);
    const both = await Promise.all([admin("POST", `/orders/${id}/restock`, {}), admin("POST", `/orders/${id}/restock`, {})]);
    expect(both.map((b) => b.status).sort()).toEqual([200, 409]);
    expect(v().stock_count).toBe(5);
    expect(one("SELECT stock_taken, stock_returned FROM order_items")).toEqual({ stock_taken: 3, stock_returned: 3 });
  });
  it("an oversold order that is cancelled settles the count", async () => {
    await set("var_b1", 1);
    await pay("1");
    const second = await pay("2");
    expect(v().stock_count).toBe(-1);
    await admin("POST", `/orders/${second}/transition`, { to: "cancelled", restock: true });
    expect(v()).toMatchObject({ stock_count: 0, in_stock: 0 });
  });
  it("an order from before counting has nothing to give back", async () => {
    const id = await pay("1");
    await set("var_b1", 5);
    expect((await admin("POST", `/orders/${id}/restock`, {})).status).toBe(409);
    await admin("POST", `/orders/${id}/transition`, { to: "cancelled", restock: true });
    expect(v().stock_count).toBe(5);
    expect(one("SELECT fulfillment_status AS s FROM orders").s).toBe("cancelled");
  });
});

describe("the Inventory page", () => {
  it("lists, filters, searches and pages", async () => {
    await admin("POST", "/inventory", { items: [{ variantId: "var_b1", stockCount: 2 }, { variantId: "var_a1", stockCount: 50 }, { variantId: "var_a2", stockCount: 8, stockLowAt: 10 }, { variantId: "var_c1", stockCount: 0 }] });
    const list = async (q = "") => (await admin("GET", `/inventory${q}`)).body;
    const first = await list();
    expect(first.counts).toMatchObject({ counted: 4, low: 3 });
    expect((await list("?show=low")).items.map((i: any) => i.variantId)).toEqual(["var_a2", "var_b1", "var_c1"]);
    expect((await list("?show=out")).items.map((i: any) => i.variantId)).toEqual(["var_a3", "var_c1", "var_c2"]);
    expect((await list("?show=counted")).items).toHaveLength(4);
    expect((await list("?q=t-a")).items).toHaveLength(3);
    const seen: string[] = [];
    let cursor = "";
    do { const p = await list(`?limit=2${cursor ? `&cursor=${cursor}` : ""}`); seen.push(...p.items.map((i: any) => i.variantId)); cursor = p.nextCursor; } while (cursor);
    expect(seen).toHaveLength(first.counts.all);
    expect(new Set(seen).size).toBe(seen.length);
    expect((await admin("GET", "/dashboard")).body.attention).toContainEqual({ key: "stock_low", label: "Low or sold out", count: 3, area: "products" });
    expect((await admin("GET", "/products?q=bravo")).body.items[0].stockLeft).toBe(2);
  });
  it("shows the history with the order, newest first, and old rows go", async () => {
    await set("var_b1", 5);
    const id = await pay("1");
    const r = await admin("GET", "/variants/var_b1/stock-history?limit=1");
    expect(r.body.items[0]).toMatchObject({ change: -1, countAfter: 4, reason: "sale", order: { id, number: 1001 } });
    expect((await admin("GET", `/variants/var_b1/stock-history?cursor=${r.body.nextCursor}`)).body.items).toHaveLength(1);
    db.raw.exec("UPDATE stock_changes SET created_at = datetime('now', '-500 days') WHERE reason = 'correction'");
    await pruneStockHistory(env);
    expect(ledger()).toHaveLength(1);
    // What was seen is no longer on record, so nobody can tell what happened since: refused, not guessed.
    expect((await set("var_b1", 9, { stockSeq: 1 })).body.items[0].status).toBe("conflict");
  });
  it("staff may count; nothing of it is public", async () => {
    expect((await admin("POST", "/inventory", { items: [{ variantId: "var_b1", stockCount: 5 }] }, "staff@example.com")).status).toBe(200);
    const res = await h.api("/api/admin/inventory");
    expect(res === null || res.status >= 400).toBe(true);
  });
  it("is in the backup, and goes with a deleted variant", async () => {
    await set("var_d1", 5);
    expect((await admin("GET", "/backup")).body.tables).toContainEqual({ name: "stock_changes", rows: 1 });
    await admin("DELETE", "/variants/var_d1");
    expect(all("SELECT * FROM stock_changes")).toEqual([]);
  });
});

describe("an older engine version on the same database", () => {
  it("still sells by in_stock, and the next count puts things right", async () => {
    await set("var_b1", 5);
    db.raw.exec("UPDATE product_variants SET in_stock = 0 WHERE id = 'var_b1'"); // the old switch
    expect((await quoteCart(env, { currency: "AUD", items: [{ variantId: "var_b1", quantity: 1 }] })).lines[0]).toMatchObject({ available: false, reason: "sold_out" });
    await set("var_b1", 6);
    expect(v()).toMatchObject({ in_stock: 1, stock_count: 6 });
  });
});
