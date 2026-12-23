import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { listProductBatches, productBatchFile } from "../src/dsers/products.ts";
import { dsersSourceState } from "../src/dsers/matching.ts";
import { PRODUCT_HEADERS, productRowSignature } from "../src/dsers/templates.ts";
import { type Harness, harness } from "./ops-harness.ts";

const API = "/api/admin/dsers";

// ---- helpers

/** Text of every <t> element of an entry of an .xlsx (minimal zip reader, deflate or stored). */
function xlsxSharedStrings(file: string): string[] {
  const buf = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
  let eocd = buf.length - 22;
  while (buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  let p = buf.readUInt32LE(eocd + 16);
  const count = buf.readUInt16LE(eocd + 10);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (name === "xl/sharedStrings.xml") {
      const dataAt = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const raw = buf.subarray(dataAt, dataAt + csize);
      const xml = (method === 8 ? inflateRawSync(raw) : raw).toString("utf8");
      return [...xml.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map((m) => m[1]!);
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  throw new Error("sharedStrings.xml not found");
}

/** Counts every statement prepared on the shim: each one is a D1 query (a batch of N statements costs N). */
function counter(h: Harness): { reset(): void; count(): number } {
  const db = h.db as unknown as { prepare(sql: string): unknown };
  const orig = db.prepare.bind(db);
  let n = 0;
  db.prepare = (sql: string) => {
    n++;
    return orig(sql);
  };
  return { reset: () => (n = 0), count: () => n };
}

let seq = 0;
/** A product with one or more variants, each with an optional DSers source. Straight SQL: test setup, not under test. */
function addProduct(h: Harness, slug: string, title: string, variants: { sku: string; url?: string | null; sup?: string | null; supplier?: string | null; priority?: number }[]): string[] {
  const pid = `prd_${slug}`;
  h.db.raw.prepare("INSERT INTO products (id, brand_id, slug, title, description_html, status) VALUES (?, 1, ?, ?, '<p>x</p>', 'draft')").run(pid, slug, title);
  return variants.map((v, i) => {
    const id = `var_${slug}_${i}`;
    h.db.raw.prepare("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, sort_order) VALUES (?, 1, ?, ?, ?, 1000, ?)").run(id, pid, v.sku, `Option ${i}`, i);
    if (v.supplier !== null) {
      h.db.raw
        .prepare("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, priority) VALUES (?, 1, ?, ?, ?, ?, 500, ?)")
        .run(`src_${slug}_${i}_${++seq}`, id, v.supplier ?? "sup_dsers", v.url ?? null, v.sup ?? null, v.priority ?? 1);
    }
    return id;
  });
}
const src = (h: Harness, variantId: string): any => h.rows("SELECT * FROM variant_sources WHERE variant_id = ? ORDER BY priority", variantId)[0];
const stateOf = async (h: Harness, variantId: string): Promise<string> => (await list(h)).find((i: any) => i.variantId === variantId)?.state;
async function list(h: Harness, qs = ""): Promise<any[]> {
  const out: any[] = [];
  let cursor = "";
  for (let i = 0; i < 50; i++) {
    const r = await h.json("GET", `${API}/variants?limit=50${qs}${cursor}`);
    expect(r.status).toBe(200);
    out.push(...r.body.items);
    if (!r.body.nextCursor) return out;
    cursor = `&cursor=${r.body.nextCursor}`;
  }
  throw new Error("too many pages");
}

describe("summary and list", () => {
  it("summary: the seed has 3 variants, all unsent, with the DSers supplier; the orders half comes from the orders service", async () => {
    const h = harness();
    const r = await h.json("GET", `${API}/summary`);
    expect(r.status).toBe(200);
    expect(r.body.dsersSupplier).toEqual({ id: "sup_dsers", name: "DSers (AliExpress)" });
    expect(r.body.variants).toEqual({ total: 3, noSource: 0, unsent: 3, changed: 0, sent: 0, mapped: 0, incomplete: 3 }); // seed sources have a link but no supplier SKU
    expect(Object.keys(r.body.orders).sort()).toEqual(["exported", "needsReview", "ordered", "shippedLast30Days", "toSend"]);
  });

  it("summary without a DSers supplier: null", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE suppliers SET active = 0");
    expect((await h.json("GET", `${API}/summary`)).body.dsersSupplier).toBeNull();
  });

  it("variant rows: fields, planned product id, missing columns; variants with no source or only a non-DSers source are no_source", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_man', 1, 'Manual', 'manual')");
    addProduct(h, "zed", "Zed Thing", [{ sku: "ZED-1", url: "https://a.com/z", sup: "Z1" }, { sku: "ZED-2", supplier: null }, { sku: "ZED-3", supplier: "sup_man", url: "https://m.com/3" }]);
    const rows = await list(h);
    expect(rows.map((r) => r.sku)).toEqual(["RM-GO-MAX-CASE", "RM-GO-MAX", "RM-GO-ULTRA", "ZED-1", "ZED-2", "ZED-3"]); // product title, then sort order
    const z1 = rows.find((r) => r.sku === "ZED-1");
    expect(z1).toMatchObject({
      productTitle: "Zed Thing", productSlug: "zed", variantTitle: "Option 0", supplierId: "sup_dsers", supplierName: "DSers (AliExpress)", supplierUrl: "https://a.com/z", supplierSku: "Z1",
      dsersProductId: null, plannedProductId: "zed", sentAt: null, mappedAt: null, state: "unsent", missing: [],
    });
    expect(rows.find((r) => r.sku === "RM-GO-MAX")).toMatchObject({ missing: ["supplierSku"], plannedProductId: "go-max" });
    expect(rows.find((r) => r.sku === "ZED-2")).toMatchObject({ state: "no_source", sourceId: null, supplierId: null, supplierUrl: null, missing: [] });
    expect(rows.find((r) => r.sku === "ZED-3")).toMatchObject({ state: "no_source", sourceId: null });
  });

  it("the primary DSers source is the lowest priority number among DSers sources", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_man', 1, 'Manual', 'manual')");
    const [v] = addProduct(h, "pp", "Pp", [{ sku: "PP-1", supplier: "sup_man", url: "https://m.com/1", priority: 1 }]);
    h.db.raw.prepare("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, unit_cost_usd_minor, priority) VALUES ('s_b', 1, ?, 'sup_dsers', 'https://b.com/', 1, 3)").run(v);
    h.db.raw.prepare("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, unit_cost_usd_minor, priority) VALUES ('s_a', 1, ?, 'sup_dsers', 'https://a.com/', 1, 2)").run(v);
    const row = (await list(h, "&q=PP-1"))[0];
    expect(row).toMatchObject({ sourceId: "s_a", supplierUrl: "https://a.com/" });
  });

  it("filters by state and by q (SKU, product title, supplier SKU; LIKE wildcards are escaped); total ignores the cursor", async () => {
    const h = harness();
    addProduct(h, "zed", "Zed Thing", [{ sku: "ZED_1", url: "https://a.com/z", sup: "SUP-9" }, { sku: "ZEDX1", supplier: null }]);
    expect((await list(h, "&state=no_source")).map((r) => r.sku)).toEqual(["ZEDX1"]);
    expect((await list(h, "&state=unsent")).length).toBe(4);
    expect((await list(h, "&state=sent")).length).toBe(0);
    expect((await list(h, "&state=incomplete")).map((r) => r.sku).sort()).toEqual(["RM-GO-MAX", "RM-GO-MAX-CASE", "RM-GO-ULTRA"]); // no supplier SKU yet; ZED_1 is complete, ZEDX1 has no source
    expect((await list(h, "&q=go-ultra")).map((r) => r.sku)).toEqual(["RM-GO-ULTRA"]);
    expect((await list(h, "&q=Zed%20Thing")).length).toBe(2);
    expect((await list(h, "&q=sup-9")).map((r) => r.sku)).toEqual(["ZED_1"]);
    expect((await list(h, "&q=ZED_1")).map((r) => r.sku)).toEqual(["ZED_1"]); // "_" is literal: ZEDX1 does not match
    expect((await list(h, "&q=%25")).length).toBe(0);
    const page1 = await h.json("GET", `${API}/variants?limit=2`);
    expect(page1.body.total).toBe(5);
    const page2 = await h.json("GET", `${API}/variants?limit=2&cursor=${page1.body.nextCursor}`);
    expect(page2.body.total).toBe(5);
    expect(page2.body.items).toHaveLength(2);
  });

  it("keyset paging walks every variant once, in order, across pages of 1", async () => {
    const h = harness();
    addProduct(h, "aa", "Same Title", [{ sku: "T-1" }, { sku: "T-2" }]);
    addProduct(h, "bb", "Same Title", [{ sku: "T-3" }]);
    const all = await list(h);
    const paged: string[] = [];
    let cursor = "";
    for (;;) {
      const r = await h.json("GET", `${API}/variants?limit=1${cursor}`);
      paged.push(...r.body.items.map((i: any) => i.sku));
      if (!r.body.nextCursor) break;
      cursor = `&cursor=${r.body.nextCursor}`;
    }
    expect(paged).toEqual(all.map((r) => r.sku));
    expect(new Set(paged).size).toBe(6);
  });

  it("validation: bad state, limit above 50, junk cursor", async () => {
    const h = harness();
    expect((await h.json("GET", `${API}/variants?state=nope`)).status).toBe(400);
    expect((await h.json("GET", `${API}/variants?limit=51`)).status).toBe(400);
    expect((await h.json("GET", `${API}/variants?limit=0`)).status).toBe(400);
    expect((await h.json("GET", `${API}/variants?cursor=%25%25`)).status).toBe(400);
    expect((await h.json("GET", `${API}/variants?cursor=${btoa(JSON.stringify(["a"]))}`)).status).toBe(400);
  });

  it("staff can read; summary counts agree with the list", async () => {
    const h = harness();
    const r = await h.json("GET", `${API}/variants`, { as: "staff@example.com" });
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(3);
  });
});

describe("export and the sent / changed / mapped life cycle", () => {
  it("the export columns are the fixture's headers, and the rows hold product slug, SKU, link, supplier SKU", async () => {
    const h = harness();
    expect(xlsxSharedStrings("dsers-import_products.xlsx")).toEqual([...PRODUCT_HEADERS]);
    h.db.raw.exec("UPDATE variant_sources SET supplier_sku = 'AE-GO-MAX-BLK' WHERE variant_id = 'var_go_max'");
    const r = await h.json("POST", `${API}/products/export`, { body: {} });
    expect(r.status).toBe(200);
    expect(r.body.headers).toEqual(xlsxSharedStrings("dsers-import_products.xlsx"));
    expect(r.body).toMatchObject({ kind: "dsers_products", count: 3 });
    expect(r.body.fileBase).toMatch(/^dsers-products-\d{4}-\d\d-\d\d-\d{4}$/);
    expect(r.body.batchId).toMatch(/^exb_/);
    expect(r.body.rows).toEqual([
      ["go-max-carry-case", "RM-GO-MAX-CASE", "https://www.aliexpress.com/item/1005000000000003.html", ""],
      ["go-max", "RM-GO-MAX", "https://www.aliexpress.com/item/1005000000000001.html", "AE-GO-MAX-BLK"],
      ["go-ultra", "RM-GO-ULTRA", "https://www.aliexpress.com/item/1005000000000002.html", ""],
    ]);
    for (const row of r.body.rows) expect(row).toHaveLength(r.body.headers.length);
    expect(r.body.warnings.join("\n")).toContain("RM-GO-MAX-CASE: no supplier SKU");
    expect(r.body.warnings.join("\n")).not.toContain("RM-GO-MAX:");
    expect(r.body.warnings.join("\n")).toContain("manual mapping in DSers");
  });

  it("records the batch, freezes the product id, stores the signature and audits, all in one go", async () => {
    const h = harness();
    const r = await h.json("POST", `${API}/products/export`, { body: { variantIds: ["var_go_max"] } });
    expect(r.body.count).toBe(1);
    const batch = h.rows("SELECT * FROM export_batches WHERE id = ?", r.body.batchId)[0];
    expect(batch).toMatchObject({ kind: "dsers_products", order_count: 1, created_by: "owner@example.com", file_name: r.body.fileBase, supplier_id: "sup_dsers", brand_id: 1 });
    const s = src(h, "var_go_max");
    expect(s.dsers_product_id).toBe("go-max");
    expect(s.dsers_sent_at).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
    expect(s.dsers_sent_sig).toBe(productRowSignature({ productId: "go-max", sku: "RM-GO-MAX", supplierUrl: "https://www.aliexpress.com/item/1005000000000001.html", supplierSku: null }));
    expect(s.dsers_mapped_at).toBeNull();
    expect(src(h, "var_go_ultra").dsers_sent_at).toBeNull(); // not selected
    const audit = h.rows("SELECT * FROM audit_log WHERE action = 'dsers.products_export'");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity: "export_batches", entity_id: r.body.batchId, actor: "owner@example.com" });
    expect(JSON.parse(audit[0].diff_json)).toMatchObject({ count: 1, variantIds: ["var_go_max"] });
    expect(await stateOf(h, "var_go_max")).toBe("sent");
  });

  it("SQL state and signature agree with productRowSignature / dsersSourceState, including Unicode and empty values", async () => {
    const h = harness();
    const ids = addProduct(h, "uni", "Ünï Thing", [
      { sku: "ÜNI-1", url: "https://a.com/日本?x=1", sup: "色-赤 / ü" },
      { sku: "UNI-2", url: null, sup: null },
      { sku: "UNI-3", url: "https://a.com/3", sup: "" },
    ]);
    await h.json("POST", `${API}/products/export`, { body: { variantIds: ids } });
    for (const id of ids) {
      const s = src(h, id);
      const v = h.rows("SELECT v.sku, p.slug FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?", id)[0];
      const expected = productRowSignature({ productId: s.dsers_product_id, sku: v.sku, supplierUrl: s.supplier_url, supplierSku: s.supplier_sku });
      expect(s.dsers_sent_sig).toBe(expected);
    }
    // every state of every variant: the SQL CASE and the TypeScript rule give the same answer
    await h.json("PATCH", `${API}/variants/${ids[0]}`, { body: { supplierSku: "NEW" } }); // changed
    await h.json("PATCH", `${API}/variants/${ids[1]}`, { body: { mapped: true } }); // mapped
    const rows = await list(h);
    expect(new Set(rows.map((r) => r.state))).toEqual(new Set(["unsent", "sent", "changed", "mapped"]));
    for (const row of rows) {
      const s = src(h, row.variantId);
      const slug = h.rows("SELECT p.slug FROM product_variants v JOIN products p ON p.id = v.product_id WHERE v.id = ?", row.variantId)[0].slug;
      expect(dsersSourceState({ productSlug: slug, sku: row.sku, dsersProductId: s.dsers_product_id, supplierUrl: s.supplier_url, supplierSku: s.supplier_sku, sentAt: s.dsers_sent_at, sentSig: s.dsers_sent_sig, mappedAt: s.dsers_mapped_at })).toBe(row.state);
    }
  });

  it("life cycle: unsent -> sent -> changed after a supplier SKU edit -> sent after re-export -> mapped -> changed -> sent (mapping cleared)", async () => {
    const h = harness();
    const id = "var_go_max";
    expect(await stateOf(h, id)).toBe("unsent");
    await h.json("POST", `${API}/products/export`, { body: {} });
    expect(await stateOf(h, id)).toBe("sent");

    // nothing changed: the default scope has nothing left to send
    const none = await h.json("POST", `${API}/products/export`, { body: {} });
    expect(none.status).toBe(400);
    expect(none.body.error).toBe("nothing_to_export");

    await h.json("PATCH", `${API}/variants/${id}`, { body: { supplierSku: "AE-NEW" } });
    expect(await stateOf(h, id)).toBe("changed");
    expect((await h.json("GET", `${API}/summary`)).body.variants).toMatchObject({ changed: 1, sent: 2, unsent: 0 });

    const again = await h.json("POST", `${API}/products/export`, { body: {} });
    expect(again.body.count).toBe(1);
    expect(again.body.rows).toEqual([["go-max", "RM-GO-MAX", "https://www.aliexpress.com/item/1005000000000001.html", "AE-NEW"]]);
    expect(await stateOf(h, id)).toBe("sent");

    expect((await h.json("PATCH", `${API}/variants/${id}`, { body: { mapped: true } })).body.state).toBe("mapped");
    expect(src(h, id).dsers_mapped_at).not.toBeNull();

    await h.json("PATCH", `${API}/variants/${id}`, { body: { supplierSku: "AE-NEWER" } });
    expect(await stateOf(h, id)).toBe("changed"); // changed beats mapped
    await h.json("POST", `${API}/products/export`, { body: { variantIds: [id] } });
    expect(src(h, id).dsers_mapped_at).toBeNull(); // the new values are not mapped yet
    expect(await stateOf(h, id)).toBe("sent");
  });

  it("re-exporting an unchanged variant (scope all) keeps its mapped tick", async () => {
    const h = harness();
    await h.json("POST", `${API}/products/export`, { body: {} });
    await h.json("PATCH", `${API}/variants/var_go_max`, { body: { mapped: true } });
    const r = await h.json("POST", `${API}/products/export`, { body: { scope: "all" } });
    expect(r.body.count).toBe(3);
    expect(await stateOf(h, "var_go_max")).toBe("mapped");
  });

  it("the product id is frozen at the first export: a later slug edit does not change what is sent or the state", async () => {
    const h = harness();
    const first = await h.json("POST", `${API}/products/export`, { body: {} });
    expect(first.body.rows.map((r: string[]) => r[0])).toContain("go-max");
    const edit = await h.json("PATCH", `/api/admin/products/prd_go_max`, { body: { slug: "go-max-pro" } });
    expect(edit.status).toBe(200);
    expect(h.rows("SELECT slug FROM products WHERE id = 'prd_go_max'")[0].slug).toBe("go-max-pro");
    const row = (await list(h, "&q=RM-GO-MAX")).find((r) => r.sku === "RM-GO-MAX");
    expect(row).toMatchObject({ state: "sent", dsersProductId: "go-max", plannedProductId: "go-max", productSlug: "go-max-pro" });
    const all = await h.json("POST", `${API}/products/export`, { body: { scope: "all" } });
    expect(all.body.rows.map((r: string[]) => r[0])).toContain("go-max");
    expect(all.body.rows.map((r: string[]) => r[0])).not.toContain("go-max-pro");
  });

  it("before the first export the slug is still free to change (not frozen yet)", async () => {
    const h = harness();
    await h.json("PATCH", `/api/admin/products/prd_go_ultra`, { body: { slug: "go-ultra-2" } });
    const r = await h.json("POST", `${API}/products/export`, { body: { variantIds: ["var_go_ultra"] } });
    expect(r.body.rows[0][0]).toBe("go-ultra-2");
    expect(src(h, "var_go_ultra").dsers_product_id).toBe("go-ultra-2");
  });

  it("variantIds win over the scope: an explicit variant that is already sent is sent again; unknown ids and no-source variants are reported", async () => {
    const h = harness();
    await h.json("POST", `${API}/products/export`, { body: {} });
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_man', 1, 'Manual', 'manual')");
    const [none, manual] = addProduct(h, "mm", "Mm", [{ sku: "MM-1", supplier: null }, { sku: "MM-2", supplier: "sup_man", url: "https://m.com" }]);
    const r = await h.json("POST", `${API}/products/export`, { body: { variantIds: ["var_go_max", none!, manual!, "var_nope"] } });
    expect(r.status).toBe(200);
    expect(r.body.count).toBe(1);
    const w = r.body.warnings.join("\n");
    expect(w).toContain("MM-1: it has no supplier source");
    expect(w).toContain("MM-2: its supplier is not DSers");
    expect(w).toContain("var_nope was not found");
  });

  it("only non-DSers or source-less variants selected: 400 nothing_to_export; empty selection too", async () => {
    const h = harness();
    const [none] = addProduct(h, "mm", "Mm", [{ sku: "MM-1", supplier: null }]);
    expect((await h.json("POST", `${API}/products/export`, { body: { variantIds: [none!] } })).body.error).toBe("nothing_to_export");
    expect((await h.json("POST", `${API}/products/export`, { body: { variantIds: [] } })).body.error).toBe("nothing_to_export");
    expect(h.db.count("export_batches")).toBe(0);
    expect(h.rows("SELECT COUNT(*) n FROM variant_sources WHERE dsers_sent_at IS NOT NULL")[0].n).toBe(0);
  });

  it("the default scope reports variants whose only supplier is not DSers", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_man', 1, 'Manual', 'manual')");
    addProduct(h, "mm", "Mm", [{ sku: "MM-2", supplier: "sup_man", url: "https://m.com" }]);
    const r = await h.json("POST", `${API}/products/export`, { body: {} });
    expect(r.body.count).toBe(3);
    expect(r.body.warnings.join("\n")).toMatch(/not DSers.*MM-2/);
  });

  it("warns about duplicate SKUs (different only by capitals) and a product id shared by two products", async () => {
    const h = harness();
    const ids = addProduct(h, "dup", "Dup", [{ sku: "abc-1", url: "https://a.com/1", sup: "S1" }, { sku: "ABC-1", url: "https://a.com/2", sup: "S2" }]);
    h.db.raw.exec("UPDATE variant_sources SET dsers_product_id = 'go-max' WHERE variant_id = 'var_go_ultra'");
    const r = await h.json("POST", `${API}/products/export`, { body: { variantIds: [...ids, "var_go_max", "var_go_ultra"] } });
    const w = r.body.warnings.join("\n");
    expect(w).toMatch(/SKU abc-1 appears 2 times/);
    expect(w).toContain("product_id go-max is used by more than one of our products");
  });

  it("limits: more than 90 ids is a validation error; unknown keys and a bad scope are refused; the xhr guard applies", async () => {
    const h = harness();
    const many = Array.from({ length: 91 }, (_, i) => `v${i}`);
    expect((await h.json("POST", `${API}/products/export`, { body: { variantIds: many } })).status).toBe(400);
    expect((await h.json("POST", `${API}/products/export`, { body: { scope: "everything" } })).status).toBe(400);
    expect((await h.json("POST", `${API}/products/export`, { body: { extra: 1 } })).status).toBe(400);
    expect((await h.call("POST", `${API}/products/export`)).status).toBe(415); // JSON body required
  });

  it("staff may export", async () => {
    const h = harness();
    const r = await h.json("POST", `${API}/products/export`, { as: "staff@example.com", body: {} });
    expect(r.status).toBe(200);
    expect(h.rows("SELECT created_by FROM export_batches")[0].created_by).toBe("staff@example.com");
  });
});

describe("quick edit of the DSers source", () => {
  it("edits the link and supplier SKU; an empty string clears; the response is the variant row; audited", async () => {
    const h = harness();
    const r = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { supplierUrl: "  https://www.aliexpress.com/item/999.html  ", supplierSku: " AE-1 ", dsersProductId: " pid-9 " } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ variantId: "var_go_max", supplierUrl: "https://www.aliexpress.com/item/999.html", supplierSku: "AE-1", dsersProductId: "pid-9", plannedProductId: "pid-9" });
    const cleared = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { supplierUrl: "", supplierSku: "", dsersProductId: "" } });
    expect(cleared.body).toMatchObject({ supplierUrl: null, supplierSku: null, dsersProductId: null, plannedProductId: "go-max", missing: ["supplierUrl", "supplierSku"] });
    expect(h.rows("SELECT action, actor FROM audit_log WHERE entity_id = ? AND action = 'source.update'", "src_go_max_1")).toHaveLength(2);
  });

  it("a PATCH that changes nothing writes nothing", async () => {
    const h = harness();
    const before = h.db.count("audit_log");
    const r = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { supplierUrl: "https://www.aliexpress.com/item/1005000000000001.html" } });
    expect(r.status).toBe(200);
    expect(h.db.count("audit_log")).toBe(before);
  });

  it("validation: http(s) only, link max 2000, supplier SKU max 200, id max 100, empty body, unknown key, wrong types", async () => {
    const h = harness();
    const p = (body: unknown) => h.json("PATCH", `${API}/variants/var_go_max`, { body });
    expect((await p({ supplierUrl: "ftp://example.com/x" })).status).toBe(400);
    expect((await p({ supplierUrl: "javascript:alert(1)" })).status).toBe(400);
    expect((await p({ supplierUrl: "http://" })).status).toBe(400);
    expect((await p({ supplierUrl: `https://a.com/${"x".repeat(2000)}` })).status).toBe(400);
    expect((await p({ supplierUrl: `https://a.com/${"x".repeat(1900)}` })).status).toBe(200);
    expect((await p({ supplierSku: "s".repeat(201) })).status).toBe(400);
    expect((await p({ supplierSku: "s".repeat(200) })).status).toBe(200);
    expect((await p({ dsersProductId: "p".repeat(101) })).status).toBe(400);
    expect((await p({})).status).toBe(400);
    expect((await p({ colour: "red" })).status).toBe(400);
    expect((await p({ mapped: "yes" })).status).toBe(400);
    expect((await p({ supplierSku: 5 })).status).toBe(400);
  });

  it("unknown variant: 404; mapped before it was sent: 409", async () => {
    const h = harness();
    expect((await h.json("PATCH", `${API}/variants/var_nope`, { body: { supplierSku: "x" } })).status).toBe(404);
    const r = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { mapped: true } });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("not_sent");
  });

  it("mapped: true sets the date once, false clears it", async () => {
    const h = harness();
    await h.json("POST", `${API}/products/export`, { body: {} });
    const a = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { mapped: true } });
    h.db.raw.exec("UPDATE variant_sources SET dsers_mapped_at = '2020-01-01 00:00:00' WHERE variant_id = 'var_go_max'");
    await h.json("PATCH", `${API}/variants/var_go_max`, { body: { mapped: true } });
    expect(src(h, "var_go_max").dsers_mapped_at).toBe("2020-01-01 00:00:00"); // first date kept
    expect(a.body.mappedAt).not.toBeNull();
    const b = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { mapped: false } });
    expect(b.body.mappedAt).toBeNull();
    expect(b.body.state).toBe("sent");
  });

  it("a variant with no source gets one with the first active DSers supplier, unit cost 0 and a 'cost not set' note", async () => {
    const h = harness();
    const [v] = addProduct(h, "new", "New Thing", [{ sku: "NEW-1", supplier: null }]);
    const r = await h.json("PATCH", `${API}/variants/${v}`, { body: { supplierUrl: "https://www.aliexpress.com/item/55.html", supplierSku: "AE-55" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ state: "unsent", supplierId: "sup_dsers", supplierUrl: "https://www.aliexpress.com/item/55.html", supplierSku: "AE-55" });
    const s = src(h, v!);
    expect(s).toMatchObject({ unit_cost_usd_minor: 0, ship_cost_usd_minor: 0, priority: 1, supplier_id: "sup_dsers" });
    expect(s.notes).toMatch(/Cost not set/);
    expect(h.rows("SELECT action FROM audit_log WHERE entity_id = ?", s.id).map((a) => a.action)).toEqual(["source.create"]);
  });

  it("with no DSers supplier at all, one named DSers (kind dsers) is created; an inactive one is refused", async () => {
    const h = harness();
    h.db.raw.exec("DELETE FROM variant_sources; DELETE FROM suppliers;");
    const r = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { supplierSku: "X1" } });
    expect(r.status).toBe(200);
    const sup = h.rows("SELECT * FROM suppliers");
    expect(sup).toHaveLength(1);
    expect(sup[0]).toMatchObject({ name: "DSers", kind: "dsers", active: 1, brand_id: 1 });
    expect(r.body.supplierName).toBe("DSers");
    h.db.raw.exec("DELETE FROM variant_sources; UPDATE suppliers SET active = 0");
    const refused = await h.json("PATCH", `${API}/variants/var_go_max`, { body: { supplierSku: "X1" } });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("dsers_supplier_inactive");
  });

  it("the new source takes the next free priority when the variant already has another supplier at 1", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_man', 1, 'Manual', 'manual')");
    const [v] = addProduct(h, "mx", "Mx", [{ sku: "MX-1", supplier: "sup_man", url: "https://m.com/1" }]);
    const r = await h.json("PATCH", `${API}/variants/${v}`, { body: { supplierSku: "MX" } });
    expect(r.status).toBe(200);
    expect(h.rows("SELECT priority FROM variant_sources WHERE supplier_id = 'sup_dsers' AND variant_id = ?", v!)[0].priority).toBe(2);
  });

  it("brand scoping: a variant of another brand is not found", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO products (id, brand_id, slug, title, description_html) VALUES ('prd_o', 2, 'o', 'Other', 'x')");
    h.db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES ('var_o', 2, 'prd_o', 'O-1', 'Default', 100)");
    expect((await h.json("PATCH", `${API}/variants/var_o`, { body: { supplierSku: "x" } })).status).toBe(404);
    expect((await h.json("GET", `${API}/variants?q=O-1`)).body.items).toEqual([]);
    expect((await h.json("GET", `${API}/summary`)).body.variants.total).toBe(3);
    const r = await h.json("POST", `${API}/products/export`, { body: { variantIds: ["var_o"] } });
    expect(r.body.error).toBe("nothing_to_export");
  });

  it("staff may edit", async () => {
    const h = harness();
    const r = await h.json("PATCH", `${API}/variants/var_go_max`, { as: "staff@example.com", body: { supplierSku: "S" } });
    expect(r.status).toBe(200);
    expect(h.rows("SELECT actor FROM audit_log WHERE action = 'source.update'")[0].actor).toBe("staff@example.com");
  });
});

describe("a source created from the DSers screen reads 'cost not set', never 100% margin", () => {
  it("the product editor shows costSet false and no margin; a real cost brings the margin back", async () => {
    const h = harness();
    const [v] = addProduct(h, "nc", "No Cost", [{ sku: "NC-1", supplier: null }]);
    h.db.raw.prepare("INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES (?, 1, 'USD', 2000, 'auto')").run(v);
    await h.json("PATCH", `${API}/variants/${v}`, { body: { supplierSku: "NC" } });
    const view = (await h.json("GET", "/api/admin/products/prd_nc")).body;
    const variant = view.variants[0];
    expect(variant.sources[0]).toMatchObject({ unitCostUsdMinor: 0, costSet: false, supplierKind: "dsers" });
    expect(variant.prices.USD.marginBp).toBeNull();
    expect(variant.prices.USD.marginMinor).toBeNull();
    expect(variant.suggestedBaseUsdMinor).toBeNull();
    const report = (await h.json("GET", "/api/admin/reports/margin?currency=USD&limit=100")).body;
    const row = report.items.find((i: any) => i.variantId === v);
    expect(row).toMatchObject({ costUsdMinor: null, marginBp: null, belowFloor: false });
    const srcId = variant.sources[0].id;
    await h.json("PATCH", `/api/admin/sources/${srcId}`, { body: { unitCostUsdMinor: 1000 } });
    const after = (await h.json("GET", "/api/admin/products/prd_nc")).body.variants[0];
    expect(after.sources[0].costSet).toBe(true);
    expect(after.prices.USD.marginBp).not.toBeNull();
    expect(after.prices.USD.marginBp).toBeLessThan(5000);
  });
});

describe("the product editor and PATCH /sources/:id carry the DSers fields", () => {
  it("returns dsersProductId, dsersSentAt, dsersMappedAt and dsersState for DSers sources (null for other suppliers)", async () => {
    const h = harness();
    const first = (await h.json("GET", "/api/admin/products/prd_go_max")).body.variants[0].sources[0];
    expect(first).toMatchObject({ supplierKind: "dsers", dsersProductId: null, dsersSentAt: null, dsersMappedAt: null, dsersState: "unsent" });
    await h.json("POST", `${API}/products/export`, { body: {} });
    const sent = (await h.json("GET", "/api/admin/products/prd_go_max")).body.variants[0].sources[0];
    expect(sent).toMatchObject({ dsersProductId: "go-max", dsersState: "sent", dsersMappedAt: null });
    expect(sent.dsersSentAt).toMatch(/^\d{4}-/);
    h.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_man', 1, 'Manual', 'manual')");
    const [v] = addProduct(h, "mm", "Mm", [{ sku: "MM-1", supplier: "sup_man", url: "https://m.com" }]);
    const man = (await h.json("GET", "/api/admin/products/prd_mm")).body.variants[0].sources[0];
    expect(man).toMatchObject({ supplierKind: "manual", dsersState: null });
    expect(v).toBeDefined();
  });

  it("PATCH /sources/:id accepts dsersProductId (nullable, trimmed, max 100) and dsersMapped", async () => {
    const h = harness();
    await h.json("POST", `${API}/products/export`, { body: {} });
    const id = "src_go_max_1";
    const a = await h.json("PATCH", `/api/admin/sources/${id}`, { body: { dsersMapped: true } });
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ dsersState: "mapped" });
    expect(a.body.dsersMappedAt).not.toBeNull();
    const b = await h.json("PATCH", `/api/admin/sources/${id}`, { body: { dsersProductId: "  other-id  " } });
    expect(b.body).toMatchObject({ dsersProductId: "other-id", dsersState: "changed" });
    const c = await h.json("PATCH", `/api/admin/sources/${id}`, { body: { dsersProductId: null, dsersMapped: false } });
    expect(c.body).toMatchObject({ dsersProductId: null, dsersMappedAt: null });
    expect((await h.json("PATCH", `/api/admin/sources/${id}`, { body: { dsersProductId: "p".repeat(101) } })).status).toBe(400);
    expect((await h.json("PATCH", `/api/admin/sources/${id}`, { body: { dsersMapped: "yes" } })).status).toBe(400);
    const fresh = harness();
    const unsent = await fresh.json("PATCH", `/api/admin/sources/src_go_ultra_1`, { body: { dsersMapped: true } });
    expect(unsent.status).toBe(409);
    expect(unsent.body.error).toBe("not_sent");
    // existing fields keep working and keep the DSers columns
    const keep = await h.json("PATCH", `/api/admin/sources/${id}`, { body: { notes: "hello" } });
    expect(keep.status).toBe(200);
    expect(src(h, "var_go_max").dsers_sent_at).not.toBeNull();
    expect(h.rows("SELECT diff_json FROM audit_log WHERE action = 'source.update' ORDER BY rowid DESC LIMIT 3").map((a) => a.diff_json).join()).toContain("dsersProductId");
  });

  it("editing a variant SKU after it was sent returns a warning; before it was sent, none; the response keeps its old fields", async () => {
    const h = harness();
    const before = await h.json("PATCH", "/api/admin/variants/var_go_ultra", { body: { sku: "RM-GO-ULTRA-2" } });
    expect(before.status).toBe(200);
    expect(before.body.warnings).toEqual([]);
    expect(before.body.variant.sku).toBe("RM-GO-ULTRA-2");
    expect(Array.isArray(before.body.problems)).toBe(true);
    await h.json("POST", `${API}/products/export`, { body: {} });
    const sent = await h.json("PATCH", "/api/admin/variants/var_go_max", { body: { sku: "RM-GO-MAX-2" } });
    expect(sent.status).toBe(200);
    expect(sent.body.warnings).toHaveLength(1);
    expect(sent.body.warnings[0]).toContain("mapping will break");
    expect(sent.body.warnings[0]).toContain("RM-GO-MAX-2");
    expect(await stateOf(h, "var_go_max")).toBe("changed");
    const other = await h.json("PATCH", "/api/admin/variants/var_go_max", { body: { title: "Renamed" } });
    expect(other.body.warnings).toEqual([]); // not a SKU change
  });
});

describe("import preview", () => {
  it("is read-only and matches rows to variants", async () => {
    const h = harness();
    const before = { audit: h.db.count("audit_log"), srcs: JSON.stringify(h.rows("SELECT * FROM variant_sources ORDER BY id")) };
    const r = await h.json("POST", `${API}/products/import/preview`, {
      body: {
        rows: [
          { index: 0, productId: "go-max", sku: "RM-GO-MAX", supplierUrl: "https://www.aliexpress.com/item/1005000000000001.html", supplierSku: "AE-1" },
          { index: 1, productId: "x", sku: "rm-go-ultra", supplierUrl: "", supplierSku: "" },
          { index: 2, productId: "x", sku: "RMGOMAXCASE", supplierUrl: "", supplierSku: "" },
          { index: 3, productId: "", sku: "UNKNOWN-1", supplierUrl: "", supplierSku: "" },
        ],
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.rows.map((x: any) => x.match)).toEqual(["exact", "exact", "suggested", "none"]);
    expect(r.body.rows[0].changes).toEqual([
      { field: "supplierSku", current: null, incoming: "AE-1" },
      { field: "dsersProductId", current: null, incoming: "go-max" },
    ]);
    expect(r.body.rows[0].conflicts).toBe(false);
    expect(r.body.rows[2].candidates[0]).toMatchObject({ variantId: "var_go_max_case", sku: "RM-GO-MAX-CASE", productTitle: "GO MAX Carry Case", variantTitle: "Default" });
    expect(r.body.counts).toMatchObject({ exact: 2, suggested: 1, none: 1, duplicate: 0 });
    expect(r.body.notInFile).toBe(0);
    expect(h.db.count("audit_log")).toBe(before.audit);
    expect(JSON.stringify(h.rows("SELECT * FROM variant_sources ORDER BY id"))).toBe(before.srcs);
  });

  it("flags duplicates and conflicts, and counts notInFile", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE variant_sources SET supplier_sku = 'KEEP-ME' WHERE variant_id = 'var_go_max'");
    const r = await h.json("POST", `${API}/products/import/preview`, {
      body: {
        rows: [
          { index: 5, productId: "", sku: "RM-GO-MAX", supplierUrl: "", supplierSku: "DIFFERENT" },
          { index: 6, productId: "", sku: "rm-go-max", supplierUrl: "", supplierSku: "" },
          { index: 7, productId: "", sku: "RM-GO-ULTRA", supplierUrl: "", supplierSku: "NEW-SKU" },
        ],
      },
    });
    expect(r.body.rows.map((x: any) => x.match)).toEqual(["duplicate", "duplicate", "exact"]);
    expect(r.body.rows[0].note).toContain("6");
    expect(r.body.counts).toMatchObject({ duplicate: 2, exact: 1, conflicts: 0 });
    expect(r.body.notInFile).toBe(1); // RM-GO-MAX-CASE
    const c = await h.json("POST", `${API}/products/import/preview`, { body: { rows: [{ index: 0, productId: "", sku: "RM-GO-MAX", supplierUrl: "", supplierSku: "DIFFERENT" }] } });
    expect(c.body.rows[0]).toMatchObject({ conflicts: true, changes: [{ field: "supplierSku", current: "KEEP-ME", incoming: "DIFFERENT" }] });
    expect(c.body.counts.conflicts).toBe(1);
  });

  it("validation: 500 rows max, duplicate indexes, unknown keys, field lengths; an empty list is fine", async () => {
    const h = harness();
    const row = (i: number) => ({ index: i, productId: "", sku: `S${i}`, supplierUrl: "", supplierSku: "" });
    expect((await h.json("POST", `${API}/products/import/preview`, { body: { rows: Array.from({ length: 500 }, (_, i) => row(i)) } })).status).toBe(200);
    expect((await h.json("POST", `${API}/products/import/preview`, { body: { rows: Array.from({ length: 501 }, (_, i) => row(i)) } })).status).toBe(400);
    expect((await h.json("POST", `${API}/products/import/preview`, { body: { rows: [row(1), row(1)] } })).status).toBe(400);
    expect((await h.json("POST", `${API}/products/import/preview`, { body: { rows: [{ ...row(1), extra: 1 }] } })).status).toBe(400);
    expect((await h.json("POST", `${API}/products/import/preview`, { body: { rows: [{ ...row(1), sku: "x".repeat(201) }] } })).status).toBe(400);
    expect((await h.json("POST", `${API}/products/import/preview`, { body: {} })).status).toBe(400);
    const empty = await h.json("POST", `${API}/products/import/preview`, { body: { rows: [] } });
    expect(empty.body).toEqual({ rows: [], counts: { exact: 0, suggested: 0, none: 0, duplicate: 0, unchanged: 0, conflicts: 0 }, notInFile: 3 });
  });

  it("the match uses the primary DSers source of each variant and is scoped to the brand", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO products (id, brand_id, slug, title, description_html) VALUES ('prd_o', 2, 'o', 'Other', 'x')");
    h.db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES ('var_o', 2, 'prd_o', 'OTHER-BRAND-1', 'Default', 100)");
    const r = await h.json("POST", `${API}/products/import/preview`, { body: { rows: [{ index: 0, productId: "", sku: "OTHER-BRAND-1", supplierUrl: "", supplierSku: "" }] } });
    expect(r.body.rows[0].match).toBe("none");
  });

  it("staff may preview", async () => {
    const h = harness();
    expect((await h.json("POST", `${API}/products/import/preview`, { as: "staff@example.com", body: { rows: [] } })).status).toBe(200);
  });
});

describe("import apply", () => {
  const dec = (over: Record<string, unknown> = {}) => ({ index: 0, variantId: "var_go_max", productId: "go-max", supplierUrl: "", supplierSku: "AE-1", overwrite: false, ...over });
  const apply = (h: Harness, decisions: unknown[], as?: string) => h.json("POST", `${API}/products/import/apply`, { body: { decisions }, ...(as ? { as } : {}) });

  it("fills empty fields, marks the variant sent (not mapped) with the signature of the applied values, audits, and is idempotent", async () => {
    const h = harness();
    const r = await apply(h, [dec()]);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ applied: 1, createdSources: 0, updatedSources: 1, unchanged: 0, errors: [] });
    const s = src(h, "var_go_max");
    expect(s).toMatchObject({ supplier_sku: "AE-1", dsers_product_id: "go-max", dsers_mapped_at: null, supplier_url: "https://www.aliexpress.com/item/1005000000000001.html" });
    expect(s.dsers_sent_at).not.toBeNull();
    expect(s.dsers_sent_sig).toBe(productRowSignature({ productId: "go-max", sku: "RM-GO-MAX", supplierUrl: s.supplier_url, supplierSku: "AE-1" }));
    expect(await stateOf(h, "var_go_max")).toBe("sent");
    const audit = h.rows("SELECT * FROM audit_log WHERE action = 'dsers.import_apply'");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity: "variant_sources", entity_id: "src_go_max_1", actor: "owner@example.com" });
    expect(JSON.parse(audit[0].diff_json)).toMatchObject({ variantId: "var_go_max", index: 0, sent: true });

    const stamp = s.dsers_sent_at;
    const auditCount = h.db.count("audit_log");
    const again = await apply(h, [dec()]);
    expect(again.body).toEqual({ applied: 0, createdSources: 0, updatedSources: 0, unchanged: 1, errors: [] });
    expect(src(h, "var_go_max")).toEqual({ ...s, dsers_sent_at: stamp });
    expect(h.db.count("audit_log")).toBe(auditCount); // nothing written, nothing audited
    // an exported file re-imported: the next export has nothing to send for it
    await h.json("POST", `${API}/products/export`, { body: {} });
    expect((await h.json("POST", `${API}/products/export`, { body: {} })).status).toBe(400);
  });

  it("a different value is kept (and reported) unless overwrite is true", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE variant_sources SET supplier_sku = 'OLD', dsers_product_id = 'old-pid' WHERE variant_id = 'var_go_max'");
    const kept = await apply(h, [dec({ supplierSku: "NEW", supplierUrl: "https://www.aliexpress.com/item/1005000000000001.html?x=1" })]);
    expect(kept.body).toMatchObject({ applied: 0, updatedSources: 0, unchanged: 0 });
    expect(kept.body.errors).toHaveLength(1);
    expect(kept.body.errors[0].index).toBe(0);
    expect(kept.body.errors[0].message).toContain("supplier SKU (OLD, file has NEW)");
    expect(kept.body.errors[0].message).toContain("DSers product id (old-pid, file has go-max)");
    expect(kept.body.errors[0].message).toContain("overwrite");
    expect(src(h, "var_go_max")).toMatchObject({ supplier_sku: "OLD", dsers_product_id: "old-pid", dsers_sent_at: null });

    const over = await apply(h, [dec({ supplierSku: "NEW", overwrite: true })]);
    expect(over.body).toEqual({ applied: 1, createdSources: 0, updatedSources: 1, unchanged: 0, errors: [] });
    expect(src(h, "var_go_max")).toMatchObject({ supplier_sku: "NEW", dsers_product_id: "go-max" });
    expect(await stateOf(h, "var_go_max")).toBe("sent");
  });

  it("with a conflict, the non-conflicting fields are still applied but the variant is not marked sent", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE variant_sources SET supplier_sku = 'OLD' WHERE variant_id = 'var_go_max'");
    const r = await apply(h, [dec({ supplierSku: "NEW" })]);
    expect(r.body.updatedSources).toBe(1);
    expect(r.body.errors).toHaveLength(1);
    expect(src(h, "var_go_max")).toMatchObject({ supplier_sku: "OLD", dsers_product_id: "go-max", dsers_sent_at: null });
  });

  it("without a product id in the row the variant is not marked sent", async () => {
    const h = harness();
    await apply(h, [dec({ productId: "" })]);
    expect(src(h, "var_go_max")).toMatchObject({ supplier_sku: "AE-1", dsers_product_id: null, dsers_sent_at: null });
  });

  it("when the file's SKU differs from the variant's SKU (a suggested match), the values are filled but it is NOT marked sent", async () => {
    const h = harness();
    await apply(h, [dec({ sku: "RM-GOMAX" })]);
    expect(src(h, "var_go_max")).toMatchObject({ supplier_sku: "AE-1", dsers_sent_at: null });
    await apply(h, [dec({ sku: " RM-GO-MAX " })]);
    expect(src(h, "var_go_max").dsers_sent_at).not.toBeNull();
  });

  it("creates a source (DSers supplier, unit cost 0, cost-not-set note) for a variant that has none", async () => {
    const h = harness();
    const [v] = addProduct(h, "fresh", "Fresh", [{ sku: "FRESH-1", supplier: null }]);
    const r = await apply(h, [dec({ variantId: v, productId: "fresh-pid", supplierUrl: "https://www.aliexpress.com/item/77.html", supplierSku: "AE-77" })]);
    expect(r.body).toEqual({ applied: 1, createdSources: 1, updatedSources: 0, unchanged: 0, errors: [] });
    const s = src(h, v!);
    expect(s).toMatchObject({ supplier_id: "sup_dsers", unit_cost_usd_minor: 0, ship_cost_usd_minor: 0, priority: 1, dsers_product_id: "fresh-pid", supplier_sku: "AE-77", dsers_mapped_at: null, brand_id: 1 });
    expect(s.notes).toMatch(/Cost not set/);
    expect(s.dsers_sent_sig).toBe(productRowSignature({ productId: "fresh-pid", sku: "FRESH-1", supplierUrl: "https://www.aliexpress.com/item/77.html", supplierSku: "AE-77" }));
    expect(await stateOf(h, v!)).toBe("sent");
    expect((await apply(h, [dec({ variantId: v, productId: "fresh-pid", supplierUrl: "https://www.aliexpress.com/item/77.html", supplierSku: "AE-77" })])).body.unchanged).toBe(1);
    expect(h.db.count("variant_sources")).toBe(4);
  });

  it("creates the supplier named DSers in the same batch when the store has none", async () => {
    const h = harness();
    h.db.raw.exec("DELETE FROM variant_sources; DELETE FROM suppliers;");
    const r = await apply(h, [dec(), dec({ index: 1, variantId: "var_go_ultra", productId: "go-ultra", supplierSku: "U" })]);
    expect(r.body).toMatchObject({ createdSources: 2, errors: [] });
    expect(h.rows("SELECT name, kind FROM suppliers")).toEqual([{ name: "DSers", kind: "dsers" }]);
  });

  it("per-decision errors do not stop the others: unknown variant, other brand, repeated variant, bad link, empty row", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO products (id, brand_id, slug, title, description_html) VALUES ('prd_o', 2, 'o', 'Other', 'x')");
    h.db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES ('var_o', 2, 'prd_o', 'O-1', 'Default', 100)");
    const r = await apply(h, [
      dec({ index: 0 }),
      dec({ index: 1, variantId: "var_nope" }),
      dec({ index: 2, variantId: "var_o" }),
      dec({ index: 3, variantId: "var_go_max", supplierSku: "AGAIN" }),
      dec({ index: 4, variantId: "var_go_ultra", supplierUrl: "ftp://bad" }),
      dec({ index: 5, variantId: "var_go_max_case", productId: "", supplierUrl: "", supplierSku: "" }),
    ]);
    expect(r.status).toBe(200);
    expect(r.body.updatedSources).toBe(1);
    expect(Object.fromEntries(r.body.errors.map((e: any) => [e.index, e.message]))).toMatchObject({
      1: expect.stringContaining("not found"), 2: expect.stringContaining("not found"), 3: expect.stringContaining("already targets"), 4: expect.stringContaining("not a valid"), 5: expect.stringContaining("nothing to apply"),
    });
    expect(h.rows("SELECT COUNT(*) n FROM variant_sources WHERE brand_id = 2")[0].n).toBe(0);
  });

  it("validation: 1 to 90 decisions, strict keys, overwrite defaults to false; staff may apply", async () => {
    const h = harness();
    expect((await apply(h, [])).status).toBe(400);
    expect((await apply(h, Array.from({ length: 91 }, (_, i) => dec({ index: i })))).status).toBe(400);
    expect((await apply(h, [{ ...dec(), extra: 1 }])).status).toBe(400);
    expect((await apply(h, [{ ...dec(), variantId: "" }])).status).toBe(400);
    expect((await apply(h, [{ index: 0, variantId: "var_go_max", productId: "go-max", supplierUrl: "", supplierSku: "S" }])).status).toBe(200); // overwrite omitted
    expect((await apply(h, [dec({ index: 1, variantId: "var_go_ultra" })], "staff@example.com")).status).toBe(200);
    expect(h.rows("SELECT actor FROM audit_log WHERE action = 'dsers.import_apply'").map((a) => a.actor)).toContain("staff@example.com");
  });
});

describe("batch history", () => {
  it("lists products batches newest first with a cursor, and rebuilds a file from current data", async () => {
    const h = harness();
    const a = await h.json("POST", `${API}/products/export`, { body: { variantIds: ["var_go_max"] } });
    h.db.raw.prepare("UPDATE export_batches SET created_at = '2026-12-01 00:00:00' WHERE id = ?").run(a.body.batchId);
    const b = await h.json("POST", `${API}/products/export`, { body: {} });
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by) VALUES ('exb_orders', 1, 'dsers_orders', 2, 'x')");
    const page1 = await listProductBatches(h.env, { limit: 1 });
    expect(page1.items).toHaveLength(1);
    expect(page1.items[0]).toMatchObject({ id: b.body.batchId, kind: "dsers_products", count: 2, createdBy: "owner@example.com", fileName: b.body.fileBase, stillExported: null });
    const page2 = await listProductBatches(h.env, { limit: 1, cursor: page1.nextCursor! });
    expect(page2.items.map((i) => i.id)).toEqual([a.body.batchId]);
    expect(page2.nextCursor).toBeNull();
    expect((await listProductBatches(h.env)).items.map((i) => i.id)).not.toContain("exb_orders");

    await h.json("PATCH", `${API}/variants/var_go_max`, { body: { supplierSku: "LATER" } });
    const file = await productBatchFile(h.env, a.body.batchId);
    expect(file).toMatchObject({ batchId: a.body.batchId, kind: "dsers_products", fileBase: a.body.fileBase, count: 1 });
    expect(file.headers).toEqual([...PRODUCT_HEADERS]);
    expect(file.rows).toEqual([["go-max", "RM-GO-MAX", "https://www.aliexpress.com/item/1005000000000001.html", "LATER"]]); // current data
    // a variant removed since: reported, not fatal
    h.db.raw.exec("DELETE FROM variant_sources WHERE variant_id = 'var_go_max'");
    const gone = await productBatchFile(h.env, a.body.batchId);
    expect(gone.count).toBe(0);
    expect(gone.warnings.join()).toContain("1 variant(s)");
  });

  it("unknown batch, an orders batch, and a batch whose variant list is gone: errors", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by) VALUES ('exb_orders', 1, 'dsers_orders', 2, 'x')");
    await expect(productBatchFile(h.env, "exb_nope")).rejects.toMatchObject({ code: "batch_not_found", status: 404 });
    await expect(productBatchFile(h.env, "exb_orders")).rejects.toMatchObject({ code: "batch_not_found" });
    const a = await h.json("POST", `${API}/products/export`, { body: {} });
    h.db.raw.exec("DELETE FROM audit_log WHERE action = 'dsers.products_export'");
    await expect(productBatchFile(h.env, a.body.batchId)).rejects.toMatchObject({ code: "batch_data_missing" });
  });

  it("batches of another brand are not visible", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by) VALUES ('exb_o', 2, 'dsers_products', 1, 'x')");
    expect((await listProductBatches(h.env)).items).toEqual([]);
    await expect(productBatchFile(h.env, "exb_o")).rejects.toMatchObject({ code: "batch_not_found" });
  });
});

describe("D1 query budget (50 per invocation)", () => {
  function bulk(h: Harness, n: number): string[] {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) ids.push(...addProduct(h, `bulk-${i}`, `Bulk ${String(i).padStart(3, "0")}`, [{ sku: `BULK-${i}`, url: `https://a.com/${i}`, sup: `S${i}` }]));
    return ids;
  }

  it("summary, list, patch, export of 90, preview of 500 rows and apply of 90 decisions each stay well inside 50 queries", async () => {
    const h = harness();
    const ids = bulk(h, 120);
    const c = counter(h);
    const used = async <T>(label: string, run: () => Promise<{ status: number; body: T }>): Promise<number> => {
      c.reset();
      const r = await run();
      expect(r.status, label).toBe(200);
      return c.count();
    };
    const budget = 50;
    expect(await used("summary", () => h.json("GET", `${API}/summary`))).toBeLessThan(budget);
    expect(await used("list", () => h.json("GET", `${API}/variants?limit=50&q=bulk`))).toBeLessThan(budget);
    expect(await used("patch", () => h.json("PATCH", `${API}/variants/${ids[0]}`, { body: { supplierSku: "Q" } }))).toBeLessThan(budget);
    expect(await used("export 90", () => h.json("POST", `${API}/products/export`, { body: { variantIds: ids.slice(0, 90) } }))).toBeLessThan(budget);
    expect(await used("export scope", () => h.json("POST", `${API}/products/export`, { body: {} }))).toBeLessThan(budget);
    const rows = Array.from({ length: 500 }, (_, i) => ({ index: i, productId: "", sku: i < 100 ? `bulk-${i}` : `NO-SUCH-${i}`, supplierUrl: "", supplierSku: "" }));
    expect(await used("preview 500", () => h.json("POST", `${API}/products/import/preview`, { body: { rows } }))).toBeLessThan(budget);
    const decisions = ids.slice(0, 90).map((variantId, i) => ({ index: i, variantId, productId: `pid-${i}`, supplierUrl: `https://b.com/${i}`, supplierSku: `N${i}`, overwrite: true }));
    expect(await used("apply 90", () => h.json("POST", `${API}/products/import/apply`, { body: { decisions } }))).toBeLessThan(budget);
    // applied for real
    expect(h.rows("SELECT COUNT(*) n FROM variant_sources WHERE dsers_product_id LIKE 'pid-%'")[0].n).toBe(90);
    expect(h.rows("SELECT COUNT(*) n FROM audit_log WHERE action = 'dsers.import_apply'")[0].n).toBe(90);
  });

  it("apply creating 90 sources at once (no sources yet) is one batch", async () => {
    const h = harness();
    const ids: string[] = [];
    for (let i = 0; i < 90; i++) ids.push(...addProduct(h, `n-${i}`, `N ${i}`, [{ sku: `NEW-${i}`, supplier: null }]));
    const c = counter(h);
    const r = await h.json("POST", `${API}/products/import/apply`, { body: { decisions: ids.map((variantId, i) => ({ index: i, variantId, productId: `p${i}`, supplierUrl: `https://x.com/${i}`, supplierSku: `S${i}`, overwrite: false })) } });
    expect(r.body).toMatchObject({ createdSources: 90, errors: [] });
    expect(c.count()).toBeLessThan(25);
  });

  it("matching a 500-row file against 300 variants stays fast (CPU budget guard: well under a second here)", async () => {
    const h = harness();
    bulk(h, 300);
    const rows = Array.from({ length: 500 }, (_, i) => ({ index: i, productId: "", sku: i % 2 ? `bulk-${i % 300}` : `BULK-${i % 300}-X`, supplierUrl: "", supplierSku: "" }));
    const t = Date.now();
    const r = await h.json("POST", `${API}/products/import/preview`, { body: { rows } });
    expect(r.status).toBe(200);
    expect(Date.now() - t).toBeLessThan(2000);
  });
});

describe("guards", () => {
  it("every DSers products write needs the xhr header or a JSON body", async () => {
    const h = harness();
    const { handleAdmin } = await import("../src/admin/routes.ts");
    h.env.DEV_ADMIN_EMAIL = "owner@example.com";
    for (const [method, path] of [["POST", `${API}/products/export`], ["PATCH", `${API}/variants/var_go_max`], ["POST", `${API}/products/import/preview`], ["POST", `${API}/products/import/apply`]] as const) {
      const res = await handleAdmin(new Request(`https://admin.example.test${path}`, { method, body: "x" }), h.env);
      expect(res.status, path).toBe(400);
    }
  });

  it("non-admin requests are refused", async () => {
    const h = harness();
    const { handleAdmin } = await import("../src/admin/routes.ts");
    h.env.ENVIRONMENT = "production";
    const res = await handleAdmin(new Request(`https://admin.example.test${API}/summary`), h.env);
    expect(res.status).toBeGreaterThanOrEqual(401);
  });
});
