import { describe, expect, it } from "vitest";
import { type Harness, bumpVersion, makeHarness, setBlock } from "./storefront-harness.ts";

function ldBlocks(html: string): Record<string, unknown>[] {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]!) as Record<string, unknown>);
}

function addManyProducts(h: Harness, n: number): void {
  const p = h.db.raw;
  for (let i = 0; i < n; i++) {
    const id = `prd_x${i}`;
    const slug = `bulk-${String(i).padStart(2, "0")}`;
    p.prepare("INSERT INTO products (id, brand_id, collection_id, slug, title, description_html, status, featured, sort_order) VALUES (?, 1, 'col_loot', ?, ?, '<p>x</p>', 'active', ?, ?)").run(id, slug, i % 3 === 0 ? `bulk ${i % 7} title` : `Bulk ${i % 7} Title`, i % 4 === 0 ? 1 : 0, i % 5);
    p.prepare("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, in_stock, sort_order) VALUES (?, 1, ?, ?, 'Default', 1000, 1, 1)").run(`var_x${i}`, id, `X-${i}`);
    p.prepare("INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor) VALUES (?, 1, 'USD', ?)").run(`var_x${i}`, 1000 + (i % 6) * 100);
  }
  bumpVersion(h);
}

describe("storefront pages: status codes and redirects", () => {
  it("serves the main pages as HTML", async () => {
    const h = makeHarness();
    const expected: Record<string, string> = { "/": "home", "/collections/all": "collection", "/collections/handhelds": "collection", "/products/alpha": "product", "/contact": "contact", "/checkout": "checkout", "/track": "trackForm" };
    for (const [path, name] of Object.entries(expected)) {
      const res = await h.site(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toContain("text/html");
      expect(await res.text(), path).toContain(`data-page="${name}"`);
    }
  });

  it("answers 404 through the theme, noindex and uncached, for unknown paths and slugs", async () => {
    const h = makeHarness();
    for (const path of ["/nope", "/collections/missing", "/collections/Bad_Slug", "/products/missing", "/products/draft-one", "/products/no-price", "/policies/none", "/pages/none", "/order/short", "/collections/a/b", "/products/%E0%A4%A"]) {
      const res = await h.site(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("cache-control"), path).toContain("no-store");
      expect(res.headers.get("x-robots-tag"), path).toBe("noindex");
      expect(await res.text(), path).toContain('data-page="notFound"');
    }
    expect(h.cache.puts).toBe(0);
  });

  it("passes the Stripe publishable key to /checkout only when it looks like one", async () => {
    const h = makeHarness();
    await h.site("/checkout", { useCache: false });
    expect(h.theme.last().data.stripePublishableKey).toBeNull(); // not configured: the page says checkout is not available yet
    (h.env as { STRIPE_PUBLISHABLE_KEY?: string }).STRIPE_PUBLISHABLE_KEY = "sk_test_abcdefghijklmnop"; // a secret key must never reach the page
    await h.site("/checkout", { useCache: false });
    expect(h.theme.last().data.stripePublishableKey).toBeNull();
    (h.env as { STRIPE_PUBLISHABLE_KEY?: string }).STRIPE_PUBLISHABLE_KEY = "pk_test_abcdefghijklmnop";
    await h.site("/checkout", { useCache: false });
    expect(h.theme.last().data.stripePublishableKey).toBe("pk_test_abcdefghijklmnop");
  });

  it("redirects: trailing slash, /collections, checkout cancel and the legacy /cart", async () => {
    const h = makeHarness();
    let res = await h.site("/products/alpha/?currency=AUD");
    expect([res.status, res.headers.get("location")]).toEqual([301, "/products/alpha?currency=AUD"]);
    // Never to another site: a browser reads "//evil.example" as one.
    for (const path of ["//evil.example/", "//evil.example/a/", "/\\evil.example/"]) {
      res = await h.site(path);
      expect(new URL(res.headers.get("location") ?? "/", "https://shop.test").host, path).toBe("shop.test");
    }
    res = await h.site("/collections");
    expect([res.status, res.headers.get("location")]).toEqual([301, "/collections/all"]);
    for (const path of ["/checkout/cancel", "/cart"]) {
      res = await h.site(path);
      expect([res.status, res.headers.get("location")]).toEqual([302, "/"]);
    }
  });

  it("leaves /api/* to the JSON layer and refuses writes to read-only pages", async () => {
    const h = makeHarness();
    expect((await h.site("/api/whatever")).headers.get("content-type")).toContain("application/json");
    const post = await h.site("/products/alpha", { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
    expect((await h.site("/contact", { method: "DELETE" })).status).toBe(405);
    // an unknown POST path is not ours either (the caller answers JSON 404)
    expect((await h.site("/nope", { method: "POST" })).headers.get("content-type")).toContain("application/json");
  });

  it("HEAD returns the headers without a body", async () => {
    const h = makeHarness();
    const res = await h.site("/products/alpha", { method: "HEAD" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("");
  });

  it("answers 503 (not a crash) when the brand row is missing or inactive", async () => {
    const h = makeHarness();
    h.db.raw.exec("UPDATE brands SET active = 0");
    const res = await h.site("/");
    expect(res.status).toBe(503);
  });

  it("an empty store renders every page without a 500", async () => {
    const h = makeHarness({ withCatalog: false });
    h.db.raw.exec("PRAGMA foreign_keys = OFF; DELETE FROM products; DELETE FROM collections; DELETE FROM content_blocks; DELETE FROM nav_items; DELETE FROM pages;");
    for (const path of ["/", "/collections/all", "/contact", "/track", "/checkout", "/sitemap.xml", "/robots.txt"]) expect((await h.site(path)).status, path).toBe(200);
    expect((await h.site("/products/anything")).status).toBe(404);
  });
});

describe("collections", () => {
  it("lists active, priced products only; /all and a named collection", async () => {
    const h = makeHarness();
    await h.site("/collections/all");
    const all = h.theme.last().data;
    expect(all.products.map((p: { slug: string }) => p.slug)).toEqual(["alpha", "bravo", "charlie"]); // featured first, then sort_order
    expect(all.collection).toMatchObject({ slug: "all", productCount: 3 });
    expect(all.collections.map((c: { slug: string }) => c.slug)).toEqual(["all", "handhelds", "loot"]);
    await h.site("/collections/handhelds");
    const hh = h.theme.last().data;
    expect(hh.products.map((p: { slug: string }) => p.slug)).toEqual(["alpha", "bravo"]);
    expect(hh.collection).toMatchObject({ slug: "handhelds", title: "Handhelds", productCount: 2 });
    expect(hh.nextCursor).toBeNull();
    expect(hh.sort).toBe("featured");
  });

  it("cards carry the from-price (cheapest in-stock variant), stock, image and the real badge only", async () => {
    const h = makeHarness();
    await h.site("/collections/all");
    const cards = Object.fromEntries(h.theme.last().data.products.map((p: { slug: string }) => [p.slug, p]));
    expect(cards.alpha).toMatchObject({ fromAmountMinor: 10000, inStock: true, badge: "P1", title: "Alpha <b>One</b>" });
    expect(cards.alpha.image).toMatchObject({ r2Key: "media/2026/12/a-1.webp", alt: "Alpha front" });
    expect(cards.bravo.badge).toBeNull();
    expect(cards.bravo.image).toBeNull();
    expect(cards.charlie.image).toMatchObject({ externalUrl: "https://cdn.example/c.webp" });
    await h.site("/collections/all?currency=AUD");
    expect(h.theme.last().ctx.currency).toBe("AUD");
    expect(Object.fromEntries(h.theme.last().data.products.map((p: { slug: string; fromAmountMinor: number }) => [p.slug, p.fromAmountMinor]))).toEqual({ alpha: 15099, bravo: 22599, charlie: 3999 });
  });

  it("a sold-out-only product still lists, priced at its lowest price and marked out of stock", async () => {
    const h = makeHarness();
    h.db.raw.exec("UPDATE product_variants SET in_stock = 0 WHERE product_id = 'prd_c'");
    bumpVersion(h);
    await h.site("/collections/all");
    const c = h.theme.last().data.products.find((p: { slug: string }) => p.slug === "charlie");
    expect(c).toMatchObject({ inStock: false, fromAmountMinor: 2599 });
  });

  it("sorts by price and title", async () => {
    const h = makeHarness();
    await h.site("/collections/all?sort=price_asc");
    expect(h.theme.last().data.products.map((p: { slug: string }) => p.slug)).toEqual(["charlie", "alpha", "bravo"]);
    await h.site("/collections/all?sort=price_desc");
    expect(h.theme.last().data.products.map((p: { slug: string }) => p.slug)).toEqual(["bravo", "alpha", "charlie"]);
    await h.site("/collections/all?sort=title");
    expect(h.theme.last().data.products.map((p: { slug: string }) => p.slug)).toEqual(["alpha", "bravo", "charlie"]);
    await h.site("/collections/all?sort=garbage");
    expect(h.theme.last().data.sort).toBe("featured");
  });

  for (const sort of ["featured", "price_asc", "price_desc", "title"]) {
    it(`keyset pagination walks every product exactly once (sort=${sort})`, async () => {
      const h = makeHarness();
      addManyProducts(h, 60);
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await h.site(`/collections/all?sort=${sort}${cursor ? `&cursor=${cursor}` : ""}`);
        expect(res.status).toBe(200);
        const data = h.theme.last().data;
        expect(data.products.length).toBeLessThanOrEqual(24);
        seen.push(...data.products.map((p: { slug: string }) => p.slug));
        cursor = data.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(seen.length).toBe(63);
      expect(new Set(seen).size).toBe(63);
    });
  }

  it("a pagination order is stable: price pages are non-decreasing across the cursor boundary", async () => {
    const h = makeHarness();
    addManyProducts(h, 40);
    await h.site("/collections/all?sort=price_asc");
    const first = h.theme.last().data;
    await h.site(`/collections/all?sort=price_asc&cursor=${first.nextCursor}`);
    const second = h.theme.last().data;
    const lastOfFirst = first.products[first.products.length - 1].fromAmountMinor;
    expect(second.products[0].fromAmountMinor).toBeGreaterThanOrEqual(lastOfFirst);
  });

  it("ignores a tampered cursor instead of failing, and keeps paged or re-sorted views out of the index", async () => {
    const h = makeHarness();
    for (const cursor of ["!!!", "e30", "x".repeat(500), "eyJhIjoxfQ"]) expect((await h.site(`/collections/all?cursor=${cursor}`)).status, cursor).toBe(200);
    expect(h.theme.last().data.products.length).toBe(3);
    expect(h.theme.last().data.meta.noindex).toBe(true);
    await h.site("/collections/all");
    expect(h.theme.last().data.meta.noindex).toBeUndefined();
    await h.site("/collections/all?sort=title");
    expect(h.theme.last().data.meta.noindex).toBe(true);
  });

  it("a cursor cannot be used to read draft products", async () => {
    const h = makeHarness();
    for (const c of ["eyJ4IjoxfQ", "WyJkcmFmdC1vbmUiXQ"]) await h.site(`/collections/all?cursor=${c}`);
    expect(JSON.stringify(h.theme.last().data.products)).not.toContain("draft-one");
  });
});

describe("product page", () => {
  it("builds variants, option groups, media, sanitised content and the feature blocks", async () => {
    const h = makeHarness();
    expect((await h.site("/products/alpha")).status).toBe(200);
    const d = h.theme.last().data;
    expect(d.product).toMatchObject({ slug: "alpha", subtitle: "First handheld", collection: { slug: "handhelds", title: "Handhelds" }, highlights: ["Tracked shipping"], specs: [{ label: "Screen", value: "4 inch" }] });
    expect(d.product.descriptionHtml).not.toContain("<script");
    expect(d.variants.map((v: { id: string; amountMinor: number; inStock: boolean }) => [v.id, v.amountMinor, v.inStock])).toEqual([["var_a1", 10000, true], ["var_a2", 10500, true], ["var_a3", 12000, false]]);
    expect(d.optionGroups).toEqual([{ name: "Colour", values: ["Black", "White"] }, { name: "Storage", values: ["64 GB", "128 GB"] }]);
    expect(d.media.map((m: { kind: string }) => m.kind)).toEqual(["image", "image", "video_youtube", "video_r2", "video_r2"]);
    expect(d.media[1].alt).toBe("Alpha <b>One</b> (2)"); // missing alt text falls back to the title, never empty
    expect(d.media[2].youtubeId).toBe("dQw4w9WgXcQ");
    expect(d.media[3].poster).toMatchObject({ r2Key: "media/2026/12/a-clip-poster.webp" }); // an uploaded video carries its thumbnail
    expect(d.media[4].poster).toBeNull();
    expect(d.media[0].poster ?? null).toBeNull();
    expect(d.content.faq).toEqual([{ title: "Does it work?", bodyHtml: "<p>Yes </p>" }]); // onerror image stripped
    expect(d.content.inBox).toHaveLength(1);
    expect(d.content.accordion).toHaveLength(1);
    expect(JSON.stringify(d.content)).not.toContain("Ignored"); // 'feature' content rows are not FAQ/in-box/accordion
    // Highlight cards were removed: leftover rows in feature_blocks (the seed still has some) are ignored
    expect(d.featureBlocks).toBeUndefined();
  });

  it("related products come from related_json first, then the same collection; never the product itself or a draft", async () => {
    const h = makeHarness();
    await h.site("/products/bravo");
    expect(h.theme.last().data.related.map((r: { slug: string }) => r.slug)).toEqual(["charlie"]);
    await h.site("/products/alpha");
    expect(h.theme.last().data.related.map((r: { slug: string }) => r.slug)).toEqual(["bravo"]);
    await h.site("/products/charlie");
    expect(h.theme.last().data.related.map((r: { slug: string }) => r.slug)).not.toContain("draft-one");
  });

  it("prices come from the page currency; a product with no price in it is a 404 there", async () => {
    const h = makeHarness();
    await h.site("/products/alpha?currency=AUD");
    expect(h.theme.last().data.variants.map((v: { amountMinor: number }) => v.amountMinor)).toEqual([15099, 15999, 18099]);
    h.db.raw.exec("DELETE FROM variant_prices WHERE variant_id IN ('var_c1','var_c2') AND currency = 'AUD'");
    bumpVersion(h);
    expect((await h.site("/products/charlie?currency=AUD")).status).toBe(404);
    expect((await h.site("/products/charlie?currency=USD")).status).toBe(200);
  });

  it("a collection the admin deactivated drops out of the breadcrumb but the product stays", async () => {
    const h = makeHarness();
    h.db.raw.exec("UPDATE collections SET active = 0 WHERE id = 'col_handhelds'");
    bumpVersion(h);
    expect((await h.site("/products/alpha")).status).toBe(200);
    expect(h.theme.last().data.product.collection).toBeNull();
  });

  it("uses the SEO fields when set, otherwise a plain-text description", async () => {
    const h = makeHarness();
    await h.site("/products/bravo");
    expect(h.theme.last().data.meta).toMatchObject({ title: "Bravo Two | Example Shop", description: "Bravo" });
    h.db.raw.exec("UPDATE products SET seo_title = 'Custom title', seo_description = 'Custom description' WHERE id = 'prd_b'");
    bumpVersion(h);
    await h.site("/products/bravo");
    expect(h.theme.last().data.meta).toMatchObject({ title: "Custom title", description: "Custom description" });
  });
});

describe("JSON-LD", () => {
  it("the product page carries a truthful Product + Offer and a BreadcrumbList", async () => {
    const h = makeHarness();
    const blocks = ldBlocks(await (await h.site("/products/charlie")).text());
    const product = blocks.find((b) => b["@type"] === "Product")!;
    expect(product).toMatchObject({ "@context": "https://schema.org", name: "Charlie Case", url: "https://shop.example/products/charlie" });
    // two variants: one in stock, one sold out
    const offers = product["offers"] as { "@type": string; lowPrice: string; highPrice: string; offerCount: number; offers: { price: string; priceCurrency: string; availability: string }[] };
    expect(offers["@type"]).toBe("AggregateOffer");
    expect(offers.offers.map((o) => [o.price, o.priceCurrency, o.availability])).toEqual([
      ["25.99", "USD", "https://schema.org/InStock"],
      ["25.99", "USD", "https://schema.org/OutOfStock"],
    ]);
    const crumbs = blocks.find((b) => b["@type"] === "BreadcrumbList") as { itemListElement: { position: number; name: string; item: string }[] };
    expect(crumbs.itemListElement.map((c) => [c.position, c.name, c.item])).toEqual([
      [1, "Home", "https://shop.example/"],
      [2, "Loot", "https://shop.example/collections/loot"],
      [3, "Charlie Case", "https://shop.example/products/charlie"],
    ]);
  });

  it("a single-variant product has a plain Offer, in the page currency, with shipping only as the policy supports", async () => {
    const h = makeHarness();
    setBlock(h.db, "policy_copy", { dispatch: "d", deliveryFootnote: "f", warranty: "w", returns: "r", shipping: "Shipping included" });
    const blocks = ldBlocks(await (await h.site("/products/bravo?currency=AUD")).text());
    const offer = (blocks.find((b) => b["@type"] === "Product") as { offers: Record<string, unknown> }).offers;
    expect(offer).toMatchObject({ "@type": "Offer", price: "225.99", priceCurrency: "AUD", availability: "https://schema.org/InStock" });
    expect(offer["shippingDetails"]).toMatchObject({ shippingRate: { value: "0.00", currency: "AUD" } });
    // when the policy copy no longer says shipping is included, no shipping claim is made
    setBlock(h.db, "policy_copy", { dispatch: "d", deliveryFootnote: "f", warranty: "w", returns: "r", shipping: "Flat rate shipping applies" });
    bumpVersion(h);
    const again = ldBlocks(await (await h.site("/products/bravo?currency=AUD")).text());
    expect((again.find((b) => b["@type"] === "Product") as { offers: Record<string, unknown> }).offers["shippingDetails"]).toBeUndefined();
  });

  it("never emits ratings, reviews, compare-at prices or fields we do not hold", async () => {
    const h = makeHarness();
    const text = (await Promise.all(["/", "/products/alpha", "/products/bravo", "/collections/all"].map(async (p) => (await (await h.site(p)).text())))).join("\n");
    for (const banned of ["aggregateRating", "ratingValue", "reviewCount", "\"review\"", "priceValidUntil", "gtin", "mpn", "\"brand\"", "MerchantReturnPolicy", "highPrice\":\"0", "listPrice", "compare"]) {
      expect(text, banned).not.toContain(banned);
    }
  });

  it("home carries Organization and WebSite; the collection a BreadcrumbList", async () => {
    const h = makeHarness();
    const home = ldBlocks(await (await h.site("/")).text());
    expect(home.map((b) => b["@type"])).toEqual(["Organization", "WebSite"]);
    expect(home[0]).toMatchObject({ name: "Example Shop", url: "https://shop.example/", contactPoint: { email: "hello@shop.example" } });
    const col = ldBlocks(await (await h.site("/collections/handhelds")).text());
    expect(col.map((b) => b["@type"])).toEqual(["BreadcrumbList"]);
  });

  it("a hostile product title cannot break out of the script block", async () => {
    const h = makeHarness();
    h.db.raw.exec(`UPDATE products SET title = '</script><img src=x onerror=alert(1)>', description_html = '<p>a</p>' WHERE id = 'prd_b'`);
    bumpVersion(h);
    const html = await (await h.site("/products/bravo")).text();
    expect(html).not.toContain("</script><img");
    expect(html.match(/<script/g)?.length).toBe(html.match(/<\/script>/g)?.length);
    for (const b of ldBlocks(html)) expect(b["@context"]).toBe("https://schema.org"); // every block still parses
  });

  it("canonical URLs come from the brand domain, never the request host", async () => {
    const h = makeHarness();
    const html = await (await h.site("/products/alpha?utm_source=x")).text();
    expect(html).toContain('<link rel="canonical" href="https://shop.example/products/alpha">');
    expect(html).toContain('<meta property="og:type" content="product">');
  });
});

describe("policy and text pages", () => {
  it("renders markdown to safe HTML for policies and pages, each only under its own kind", async () => {
    const h = makeHarness();
    h.db.raw.exec(
      "INSERT INTO pages (id, brand_id, slug, title, kind, body_md, updated_at) VALUES " +
        "('p1', 1, 'returns', 'Returns', 'policy', '# Heading\n\nSome **bold** <script>alert(1)</script> [x](javascript:alert(1))', '2026-11-30 10:00:00'), " +
        "('p2', 1, 'about', 'About', 'page', 'Hello', '2026-11-30 10:00:00'), ('p3', 1, 'hidden', 'Hidden', 'policy', 'x', '2026-11-30 10:00:00');" +
        "UPDATE pages SET published = 0 WHERE id = 'p3'",
    );
    const res = await h.site("/policies/returns");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("<h2>Heading</h2>");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toMatch(/href="javascript/i); // the literal text is escaped, never a link
    expect(h.theme.last().data).toMatchObject({ slug: "returns", title: "Returns", kind: "policy", updatedAt: "2026-11-30T10:00:00Z" });
    expect((await h.site("/pages/about")).status).toBe(200);
    expect((await h.site("/pages/returns")).status).toBe(404); // wrong kind
    expect((await h.site("/policies/about")).status).toBe(404);
    expect((await h.site("/policies/hidden")).status).toBe(404); // unpublished
  });
});

describe("sitemap and robots", () => {
  it("lists indexable URLs only, on the brand domain", async () => {
    const h = makeHarness();
    h.db.raw.exec("INSERT INTO pages (id, brand_id, slug, title, kind, body_md) VALUES ('p1', 1, 'returns', 'R', 'policy', 'x'), ('p2', 1, 'about', 'A', 'page', 'x'), ('p3', 1, 'hid', 'H', 'page', 'x'); UPDATE pages SET published = 0 WHERE id = 'p3'");
    const res = await h.site("/sitemap.xml");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    const xml = await res.text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([
      "https://shop.example/",
      "https://shop.example/collections/all",
      "https://shop.example/collections/handhelds",
      "https://shop.example/collections/loot",
      "https://shop.example/products/alpha",
      "https://shop.example/products/bravo",
      "https://shop.example/products/charlie",
      "https://shop.example/pages/about",
      "https://shop.example/policies/returns",
      "https://shop.example/contact",
    ]);
    for (const banned of ["draft-one", "no-price", "/order/", "/track", "/checkout", "/hid"]) expect(xml).not.toContain(banned);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  });

  it("robots.txt blocks private areas and points at the sitemap", async () => {
    const h = makeHarness();
    const res = await h.site("/robots.txt");
    expect(res.headers.get("content-type")).toContain("text/plain");
    const txt = await res.text();
    expect(txt).toContain("User-agent: *");
    for (const d of ["Disallow: /api/", "Disallow: /checkout", "Disallow: /order/", "Disallow: /track"]) expect(txt).toContain(d);
    expect(txt).toContain("Sitemap: https://shop.example/sitemap.xml");
    expect(txt).not.toMatch(/Disallow: \/\s*$/m);
  });
});

describe("edge cache", () => {
  it("caches public pages for 60 s and serves repeats without rendering again", async () => {
    const h = makeHarness();
    const a = await h.site("/products/alpha");
    expect(a.headers.get("cache-control")).toBe("public, max-age=60");
    const renders = h.theme.calls.length;
    expect(h.cache.puts).toBe(1);
    const b = await h.site("/products/alpha");
    expect(h.theme.calls.length).toBe(renders); // served from cache
    expect(await b.text()).toBe(await a.text());
    expect(b.headers.get("vary")).toBeNull(); // the page depends on the visitor country only, never on a cookie
  });

  it("keys the cache by currency and visitor country", async () => {
    const h = makeHarness();
    await h.site("/");
    await h.site("/?currency=AUD");
    await h.site("/", { country: "AU" });
    await h.site("/", { country: "AU" });
    expect(h.cache.puts).toBe(3);
    await h.site("/", { country: "FR" }); // not a shipping country: its page carries the "not launched yet" notice, so it has its own entry
    expect(h.cache.puts).toBe(4);
    await h.site("/", { country: "DE" }); // every country we do not ship to shares that one entry
    expect(h.cache.puts).toBe(4);
  });

  it("a content version bump makes the next request render fresh data", async () => {
    const h = makeHarness();
    expect(await (await h.site("/products/bravo")).text()).toContain("Bravo Two");
    h.db.raw.exec("UPDATE products SET title = 'Bravo Renamed' WHERE id = 'prd_b'");
    expect(await (await h.site("/products/bravo")).text()).toContain("Bravo Two"); // still within the version window
    bumpVersion(h);
    expect(await (await h.site("/products/bravo")).text()).toContain("Bravo Renamed");
  });

  it("never caches order, tracking, confirmation, checkout-success, previews, errors or POSTs", async () => {
    const h = makeHarness();
    for (const path of ["/track", "/order/abcdefghijklmnopqrstuvwx", "/checkout/success?session_id=cs_test_abcdefgh1234", "/nope", "/products/missing"]) await h.site(path);
    await h.site("/contact", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "name=" });
    await h.site("/track", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "reference=1&email=a@b.co" });
    expect(h.cache.puts).toBe(0);
    for (const path of ["/track", "/order/abcdefghijklmnopqrstuvwx", "/checkout/success?session_id=cs_test_abcdefgh1234"]) expect((await h.site(path)).headers.get("cache-control"), path).toBe("private, no-store");
  });

  it("?preview=draft renders noindex, uncached and flags the context", async () => {
    const h = makeHarness();
    const res = await h.site("/?preview=draft");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(h.theme.last().ctx.preview).toBe(true);
    expect(await res.text()).toContain('content="noindex,nofollow"');
    expect(h.cache.puts).toBe(0);
    // previews expose nothing extra: a draft product is still a 404
    expect((await h.site("/products/draft-one?preview=draft")).status).toBe(404);
  });

  it("works without a cache (local development)", async () => {
    const h = makeHarness();
    expect((await h.site("/", { useCache: false })).status).toBe(200);
  });
});

describe("hero background reaches the theme resolved", () => {
  const putHero = (h: ReturnType<typeof makeHarness>, data: Record<string, unknown>) =>
    h.db.raw.exec(`INSERT OR REPLACE INTO content_blocks (brand_id, key, value_json) VALUES (1, 'home_sections', '${JSON.stringify({ sections: [{ id: "hero", type: "hero", data: { headline: "HI", ...data } }] }).replace(/'/g, "''")}')`);
  const hero = (h: ReturnType<typeof makeHarness>) => h.theme.last().data.sections.find((x: { type: string }) => x.type === "hero").data;

  it("defaults to the arcade look and the original effects", async () => {
    const h = makeHarness();
    putHero(h, {});
    await h.site("/", { useCache: false });
    expect(hero(h)).toMatchObject({ backgroundMode: "arcade", backgroundImage: null, backgroundOverlay: 55, effects: ["hud", "coins", "sparkles", "popups", "scanlines"] });
  });
  it("a hero saved with only a background image (before the editor existed) still uses it", async () => {
    const h = makeHarness();
    putHero(h, { backgroundImage: { r2Key: "media/bg.webp", alt: "" } });
    await h.site("/", { useCache: false });
    expect(hero(h)).toMatchObject({ backgroundMode: "image" });
    expect(hero(h).backgroundImage.r2Key).toBe("media/bg.webp");
  });
  it("arcade mode hides a saved image; chosen overlay and effects pass through", async () => {
    const h = makeHarness();
    putHero(h, { backgroundMode: "arcade", backgroundImage: { r2Key: "media/bg.webp", alt: "" }, backgroundOverlay: 20, effects: ["dots"] });
    await h.site("/", { useCache: false });
    expect(hero(h)).toMatchObject({ backgroundMode: "arcade", backgroundImage: null, backgroundOverlay: 20, effects: ["dots"] });
  });
});

describe("currency follows the visitor country", () => {
  it("sets no cookie, ignores a stale cur cookie and uses the country", async () => {
    const h = makeHarness();
    const res = await h.site("/", { country: "AU", useCache: false });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(h.theme.last().ctx.currency).toBe("AUD");
    await h.site("/", { country: "US", useCache: false, headers: { cookie: "cur=AUD" } });
    expect(h.theme.last().ctx.currency).toBe("USD");
  });

  it("falls back to the brand default for a country with no enabled currency", async () => {
    const h = makeHarness();
    await h.site("/", { country: "NZ", useCache: false });
    expect(h.theme.last().ctx.currency).toBe("USD");
  });

  it("?currency= still works as a one-off override and never sets a cookie", async () => {
    const h = makeHarness();
    const res = await h.site("/?currency=AUD", { country: "US", useCache: false });
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(h.theme.last().ctx.currency).toBe("AUD");
    expect((await h.site("/?currency=GBP", { useCache: false })).headers.get("set-cookie")).toBeNull(); // disabled currency: ignored
  });
});
