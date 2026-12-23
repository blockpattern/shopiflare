import { beforeEach, describe, expect, it } from "vitest";
import { type Harness, harness, upload } from "./catalog-admin-helpers.ts";

let h: Harness;
beforeEach(() => {
  h = harness();
});

describe("GET /products", () => {
  it("lists products with counts, flags, price, margin, stock and source", async () => {
    const r = await h.call("GET", "/api/admin/products");
    expect(r.status).toBe(200);
    expect(r.body.counts).toEqual({ all: 3, active: 0, draft: 3, archived: 0, attention: 3, dsersAttention: 3 });
    const goMax = r.body.items.find((p: any) => p.id === "prd_go_max");
    expect(goMax).toMatchObject({ status: "draft", variantCount: 1, stock: "in_stock", price: { currency: "USD", minMinor: 13299, maxMinor: 13299 }, collection: { id: "col_handhelds" } });
    expect(goMax.flags).toContain("unconfirmed_claims"); // the seed marks unconfirmed specs with [CONFIRM
    expect(goMax.source).toBe("DSers (AliExpress)");
    expect(typeof goMax.marginBp).toBe("number");
    // price per currency, converted margin
    const aud = (await h.call("GET", "/api/admin/products?currency=AUD")).body.items.find((p: any) => p.id === "prd_go_max");
    expect(aud.price).toEqual({ currency: "AUD", minMinor: 19999, maxMinor: 19999 });
  });

  it("filters by status, collection, search (title, slug, SKU, tag) and attention, and rejects bad input", async () => {
    expect((await h.call("GET", "/api/admin/products?status=active")).body.items).toHaveLength(0);
    expect((await h.call("GET", "/api/admin/products?collection=col_loot")).body.items.map((p: any) => p.id)).toEqual(["prd_go_max_case"]);
    expect((await h.call("GET", "/api/admin/products?q=ULTRA")).body.items.map((p: any) => p.id)).toEqual(["prd_go_ultra"]);
    expect((await h.call("GET", "/api/admin/products?q=rm-go-max-case")).body.items.map((p: any) => p.id)).toEqual(["prd_go_max_case"]);
    expect((await h.call("GET", "/api/admin/products?q=no-such-thing")).body.items).toHaveLength(0);
    expect((await h.call("GET", "/api/admin/products?status=flying")).status).toBe(400);
    expect((await h.call("GET", "/api/admin/products?currency=NZD")).status).toBe(400); // not enabled
    expect((await h.call("GET", "/api/admin/products?limit=500")).status).toBe(400);
    expect((await h.call("GET", "/api/admin/products?cursor=%%%")).status).toBe(400);
  });

  it("paginates with a keyset cursor and only returns counts on the first page", async () => {
    const p1 = await h.call("GET", "/api/admin/products?limit=2");
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).toBeTruthy();
    const p2 = await h.call("GET", `/api/admin/products?limit=2&cursor=${encodeURIComponent(p1.body.nextCursor)}`);
    expect(p2.body.items).toHaveLength(1);
    expect(p2.body.nextCursor).toBeNull();
    expect(p2.body.counts).toBeUndefined();
    const slugs = [...p1.body.items, ...p2.body.items].map((p: any) => p.slug);
    expect(slugs).toEqual([...slugs].sort());
  });

  it("flags below_margin_floor using the pricing rule floor", async () => {
    await h.call("PUT", "/api/admin/pricing/rule", { body: { marginFloorBp: 9000 } });
    const items = (await h.call("GET", "/api/admin/products")).body.items;
    expect(items.every((p: any) => p.flags.includes("below_margin_floor"))).toBe(true);
  });
});

describe("GET /products/:id (editor payload)", () => {
  it("returns everything the editor needs", async () => {
    const r = await h.call("GET", "/api/admin/products/prd_go_max");
    expect(r.status).toBe(200);
    expect(r.body.product).toMatchObject({ id: "prd_go_max", slug: "go-max", status: "draft", collectionId: "col_handhelds" });
    expect(Array.isArray(r.body.product.specs)).toBe(true);
    expect(r.body.collection).toMatchObject({ id: "col_handhelds" });
    expect(r.body.currencies.map((c: any) => c.currency)).toEqual(["AUD", "USD"]);
    expect(r.body.variants).toHaveLength(1);
    const v = r.body.variants[0];
    expect(v.prices.USD).toMatchObject({ amountMinor: 13299, mode: "auto", autoMinor: 13299 });
    expect(v.prices.AUD).toMatchObject({ amountMinor: 19999, mode: "manual" });
    expect(v.sources[0]).toMatchObject({ supplierId: "sup_dsers", unitCostUsdMinor: 8123 });
    expect(r.body.media).toEqual([]);
    expect(r.body.content).toEqual({ faq: [], inBox: [], accordion: [] });
    expect(r.body.featureBlocks).toBeUndefined();
    expect(r.body.publish.ready).toBe(false);
    expect(r.body.publish.problems.join(" ")).toContain("[CONFIRM");
    expect((await h.call("GET", "/api/admin/products/nope")).status).toBe(404);
  });
});

describe("POST /products, PATCH /products/:id", () => {
  it("creates a draft with a generated unique slug, and refuses a taken explicit slug", async () => {
    const a = await h.call("POST", "/api/admin/products", { as: "staff", body: { title: "Pocket Console", descriptionHtml: "<p>Hi</p><script>alert(1)</script>", tags: ["a", "b"], specs: [{ label: "RAM", value: "1 GB" }] } });
    expect(a.status).toBe(200);
    expect(a.body.product).toMatchObject({ slug: "pocket-console", status: "draft", descriptionHtml: "<p>Hi</p>", tags: ["a", "b"] });
    const b = await h.call("POST", "/api/admin/products", { body: { title: "Pocket Console" } });
    expect(b.body.product.slug).toBe("pocket-console-2");
    expect((await h.call("POST", "/api/admin/products", { body: { title: "X", slug: "pocket-console" } })).status).toBe(409);
    expect((await h.call("POST", "/api/admin/products", { body: { title: "" } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products", { body: { title: "X", status: "active" } })).status).toBe(400); // status is not settable here
    expect((await h.call("POST", "/api/admin/products", { body: { title: "X", collectionId: "nope" } })).status).toBe(400);
    expect(h.audit("product.create")).toHaveLength(2);
  });

  it("updates fields, bumps content_version and audits, and ignores a client-chosen actor", async () => {
    const before = h.version();
    const r = await h.call("PATCH", "/api/admin/products/prd_go_max", { as: "staff", body: { subtitle: "New subtitle", tags: ["x"], related: ["prd_go_ultra"], featured: true, actor: "ceo@example.com" } });
    expect(r.status).toBe(400); // strict: unknown key "actor"
    const ok = await h.call("PATCH", "/api/admin/products/prd_go_max", { as: "staff", body: { subtitle: "New subtitle", tags: ["x"], related: ["prd_go_ultra"], featured: true, deliveryNote: "Ships in 5 days" } });
    expect(ok.status).toBe(200);
    expect(ok.body.product).toMatchObject({ subtitle: "New subtitle", tags: ["x"], featured: true, deliveryNote: "Ships in 5 days" });
    expect(ok.body.product.related.map((x: any) => x.id)).toEqual(["prd_go_ultra"]);
    expect(h.version()).toBe(before + 1);
    expect(h.audit("product.update")).toEqual([expect.objectContaining({ entity_id: "prd_go_max", actor: "staff@example.com" })]);
  });

  it("validates related products, collection and slug; slug change on a non-draft is owner-only", async () => {
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { related: ["prd_go_max"] } })).status).toBe(400);
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { related: ["ghost"] } })).status).toBe(400);
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { collectionId: "ghost" } })).status).toBe(400);
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { slug: "Bad Slug" } })).status).toBe(400);
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { slug: "go-ultra" } })).status).toBe(409);
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { as: "staff", body: { slug: "go-max-2" } })).status).toBe(200); // draft: staff may
    h.db.raw.exec("UPDATE products SET status = 'archived' WHERE id = 'prd_go_max'");
    const forbidden = await h.call("PATCH", "/api/admin/products/prd_go_max", { as: "staff", body: { slug: "go-max-3" } });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error).toBe("owner_required");
    expect((await h.call("PATCH", "/api/admin/products/nope", { body: { title: "x" } })).status).toBe(404);
  });

  it("refuses to save unconfirmed text on a live product but allows it on a draft", async () => {
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { subtitle: "[TODO: write this]" } })).status).toBe(200);
    h.db.raw.exec("UPDATE products SET status = 'active', description_html = '<p>ok</p>', specs_json = NULL, highlights_json = NULL, subtitle = 'ok' WHERE id = 'prd_go_max'");
    const r = await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { subtitle: "[CONFIRM: size]" } });
    expect(r.status).toBe(422);
    expect(r.body.error).toBe("contains_unconfirmed_claims");
    expect(r.body.problems.length).toBeGreaterThan(0);
  });

  it("does not let PATCH change the status (activation is only via the status route and its guard)", async () => {
    expect((await h.call("PATCH", "/api/admin/products/prd_go_max", { body: { status: "active" } })).status).toBe(400);
    const blocked = await h.call("POST", "/api/admin/products/prd_go_max/status", { body: { status: "active" } });
    expect(blocked.status).toBe(422);
  });
});

describe("duplicate, archive, restore, delete", () => {
  it("duplicates a product with variants, prices, sources, media and content; owner only", async () => {
    const asset = await upload(h, "webp");
    await h.call("POST", "/api/admin/products/prd_go_max/media", { body: { r2Key: asset.r2Key, altText: "Front" } });
    await h.call("POST", "/api/admin/products/prd_go_max/content", { body: { kind: "faq", title: "Q?", bodyHtml: "<p>A</p>" } });

    expect((await h.call("POST", "/api/admin/products/prd_go_max/duplicate", { as: "staff" })).status).toBe(403);
    const before = h.version();
    const r = await h.call("POST", "/api/admin/products/prd_go_max/duplicate");
    expect(r.status).toBe(200);
    const copy = r.body;
    expect(copy.product).toMatchObject({ status: "draft", slug: "go-max-copy", featured: false });
    expect(copy.product.title).toMatch(/\(copy\)$/);
    expect(copy.variants).toHaveLength(1);
    expect(copy.variants[0].sku).toMatch(/^RM-GO-MAX-COPY-[0-9A-F]{4}$/);
    expect(copy.variants[0].prices.AUD).toMatchObject({ amountMinor: 19999, mode: "manual" });
    expect(copy.variants[0].sources).toHaveLength(1);
    expect(copy.media).toHaveLength(1);
    expect(copy.content.faq).toHaveLength(1);
    expect(h.version()).toBe(before + 1);
    expect(h.audit("product.duplicate")).toHaveLength(1);
    // A second copy gets a new slug.
    expect((await h.call("POST", "/api/admin/products/prd_go_max/duplicate")).body.product.slug).toBe("go-max-copy-2");
  });

  it("archives and restores (owner only); restore never goes straight to active", async () => {
    expect((await h.call("POST", "/api/admin/products/prd_go_max/archive", { as: "staff" })).status).toBe(403);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/restore")).status).toBe(409); // not archived
    expect((await h.call("POST", "/api/admin/products/prd_go_max/archive")).body).toEqual({ from: "draft", to: "archived" });
    expect((await h.call("POST", "/api/admin/products/prd_go_max/restore")).body).toEqual({ from: "archived", to: "draft" });
    expect(h.audit("product.status")).toHaveLength(2);
    expect((await h.call("POST", "/api/admin/products/nope/archive")).status).toBe(404);
  });

  it("deletes drafts without orders (and their children), refuses others", async () => {
    const created = (await h.call("POST", "/api/admin/products", { body: { title: "Temp" } })).body.product.id as string;
    await h.call("POST", `/api/admin/products/${created}/variants`, { body: { sku: "TMP-1", title: "Default", baseUsdMinor: 1999 } });
    const before = h.version();
    expect((await h.call("DELETE", `/api/admin/products/${created}`, { as: "staff" })).body).toEqual({ ok: true });
    expect(h.db.raw.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE sku = 'TMP-1'").get()).toEqual({ n: 0 });
    expect(h.db.raw.prepare("SELECT COUNT(*) AS n FROM variant_prices WHERE variant_id NOT IN (SELECT id FROM product_variants)").get()).toEqual({ n: 0 });
    expect(h.db.raw.prepare("SELECT COUNT(*) AS n FROM price_history WHERE variant_id NOT IN (SELECT id FROM product_variants)").get()).toEqual({ n: 0 });
    expect(h.version()).toBe(before + 1);
    expect(h.audit("product.delete")).toHaveLength(1);
    expect((await h.call("DELETE", `/api/admin/products/${created}`)).status).toBe(404);

    h.db.raw.exec("UPDATE products SET status = 'active' WHERE id = 'prd_go_ultra'");
    expect((await h.call("DELETE", "/api/admin/products/prd_go_ultra")).body.error).toBe("not_draft");
    h.db.raw.exec(
      "INSERT INTO orders (id, brand_id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor) VALUES ('o1', 1, 1001, 'cs_1', 'a@b.c', 'A', '1 St', 'City', '1000', 'US', 'USD', 100, 100);" +
        "INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES ('oi1', 'o1', 1, 'prd_go_max', 'var_go_max', 'RM-GO-MAX', 'T', 'V', 1, 100)",
    );
    const used = await h.call("DELETE", "/api/admin/products/prd_go_max");
    expect(used.status).toBe(409);
    expect(used.body.error).toBe("has_orders");
  });
});
