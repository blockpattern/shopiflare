import { beforeEach, describe, expect, it } from "vitest";
import { handleAdmin } from "../src/admin/routes.ts";
import type { Env } from "../src/env.ts";
import { PUBLIC_MAX_AGE_SECONDS, cacheKey, getContentVersion, resetContentVersionCache, withEdgeCache } from "../src/public/cache.ts";
import { handlePublic } from "../src/public/routes.ts";
import { CatalogError, getProduct, getStoreConfig, listProducts } from "../src/services/catalog.ts";
import { ProductError, publishProblems, setProductStatus } from "../src/services/products-admin.ts";
import { ShimD1 } from "./d1-shim.ts";

function cleanAndActivate(db: ShimD1, ids = ["prd_go_max", "prd_go_ultra", "prd_go_max_case"]): void {
  for (const id of ids) {
    db.raw.exec(
      `UPDATE products SET description_html = '<p>Clean</p>', specs_json = '[{"label":"Screen","value":"5 inch"}]', subtitle = 'Sub', highlights_json = NULL, delivery_note = NULL, seo_title = NULL, seo_description = NULL, tags = NULL, status = 'active' WHERE id = '${id}'`,
    );
  }
  db.raw.exec("DELETE FROM product_content");
}

describe("store config", () => {
  let db: ShimD1;
  let env: Env;
  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database };
  });

  it("suggests the currency for the visitor's country, falling back to the default", async () => {
    expect((await getStoreConfig(env, "AU")).suggestedCurrency).toBe("AUD");
    expect((await getStoreConfig(env, "au")).suggestedCurrency).toBe("AUD");
    expect((await getStoreConfig(env, "US")).suggestedCurrency).toBe("USD");
    expect((await getStoreConfig(env, "FR")).suggestedCurrency).toBe("USD");
    expect((await getStoreConfig(env, null)).suggestedCurrency).toBe("USD");
    expect((await getStoreConfig(env, "not a country")).suggestedCurrency).toBe("USD");
  });

  it("never suggests or lists a disabled currency", async () => {
    const cfg = await getStoreConfig(env, "NZ"); // NZD is disabled in the seed
    expect(cfg.suggestedCurrency).toBe("USD");
    expect(cfg.currencies.map((c) => c.currency)).toEqual(["AUD", "USD"]);
    db.raw.exec("UPDATE brand_currencies SET enabled = 1 WHERE currency = 'NZD'");
    expect((await getStoreConfig(env, "NZ")).suggestedCurrency).toBe("NZD");
  });

  it("returns the shipping countries and no internal fields", async () => {
    const cfg = await getStoreConfig(env, "AU");
    expect(cfg.allowedCountries).toEqual(["US", "AU", "NZ", "GB"]);
    expect(JSON.stringify(cfg)).not.toMatch(/abn|legal|rate_micro|stripe_fee/i);
  });
});

describe("catalogue", () => {
  let db: ShimD1;
  let env: Env;
  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database };
  });

  it("shows nothing while every product is a draft", async () => {
    expect((await listProducts(env, { currency: "USD" })).products).toEqual([]);
    await expect(getProduct(env, "go-max", "USD")).rejects.toMatchObject({ code: "not_found" });
  });

  it("lists active products with the from-price in the requested currency, in slug order", async () => {
    cleanAndActivate(db);
    const usd = await listProducts(env, { currency: "USD" });
    expect(usd.products.map((p) => [p.slug, p.fromAmountMinor])).toEqual([
      ["go-max", 13299],
      ["go-max-carry-case", 1799],
      ["go-ultra", 16599],
    ]);
    const aud = await listProducts(env, { currency: "AUD" });
    expect(aud.products.map((p) => p.fromAmountMinor)).toEqual([19999, 2599, 24999]);
  });

  it("paginates by slug", async () => {
    cleanAndActivate(db);
    const p1 = await listProducts(env, { currency: "USD", limit: 2 });
    expect(p1.products.map((p) => p.slug)).toEqual(["go-max", "go-max-carry-case"]);
    expect(p1.nextCursor).toBe("go-max-carry-case");
    const p2 = await listProducts(env, { currency: "USD", limit: 2, cursor: p1.nextCursor! });
    expect(p2.products.map((p) => p.slug)).toEqual(["go-ultra"]);
    expect(p2.nextCursor).toBeNull();
  });

  it("filters by collection", async () => {
    cleanAndActivate(db);
    const r = await listProducts(env, { currency: "USD", collection: "col_loot" });
    expect(r.products.map((p) => p.slug)).toEqual(["go-max-carry-case"]);
  });

  it("rejects bad or disabled currencies", async () => {
    await expect(listProducts(env, { currency: "usd" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(listProducts(env, { currency: "" })).rejects.toBeInstanceOf(CatalogError);
    await expect(listProducts(env, { currency: "GBP" })).rejects.toMatchObject({ code: "currency_not_available" });
    await expect(listProducts(env, { currency: "USD", limit: 500 })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("hides a product that has no price in the requested currency", async () => {
    cleanAndActivate(db);
    db.raw.exec("DELETE FROM variant_prices WHERE variant_id = 'var_go_max' AND currency = 'AUD'");
    expect((await listProducts(env, { currency: "AUD" })).products.map((p) => p.slug)).toEqual(["go-max-carry-case", "go-ultra"]);
    await expect(getProduct(env, "go-max", "AUD")).rejects.toMatchObject({ code: "not_found" });
    expect((await getProduct(env, "go-max", "USD")).variants[0]!.amountMinor).toBe(13299);
  });

  it("returns product detail with variants, prices and parsed specs", async () => {
    cleanAndActivate(db);
    const p = await getProduct(env, "go-max", "AUD");
    expect(p).toMatchObject({ slug: "go-max", currency: "AUD", symbol: "A$", subtitle: "Sub" });
    expect(p.variants).toHaveLength(1);
    expect(p.variants[0]).toMatchObject({ sku: "RM-GO-MAX", amountMinor: 19999, inStock: true });
    expect(p.specs).toEqual([{ label: "Screen", value: "5 inch" }]);
  });

  it("never exposes costs, suppliers or internal notes", async () => {
    cleanAndActivate(db);
    const text = JSON.stringify([await listProducts(env, { currency: "USD" }), await getProduct(env, "go-max", "USD")]);
    for (const secret of ["8123", "aliexpress", "sup_dsers", "unit_cost", "supplier", "base_price_usd"]) expect(text.toLowerCase()).not.toContain(secret.toLowerCase());
  });

  it("returns not_found for malformed slugs and archived products", async () => {
    cleanAndActivate(db);
    await expect(getProduct(env, "Go Max", "USD")).rejects.toMatchObject({ code: "not_found" });
    await expect(getProduct(env, "../etc", "USD")).rejects.toMatchObject({ code: "not_found" });
    db.raw.exec("UPDATE products SET status = 'archived' WHERE slug = 'go-max'");
    await expect(getProduct(env, "go-max", "USD")).rejects.toMatchObject({ code: "not_found" });
  });

  it("is scoped to the brand", async () => {
    cleanAndActivate(db);
    db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'o.example', 'OT-', 'USD', '[]', 'x@y.z')");
    const other: Env = { DB: db as unknown as D1Database, BRAND_ID: "2" };
    await expect(getStoreConfig(other, "AU")).resolves.toMatchObject({ name: "Other" });
    await expect(listProducts(other, { currency: "USD" })).rejects.toMatchObject({ code: "currency_not_available" });
  });
});

describe("publish guard", () => {
  let db: ShimD1;
  let env: Env;
  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database };
  });

  it("blocks the seeded products because they still contain [CONFIRM markers", async () => {
    const err = (await setProductStatus(env, { actor: "o", productId: "prd_go_max", status: "active" }).catch((e: unknown) => e)) as ProductError;
    expect(err).toBeInstanceOf(ProductError);
    expect(err.code).toBe("publish_blocked");
    expect(err.problems.join(" ")).toContain("[CONFIRM");
    expect((db.raw.prepare("SELECT status FROM products WHERE id = 'prd_go_max'").get() as { status: string }).status).toBe("draft");
  });

  it("is case-insensitive and also catches [TODO and content rows", async () => {
    cleanAndActivate(db);
    db.raw.exec("UPDATE products SET status = 'draft'");
    db.raw.exec("UPDATE products SET delivery_note = 'ships in [todo] days' WHERE id = 'prd_go_max'");
    expect((await publishProblems(env, 1, "prd_go_max")).join(" ")).toContain("delivery_note");
    db.raw.exec("UPDATE products SET delivery_note = NULL WHERE id = 'prd_go_max'");
    db.raw.exec("INSERT INTO product_content (id, brand_id, product_id, kind, title, body_html) VALUES ('pc1', 1, 'prd_go_max', 'faq', 'Q', 'A [confirm: battery]')");
    expect((await publishProblems(env, 1, "prd_go_max")).join(" ")).toContain("product content");
  });

  it("publishes a clean product, bumps content_version and audits it", async () => {
    cleanAndActivate(db);
    db.raw.exec("UPDATE products SET status = 'draft'");
    const before = (db.raw.prepare("SELECT content_version AS v FROM brands").get() as { v: number }).v;
    expect(await setProductStatus(env, { actor: "o@x", productId: "prd_go_max", status: "active" })).toEqual({ from: "draft", to: "active" });
    expect((db.raw.prepare("SELECT content_version AS v FROM brands").get() as { v: number }).v).toBe(before + 1);
    expect(db.raw.prepare("SELECT actor FROM audit_log WHERE action = 'product.status'").get()).toEqual({ actor: "o@x" });
  });

  it("blocks a variant that lacks a price in an enabled currency, but not for a disabled one", async () => {
    cleanAndActivate(db);
    db.raw.exec("UPDATE products SET status = 'draft'");
    expect(await publishProblems(env, 1, "prd_go_max")).toEqual([]); // NZD/GBP are disabled in the seed
    db.raw.exec("DELETE FROM variant_prices WHERE variant_id = 'var_go_max' AND currency = 'AUD'");
    expect((await publishProblems(env, 1, "prd_go_max"))[0]).toContain("no AUD price");
  });

  it("blocks a product with no variants and rejects unknown products and bad input", async () => {
    cleanAndActivate(db);
    db.raw.exec("UPDATE products SET status = 'draft'");
    db.raw.exec("DELETE FROM variant_sources WHERE variant_id = 'var_go_max'; DELETE FROM variant_prices WHERE variant_id = 'var_go_max'; DELETE FROM price_history WHERE variant_id = 'var_go_max'; DELETE FROM product_variants WHERE id = 'var_go_max'");
    expect(await publishProblems(env, 1, "prd_go_max")).toContain("the product has no variants");
    await expect(setProductStatus(env, { actor: "o", productId: "nope", status: "active" })).rejects.toMatchObject({ code: "not_found" });
    await expect(setProductStatus(env, { actor: "o", productId: "prd_go_max", status: "live" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("archiving and drafting are always allowed", async () => {
    cleanAndActivate(db);
    expect(await setProductStatus(env, { actor: "o", productId: "prd_go_max", status: "archived" })).toEqual({ from: "active", to: "archived" });
  });
});

describe("edge cache and public routes", () => {
  let db: ShimD1;
  let env: Env;
  let store: Map<string, Response>;
  let queries: number;
  const cache = {
    async match(req: Request) {
      return store.get(req.url)?.clone();
    },
    async put(req: Request, res: Response) {
      store.set(req.url, res);
    },
  };
  const pending: Promise<unknown>[] = [];
  const get = async (path: string, country: string | null = null) => {
    const res = await handlePublic(new Request(`https://shop.example${path}`), env, cache, (p) => pending.push(p), country);
    await Promise.all(pending.splice(0));
    return res!;
  };

  beforeEach(() => {
    db = new ShimD1();
    cleanAndActivate(db);
    queries = 0;
    const real = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      queries++;
      return real(sql);
    };
    env = { DB: db as unknown as D1Database };
    store = new Map();
    resetContentVersionCache();
  });

  it("answers null for paths that are not public catalogue routes", async () => {
    expect(await handlePublic(new Request("https://shop.example/api/other"), env, cache, () => {})).toBeNull();
    expect(await handlePublic(new Request("https://shop.example/api/products/Bad_Slug"), env, cache, () => {})).toBeNull();
  });

  it("serves from cache on a repeat request with no D1 reads", async () => {
    const first = await get("/api/products?currency=USD");
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe(`public, max-age=${PUBLIC_MAX_AGE_SECONDS}`);
    const afterFirst = queries;
    expect(afterFirst).toBeGreaterThan(0);
    const second = await get("/api/products?currency=USD");
    expect(await second.json()).toEqual(await first.clone().json());
    expect(queries).toBe(afterFirst); // version is memoised, entry came from cache
  });

  it("treats parameter order as the same cache entry", async () => {
    await get("/api/products?currency=USD&limit=2");
    const q = queries;
    await get("/api/products?limit=2&currency=USD");
    expect(queries).toBe(q);
  });

  it("misses after content_version changes", async () => {
    await get("/api/products?currency=USD");
    db.raw.exec("UPDATE brands SET content_version = content_version + 1");
    resetContentVersionCache(); // stands in for the 30 second memo expiring
    const q = queries;
    await get("/api/products?currency=USD");
    expect(queries).toBeGreaterThan(q + 1);
  });

  it("does not cache errors", async () => {
    const bad = await get("/api/products?currency=GBP");
    expect(bad.status).toBe(400);
    expect(store.size).toBe(0);
    expect((await get("/api/products/nope?currency=USD")).status).toBe(404);
    expect(store.size).toBe(0);
  });

  it("keys /api/store by visitor country so one country's currency is never served to another", async () => {
    expect(((await (await get("/api/store", "AU")).json()) as { suggestedCurrency: string }).suggestedCurrency).toBe("AUD");
    expect(((await (await get("/api/store", "US")).json()) as { suggestedCurrency: string }).suggestedCurrency).toBe("USD");
    expect(((await (await get("/api/store", "AU")).json()) as { suggestedCurrency: string }).suggestedCurrency).toBe("AUD");
  });

  it("serves product detail and 405s non-GET", async () => {
    const res = await get("/api/products/go-max?currency=AUD");
    expect(((await res.json()) as { variants: { amountMinor: number }[] }).variants[0]!.amountMinor).toBe(19999);
    const post = await handlePublic(new Request("https://shop.example/api/products", { method: "POST" }), env, cache, () => {});
    expect(post!.status).toBe(405);
  });

  it("works without a cache (local dev)", async () => {
    const res = await handlePublic(new Request("https://shop.example/api/products?currency=USD"), env, undefined, () => {});
    expect(res!.status).toBe(200);
  });

  it("cacheKey sorts params and carries the version", () => {
    expect(cacheKey(new URL("https://a.example/p?b=2&a=1"), 7).url).toBe("https://a.example/p?a=1&b=2&_v=7");
    expect(cacheKey(new URL("https://a.example/p"), 7, "AU").url).toBe("https://a.example/p?_v=7&_x=AU");
  });

  it("memoises the content version for 30 seconds", async () => {
    const v1 = await getContentVersion(env, 1_000);
    db.raw.exec("UPDATE brands SET content_version = content_version + 5");
    expect(await getContentVersion(env, 20_000)).toBe(v1);
    expect(await getContentVersion(env, 40_000)).toBe(v1 + 5);
  });

  it("withEdgeCache bypasses the cache for non-GET", async () => {
    let produced = 0;
    await withEdgeCache(new Request("https://a.example/x", { method: "POST" }), env, cache, () => {}, async () => {
      produced++;
      return new Response("ok");
    });
    expect(produced).toBe(1);
    expect(store.size).toBe(0);
  });
});

describe("admin product status route", () => {
  it("is owner-only and reports problems with 422", async () => {
    const db = new ShimD1();
    const env: Env = { DB: db as unknown as D1Database, ADMIN_HOSTNAME: "admin.example.test", ENVIRONMENT: "development", DEV_ADMIN_EMAIL: "owner@example.com" };
    db.raw.exec("INSERT INTO staff (brand_id, email, role) VALUES (1, 'owner@example.com', 'owner'), (1, 'staff@example.com', 'staff')");
    const post = (path: string) => handleAdmin(new Request(`https://admin.example.test${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "active" }) }), env);
    const blocked = await post("/api/admin/products/prd_go_max/status");
    expect(blocked.status).toBe(422);
    expect(((await blocked.json()) as { problems: string[] }).problems.length).toBeGreaterThan(0);
    env.DEV_ADMIN_EMAIL = "staff@example.com";
    expect((await post("/api/admin/products/prd_go_max/status")).status).toBe(403);
    env.DEV_ADMIN_EMAIL = "owner@example.com";
    expect((await post("/api/admin/products/nope/status")).status).toBe(404);
  });
});
