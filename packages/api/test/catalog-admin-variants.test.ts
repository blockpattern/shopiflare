import { beforeEach, describe, expect, it } from "vitest";
import { type Harness, harness } from "./catalog-admin-helpers.ts";

let h: Harness;
beforeEach(() => {
  h = harness();
  // Put a EUR currency in play so the tests are not tied to the seeded currencies.
  h.db.raw.exec("INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro, round_step_minor, round_ending_minor, enabled) VALUES (1, 'EUR', 'E', 900000, 100, 1, 1)");
});

const price = (variantId: string, currency: string) => h.db.raw.prepare("SELECT amount_minor AS a, mode AS m FROM variant_prices WHERE variant_id = ? AND currency = ?").get(variantId, currency) as { a: number; m: string } | undefined;

describe("variants", () => {
  it("creates a variant, writes auto prices for every enabled currency and price history, bumps the version", async () => {
    const before = h.version();
    const r = await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { sku: "TST-1", title: "Black / 64 GB", baseUsdMinor: 10000, option1Name: "Colour", option1Value: "Black", option2Name: "Storage", option2Value: "64 GB" } });
    expect(r.status).toBe(200);
    const v = r.body.variant;
    expect(v).toMatchObject({ sku: "TST-1", baseUsdMinor: 10000, inStock: true, sortOrder: 2 });
    expect(v.prices.USD).toMatchObject({ amountMinor: 10000, mode: "auto" });
    expect(v.prices.EUR).toMatchObject({ amountMinor: 9099, mode: "auto" }); // 9.00 -> rounded up to the next 1.00 ending .99
    expect(v.prices.AUD.amountMinor % 100).toBe(99); // 1.5095 x 100.00 = 150.95 -> 150.99
    expect(price(v.id, "USD")).toEqual({ a: 10000, m: "auto" });
    const hist = h.db.raw.prepare("SELECT COUNT(*) AS n, MIN(old_minor) AS o FROM price_history WHERE variant_id = ?").get(v.id) as { n: number; o: number | null };
    expect(hist.n).toBe(3);
    expect(hist.o).toBeNull();
    expect(h.version()).toBe(before + 1);
    expect(h.audit("variant.create")).toEqual([expect.objectContaining({ actor: "owner@example.com" })]);
  });

  it("is owner-only to create, and validates SKU, options and price", async () => {
    const base = { sku: "TST-2", title: "T", baseUsdMinor: 1000 };
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { as: "staff", body: base })).status).toBe(403);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { ...base, sku: "has space" } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { ...base, baseUsdMinor: 0 } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { ...base, baseUsdMinor: 9.5 } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { ...base, option1Name: "Colour" } })).status).toBe(400); // name without value
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { ...base, option2Name: "S", option2Value: "x" } })).status).toBe(400); // option 2 needs 1
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { ...base, sku: "RM-GO-MAX" } })).body.error).toBe("sku_taken");
    expect((await h.call("POST", "/api/admin/products/nope/variants", { body: base })).status).toBe(404);
  });

  it("rejects a duplicate option combination within a product", async () => {
    const a = { sku: "OPT-1", title: "A", baseUsdMinor: 1000, option1Name: "Colour", option1Value: "Red" };
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: a })).status).toBe(200);
    const dup = await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { ...a, sku: "OPT-2", option1Value: "red" } });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe("duplicate_options");
  });

  it("changing the base price reprices auto rows only; manual rows stay (owner only)", async () => {
    const id = "var_go_max";
    expect(price(id, "AUD")?.m).toBe("manual");
    const forbidden = await h.call("PATCH", `/api/admin/variants/${id}`, { as: "staff", body: { baseUsdMinor: 15000 } });
    expect(forbidden.status).toBe(403);
    const r = await h.call("PATCH", `/api/admin/variants/${id}`, { body: { baseUsdMinor: 15000 } });
    expect(r.status).toBe(200);
    expect(price(id, "USD")).toEqual({ a: 15000, m: "auto" });
    expect(price(id, "EUR")).toEqual({ a: 13599, m: "auto" });
    expect(price(id, "AUD")).toEqual({ a: 19999, m: "manual" });
    const hist = h.db.raw.prepare("SELECT currency, old_minor, new_minor, actor FROM price_history WHERE variant_id = ? ORDER BY currency").all(id);
    expect(hist).toEqual([
      { currency: "EUR", old_minor: null, new_minor: 13599, actor: "owner@example.com" },
      { currency: "USD", old_minor: 13299, new_minor: 15000, actor: "owner@example.com" },
    ]);
  });

  it("staff can edit non-price fields; a price-neutral PATCH needs no owner", async () => {
    const r = await h.call("PATCH", "/api/admin/variants/var_go_max", { as: "staff", body: { title: "Renamed", inStock: false, baseUsdMinor: 13299 } });
    expect(r.status).toBe(200);
    expect(r.body.variant).toMatchObject({ title: "Renamed", inStock: false });
    expect((await h.call("PATCH", "/api/admin/variants/var_go_max", { body: { sku: "RM-GO-ULTRA" } })).body.error).toBe("sku_taken");
    expect((await h.call("PATCH", "/api/admin/variants/var_go_max", { body: { sku: "NEW-SKU" } })).status).toBe(200);
    expect((await h.call("PATCH", "/api/admin/variants/nope", { body: { title: "x" } })).status).toBe(404);
  });

  it("refuses a [CONFIRM variant title on a live product", async () => {
    h.db.raw.exec("UPDATE products SET status = 'active' WHERE id = 'prd_go_max'");
    expect((await h.call("PATCH", "/api/admin/variants/var_go_max", { body: { title: "[CONFIRM: colour]" } })).body.error).toBe("contains_unconfirmed_claims");
  });

  it("deletes unused variants, refuses ones in orders and the last variant of a live product", async () => {
    const extra = (await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { sku: "DEL-1", title: "Del", baseUsdMinor: 1000 } })).body.variant.id as string;
    expect((await h.call("DELETE", `/api/admin/variants/${extra}`)).body).toEqual({ ok: true });
    expect(price(extra, "USD")).toBeUndefined();
    expect(h.db.raw.prepare("SELECT COUNT(*) AS n FROM price_history WHERE variant_id = ?").get(extra)).toEqual({ n: 0 });
    h.db.raw.exec(
      "INSERT INTO orders (id, brand_id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor) VALUES ('o1', 1, 1001, 'cs_1', 'a@b.c', 'A', '1 St', 'City', '1000', 'US', 'USD', 100, 100);" +
        "INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES ('oi1', 'o1', 1, 'prd_go_ultra', 'var_go_ultra', 'X', 'T', 'V', 1, 100)",
    );
    expect((await h.call("DELETE", "/api/admin/variants/var_go_ultra")).body.error).toBe("in_use");
    h.db.raw.exec("UPDATE products SET status = 'active' WHERE id = 'prd_go_max'");
    expect((await h.call("DELETE", "/api/admin/variants/var_go_max")).body.error).toBe("last_variant");
  });

  it("reorders variants and requires the exact set", async () => {
    const b = (await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { sku: "ORD-1", title: "B", baseUsdMinor: 1000 } })).body.variant.id as string;
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants/reorder", { body: { ids: [b, "var_go_max"] } })).body).toEqual({ ok: true });
    const order = (await h.call("GET", "/api/admin/products/prd_go_max/variants")).body.variants.map((v: any) => v.id);
    expect(order).toEqual([b, "var_go_max"]);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants/reorder", { body: { ids: [b] } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants/reorder", { body: { ids: [b, b] } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/variants/reorder", { body: { ids: [b, "var_go_ultra"] } })).status).toBe(400);
  });

  it("renames option names across a product", async () => {
    await h.call("PATCH", "/api/admin/variants/var_go_max", { body: { option1Name: "Colour", option1Value: "Black" } });
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/option-names", { body: { option1Name: "Color" } })).body).toEqual({ ok: true });
    expect(h.db.raw.prepare("SELECT option1_name AS n FROM product_variants WHERE id = 'var_go_max'").get()).toEqual({ n: "Color" });
  });
});

describe("price matrix", () => {
  it("GET returns rows x currencies with auto/manual, auto price, and margin", async () => {
    const m = (await h.call("GET", "/api/admin/products/prd_go_max/variants")).body;
    expect(m.currencies.map((c: any) => c.currency)).toEqual(["AUD", "EUR", "USD"]);
    const v = m.variants[0];
    expect(v.prices.AUD).toMatchObject({ amountMinor: 19999, mode: "manual" });
    expect(v.prices.AUD.autoMinor).toBeGreaterThan(0);
    expect(v.prices.EUR).toBeNull(); // enabled after the variant was priced: no row yet
    expect(typeof v.prices.USD.marginBp).toBe("number");
  });

  it("PUT saves a manual override, resets to auto, rejects a manual base-currency price, and writes history", async () => {
    const set = await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants: [{ variantId: "var_go_max", prices: [{ currency: "EUR", mode: "manual", amountMinor: 12345 }] }] } });
    expect(set.status).toBe(200);
    expect(price("var_go_max", "EUR")).toEqual({ a: 12345, m: "manual" });
    expect(set.body.variants[0].prices.EUR).toMatchObject({ mode: "manual", amountMinor: 12345 });
    const reset = await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants: [{ variantId: "var_go_max", prices: [{ currency: "EUR", mode: "auto" }, { currency: "AUD", mode: "auto" }] }] } });
    expect(reset.status).toBe(200);
    expect(price("var_go_max", "EUR")?.m).toBe("auto");
    expect(price("var_go_max", "AUD")?.m).toBe("auto");
    expect(price("var_go_max", "AUD")?.a).not.toBe(19999); // now follows the rule
    const hist = h.db.raw.prepare("SELECT COUNT(*) AS n FROM price_history WHERE variant_id = 'var_go_max' AND currency = 'EUR'").get() as { n: number };
    expect(hist.n).toBe(2);
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants: [{ variantId: "var_go_max", prices: [{ currency: "USD", mode: "manual", amountMinor: 1 }] }] } })).body.error).toBe("base_currency_is_base_price");
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants: [{ variantId: "var_go_max", prices: [{ currency: "GBP", mode: "manual", amountMinor: 5 }] }] } })).body.error).toBe("currency_not_enabled");
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants: [{ variantId: "var_go_ultra", baseUsdMinor: 100 }] } })).body.error).toBe("variant_not_in_product");
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/prices", { as: "staff", body: { variants: [{ variantId: "var_go_max" }] } })).status).toBe(403);
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants: [{ variantId: "var_go_max", prices: [{ currency: "EUR", mode: "manual", amountMinor: 1.5 }] }] } })).status).toBe(400);
  });

  it("PUT takes at most 12 variants per call", async () => {
    const variants = Array.from({ length: 13 }, (_, i) => ({ variantId: `v${i}` }));
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants } })).status).toBe(400);
  });

  it("PUT with a new base price reprices auto rows and records base price in audit", async () => {
    const before = h.version();
    await h.call("PUT", "/api/admin/products/prd_go_max/prices", { body: { variants: [{ variantId: "var_go_max", baseUsdMinor: 14000 }] } });
    expect(price("var_go_max", "USD")?.a).toBe(14000);
    expect(price("var_go_max", "EUR")?.a).toBeGreaterThan(0);
    expect(h.version()).toBe(before + 1);
    expect(h.audit("prices.matrix")).toHaveLength(1);
  });

  it("price history lists newest first with a keyset cursor", async () => {
    for (const base of [14000, 15000, 16000]) await h.call("PATCH", "/api/admin/variants/var_go_max", { body: { baseUsdMinor: base } });
    const p1 = (await h.call("GET", "/api/admin/variants/var_go_max/price-history?currency=USD&limit=2")).body;
    expect(p1.items).toHaveLength(2);
    expect(p1.items[0].newMinor).toBe(16000);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = (await h.call("GET", `/api/admin/variants/var_go_max/price-history?currency=USD&limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`)).body;
    expect(p2.items.map((i: any) => i.newMinor)).toEqual([14000]);
    expect((await h.call("GET", "/api/admin/variants/nope/price-history")).status).toBe(404);
  });
});
