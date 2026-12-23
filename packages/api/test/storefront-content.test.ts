import { describe, expect, it } from "vitest";
import {
  AnnouncementSchema,
  CONTENT_DEFAULTS,
  CONTENT_KEYS,
  CONTENT_SCHEMAS,
  DEFAULT_ANNOUNCEMENT,
  DEFAULT_FOOTER,
  DEFAULT_HOME_SECTIONS,
  DEFAULT_MARQUEE,
  DEFAULT_POLICY_COPY,
  DEFAULT_TRUST_STRIP,
  FooterSchema,
  HomeSectionsSchema,
  MarqueeSchema,
  PolicyCopySchema,
  SafeUrlSchema,
  TrustStripSchema,
  loadContentBlock,
  loadContentBlocks,
  parseContentBlock,
} from "../src/content/schemas.ts";
import { buildSiteContext, loadStoreBase, resolveCurrency } from "../src/services/storefront-context.ts";
import { makeHarness, setBlock } from "./storefront-harness.ts";

describe("content block schemas and defaults", () => {
  it("exports the six keys and every default validates against its own schema", () => {
    expect([...CONTENT_KEYS].sort()).toEqual(["announcement", "footer", "home_sections", "marquee", "policy_copy", "trust_strip"]);
    expect(MarqueeSchema.safeParse(DEFAULT_MARQUEE).success).toBe(true);
    expect(AnnouncementSchema.safeParse(DEFAULT_ANNOUNCEMENT).success).toBe(true);
    expect(HomeSectionsSchema.safeParse(DEFAULT_HOME_SECTIONS).success).toBe(true);
    expect(FooterSchema.safeParse(DEFAULT_FOOTER).success).toBe(true);
    expect(TrustStripSchema.safeParse(DEFAULT_TRUST_STRIP).success).toBe(true);
    for (const key of CONTENT_KEYS) if (key !== "policy_copy") expect(CONTENT_SCHEMAS[key].safeParse(CONTENT_DEFAULTS[key]).success).toBe(true);
  });

  it("the built-in policy copy promises nothing", () => {
    expect(Object.values(DEFAULT_POLICY_COPY).every((v) => v === "")).toBe(true);
    const text = JSON.stringify(CONTENT_DEFAULTS);
    for (const promise of [/month warranty/i, /\d+[ -](day|month|year)/i, /business days/i, /shipping (is )?included/i, /free/i, /faulty/i, /tracking number/i]) expect(text).not.toMatch(promise);
  });

  it("default content never makes a claim we may not make", () => {
    const text = JSON.stringify(CONTENT_DEFAULTS).toLowerCase();
    for (const banned of [/\bsale\b/, /% off/, /best seller/, /\blimited\b/, /\brating/, /\breviews?\b/, /free shipping on orders over/, /preloaded/, /compare/]) expect(text).not.toMatch(banned);
  });

  it("the default footer disclaimer carries a placeholder, not a store name", () => {
    expect(DEFAULT_FOOTER.disclaimer).toContain("{storeName}");
  });

  it("the marquee refuses SALE / % OFF text unless genuineSale is set", () => {
    for (const item of ["SALE NOW ON", "20% OFF", "20 % off", "Clearance", "big discount"]) {
      expect(MarqueeSchema.safeParse({ items: [item] }).success, item).toBe(false);
      expect(MarqueeSchema.safeParse({ items: [item], genuineSale: true }).success, item).toBe(true);
    }
    expect(MarqueeSchema.safeParse({ items: ["12-MONTH WARRANTY", "PRESS START"] }).success).toBe(true);
    // "Assale" style words must not trip the guard.
    expect(MarqueeSchema.safeParse({ items: ["VISUALISE"] }).success).toBe(true);
  });

  it("links must be site paths, https or mailto", () => {
    for (const ok of ["/collections/all", "https://example.com/x", "mailto:a@example.com", "tel:+61255500000", "tel:+61 2 5550 0000"]) expect(SafeUrlSchema.safeParse(ok).success, ok).toBe(true);
    for (const bad of ["javascript:alert(1)", "//evil.example", "data:text/html,x", "http://insecure.example", "/\\evil", "ftp://x", "relative/path", " ", "", "tel:", "tel:abc", "tel:+61;rm"]) expect(SafeUrlSchema.safeParse(bad).success, bad).toBe(false);
  });

  it("home sections: rejects unknown types, duplicate ids and bad links", () => {
    expect(HomeSectionsSchema.safeParse({ sections: [{ id: "a", type: "nope", data: {} }] }).success).toBe(false);
    expect(HomeSectionsSchema.safeParse({ sections: [{ id: "a", type: "trust_strip", data: {} }, { id: "a", type: "trust_strip", data: {} }] }).success).toBe(false);
    expect(HomeSectionsSchema.safeParse({ sections: [{ id: "h", type: "hero", data: { headline: "x", primaryCta: { label: "Go", url: "javascript:alert(1)" } } }] }).success).toBe(false);
    expect(HomeSectionsSchema.safeParse({ sections: [{ id: "h", type: "hero", data: { headline: "x", primaryCta: { label: "Go", url: "/collections/all" } } }] }).success).toBe(true);
  });

  it("hero background settings: optional, bounded, and only known effects", () => {
    const hero = (data: Record<string, unknown>) => HomeSectionsSchema.safeParse({ sections: [{ id: "h", type: "hero", data: { headline: "x", ...data } }] });
    const parsed = hero({});
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.sections[0]!.data).toMatchObject({ backgroundMode: null, backgroundOverlay: null, effects: null });
    expect(hero({ backgroundMode: "image", backgroundOverlay: 90, effects: ["coins", "vignette", "dots"] }).success).toBe(true);
    expect(hero({ backgroundOverlay: 91 }).success).toBe(false);
    expect(hero({ backgroundOverlay: -1 }).success).toBe(false);
    expect(hero({ backgroundOverlay: 12.5 }).success).toBe(false);
    expect(hero({ backgroundMode: "video" }).success).toBe(false);
    expect(hero({ effects: ["fireworks"] }).success).toBe(false);
  });

  it("video band height and poster focus: optional and limited to the known choices", () => {
    const feat = (data: Record<string, unknown>) => HomeSectionsSchema.safeParse({ sections: [{ id: "f", type: "feature", data }] });
    const parsed = feat({ youtubeId: "dQw4w9WgXcQ" });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.sections[0]!.data).toMatchObject({ height: null, focus: null });
    for (const height of ["short", "standard", "tall", "screen"]) expect(feat({ height }).success, height).toBe(true);
    for (const focus of ["center", "top", "bottom"]) expect(feat({ focus }).success, focus).toBe(true);
    expect(feat({ height: "huge" }).success).toBe(false);
    expect(feat({ focus: "left" }).success).toBe(false);
  });

  it("parseContentBlock falls back to the default for missing, unparsable and invalid values", () => {
    expect(parseContentBlock("marquee", null)).toBe(DEFAULT_MARQUEE);
    expect(parseContentBlock("marquee", "")).toBe(DEFAULT_MARQUEE);
    expect(parseContentBlock("marquee", "{not json")).toBe(DEFAULT_MARQUEE);
    expect(parseContentBlock("marquee", JSON.stringify({ items: ["SALE"] }))).toBe(DEFAULT_MARQUEE);
    expect(parseContentBlock("policy_copy", JSON.stringify({ dispatch: "x" }))).toBe(DEFAULT_POLICY_COPY);
    expect(parseContentBlock("marquee", JSON.stringify({ items: ["PRESS START"] })).items).toEqual(["PRESS START"]);
  });

  it("loadContentBlock / loadContentBlocks read D1 per brand and fall back", async () => {
    const h = makeHarness();
    expect(await loadContentBlock(h.env, "marquee")).toBe(DEFAULT_MARQUEE);
    setBlock(h.db, "marquee", { items: ["ONE", "TWO"], speedSeconds: 20 });
    setBlock(h.db, "announcement", "garbage");
    const m = await loadContentBlock(h.env, "marquee");
    expect(m.items).toEqual(["ONE", "TWO"]);
    expect(m.speedSeconds).toBe(20);
    const all = await loadContentBlocks(h.env);
    expect(all.announcement).toBe(DEFAULT_ANNOUNCEMENT);
    expect(all.marquee.items).toEqual(["ONE", "TWO"]);
    // another brand's row is never read
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@other.test')");
    h.db.raw.exec(`INSERT INTO content_blocks (brand_id, key, value_json) VALUES (2, 'marquee', '{"items":["OTHER"]}')`);
    expect((await loadContentBlock(h.env, "marquee")).items).toEqual(["ONE", "TWO"]);
  });
});

describe("currency choice", () => {
  async function base() {
    const h = makeHarness();
    const b = (await loadStoreBase(h.env))!;
    return { h, b };
  }
  const input = (o: Partial<Parameters<typeof resolveCurrency>[1]>) => o;

  it("the visitor country picks the currency; ?currency= is a non-sticky override; otherwise the brand default", async () => {
    const { b } = await base();
    expect(b.currencies.map((c) => c.currency)).toEqual(["AUD", "USD"]); // NZD and GBP are disabled in the seed
    expect(resolveCurrency(b, input({ query: "AUD", country: "US" })).currency).toBe("AUD");
    expect(resolveCurrency(b, input({ query: null, country: "US" })).currency).toBe("USD");
    expect(resolveCurrency(b, input({ country: "AU" })).currency).toBe("AUD");
    expect(resolveCurrency(b, input({ country: "au" })).currency).toBe("AUD");
    expect(resolveCurrency(b, input({ country: "FR" })).currency).toBe("USD");
    expect(resolveCurrency(b, input({})).currency).toBe("USD");
    expect(resolveCurrency(b, input({ query: "AUD" })).source).toBe("query");
    expect(resolveCurrency(b, input({ country: "AU" })).source).toBe("country");
    expect(resolveCurrency(b, input({})).source).toBe("default");
  });

  it("only enabled currencies are ever chosen; junk falls through", async () => {
    const { b } = await base();
    expect(resolveCurrency(b, input({ query: "NZD", country: "AU" })).currency).toBe("AUD"); // disabled query ignored, country used
    expect(resolveCurrency(b, input({ query: "GBP" })).currency).toBe("USD");
    expect(resolveCurrency(b, input({ query: "../x", country: "!!" })).currency).toBe("USD");
    expect(resolveCurrency(b, input({ query: "aud" })).currency).toBe("AUD"); // case-insensitive
    expect(resolveCurrency(b, input({ country: "NZ" })).currency).toBe("USD"); // NZD disabled: default, not NZD
  });

  it("the symbol comes from the currency row", async () => {
    const { b } = await base();
    expect(resolveCurrency(b, input({ query: "AUD" })).symbol).toBe("A$");
  });

  it("a store with no enabled currency still resolves (renders, lists nothing)", async () => {
    const { h } = await base();
    h.db.raw.exec("UPDATE brand_currencies SET enabled = 0");
    const res = await h.site("/", { useCache: false });
    expect(res.status).toBe(200);
  });
});

describe("site context", () => {
  it("builds the store block, nav, footer and policy from the database", async () => {
    const h = makeHarness();
    h.db.raw.exec("UPDATE brands SET name = 'Acme Shop', support_email = 'help@acme.test'");
    const base = (await loadStoreBase(h.env))!;
    const { ctx } = buildSiteContext(base, { url: new URL("https://shop.test/products/x"), country: "AU" });
    expect(ctx.store.name).toBe("Acme Shop");
    expect(ctx.store.supportEmail).toBe("help@acme.test");
    expect(ctx.store.currencies.map((c) => c.currency)).toEqual(["AUD", "USD"]);
    expect(ctx.currency).toBe("AUD");
    expect(ctx.visitorCountry).toBe("AU");
    expect(ctx.canonicalUrl).toBe("https://shop.example/products/x"); // brands.domain, not the request host
    expect(ctx.assetBase).toBe("/s");
    expect(ctx.mediaBase).toBe("/media");
    expect(ctx.policy).toEqual(DEFAULT_POLICY_COPY);
    expect(ctx.footer.disclaimer).toContain("Acme Shop is not affiliated with them");
    expect(ctx.footer.disclaimer).not.toContain("{storeName}");
    expect(ctx.preview).toBe(false);
  });

  it("derives header and footer navigation from collections and policy pages when nav_items is empty", async () => {
    const h = makeHarness();
    h.db.raw.exec(
      "INSERT INTO pages (id, brand_id, slug, title, kind, body_md) VALUES ('pg1', 1, 'shipping-policy', 'Shipping policy', 'policy', 'x'), ('pg2', 1, 'privacy-policy', 'Privacy policy', 'policy', 'x'), ('pg3', 1, 'draft-policy', 'Draft', 'policy', 'x');" +
        "UPDATE pages SET published = 0 WHERE id = 'pg3'",
    );
    const base = (await loadStoreBase(h.env))!;
    const { ctx } = buildSiteContext(base, { url: new URL("https://shop.test/"), country: null });
    expect(ctx.nav.header.map((l) => l.url)).toEqual(["/collections/handhelds", "/collections/loot", "/track", "/contact"]);
    const cols = Object.fromEntries(ctx.footer.columns.map((c) => [c.title, c.links.map((l) => l.url)]));
    expect(cols["Shop"]).toEqual(["/collections/handhelds", "/collections/loot"]);
    expect(cols["Support"]).toContain("/policies/shipping-policy");
    expect(cols["Legal"]).toEqual(["/policies/privacy-policy"]);
    expect(JSON.stringify(ctx.footer)).not.toContain("draft-policy");
  });

  it("links published pages of type Page from the footer, under /pages/", async () => {
    const h = makeHarness();
    h.db.raw.exec(
      "INSERT INTO pages (id, brand_id, slug, title, kind, body_md) VALUES ('pg1', 1, 'about-us', 'About us', 'page', ''), ('pg2', 1, 'size-guide', 'Size guide', 'page', ''), ('pg3', 1, 'hidden-page', 'Hidden', 'page', '');" +
        "UPDATE pages SET published = 0 WHERE id = 'pg3'",
    );
    const base = (await loadStoreBase(h.env))!;
    const { ctx } = buildSiteContext(base, { url: new URL("https://shop.test/"), country: null });
    const cols = Object.fromEntries(ctx.footer.columns.map((c) => [c.title, c.links.map((l) => l.url)]));
    expect(cols["Support"]).toContain("/pages/about-us");
    expect(cols["Legal"]).toEqual(["/pages/size-guide"]);
    expect(JSON.stringify(ctx.footer)).not.toContain("hidden-page");
  });

  it("uses nav_items when the admin has set them", async () => {
    const h = makeHarness();
    h.db.raw.exec("INSERT INTO nav_items (id, brand_id, menu, label, url, sort_order) VALUES ('n2', 1, 'header', 'Second', '/b', 2), ('n1', 1, 'header', 'First', '/a', 1), ('n3', 1, 'footer', 'Foot', '/f', 1)");
    const base = (await loadStoreBase(h.env))!;
    const { ctx } = buildSiteContext(base, { url: new URL("https://shop.test/"), country: null });
    expect(ctx.nav.header).toEqual([{ label: "First", url: "/a" }, { label: "Second", url: "/b" }]);
    expect(ctx.nav.footer).toEqual([{ label: "Foot", url: "/f" }]);
  });

  it("marquee and announcement are null when off or empty, and carry admin values when on", async () => {
    const h = makeHarness();
    let base = (await loadStoreBase(h.env))!;
    let ctx = buildSiteContext(base, { url: new URL("https://shop.test/"), country: null }).ctx;
    expect(ctx.marquee).toBeNull(); // the built-in ticker is off: it would have to make claims
    setBlock(h.db, "marquee", { enabled: true, items: ["X", "Y"] });
    (await import("../src/services/storefront-context.ts")).resetStoreBaseMemo(h.env);
    ctx = buildSiteContext((await loadStoreBase(h.env))!, { url: new URL("https://shop.test/"), country: null }).ctx;
    expect(ctx.marquee?.items).toEqual(["X", "Y"]);
    expect(ctx.announcement).toBeNull();
    setBlock(h.db, "marquee", { enabled: false, items: ["X"] });
    setBlock(h.db, "announcement", { enabled: true, text: "Back in stock", url: "/collections/all" });
    const { resetStoreBaseMemo } = await import("../src/services/storefront-context.ts");
    resetStoreBaseMemo(h.env);
    base = (await loadStoreBase(h.env))!;
    ctx = buildSiteContext(base, { url: new URL("https://shop.test/"), country: null }).ctx;
    expect(ctx.marquee).toBeNull();
    expect(ctx.announcement).toEqual({ enabled: true, text: "Back in stock", url: "/collections/all" });
  });

  it("visitorCountry is only reported for countries the store ships to", async () => {
    const h = makeHarness();
    const base = (await loadStoreBase(h.env))!;
    const at = (country: string | null) => buildSiteContext(base, { url: new URL("https://shop.test/"), country }).ctx.visitorCountry;
    expect(at("US")).toBe("US");
    expect(at("us")).toBe("US");
    expect(at("FR")).toBeNull();
    expect(at("??")).toBeNull();
    expect(at(null)).toBeNull();
  });

  it("flags visitors from a country the store does not ship to, and keys the page cache for them", async () => {
    const h = makeHarness();
    const base = (await loadStoreBase(h.env))!;
    const at = (country: string | null) => buildSiteContext(base, { url: new URL("https://shop.test/"), country });
    expect(at("FR").ctx.outsideMarkets).toBe(true);
    expect(at("fr").cacheCountry).toBe("OUT");
    expect(at("US").cacheCountry).toBe("US");
    expect(at("US").ctx.outsideMarkets).toBe(false);
    expect(at("XX").ctx.outsideMarkets).toBe(false);
    expect(at("??").ctx.outsideMarkets).toBe(false);
    expect(at(null).ctx.outsideMarkets).toBe(false);
  });

  it("memoises the store base so repeat pages do not re-read D1", async () => {
    const h = makeHarness();
    const first = await loadStoreBase(h.env);
    h.db.raw.exec("UPDATE brands SET name = 'Changed'");
    expect((await loadStoreBase(h.env))!.brand.name).toBe(first!.brand.name); // within 30 s: memo
    expect((await loadStoreBase(h.env, Date.now() + 31_000))!.brand.name).toBe("Changed");
  });
});

describe("optional delivery footnote", () => {
  it("accepts an empty footnote in policy copy", async () => {
    const { PolicyCopySchema } = await import("../src/content/schemas.ts");
    const WORDS = { dispatch: "a", deliveryFootnote: "b", warranty: "c", returns: "d", shipping: "e" };
    expect(PolicyCopySchema.safeParse({ ...WORDS, deliveryFootnote: "" }).success).toBe(true);
    const { dispatch, warranty, returns, shipping } = WORDS;
    expect(PolicyCopySchema.parse({ dispatch, warranty, returns, shipping }).deliveryFootnote).toBe("");
    expect(PolicyCopySchema.safeParse({ ...WORDS, dispatch: "" }).success).toBe(false);
  });
});
