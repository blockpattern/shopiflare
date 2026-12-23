import { describe, expect, it } from "vitest";
import { type Harness, counted, harness, mk, sent } from "./dsers-orders-helpers.ts";

// docs/notes/dsers-surfacing-plan.md, "Data contract" 1 to 5: DSers counts on the products list and editor, supplier + batch on the order detail,
// the dashboard dsers block, supplier counts. Field names are binding (three UI screens read them).

const API = "/api/admin";
const DSERS = "/api/admin/dsers";
const BUDGET = 50;

let seq = 0;
interface V { sku: string; src?: "dsers" | "pod" | null; url?: string | null; sup?: string | null; priority?: number }
/** A product with variants and optional sources. Straight SQL: test setup. A "pod" source belongs to a supplier whose kind is not 'dsers'. */
function addProduct(h: Harness, slug: string, title: string, variants: V[], brand = 1): string[] {
  const pid = `prd_${slug}`;
  h.db.raw.prepare("INSERT INTO products (id, brand_id, slug, title, description_html, status) VALUES (?, ?, ?, ?, '<p>x</p>', 'draft')").run(pid, brand, slug, title);
  return variants.map((v, i) => {
    const id = `var_${slug}_${i}`;
    h.db.raw.prepare("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, sort_order) VALUES (?, ?, ?, ?, ?, 1000, ?)").run(id, brand, pid, v.sku, `Option ${i}`, i);
    if (v.src !== null) {
      const supplier = brand !== 1 ? "sup_other" : v.src === "pod" ? "sup_pod" : "sup_dsers";
      h.db.raw
        .prepare("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, priority) VALUES (?, ?, ?, ?, ?, ?, 500, ?)")
        .run(`src_${slug}_${i}_${++seq}`, brand, id, supplier, v.url === undefined ? `https://a.example/${slug}/${i}` : v.url, v.sup === undefined ? `S-${slug}-${i}` : v.sup, v.priority ?? 1);
    }
    return id;
  });
}

function setup(): Harness {
  const h = harness();
  h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_pod', 1, 'Print shop', 'pod')");
  return h;
}

/** Product "mix": every state. Returns the variant ids by role. */
async function mix(h: Harness): Promise<Record<string, string>> {
  const ids = addProduct(h, "mix", "Mix", [
    { sku: "MIX-NONE", src: null }, // no source at all
    { sku: "MIX-POD", src: "pod" }, // only a non-DSers supplier: not linked
    { sku: "MIX-UNSENT" }, // DSers, never sent
    { sku: "MIX-SENT" }, // sent, not mapped
    { sku: "MIX-MAPPED" }, // sent and mapped
    { sku: "MIX-CHANGED" }, // sent, then edited
    { sku: "MIX-BLANK", sup: null }, // DSers, never sent, supplier SKU blank: incomplete
  ]);
  const [, , , sentV, mappedV, changedV] = ids;
  const exp = await h.json("POST", `${DSERS}/products/export`, { body: { variantIds: [sentV, mappedV, changedV] } });
  expect(exp.status).toBe(200);
  expect((await h.json("PATCH", `${DSERS}/variants/${mappedV}`, { body: { mapped: true } })).status).toBe(200);
  h.db.raw.prepare("UPDATE variant_sources SET supplier_url = 'https://changed.example/' WHERE variant_id = ?").run(changedV);
  return { none: ids[0]!, pod: ids[1]!, unsent: ids[2]!, sent: sentV!, mapped: mappedV!, changed: changedV!, blank: ids[6]! };
}

const item = (body: any, id: string): any => body.items.find((p: any) => p.id === id);

describe("products list: dsers counts, dsers=attention, counts.dsersAttention", () => {
  it("counts every state per product, with unlinked and non-DSers variants only in total", async () => {
    const h = setup();
    await mix(h);
    const r = await h.json("GET", `${API}/products`);
    expect(r.status).toBe(200);
    expect(item(r.body, "prd_mix").dsers).toEqual({ total: 7, linked: 5, unsent: 2, changed: 1, sent: 1, mapped: 1, incomplete: 1 });
    // the seeded products each hold one unsent DSers variant
    expect(item(r.body, "prd_go_max").dsers).toEqual({ total: 1, linked: 1, unsent: 1, changed: 0, sent: 0, mapped: 0, incomplete: 1 });
  });

  it("a product with no variants has all-zero counts; a source-less variant is total 1, linked 0", async () => {
    const h = setup();
    h.db.raw.exec("INSERT INTO products (id, brand_id, slug, title, description_html, status) VALUES ('prd_empty', 1, 'empty', 'Empty', 'x', 'draft')");
    addProduct(h, "lone", "Lone", [{ sku: "LONE-1", src: null }]);
    const r = await h.json("GET", `${API}/products`);
    expect(item(r.body, "prd_empty").dsers).toEqual({ total: 0, linked: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 });
    expect(item(r.body, "prd_lone").dsers).toEqual({ total: 1, linked: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 });
  });

  it("dsers=attention keeps products with an unlinked, unsent, changed, sent-not-mapped or incomplete variant, and drops finished ones", async () => {
    const h = setup();
    await mix(h);
    // done: one variant, sent and mapped, complete
    const [done] = addProduct(h, "done", "Done", [{ sku: "DONE-1" }]);
    await h.json("POST", `${DSERS}/products/export`, { body: { variantIds: [done] } });
    await h.json("PATCH", `${DSERS}/variants/${done}`, { body: { mapped: true } });
    // each single-variant product isolates one reason
    addProduct(h, "unlinked", "Unlinked", [{ sku: "UNL-1", src: null }]);
    addProduct(h, "podonly", "Pod only", [{ sku: "POD-1", src: "pod" }]);
    const [sentOnly] = addProduct(h, "sentonly", "Sent only", [{ sku: "SNT-1" }]);
    await h.json("POST", `${DSERS}/products/export`, { body: { variantIds: [sentOnly] } });
    const [mappedBlank] = addProduct(h, "mappedblank", "Mapped but blank", [{ sku: "MB-1" }]);
    await h.json("POST", `${DSERS}/products/export`, { body: { variantIds: [mappedBlank] } });
    await h.json("PATCH", `${DSERS}/variants/${mappedBlank}`, { body: { mapped: true } });
    h.db.raw.prepare("UPDATE variant_sources SET supplier_sku = NULL, dsers_sent_sig = (SELECT dsers_sent_sig FROM variant_sources WHERE variant_id = ?) WHERE variant_id = ?").run(mappedBlank, mappedBlank);
    h.db.raw.exec("INSERT INTO products (id, brand_id, slug, title, description_html, status) VALUES ('prd_empty', 1, 'empty', 'Empty', 'x', 'draft')");

    const r = await h.json("GET", `${API}/products?dsers=attention&limit=50`);
    expect(r.status).toBe(200);
    const got = r.body.items.map((p: any) => p.id).sort();
    expect(got).toContain("prd_mix");
    expect(got).toContain("prd_unlinked");
    expect(got).toContain("prd_podonly");
    expect(got).toContain("prd_sentonly");
    expect(got).toContain("prd_mappedblank"); // mapped but a blank supplier SKU: incomplete
    expect(got).toContain("prd_go_max"); // seeded, unsent
    expect(got).not.toContain("prd_done");
    expect(got).not.toContain("prd_empty"); // no variants: nothing to send
    // counts: on the first page only, unaffected by the filter itself
    expect(r.body.counts.dsersAttention).toBe(got.length);
    expect(r.body.counts.all).toBe(r.body.counts.dsersAttention + 2); // all minus done and empty
    // combines with the other filters
    const both = await h.json("GET", `${API}/products?dsers=attention&q=mix`);
    expect(both.body.items.map((p: any) => p.id)).toEqual(["prd_mix"]);
  });

  it("archived products never need attention: not in the filter, not in counts.dsersAttention or the dashboard", async () => {
    const h = setup();
    addProduct(h, "arch", "Archived", [{ sku: "ARCH-1" }]);
    h.db.raw.exec("UPDATE products SET status = 'archived' WHERE id = 'prd_arch'");
    const r = await h.json("GET", `${API}/products?dsers=attention&limit=50`);
    expect(r.body.items.map((p: any) => p.id)).not.toContain("prd_arch");
    expect(r.body.counts.dsersAttention).toBe(3); // the seeded products only
    expect(r.body.counts.all).toBe(4);
    expect(item((await h.json("GET", `${API}/products?status=archived`)).body, "prd_arch").dsers).toMatchObject({ total: 1, unsent: 1 }); // counts still shown
    expect((await h.json("GET", `${API}/dashboard`)).body.dsers.productsNeedingAttention).toBe(3);
  });

  it("rejects an unknown dsers value", async () => {
    const h = setup();
    expect((await h.json("GET", `${API}/products?dsers=everything`)).status).toBe(400);
  });

  it("keyset paging works with the filter, and counts are only on the first page", async () => {
    const h = setup();
    for (let i = 0; i < 4; i++) addProduct(h, `pg-${i}`, `Pg ${i}`, [{ sku: `PG-${i}` }]);
    const p1 = await h.json("GET", `${API}/products?dsers=attention&limit=3`);
    expect(p1.body.items).toHaveLength(3);
    expect(p1.body.nextCursor).not.toBeNull();
    expect(p1.body.counts.dsersAttention).toBe(7);
    const p2 = await h.json("GET", `${API}/products?dsers=attention&limit=3&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.body.items).toHaveLength(3);
    expect(p2.body.counts).toBeUndefined();
    const p3 = await h.json("GET", `${API}/products?dsers=attention&limit=3&cursor=${encodeURIComponent(p2.body.nextCursor)}`);
    expect(p3.body.items).toHaveLength(1);
    expect(p3.body.nextCursor).toBeNull();
  });

  it("is brand scoped: another brand's variants never count, filter or show", async () => {
    const h = setup();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_other', 2, 'Other DSers', 'dsers')");
    addProduct(h, "mine", "Mine", [{ sku: "MINE-1", src: null }]);
    addProduct(h, "theirs", "Theirs", [{ sku: "T-1" }, { sku: "T-2" }], 2);
    // a brand-2 variant id used in a brand-1 id list must not leak either
    const r = await h.json("GET", `${API}/products?dsers=attention&limit=50`);
    expect(r.body.items.map((p: any) => p.id)).not.toContain("prd_theirs");
    expect(r.body.counts.all).toBe(4); // 3 seeded + mine
    expect(r.body.counts.dsersAttention).toBe(4);
    expect(item(r.body, "prd_mine").dsers).toMatchObject({ total: 1, linked: 0 });
  });

  it("stays inside the D1 query budget with a full page of 50 products and the filter on", async () => {
    const h = setup();
    for (let i = 0; i < 60; i++) addProduct(h, `bulk-${i}`, `Bulk ${i}`, [{ sku: `B-${i}-A` }, { sku: `B-${i}-B`, src: null }]);
    const { value: r, queries } = await counted(h, () => h.json("GET", `${API}/products?dsers=attention&limit=50`));
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(50);
    expect(queries).toBeLessThan(BUDGET);
    const plain = await counted(h, () => h.json("GET", `${API}/products?limit=50`));
    expect(plain.queries).toBeLessThan(BUDGET);
    console.info(`products list, 50 products, dsers=attention: ${queries} queries; without the filter: ${plain.queries}`);
  });
});

describe("product detail: dsers counts", () => {
  it("returns the same counts as the list, sources keep their DSers fields", async () => {
    const h = setup();
    const ids = await mix(h);
    const d = await h.json("GET", `${API}/products/prd_mix`);
    expect(d.status).toBe(200);
    expect(d.body.dsers).toEqual({ total: 7, linked: 5, unsent: 2, changed: 1, sent: 1, mapped: 1, incomplete: 1 });
    const byVariant = (id: string): any => d.body.variants.find((v: any) => v.id === id).sources[0];
    expect(byVariant(ids["mapped"]!)).toMatchObject({ supplierKind: "dsers", dsersState: "mapped", costSet: true });
    expect(byVariant(ids["mapped"]!).dsersMappedAt).not.toBeNull();
    expect(byVariant(ids["changed"]!).dsersState).toBe("changed");
    expect(byVariant(ids["pod"]!)).toMatchObject({ supplierKind: "pod", dsersState: null });
    expect(d.body.variants.find((v: any) => v.id === ids["none"]).sources).toEqual([]);
  });

  it("a product without variants has zero counts; the create/update responses carry dsers too; a missing product is 404", async () => {
    const h = setup();
    const c = await h.json("POST", `${API}/products`, { body: { title: "Fresh" } });
    expect(c.status).toBe(200);
    expect(c.body.dsers).toEqual({ total: 0, linked: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 });
    expect((await h.json("GET", `${API}/products/prd_nope`)).status).toBe(404);
  });

  it("updates when the owner saves the DSers fields (same data as the DSers screen)", async () => {
    const h = setup();
    const [v] = addProduct(h, "edit", "Edit", [{ sku: "ED-1" }]);
    expect((await h.json("GET", `${API}/products/prd_edit`)).body.dsers).toMatchObject({ unsent: 1, sent: 0 });
    await h.json("POST", `${DSERS}/products/export`, { body: { variantIds: [v] } });
    expect((await h.json("GET", `${API}/products/prd_edit`)).body.dsers).toMatchObject({ unsent: 0, sent: 1, mapped: 0 });
    const srcId = h.rows("SELECT id FROM variant_sources WHERE variant_id = ?", v!)[0].id;
    expect((await h.json("PATCH", `${API}/sources/${srcId}`, { body: { dsersMapped: true } })).status).toBe(200);
    expect((await h.json("GET", `${API}/products/prd_edit`)).body.dsers).toMatchObject({ sent: 0, mapped: 1 });
  });

  it("is brand scoped and cheap", async () => {
    const h = setup();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_other', 2, 'Other DSers', 'dsers')");
    addProduct(h, "theirs", "Theirs", [{ sku: "T-1" }], 2);
    expect((await h.json("GET", `${API}/products/prd_theirs`)).status).toBe(404);
    await mix(h);
    const { value, queries } = await counted(h, () => h.json("GET", `${API}/products/prd_mix`));
    expect(value.status).toBe(200);
    expect(queries).toBeLessThan(BUDGET);
    console.info(`product detail: ${queries} queries`);
  });
});

describe("order detail: item supplier, supplierSkuAtPurchase, order exportBatch", () => {
  it("gives each item the variant's CURRENT primary source and keeps the purchase snapshot", async () => {
    const h = setup();
    h.db.raw.exec("UPDATE variant_sources SET supplier_sku = 'SUP-NOW' WHERE variant_id = 'var_go_max'");
    await h.json("POST", `${DSERS}/products/export`, { body: { variantIds: ["var_go_max"] } }); // freezes product_id = slug and the signature
    await h.json("PATCH", `${DSERS}/variants/var_go_max`, { body: { mapped: true } });
    const orderId = await mk(h, "cs_sup1");
    h.db.raw.prepare("UPDATE order_items SET supplier_sku = 'SUP-THEN' WHERE order_id = ?").run(orderId);
    const r = await h.json("GET", `${API}/orders/${orderId}`);
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(1);
    const it = r.body.items[0];
    expect(it.supplierSkuAtPurchase).toBe("SUP-THEN");
    expect(it.supplier).toEqual({
      sourceId: "src_go_max_1", supplierName: "DSers (AliExpress)", supplierKind: "dsers", supplierUrl: "https://www.aliexpress.com/item/1005000000000001.html",
      supplierSku: "SUP-NOW", dsersProductId: "go-max", dsersState: "mapped",
    });
    expect(it.sku).toBe("RM-GO-MAX"); // the raw columns are still there
  });

  it("uses the lowest priority source, reports a non-DSers supplier with dsersState null, and null for a variant with no source", async () => {
    const h = setup();
    // var_go_max: add a higher-priority (1 beats 2) pod source by moving the DSers one to priority 2
    h.db.raw.exec("UPDATE variant_sources SET priority = 2 WHERE variant_id = 'var_go_max'");
    h.db.raw.exec("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, priority) VALUES ('src_pod', 1, 'var_go_max', 'sup_pod', 'https://pod.example/x', 'POD-9', 400, 1)");
    const orderId = await mk(h, "cs_sup2");
    // second item: a variant with no source at all
    h.db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES ('var_nosrc', 1, 'prd_go_max', 'NOSRC', 'Bare', 100)");
    h.db.raw.prepare("INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES ('oit_bare', ?, 1, 'prd_go_max', 'var_nosrc', 'NOSRC', 'P', 'Bare', 1, 100)").run(orderId);
    const r = await h.json("GET", `${API}/orders/${orderId}`);
    const bySku = (sku: string): any => r.body.items.find((i: any) => i.sku === sku);
    expect(bySku("RM-GO-MAX").supplier).toEqual({
      sourceId: "src_pod", supplierName: "Print shop", supplierKind: "pod", supplierUrl: "https://pod.example/x", supplierSku: "POD-9", dsersProductId: null, dsersState: null,
    });
    expect(bySku("NOSRC").supplier).toBeNull();
  });

  it("DSers states reach the item: never sent is unsent, changed after an edit, sent after export", async () => {
    const h = setup();
    const orderId = await mk(h, "cs_sup3");
    const state = async (): Promise<string> => (await h.json("GET", `${API}/orders/${orderId}`)).body.items[0].supplier.dsersState;
    expect(await state()).toBe("unsent");
    await h.json("POST", `${DSERS}/products/export`, { body: { variantIds: ["var_go_max"] } });
    expect(await state()).toBe("sent");
    h.db.raw.exec("UPDATE variant_sources SET supplier_url = 'https://edited.example/' WHERE variant_id = 'var_go_max'");
    expect(await state()).toBe("changed");
  });

  it("an item whose variant was deleted has supplier null (and keeps its snapshot)", async () => {
    const h = setup();
    const orderId = await mk(h, "cs_gone");
    h.db.raw.prepare("UPDATE order_items SET supplier_sku = 'OLD-SKU' WHERE order_id = ?").run(orderId);
    h.db.raw.exec("PRAGMA foreign_keys = OFF");
    h.db.raw.exec("DELETE FROM variant_sources WHERE variant_id = 'var_go_max'");
    h.db.raw.exec("DELETE FROM product_variants WHERE id = 'var_go_max'");
    const r = await h.json("GET", `${API}/orders/${orderId}`);
    expect(r.status).toBe(200);
    expect(r.body.items[0]).toMatchObject({ variant_id: "var_go_max", supplier: null, supplierSkuAtPurchase: "OLD-SKU" });
  });

  it("an item with no purchase snapshot has supplierSkuAtPurchase null", async () => {
    const h = setup();
    const orderId = await mk(h, "cs_nosnap");
    expect((await h.json("GET", `${API}/orders/${orderId}`)).body.items[0].supplierSkuAtPurchase).toBeNull();
  });

  it("exportBatch is null before a send and { id, kind, fileName, createdAt } after; a stale or foreign batch id gives null", async () => {
    const h = setup();
    sent(h, "var_go_max", { mapped: true });
    const orderId = await mk(h, "cs_bat", { ship_state: "NSW", ship_line2: "Unit 2" });
    expect((await h.json("GET", `${API}/orders/${orderId}`)).body.order.exportBatch).toBeNull();
    const exp = await h.json("POST", `${DSERS}/orders/export`, { body: { orderIds: [orderId] } });
    expect(exp.status).toBe(200);
    const o = (await h.json("GET", `${API}/orders/${orderId}`)).body.order;
    const row = h.rows("SELECT id, kind, file_name, created_at FROM export_batches WHERE kind = 'dsers_orders'")[0];
    expect(row).toBeDefined();
    expect(o.exportBatch).toEqual({ id: row.id, kind: "dsers_orders", fileName: row.file_name, createdAt: row.created_at });
    expect(o.export_batch_id).toBe(row.id); // raw column unchanged
    // a batch that belongs to another brand is not exposed
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by) VALUES ('exb_theirs', 2, 'dsers_orders', 1, 'x')");
    h.db.raw.prepare("UPDATE orders SET export_batch_id = 'exb_theirs' WHERE id = ?").run(orderId);
    expect((await h.json("GET", `${API}/orders/${orderId}`)).body.order.exportBatch).toBeNull();
  });

  it("is brand scoped (404 for an order of another brand), and a 3-item order stays at a handful of queries", async () => {
    const h = setup();
    const orderId = await mk(h, "cs_q");
    for (let i = 0; i < 2; i++) h.db.raw.prepare("INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES (?, ?, 1, 'prd_go_ultra', 'var_go_ultra', 'RM-GO-ULTRA', 'P', 'Default', 1, 100)").run(`oit_x${i}`, orderId);
    const { value, queries } = await counted(h, () => h.json("GET", `${API}/orders/${orderId}`));
    expect(value.status).toBe(200);
    expect(value.body.items).toHaveLength(3);
    expect(queries).toBeLessThanOrEqual(5); // order, items, events, sources (batch lookup is skipped when the order has no batch)
    console.info(`order detail, 3 items: ${queries} queries`);
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.prepare("UPDATE orders SET brand_id = 2 WHERE id = ?").run(orderId);
    expect((await h.json("GET", `${API}/orders/${orderId}`)).status).toBe(404);
  });
});

describe("dashboard: dsers block", () => {
  it("counts variants to send, orders to send, orders awaiting order and products needing attention", async () => {
    const h = setup();
    const before = (await h.json("GET", `${API}/dashboard`)).body.dsers;
    // seed: 3 unsent DSers variants on 3 products, no orders
    expect(before).toEqual({ supplierName: expect.any(String), variantsToSend: 3, ordersToSend: 0, ordersAwaitingOrder: 0, productsNeedingAttention: 3 });
    await mix(h); // + 2 unsent + 1 changed = 3 more to send; product mix needs attention
    const o1 = await mk(h, "cs_d1");
    const o2 = await mk(h, "cs_d2");
    const o3 = await mk(h, "cs_d3");
    h.db.raw.prepare("UPDATE orders SET needs_review = 1 WHERE id = ?").run(o2); // held back: not "to send"
    h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'exported' WHERE id = ?").run(o3);
    void o1;
    const d = (await h.json("GET", `${API}/dashboard`)).body;
    expect(d.dsers).toEqual({ supplierName: expect.any(String), variantsToSend: 6, ordersToSend: 1, ordersAwaitingOrder: 1, productsNeedingAttention: 4 });
    // the existing fields are untouched
    expect(d.unfulfilledCount).toBe(2);
    expect(d.needsReviewCount).toBe(1);
  });

  it("uses the same rule as the products list filter", async () => {
    const h = setup();
    await mix(h);
    const list = await h.json("GET", `${API}/products?dsers=attention&limit=50`);
    const d = await h.json("GET", `${API}/dashboard`);
    expect(d.body.dsers.productsNeedingAttention).toBe(list.body.counts.dsersAttention);
    expect(d.body.dsers.variantsToSend).toBe((await h.json("GET", `${DSERS}/summary`)).body.variants.unsent + (await h.json("GET", `${DSERS}/summary`)).body.variants.changed);
  });

  it("is brand scoped and inside the D1 budget", async () => {
    const h = setup();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_other', 2, 'Other DSers', 'dsers')");
    addProduct(h, "theirs", "Theirs", [{ sku: "T-1" }, { sku: "T-2" }], 2);
    const { value, queries } = await counted(h, () => h.json("GET", `${API}/dashboard`));
    expect(value.body.dsers).toEqual({ supplierName: expect.any(String), variantsToSend: 3, ordersToSend: 0, ordersAwaitingOrder: 0, productsNeedingAttention: 3 });
    expect(queries).toBeLessThan(BUDGET);
    console.info(`dashboard: ${queries} queries`);
  });
});

describe("suppliers list: variantCount, mappedCount, attentionCount", () => {
  it("counts DSers variants per DSers supplier; other kinds get zeros", async () => {
    const h = setup();
    await mix(h);
    const r = await h.json("GET", `${API}/suppliers`);
    expect(r.status).toBe(200);
    const dsers = r.body.items.find((s: any) => s.id === "sup_dsers");
    // seed: 3 unsent. mix: unsent, sent, mapped, changed, blank = 5 linked variants (the pod one and the source-less one are not DSers).
    expect(dsers).toMatchObject({ kind: "dsers", variantCount: 8, mappedCount: 1, attentionCount: 7 });
    expect(dsers.sourceCount).toBe(8); // existing fields untouched
    const pod = r.body.items.find((s: any) => s.id === "sup_pod");
    expect(pod).toMatchObject({ kind: "pod", variantCount: 0, mappedCount: 0, attentionCount: 0, sourceCount: 1 });
  });

  it("a DSers supplier with no variants has zeros; create and update responses carry the fields", async () => {
    const h = setup();
    const c = await h.json("POST", `${API}/suppliers`, { body: { name: "Second DSers", kind: "dsers" } });
    expect(c.status).toBe(200);
    expect(c.body).toMatchObject({ variantCount: 0, mappedCount: 0, attentionCount: 0 });
    const u = await h.json("PATCH", `${API}/suppliers/sup_dsers`, { body: { notes: "hello" } });
    expect(u.body).toMatchObject({ variantCount: 3, mappedCount: 0, attentionCount: 3 });
  });

  it("a variant counts toward the supplier of its PRIMARY DSers source only (a backup DSers source does not double count)", async () => {
    const h = setup();
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_d2', 1, 'DSers 2', 'dsers')");
    h.db.raw.exec("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, priority) VALUES ('src_bk', 1, 'var_go_max', 'sup_d2', 'https://b.example/', 'B', 1, 2)");
    const r = await h.json("GET", `${API}/suppliers`);
    expect(r.body.items.find((s: any) => s.id === "sup_dsers").variantCount).toBe(3);
    expect(r.body.items.find((s: any) => s.id === "sup_d2").variantCount).toBe(0);
  });

  it("is brand scoped and one grouped query for the page", async () => {
    const h = setup();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_other', 2, 'Other DSers', 'dsers')");
    addProduct(h, "theirs", "Theirs", [{ sku: "T-1" }], 2);
    const { value, queries } = await counted(h, () => h.json("GET", `${API}/suppliers`));
    expect(value.body.items.map((s: any) => s.id)).not.toContain("sup_other");
    expect(value.body.items.find((s: any) => s.id === "sup_dsers").variantCount).toBe(3);
    expect(queries).toBeLessThanOrEqual(4); // staff lookup + suppliers + counts
    console.info(`suppliers list: ${queries} queries`);
  });
});
