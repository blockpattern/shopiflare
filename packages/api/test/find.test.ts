import { describe, expect, it } from "vitest";
import { FIND_LIMIT } from "../src/services/find.ts";
import { harness } from "./ops-harness.ts";

const find = async (h: ReturnType<typeof harness>, q: string, as?: string) => (await h.json("GET", `/api/admin/find?q=${encodeURIComponent(q)}`, as ? { as } : {})) as { status: number; body: any };

describe("GET /api/admin/find", () => {
  it("finds an order by number, with or without the prefix or a #", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "kari@example.com", name: "Kari Berg" });
    const prefix = h.rows("SELECT order_prefix AS p FROM brands")[0].p as string;
    for (const q of ["1001", "#1001", `${prefix}1001`, `${prefix.toLowerCase()}1001`, `#${prefix}1001`, "order 1001"]) expect((await find(h, q)).body.orders, q).toMatchObject([{ reference: `${prefix}1001`, customerName: "Kari Berg" }]);
    expect((await find(h, "100")).body.orders).toEqual([]);
  });
  it("finds customers by the start of the email, one row each, with the newest name", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "Kari@example.com", name: "Old Name" });
    await h.makeOrder("cs_2", { email: "kari@example.com", name: "Kari Berg" });
    await h.makeOrder("cs_3", { email: "karl@example.com", name: "Karl" });
    expect((await find(h, "kari@")).body.customers).toEqual([{ email: "kari@example.com", name: "Kari Berg" }]);
  });
  it("does not search customer names: the box links to Customers instead", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "kari@example.com", name: "Kari Berg" });
    expect((await find(h, "Kari Berg")).body).toEqual({ orders: [], customers: [], products: [], truncated: false });
  });
  it("finds products by title, address or SKU, drafts included, and never repeats one", async () => {
    const h = harness();
    const p = h.rows("SELECT p.id, p.title, p.slug, v.sku FROM products p JOIN product_variants v ON v.product_id = p.id LIMIT 1")[0];
    for (const q of [p.title.slice(1, 6), p.slug.slice(0, 5), p.sku, p.sku.toLowerCase()]) {
      const ids = (await find(h, q)).body.products.map((x: any) => x.id);
      expect(ids, q).toContain(p.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeLessThanOrEqual(FIND_LIMIT);
    }
  });
  it("counts products, not variants, and ignores the case of a SKU", async () => {
    const h = harness();
    h.db.raw.exec("PRAGMA foreign_keys = OFF");
    const cols = h.rows("SELECT * FROM products LIMIT 1")[0], v = h.rows("SELECT * FROM product_variants LIMIT 1")[0];
    const put = (t: string, o: any) => h.db.raw.prepare(`INSERT INTO ${t} (${Object.keys(o).join(",")}) VALUES (${Object.keys(o).map(() => "?").join(",")})`).run(...(Object.values(o) as any[]));
    for (const p of ["a", "b", "c"]) { put("products", { ...cols, id: `q${p}`, slug: `q${p}`, title: `T${p}` }); for (let i = 0; i < 6; i++) put("product_variants", { ...v, id: `q${p}${i}`, product_id: `q${p}`, sku: `Qx-${p}${i}` }); }
    expect((await find(h, "qX-")).body.products.map((p: any) => p.id)).toEqual(["qa", "qb", "qc"]);
  });
  it("tries both readings of a number when the order prefix is digits", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "kari@example.com", name: "Kari Berg" });
    h.db.raw.exec("UPDATE brands SET order_prefix = '10'");
    for (const q of ["1001", "101001"]) expect((await find(h, q)).body.orders.length, q).toBe(1);
  });
  it("treats typed wildcards as text and refuses one character", async () => {
    const h = harness();
    expect((await find(h, "%%%")).body.products).toEqual([]);
    expect((await find(h, "k")).status).toBe(400);
  });
  it("only sees this brand, only answers staff, and never returns more than names, emails and titles", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "kari@example.com", name: "Kari Berg" });
    expect((await find(h, "1001", "staff@example.com")).status).toBe(200);
    expect((await find(h, "1001", "stranger@example.com")).status).toBe(403);
    expect(Object.keys((await find(h, "1001")).body.orders[0]).sort()).toEqual(["customerName", "id", "reference", "status"]);
    h.env.BRAND_ID = "2";
    h.db.raw.exec("PRAGMA foreign_keys = OFF; INSERT INTO staff (brand_id, email, role) VALUES (2, 'owner@example.com', 'owner')");
    expect((await find(h, "1001")).body.orders).toEqual([]);
  });
  it("stays inside its budget: at most 5 queries, each on an index", async () => {
    const h = harness();
    const sql: string[] = [];
    const prepare = h.db.prepare.bind(h.db);
    h.db.prepare = (s: string) => { sql.push(s); return prepare(s); };
    for (const q of ["1001", "kari@example", "128"]) {
      sql.length = 0;
      await find(h, q);
      expect(sql.length, q).toBeLessThanOrEqual(5);
      for (const s of sql) {
        const n = (s.match(/\?/g) ?? []).length;
        const plan = (h.db.raw.prepare(`EXPLAIN QUERY PLAN ${s}`).all(...Array(n).fill(1)) as { detail: string }[]).map((r) => r.detail);
        expect(plan.filter((d) => /^SCAN (orders|products|p|v|product_variants)\b/.test(d)), s).toEqual([]);
      }
    }
  });
});
