import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, addOrder, bootAdmin } from "./dom-harness.ts";
// @ts-expect-error plain JS module
import { countText, historyText, owedText, parseCount, restockByDefault, returnable, stockPatch, stockState } from "../public/js/screens/stock-logic.js";

describe("typing a count", () => {
  it("sets, adds, takes off, and empty stops counting", () => {
    expect(["12", "+5", "-2", "\u22122", "", " 7 "].map((t) => parseCount(t, 10).value)).toEqual([12, 15, 8, 8, null, 7]);
    expect(parseCount("+4", null)).toEqual({ value: 4 });
    for (const bad of ["1.5", "abc", "1e3", "--1"]) expect(parseCount(bad, 1).error).toBeTruthy();
    expect(parseCount("-3", 2).error).toMatch(/not that many/);
  });
  it("shows nothing below zero, and says what is owed", () => {
    const v = (stockCount: number | null, more = {}) => ({ inStock: true, stockCount, stockBackorder: false, stockLowAt: null, ...more });
    expect(countText(-2)).toBe("0");
    expect(stockState(v(null), 3)[0]).toBe("In stock");
    expect(stockState(v(-1), 3)[0]).toBe("Sold out");
    expect(stockState(v(3), 3)[0]).toBe("Low");
    expect(stockState(v(3, { stockLowAt: 2 }), 3)[0]).toBe("In stock");
    expect(stockState(v(0, { stockBackorder: true }), 3)[0]).toBe("On back order");
    expect(owedText(v(-1))).toBe("1 sold too many");
  });
  it("sends only what changed, a count always with what was seen", () => {
    const base = { stockCount: 5, stockBackorder: false, stockLowAt: null, inStock: true, stockSeq: 9 };
    expect(stockPatch(base, base)).toBeNull();
    expect(stockPatch({ ...base, stockCount: 7 }, base)).toEqual({ stockCount: 7, stockSeq: 9 });
    expect(stockPatch({ ...base, stockBackorder: true }, base)).toEqual({ stockBackorder: true });
    expect(stockPatch({ ...base, stockCount: 1, inStock: true }, { ...base, stockCount: null, inStock: false })).toEqual({ stockCount: 1, stockSeq: 9 });
  });
  it("orders: what can go back, and what is suggested", () => {
    expect(returnable([{ id: "a", productTitle: "Mat", variantTitle: "Default", stockTaken: 3, stockReturned: 1 }, { id: "b", productTitle: "X", stockTaken: 0 }])).toEqual([{ id: "a", title: "Mat", open: 2 }]);
    expect(restockByDefault({ fulfillmentStatus: "unfulfilled" })).toBe(true);
    expect(restockByDefault({ fulfillmentStatus: "shipped" })).toBe(false);
    expect(restockByDefault({ fulfillmentStatus: "unfulfilled" }, false)).toBe(false);
    expect(historyText({ reason: "sale", actor: "stripe", countAfter: 1 })).toBe("Sold");
  });
});

describe("in the admin", () => {
  let a: Admin;
  const row = (sql: string) => a.db.raw.prepare(sql).get() as any;
  const mat = () => row("SELECT stock_count AS n, in_stock AS s FROM product_variants WHERE id = 'var_mat'");
  const type = (el: any, value: string) => { el.value = value; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
  const press = async (text: string, root = "body") => { const b = a.$$(`${root} button`).find((x) => x.textContent.trim() === text && !x.disabled); if (!b) throw new Error(`no button ${text}`); b.click(); await a.settle(); };
  const input = (name: string) => a.$(`input[aria-label^="${name}: how many"]`);

  beforeAll(async () => {
    a = await bootAdmin({ setup: (db) => {
      addOrder(db);
      db.raw.exec("INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor, stock_taken) VALUES ('oit_1', 'ord_1', 1, 'prd_mat', 'var_mat', 'DM-MAT', 'Sample desk mat', 'Default', 2, 1200, 2)");
    } });
  }, 30_000);
  afterAll(() => a.dom.window.close());

  it("Home says what is low and leads to it", async () => {
    const link = a.$$("a.att").find((x) => x.textContent.includes("Low or sold out"));
    expect(link.getAttribute("href")).toBe("#/products/inventory?show=low");
    await a.go(link.getAttribute("href"));
    expect(a.$$(".inv-t tbody tr")).toHaveLength(2);
  });
  it("saves several counts at once and takes a sale made meanwhile into account", async () => {
    await a.go("#/products/inventory");
    const title = row("SELECT title FROM products WHERE id = 'prd_mat'").title;
    type(input(title), "10");
    type(input("Sample bottle"), "4");
    expect(a.$("[data-save]").textContent).toBe("Save 2 changes");
    // Somebody buys one while the page is open.
    a.db.raw.exec("INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, actor) VALUES (1, 'var_mat', 'sale:x', -1, 1, 'sale', 'stripe'); UPDATE product_variants SET stock_count = 1 WHERE id = 'var_mat'");
    a.$("[data-save]").click();
    await a.settle();
    expect(mat().n).toBe(9);
    expect(input(title).value).toBe("9");
    expect(a.$(".inv-t").textContent).toContain("Sold meanwhile: 1");
    expect(row("SELECT stock_count AS n FROM product_variants WHERE id = 'var_bottle'").n).toBe(4);
    expect(a.$("[data-save]").disabled).toBe(true);
  });
  it("a count that somebody else set is not overwritten without asking", async () => {
    const title = row("SELECT title FROM products WHERE id = 'prd_mat'").title;
    a.db.raw.exec("INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, actor) VALUES (1, 'var_mat', 'set:y', 11, 20, 'correction', 'b@x.test'); UPDATE product_variants SET stock_count = 20 WHERE id = 'var_mat'");
    type(input(title), "15");
    a.$("[data-save]").click();
    await a.settle();
    expect(mat().n).toBe(20);
    expect(a.$(".inv-t").textContent).toContain("Somebody else set this to 20");
    a.$("[data-save]").click();
    await a.settle();
    expect(mat().n).toBe(15);
  });
  it("shows the history", async () => {
    a.$$("button").find((b) => /^Stock history of Sample desk mat/i.test(b.getAttribute("aria-label") ?? "") || b.getAttribute("aria-label") === `Stock history of ${row("SELECT title FROM products WHERE id = 'prd_mat'").title}`).click();
    await a.settle();
    expect(a.$(".modal").textContent).toMatch(/Changed by hand.*Sold.*Imported/s);
    await press("Close", ".modal");
  });
  it("cancelling an order asks about the items, ticked while they are not sent", async () => {
    await a.go("#/orders/ord_1");
    expect(a.$("#it-h").parentElement.textContent).toContain("Put back in stock");
    a.$$("button").find((b) => b.textContent.trim() === "Cancel order").click();
    await a.settle();
    expect(a.$(".modal input[type=checkbox]").checked).toBe(true);
    expect(a.$(".modal").textContent).toContain("Put the items back in stock");
    a.$(".modal button[type=submit]").click();
    await a.settle();
    expect(mat().n).toBe(17);
    expect(row("SELECT fulfillment_status AS s FROM orders WHERE id = 'ord_1'").s).toBe("cancelled");
    expect(a.$$("button").some((b) => b.textContent.includes("Put back in stock"))).toBe(false);
  });
  it("the product editor counts in the variants table", async () => {
    await a.go("#/products/prd_mat");
    const n = a.$('input[aria-label^="Variant 1: how many"]');
    expect(n.value).toBe("17");
    type(n, "0");
    await press("Save changes");
    expect(mat()).toEqual({ n: 0, s: 0 });
    type(a.$('input[aria-label^="Variant 1: how many"]'), "");
    await press("Save changes");
    expect(mat()).toEqual({ n: null, s: 0 });
    expect(a.errors).toEqual([]);
  });
  it("the owner sets when to say 'only 3 left'", async () => {
    await a.go("#/products/inventory");
    await press("Stock settings");
    a.$(".modal [role=switch]").click();
    a.$(".modal button[type=submit]").click();
    await a.settle();
    expect(JSON.parse(row("SELECT value_json FROM content_blocks WHERE key = 'settings.stock'").value_json)).toEqual({ lowAt: 3, showLeft: true, showLeftAt: 3 });
  });
});
