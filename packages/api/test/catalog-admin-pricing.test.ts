import { beforeEach, describe, expect, it } from "vitest";
import { computeMargin, toUsdMinor } from "../src/services/pricing-admin.ts";
import { type Harness, harness } from "./catalog-admin-helpers.ts";

let h: Harness;
beforeEach(() => {
  h = harness();
});

const price = (variantId: string, currency: string) => h.db.raw.prepare("SELECT amount_minor AS a, mode AS m FROM variant_prices WHERE variant_id = ? AND currency = ?").get(variantId, currency) as { a: number; m: string } | undefined;

describe("margin maths", () => {
  const eur = { rate_micro: 900_000, stripe_fee_bp: 290, stripe_fee_fixed_minor: 30, fx_fee_bp: 100 };
  it("follows spec 4.4: amount - stripe - fx - tax - cost converted at the stored rate", () => {
    const m = computeMargin(10_000, eur, 5_000, { mode: "none", rateBp: 0 });
    expect(m.stripeFeeMinor).toBe(290 + 30); // 2.9% of 100.00 = 2.90, + 0.30
    expect(m.fxFeeMinor).toBe(100);
    expect(m.costMinor).toBe(4_500); // US$50.00 x 0.9
    expect(m.marginMinor).toBe(10_000 - 320 - 100 - 4_500);
    expect(m.marginBp).toBe(Math.floor((m.marginMinor! * 10_000) / 10_000));
    expect(m.marginUsdMinor).toBe(toUsdMinor(m.marginMinor!, 900_000));
  });
  it("rounds percentage fees UP and subtracts inclusive tax", () => {
    const m = computeMargin(999, { rate_micro: 1_000_000, stripe_fee_bp: 175, stripe_fee_fixed_minor: null, fx_fee_bp: null }, 100, { mode: "gst_inclusive", rateBp: 1000 });
    expect(m.stripeFeeMinor).toBe(Math.ceil((999 * 175) / 10_000));
    expect(m.taxMinor).toBe(Math.floor((999 * 1000) / 11_000));
  });
  it("has a null margin without a cost, and never uses floats for money", () => {
    const m = computeMargin(1000, eur, null, { mode: "none", rateBp: 0 });
    expect(m).toMatchObject({ costMinor: null, marginMinor: null, marginBp: null });
    for (const v of Object.values(computeMargin(12_345, eur, 777, { mode: "none", rateBp: 0 }))) expect(Number.isInteger(v)).toBe(true);
  });
  it("converts back to USD with integer maths, sign-safe", () => {
    expect(toUsdMinor(9000, 900_000)).toBe(10_000);
    expect(toUsdMinor(-9000, 900_000)).toBe(-10_000);
    expect(toUsdMinor(5, 0)).toBe(0);
  });
});

describe("currencies", () => {
  it("lists every currency (enabled or not) with stale flag, default and base markers", async () => {
    h.db.raw.exec("UPDATE brand_currencies SET rate_updated_at = datetime('now', '-30 days') WHERE currency = 'AUD'");
    const items = (await h.call("GET", "/api/admin/currencies")).body.items;
    expect(items.map((c: any) => c.currency)).toEqual(["AUD", "GBP", "NZD", "USD"]);
    const usd = items.find((c: any) => c.currency === "USD");
    expect(usd).toMatchObject({ isBase: true, isDefault: true, enabled: true, rateStale: false });
    expect(items.find((c: any) => c.currency === "AUD")).toMatchObject({ rateStale: true, stripeFeeBp: 165, stripeFeeFixedMinor: 30 });
  });

  it("creates and updates a currency (owner only) without repricing, bumping the version and writing audit", async () => {
    const body = { symbol: "E", rateMicro: 900_000, roundStepMinor: 100, roundEndingMinor: 1, stripeFeeBp: 290, fxFeeBp: 100, countries: ["DE", "FR"] };
    expect((await h.call("PUT", "/api/admin/currencies/EUR", { as: "staff", body })).status).toBe(403);
    const before = h.version();
    const r = await h.call("PUT", "/api/admin/currencies/EUR", { body });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ repriceNeeded: true, currency: { currency: "EUR", rateMicro: 900_000, countries: ["DE", "FR"], enabled: true } });
    expect(price("var_go_max", "EUR")).toBeUndefined(); // saving settings does not reprice
    expect(h.version()).toBe(before + 1);
    expect(h.audit("currency.create")).toHaveLength(1);
    const up = await h.call("PUT", "/api/admin/currencies/EUR", { body: { stripeFeeBp: 300 } });
    expect(up.body.repriceNeeded).toBe(false);
    expect(h.audit("currency.update")).toHaveLength(1);
    // no-op save: no extra audit row or version bump
    const v = h.version();
    await h.call("PUT", "/api/admin/currencies/EUR", { body: { stripeFeeBp: 300 } });
    expect(h.version()).toBe(v);
  });

  it("validates: new currency needs symbol+rate, base rate is fixed, default cannot be disabled, ending < step", async () => {
    expect((await h.call("PUT", "/api/admin/currencies/EUR", { body: { symbol: "E" } })).status).toBe(400);
    expect((await h.call("PUT", "/api/admin/currencies/eur", { body: { symbol: "E", rateMicro: 1 } })).status).toBe(400);
    expect((await h.call("PUT", "/api/admin/currencies/USD", { body: { rateMicro: 2_000_000 } })).body.error).toBe("base_currency_rate_fixed");
    expect((await h.call("PUT", "/api/admin/currencies/USD", { body: { enabled: false } })).status).toBe(409);
    expect((await h.call("PUT", "/api/admin/currencies/AUD", { body: { roundStepMinor: 100, roundEndingMinor: 100 } })).status).toBe(400);
    expect((await h.call("PUT", "/api/admin/currencies/AUD", { body: { rateMicro: 1.5 } })).status).toBe(400);
    expect((await h.call("PUT", "/api/admin/currencies/AUD", { body: { bogus: 1 } })).status).toBe(400);
  });
});

describe("rate-change preview and apply", () => {
  beforeEach(async () => {
    await h.call("PUT", "/api/admin/currencies/EUR", { body: { symbol: "E", rateMicro: 900_000, stripeFeeBp: 290 } });
    for (let i = 0; i < 20; i++) await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { sku: `BULK-${String(i).padStart(2, "0")}`, title: `B${i}`, baseUsdMinor: 1000 + i * 100 } });
  });

  it("previews what would change for a what-if rate, without writing anything", async () => {
    const before = h.db.count("variant_prices");
    const r = await h.call("GET", "/api/admin/pricing/preview?currency=EUR&rateMicro=1000000&limit=5");
    expect(r.status).toBe(200);
    expect(r.body.settings).toEqual({ rateMicro: 1_000_000, roundStepMinor: 100, roundEndingMinor: 1 });
    expect(r.body.items).toHaveLength(5);
    expect(r.body.nextCursor).toBeTruthy();
    const item = r.body.items[0];
    expect(item).toMatchObject({ mode: "auto", change: "changed" });
    expect(item.newMinor).toBeGreaterThan(item.nowMinor);
    expect(h.db.count("variant_prices")).toBe(before);
    // Manual prices are reported as unchanged.
    const aud = (await h.call("GET", "/api/admin/pricing/preview?currency=AUD&rateMicro=2000000&limit=40")).body;
    expect(aud.items.find((i: any) => i.sku === "RM-GO-MAX")).toMatchObject({ change: "manual_unchanged", mode: "manual" });
    expect(aud.summary.manualUnchanged).toBe(3);
    // a no-change preview
    const same = (await h.call("GET", "/api/admin/pricing/preview?currency=EUR&limit=40")).body;
    expect(same.summary.changed).toBe(0);
    expect((await h.call("GET", "/api/admin/pricing/preview?currency=XXX")).status).toBe(404);
    expect((await h.call("GET", "/api/admin/pricing/preview")).status).toBe(400);
    expect((await h.call("GET", "/api/admin/pricing/preview?currency=USD&rateMicro=2000000")).body.error).toBe("base_currency_rate_fixed");
  });

  it("applies in pages: saves settings first, then reprices with the existing engine and writes history", async () => {
    expect((await h.call("POST", "/api/admin/pricing/apply-rate-change", { as: "staff", body: { currency: "EUR", rateMicro: 1_000_000 } })).status).toBe(403);
    const before = h.version();
    let res = (await h.call("POST", "/api/admin/pricing/apply-rate-change", { body: { currency: "EUR", rateMicro: 1_000_000 } })).body;
    expect(res.settingsApplied).toBe(true);
    expect(res.processedVariants).toBe(15);
    expect(res.nextCursor).toBeTruthy();
    let pages = 1;
    while (res.nextCursor) {
      res = (await h.call("POST", "/api/admin/pricing/apply-rate-change", { body: { currency: "EUR", cursor: res.nextCursor } })).body;
      expect(res.settingsApplied).toBe(false);
      pages++;
    }
    expect(pages).toBe(2); // 23 variants
    expect(h.version()).toBeGreaterThan(before);
    // base 13299 at rate 1.0 -> 132.99 stays 132.99 (already x.99)
    expect(price("var_go_max", "EUR")?.a).toBe(13299);
    expect(price("var_go_max", "AUD")?.m).toBe("manual");
    const hist = h.db.raw.prepare("SELECT COUNT(*) AS n FROM price_history WHERE currency = 'EUR' AND actor = 'owner@example.com'").get() as { n: number };
    expect(hist.n).toBeGreaterThan(20);
    expect((await h.call("POST", "/api/admin/pricing/apply-rate-change", { body: { currency: "EUR", cursor: "###" } })).status).toBe(400);
  });
});

describe("pricing rule", () => {
  it("defaults, updates (owner only) and clears the markup", async () => {
    expect((await h.call("GET", "/api/admin/pricing/rule")).body).toEqual({ marginFloorBp: 2000, markupBp: null });
    expect((await h.call("PUT", "/api/admin/pricing/rule", { as: "staff", body: { marginFloorBp: 1500 } })).status).toBe(403);
    expect((await h.call("PUT", "/api/admin/pricing/rule", { body: { marginFloorBp: 1500, markupBp: 17500 } })).body).toEqual({ marginFloorBp: 1500, markupBp: 17500 });
    expect((await h.call("PUT", "/api/admin/pricing/rule", { body: { markupBp: null } })).body).toEqual({ marginFloorBp: 1500, markupBp: null });
    expect((await h.call("PUT", "/api/admin/pricing/rule", { body: { marginFloorBp: 10000 } })).status).toBe(400);
    expect(h.audit("pricing.rule")).toHaveLength(2);
  });

  it("suggests a base price from cost x markup in the variant payload", async () => {
    await h.call("PUT", "/api/admin/pricing/rule", { body: { markupBp: 20000 } });
    const v = (await h.call("GET", "/api/admin/products/prd_go_max/variants")).body.variants[0];
    expect(v.suggestedBaseUsdMinor).toBe(16299); // cost 81.23 x 2.00 = 162.46 -> rounds up to 162.99
  });
});

describe("margin report", () => {
  it("lists one row per variant and currency with converted values, sorted by margin ascending with nulls last", async () => {
    h.db.raw.exec("DELETE FROM variant_sources WHERE variant_id = 'var_go_ultra'");
    const r = (await h.call("GET", "/api/admin/reports/margin")).body;
    expect(r.floorBp).toBe(2000);
    expect(r.items).toHaveLength(6); // 3 variants x (USD, AUD)
    const withMargin = r.items.filter((i: any) => i.marginBp !== null);
    expect(withMargin.map((i: any) => i.marginBp)).toEqual([...withMargin.map((i: any) => i.marginBp)].sort((a: number, b: number) => a - b));
    expect(r.items.slice(-2).every((i: any) => i.marginBp === null && i.costUsdMinor === null && i.belowFloor === false)).toBe(true);
    const row = r.items.find((i: any) => i.sku === "RM-GO-MAX" && i.currency === "AUD");
    expect(row).toMatchObject({ amountMinor: 19999, costUsdMinor: 8123, supplierName: "DSers (AliExpress)", productTitle: expect.any(String) });
    expect(row.amountUsdMinor).toBe(toUsdMinor(19999, 1_509_500));
    // converted cost: 81.23 x 1.5095 = 122.62 (A$)
    expect(row.stripeFeeMinor).toBe(Math.ceil((19999 * 165) / 10_000) + 30);
    expect(row.marginMinor).toBe(19999 - row.stripeFeeMinor - row.fxFeeMinor - row.taxMinor - 12262);
  });

  it("filters by currency and below-floor, sorts by price/sku/product, pages with a cursor", async () => {
    await h.call("PUT", "/api/admin/pricing/rule", { body: { marginFloorBp: 6000 } });
    const below = (await h.call("GET", "/api/admin/reports/margin?belowFloor=1&currency=USD")).body;
    expect(below.items.every((i: any) => i.currency === "USD" && i.belowFloor)).toBe(true);
    expect(below.floorBp).toBe(6000);
    expect((await h.call("GET", "/api/admin/reports/margin?floorBp=9000&belowFloor=1")).body.items).toHaveLength(6);
    const byPrice = (await h.call("GET", "/api/admin/reports/margin?sort=price&dir=desc&currency=USD")).body.items.map((i: any) => i.amountUsdMinor);
    expect(byPrice).toEqual([...byPrice].sort((a: number, b: number) => b - a));
    const bySku = (await h.call("GET", "/api/admin/reports/margin?sort=sku&currency=USD")).body.items.map((i: any) => i.sku);
    expect(bySku).toEqual([...bySku].sort());
    const p1 = (await h.call("GET", "/api/admin/reports/margin?limit=4")).body;
    expect(p1.items).toHaveLength(4);
    const p2 = (await h.call("GET", `/api/admin/reports/margin?limit=4&cursor=${encodeURIComponent(p1.nextCursor)}`)).body;
    expect(p2.items).toHaveLength(2);
    expect(p2.nextCursor).toBeNull();
    const ids = new Set([...p1.items, ...p2.items].map((i: any) => `${i.variantId}|${i.currency}`));
    expect(ids.size).toBe(6);
    expect((await h.call("GET", "/api/admin/reports/margin?sort=nope")).status).toBe(400);
    expect((await h.call("GET", "/api/admin/reports/margin?currency=GBP")).status).toBe(400); // disabled
  });
});

describe("suppliers, sources and the no-source report", () => {
  it("manages suppliers; delete is refused while sources use them", async () => {
    const s = (await h.call("POST", "/api/admin/suppliers", { as: "staff", body: { name: "Local stock", kind: "manual", notes: "We ship it" } })).body;
    expect(s).toMatchObject({ name: "Local stock", kind: "manual", active: true, sourceCount: 0, productCount: 0 });
    expect((await h.call("PATCH", `/api/admin/suppliers/${s.id}`, { body: { notes: "Updated", active: false } })).body).toMatchObject({ notes: "Updated", active: false });
    const list = (await h.call("GET", "/api/admin/suppliers")).body.items;
    expect(list.find((x: any) => x.id === "sup_dsers")).toMatchObject({ sourceCount: 3, productCount: 3 });
    expect((await h.call("DELETE", "/api/admin/suppliers/sup_dsers")).body.error).toBe("in_use");
    expect((await h.call("DELETE", `/api/admin/suppliers/${s.id}`)).body).toEqual({ ok: true });
    expect((await h.call("DELETE", `/api/admin/suppliers/${s.id}`)).status).toBe(404);
    expect((await h.call("POST", "/api/admin/suppliers", { body: { name: "", kind: "x" } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/suppliers", { body: { name: "A", kind: "Bad Kind" } })).status).toBe(400);
    expect(h.audit("supplier.create")).toHaveLength(1);
  });

  it("creates, updates and deletes variant sources; one source per priority; costs are integers; no version bump", async () => {
    const before = h.version();
    const src = await h.call("POST", "/api/admin/variants/var_go_max/sources", { body: { supplierId: "sup_dsers", unitCostUsdMinor: 7000, shipCostUsdMinor: 300, supplierUrl: "example.com/item/1", supplierSku: "S-1", priority: 2 } });
    expect(src.status).toBe(200);
    expect(src.body).toMatchObject({ supplierName: "DSers (AliExpress)", unitCostUsdMinor: 7000, shipCostUsdMinor: 300, priority: 2, supplierUrl: "https://example.com/item/1", supplierSku: "S-1" });
    expect((await h.call("POST", "/api/admin/variants/var_go_max/sources", { body: { supplierId: "sup_dsers", unitCostUsdMinor: 1, priority: 2 } })).body.error).toBe("priority_taken");
    expect((await h.call("POST", "/api/admin/variants/var_go_max/sources", { body: { supplierId: "ghost", unitCostUsdMinor: 1, priority: 3 } })).body.error).toBe("supplier_not_found");
    expect((await h.call("POST", "/api/admin/variants/var_go_max/sources", { body: { supplierId: "sup_dsers", unitCostUsdMinor: 1.5, priority: 3 } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/variants/var_go_max/sources", { body: { supplierId: "sup_dsers", unitCostUsdMinor: 1, priority: 3, supplierUrl: "javascript:alert(1)" } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/variants/nope/sources", { body: { supplierId: "sup_dsers", unitCostUsdMinor: 1 } })).status).toBe(404);
    expect((await h.call("GET", "/api/admin/variants/var_go_max/sources")).body.items.map((s: any) => s.priority)).toEqual([1, 2]);
    // The primary (priority 1) drives margin: change it and the matrix moves.
    const primary = "src_go_max_1";
    const m1 = (await h.call("GET", "/api/admin/products/prd_go_max/variants")).body.variants[0].prices.USD.marginBp;
    await h.call("PATCH", `/api/admin/sources/${primary}`, { body: { unitCostUsdMinor: 4000 } });
    const m2 = (await h.call("GET", "/api/admin/products/prd_go_max/variants")).body.variants[0].prices.USD.marginBp;
    expect(m2).toBeGreaterThan(m1);
    expect((await h.call("PATCH", `/api/admin/sources/${src.body.id}`, { body: { priority: 1 } })).body.error).toBe("priority_taken");
    expect((await h.call("DELETE", `/api/admin/sources/${src.body.id}`)).body).toEqual({ ok: true });
    expect((await h.call("PATCH", "/api/admin/sources/nope", { body: { notes: "x" } })).status).toBe(404);
    expect(h.version()).toBe(before); // costs are not public data
    expect(h.audit("source.create")).toHaveLength(1);
    expect(h.audit("source.update")).toHaveLength(1);
  });

  it("reports variants without a source, with a keyset cursor and a status filter", async () => {
    await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { sku: "NS-1", title: "No source 1", baseUsdMinor: 1000 } });
    await h.call("POST", "/api/admin/products/prd_go_max/variants", { body: { sku: "NS-2", title: "No source 2", baseUsdMinor: 1000 } });
    const p1 = (await h.call("GET", "/api/admin/reports/variants-without-source?limit=1")).body;
    expect(p1.items).toHaveLength(1);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = (await h.call("GET", `/api/admin/reports/variants-without-source?limit=5&cursor=${encodeURIComponent(p1.nextCursor)}`)).body;
    expect([...p1.items, ...p2.items].map((i: any) => i.sku).sort()).toEqual(["NS-1", "NS-2"]);
    expect(p1.items[0]).toMatchObject({ productId: "prd_go_max", productStatus: "draft" });
    expect((await h.call("GET", "/api/admin/reports/variants-without-source?status=active")).body.items).toHaveLength(0);
  });
});
