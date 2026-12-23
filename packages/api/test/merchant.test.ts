import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accessToken, MERCHANT_SCOPE, parseServiceAccount, resetTokenCache, serviceAccountStatus, TOKEN_URL } from "../src/merchant/auth.ts";
import { approvalFor, buildOffer, issuesFor, minorToMicros, offerTitle, type OfferSource, plainText } from "../src/merchant/mapping.ts";
import { runSync } from "../src/services/merchant.ts";
import { type Harness, harness } from "./ops-harness.ts";

// The Merchant API sync against a fake Google. Real SQL (node:sqlite behind the D1 shim, which enforces D1's documented limits).

let keyJson = "";
let publicKey: CryptoKey;

beforeAll(async () => {
  const kp = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  publicKey = kp.publicKey;
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----\n`;
  keyJson = JSON.stringify({ type: "service_account", client_email: "sync@proj.iam.gserviceaccount.com", private_key: pem });
});

beforeEach(() => resetTokenCache());

// ---------------------------------------------------------------------------------------------------------------------
// A fake Google

interface FakeOpts {
  /** Return a Response to override the default for a request (insert / delete / list / token). */
  override?: (req: { method: string; url: string; body: any }) => Response | undefined;
  products?: () => any[];
}

function fakeGoogle(opts: FakeOpts = {}) {
  const calls: { method: string; url: string; body: any }[] = [];
  const impl = (async function (this: unknown, input: string | URL | Request, init?: RequestInit) {
    // Cloudflare Workers throws "Illegal invocation" when the global fetch runs with an object as `this`; mimic that.
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation: function called with incorrect `this` reference");
    const url = String(input);
    const method = init?.method ?? "GET";
    const raw = String(init?.body ?? "");
    let body: any = raw;
    try { body = JSON.parse(raw); } catch { /* form body */ }
    calls.push({ method, url, body });
    const custom = opts.override?.({ method, url, body });
    if (custom) return custom;
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });
    if (url === TOKEN_URL) return json({ access_token: "tok_1", expires_in: 3600, token_type: "Bearer" });
    if (method === "POST" && url.includes("/productInputs:insert")) return json({ name: `accounts/123456/productInputs/${body.contentLanguage}~${body.feedLabel}~${body.offerId}`, ...body });
    if (method === "DELETE") return json({});
    if (method === "GET" && url.includes("/products?")) return json({ products: opts.products?.() ?? [] });
    if (method === "POST" && url.includes("/dataSources")) return json({ name: "accounts/123456/dataSources/555", displayName: body.displayName, input: "API" });
    if (method === "POST" && url.includes(":registerGcp")) return json({ name: "accounts/123456/developerRegistration", gcpIds: ["1"] });
    return json({ error: { message: "unexpected request in test" } }, 500);
  }) as unknown as typeof fetch;
  const productCalls = () => calls.filter((c) => c.url.includes("/productInputs"));
  return { impl, calls, productCalls };
}

const ok = (o: unknown = {}) => new Response(JSON.stringify(o), { status: 200 });
const err = (status: number, message: string) => new Response(JSON.stringify({ error: { code: status, message, status: "X" } }), { status });

// ---------------------------------------------------------------------------------------------------------------------
// Catalogue set-up

function setup(h: Harness, over: { enable?: boolean; countries?: string[] } = {}): void {
  h.env.GOOGLE_SERVICE_ACCOUNT_JSON = keyJson;
  h.db.raw.exec("UPDATE brand_currencies SET enabled = 1");
  h.db.raw.prepare("UPDATE brands SET allowed_countries = ? WHERE id = 1").run(JSON.stringify(over.countries ?? ["US", "AU", "NZ", "GB"]));
  h.db.raw.exec("UPDATE products SET status = 'active'");
  // Every variant gets a price in each market currency and one image, so every offer is buildable.
  const variants = h.rows("SELECT id, product_id FROM product_variants");
  for (const v of variants) {
    for (const [cur, minor] of [["USD", 12999], ["AUD", 19999], ["NZD", 21999], ["GBP", 10999]] as const) {
      h.db.raw.prepare("INSERT OR REPLACE INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES (?, 1, ?, ?, 'manual')").run(v.id, cur, minor);
    }
  }
  for (const p of h.rows("SELECT id FROM products")) {
    h.db.raw.prepare("INSERT OR IGNORE INTO product_media (id, brand_id, product_id, kind, external_url, alt_text, sort_order) VALUES (?, 1, ?, 'image', ?, 'x', 0)").run(`med_${p.id}`, p.id, `https://img.example.test/${p.id}.jpg`);
    h.db.raw.prepare("UPDATE products SET description_html = '<p>A real <b>description</b>.</p>' WHERE id = ?").run(p.id);
  }
  h.db.raw.prepare("INSERT OR REPLACE INTO merchant_center (brand_id, enabled, merchant_id, data_source, content_language, item_condition) VALUES (1, ?, '123456', 'accounts/123456/dataSources/789', 'en', 'NEW')").run(over.enable === false ? 0 : 1);
}

const offerCount = (h: Harness) => (h.rows("SELECT COUNT(*) AS n FROM merchant_offers")[0] as { n: number }).n;
const marketCount = (h: Harness) => (JSON.parse(h.rows("SELECT allowed_countries FROM brands WHERE id = 1")[0].allowed_countries) as string[]).length;
const expectedOffers = (h: Harness) => (h.rows("SELECT COUNT(*) AS n FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.status = 'active'")[0] as { n: number }).n * marketCount(h);

/** Runs manual syncs until nothing remains (what the admin button does). */
async function syncAll(h: Harness, fetchImpl: typeof fetch, guard = 20) {
  let last = await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl });
  for (let i = 0; i < guard && last.remaining > 0 && !last.stopped; i++) last = await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl });
  return last;
}

function queryCounter(h: Harness) {
  const db = h.db as unknown as { prepare(sql: string): unknown };
  const orig = db.prepare.bind(db);
  let n = 0;
  db.prepare = (sql: string) => {
    n++;
    return orig(sql);
  };
  return { reset: () => (n = 0), count: () => n };
}

// ---------------------------------------------------------------------------------------------------------------------

describe("service account auth", () => {
  it("reads the key file and reports what is wrong without echoing the key", () => {
    expect(parseServiceAccount(undefined).problem).toMatch(/not set/);
    expect(parseServiceAccount("not json").problem).toMatch(/not valid JSON/);
    expect(parseServiceAccount(JSON.stringify({ client_email: "a@b.c" })).problem).toMatch(/private_key/);
    expect(serviceAccountStatus({ GOOGLE_SERVICE_ACCOUNT_JSON: keyJson })).toEqual({ configured: true, email: "sync@proj.iam.gserviceaccount.com", problem: null });
  });

  it("signs an RS256 JWT with the documented claims and caches the token", async () => {
    const g = fakeGoogle();
    const now = 1_800_000_000_000;
    const token = await accessToken({ GOOGLE_SERVICE_ACCOUNT_JSON: keyJson }, g.impl, now);
    expect(token).toBe("tok_1");
    const form = new URLSearchParams(String(g.calls[0]!.body));
    expect(g.calls[0]!.url).toBe(TOKEN_URL);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [h64, c64, s64] = form.get("assertion")!.split(".");
    const dec = (s: string) => JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/")));
    expect(dec(h64!)).toEqual({ alg: "RS256", typ: "JWT" });
    expect(dec(c64!)).toEqual({ iss: "sync@proj.iam.gserviceaccount.com", scope: MERCHANT_SCOPE, aud: TOKEN_URL, iat: 1_800_000_000, exp: 1_800_003_600 });
    const sig = Uint8Array.from(atob(s64!.replace(/-/g, "+").replace(/_/g, "/")), (ch) => ch.charCodeAt(0));
    expect(await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, publicKey, sig, new TextEncoder().encode(`${h64}.${c64}`))).toBe(true);
    // Reused while valid, renewed near expiry.
    await accessToken({ GOOGLE_SERVICE_ACCOUNT_JSON: keyJson }, g.impl, now + 60_000);
    expect(g.calls).toHaveLength(1);
    await accessToken({ GOOGLE_SERVICE_ACCOUNT_JSON: keyJson }, g.impl, now + 3_600_000 - 60_000);
    expect(g.calls).toHaveLength(2);
  });

  it("turns a refusal into a clear error", async () => {
    const g = fakeGoogle({ override: () => new Response(JSON.stringify({ error: "invalid_grant", error_description: "Invalid JWT Signature." }), { status: 400 }) });
    await expect(accessToken({ GOOGLE_SERVICE_ACCOUNT_JSON: keyJson }, g.impl)).rejects.toMatchObject({ code: "merchant_auth_failed", message: expect.stringContaining("Invalid JWT Signature") });
  });
});

describe("mapping", () => {
  const src = (over: Partial<OfferSource> = {}): OfferSource => ({
    productId: "prd_1", slug: "retro-handheld", productTitle: "Retro Handheld", descriptionHtml: "<p>Plays <b>classic</b> games &amp; more.</p>", variantId: "var_1", sku: "RH-BLK",
    variantTitle: "Black", inStock: true, siblings: 2, images: ["https://img.example.test/a.jpg", "https://img.example.test/b.jpg"], prices: new Map([["USD", 12999], ["JPY", 5000]]), ...over,
  });
  const settings = { origin: "https://shop.example.test", contentLanguage: "en", condition: "NEW" as const, feedBrand: null, dataSource: "accounts/1/dataSources/2" };

  it("flattens HTML, builds titles and converts minor units to micros", () => {
    expect(plainText("<p>Plays <b>classic</b> games &amp; more.</p><ul><li>One</li><li>Two</li></ul>")).toBe("Plays classic games & more. One Two");
    expect(offerTitle("Retro Handheld", "Black")).toBe("Retro Handheld - Black");
    expect(offerTitle("Retro Handheld Black", "Black")).toBe("Retro Handheld Black");
    expect(offerTitle("Retro Handheld", "Default Title")).toBe("Retro Handheld");
    expect(minorToMicros(12999, "USD")).toBe("129990000");
    expect(minorToMicros(5000, "JPY")).toBe("5000000000");
    expect(minorToMicros(0, "USD")).toBeNull();
    expect(minorToMicros(100, "XXQ9")).toBeNull();
  });

  it("builds a ProductInput whose landing page is pinned to the variant and currency", async () => {
    const built = await buildOffer(src(), { country: "US", currency: "USD" }, settings);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.input).toMatchObject({ offerId: "RH-BLK", contentLanguage: "en", feedLabel: "US" });
    expect(built.input.productAttributes).toMatchObject({
      title: "Retro Handheld - Black",
      description: "Plays classic games & more.",
      link: "https://shop.example.test/products/retro-handheld?variant=var_1&currency=USD",
      imageLink: "https://img.example.test/a.jpg",
      additionalImageLinks: ["https://img.example.test/b.jpg"],
      availability: "IN_STOCK",
      condition: "NEW",
      price: { amountMicros: "129990000", currencyCode: "USD" },
      identifierExists: false,
      itemGroupId: "prd_1",
    });
    expect(built.input.productAttributes).not.toHaveProperty("brand");
  });

  it("only groups real variants, only sends a brand that was set, and reflects stock and condition", async () => {
    const built = await buildOffer(src({ siblings: 1, inStock: false }), { country: "US", currency: "USD" }, { ...settings, condition: "REFURBISHED", feedBrand: "Acme" });
    if (!built.ok) throw new Error(built.reason);
    expect(built.input.productAttributes).toMatchObject({ availability: "OUT_OF_STOCK", condition: "REFURBISHED", brand: "Acme" });
    expect(built.input.productAttributes).not.toHaveProperty("itemGroupId");
  });

  it("changes the hash when what is sent changes, and not otherwise", async () => {
    const a = await buildOffer(src(), { country: "US", currency: "USD" }, settings);
    const same = await buildOffer(src(), { country: "US", currency: "USD" }, settings);
    const price = await buildOffer(src({ prices: new Map([["USD", 13999]]) }), { country: "US", currency: "USD" }, settings);
    const source = await buildOffer(src(), { country: "US", currency: "USD" }, { ...settings, dataSource: "accounts/1/dataSources/3" });
    if (!a.ok || !same.ok || !price.ok || !source.ok) throw new Error("build failed");
    expect(same.hash).toBe(a.hash);
    expect(price.hash).not.toBe(a.hash);
    expect(source.hash).not.toBe(a.hash);
  });

  it("refuses to send anything it cannot stand behind", async () => {
    const m = { country: "US", currency: "USD" };
    const reason = async (over: Partial<OfferSource>) => {
      const b = await buildOffer(src(over), m, settings);
      return b.ok ? "OK" : b.reason;
    };
    expect(await reason({ descriptionHtml: "<p>[CONFIRM battery claim]</p>" })).toMatch(/\[CONFIRM/);
    expect(await reason({ productTitle: "Thing [TODO name]" })).toMatch(/\[TODO/);
    expect(await reason({ descriptionHtml: "  <p> </p> " })).toMatch(/no description/);
    expect(await reason({ images: [] })).toMatch(/no image/);
    expect(await reason({ prices: new Map() })).toMatch(/no USD price/);
    expect(await reason({ sku: "A/B" })).toMatch(/SKU/);
    expect(await reason({ sku: "A~B" })).toMatch(/SKU/);
    expect(await reason({ sku: "" })).toMatch(/no SKU/);
  });

  it("reads approval and issues for one country, worst verdict first", () => {
    const status = {
      destinationStatuses: [
        { reportingContext: "SHOPPING_ADS", approvedCountries: ["US", "GB"], pendingCountries: ["NZ"], disapprovedCountries: ["AU"] },
        { reportingContext: "FREE_LISTINGS", approvedCountries: ["AU"] },
      ],
      itemLevelIssues: [
        { code: "misrepresentation", severity: "DISAPPROVED", description: "Misrepresentation", applicableCountries: ["AU"], documentation: "https://support.google.com/x" },
        { code: "image_link_broken", severity: "DEMOTED", applicableCountries: ["US"] },
      ],
    };
    expect(approvalFor("US", status)).toBe("approved");
    expect(approvalFor("AU", status)).toBe("disapproved");
    expect(approvalFor("NZ", status)).toBe("pending");
    expect(approvalFor("CA", status)).toBe("unknown");
    // What Google really returned while it was still reviewing (production, 2026-12-15): dates only, no destination statuses.
    expect(approvalFor("US", { creationDate: "2026-12-15T05:14:38Z", lastUpdateDate: "2026-12-15T05:14:38Z", googleExpirationDate: "2027-01-14T05:14:38Z" })).toBe("pending");
    expect(approvalFor("US", undefined)).toBe("pending");
    expect(issuesFor("AU", status).map((i) => i.code)).toEqual(["misrepresentation"]);
    expect(issuesFor("US", status).map((i) => i.code)).toEqual(["image_link_broken"]);
  });
});

describe("settings", () => {
  it("is owner only for changes, readable by staff", async () => {
    const h = harness();
    const body = { enabled: false, merchantId: "123456", dataSource: "789", contentLanguage: "en", condition: "NEW", feedBrand: "" };
    expect((await h.json("PUT", "/api/admin/merchant/settings", { as: "staff@example.com", body })).status).toBe(403);
    expect((await h.json("POST", "/api/admin/merchant/sync", { as: "staff@example.com" })).status).toBe(403);
    h.db.raw.exec("UPDATE brands SET allowed_countries = '[\"US\",\"AU\",\"NZ\",\"GB\"]'; UPDATE brand_currencies SET enabled = 1");
    const saved = await h.json("PUT", "/api/admin/merchant/settings", { body });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ merchantId: "123456", dataSource: "accounts/123456/dataSources/789", condition: "NEW", feedBrand: null, enabled: false });
    const view = await h.json("GET", "/api/admin/merchant", { as: "staff@example.com" });
    expect(view.status).toBe(200);
    expect(view.body.markets.map((m: any) => m.country).sort()).toEqual(["AU", "GB", "NZ", "US"]);
    expect(view.body.serviceAccount.configured).toBe(false);
    expect(h.rows("SELECT action FROM audit_log WHERE action = 'merchant.settings'")).toHaveLength(1);
  });

  it("validates input and cross-checks the data source against the account", async () => {
    const h = harness();
    const base = { enabled: false, merchantId: "123456", dataSource: "789", contentLanguage: "en", condition: "NEW", feedBrand: null };
    const put = (b: object) => h.json("PUT", "/api/admin/merchant/settings", { body: { ...base, ...b } });
    expect((await put({ merchantId: "12 34" })).status).toBe(400);
    expect((await put({ contentLanguage: "english" })).status).toBe(400);
    expect((await put({ condition: "MINT" })).status).toBe(400);
    expect((await put({ dataSource: "accounts/999/dataSources/1" })).body.message).toMatch(/different Merchant Center account/);
    expect((await put({ dataSource: "banana" })).status).toBe(400);
  });

  it("will not turn syncing on until the key, account and data source exist", async () => {
    const h = harness();
    const res = await h.json("PUT", "/api/admin/merchant/settings", { body: { enabled: true, merchantId: "123456", dataSource: "789", contentLanguage: "en", condition: "NEW", feedBrand: null } });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/service account key/);
    h.env.GOOGLE_SERVICE_ACCOUNT_JSON = keyJson;
    expect((await h.json("PUT", "/api/admin/merchant/settings", { body: { enabled: true, merchantId: "123456", dataSource: "789", contentLanguage: "en", condition: "NEW", feedBrand: null } })).status).toBe(200);
  });

  it("locks the account and data source once products are on Google", async () => {
    const h = harness();
    setup(h);
    await syncAll(h, fakeGoogle().impl);
    const res = await h.json("PUT", "/api/admin/merchant/settings", { body: { enabled: true, merchantId: "123456", dataSource: "790", contentLanguage: "en", condition: "NEW", feedBrand: null } });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("merchant_locked");
    // Condition and brand may still change: they simply re-send the offers.
    expect((await h.json("PUT", "/api/admin/merchant/settings", { body: { enabled: true, merchantId: "123456", dataSource: "789", contentLanguage: "en", condition: "REFURBISHED", feedBrand: "Acme" } })).status).toBe(200);
  });
});

describe("setup calls", () => {
  it("registers the Cloud project with Google (owner's email as the contact) and records it", async () => {
    const h = harness();
    setup(h, { enable: false });
    const g = fakeGoogle();
    const res = await h.json("POST", "/api/admin/merchant/register", { body: {}, fetchImpl: g.impl });
    expect(res.status).toBe(200);
    const call = g.calls.find((c) => c.url.includes(":registerGcp"))!;
    expect(call.url).toBe("https://merchantapi.googleapis.com/accounts/v1/accounts/123456/developerRegistration:registerGcp");
    expect(call.body).toEqual({ developerEmail: "owner@example.com" });
    expect(res.body.developerRegisteredAt).toBeTruthy();
  });

  it("treats Google's 409 'already registered' as registered, but not other errors", async () => {
    const h = harness();
    setup(h, { enable: false });
    const dup = fakeGoogle({ override: (r) => (r.url.includes(":registerGcp") ? new Response(JSON.stringify({ error: { code: 409, message: "GCP project with id p and number 1 is already registered. You can view the existing registration." } }), { status: 409 }) : undefined) });
    expect((await h.json("POST", "/api/admin/merchant/register", { body: {}, fetchImpl: dup.impl })).status).toBe(200);
    expect(h.db.raw.prepare("SELECT developer_registered_at AS d FROM merchant_center WHERE brand_id = 1").get()).toMatchObject({ d: expect.any(String) });

    const h2 = harness();
    setup(h2, { enable: false });
    const other = fakeGoogle({ override: (r) => (r.url.includes(":registerGcp") ? new Response(JSON.stringify({ error: { code: 409, message: "something else conflicted" } }), { status: 409 }) : undefined) });
    expect((await h2.json("POST", "/api/admin/merchant/register", { body: {}, fetchImpl: other.impl })).status).toBeGreaterThanOrEqual(400);
    expect(h2.db.raw.prepare("SELECT developer_registered_at AS d FROM merchant_center WHERE brand_id = 1").get()).toMatchObject({ d: null });
  });

  it("creates an API data source with no feed label or language and saves its name", async () => {
    const h = harness();
    h.env.GOOGLE_SERVICE_ACCOUNT_JSON = keyJson;
    h.db.raw.exec("INSERT INTO merchant_center (brand_id, merchant_id) VALUES (1, '123456')");
    const g = fakeGoogle();
    const res = await h.json("POST", "/api/admin/merchant/data-source", { body: { displayName: "Shop sync" }, fetchImpl: g.impl });
    expect(res.status).toBe(200);
    const call = g.calls.find((c) => c.url.includes("/dataSources"))!;
    expect(call.url).toBe("https://merchantapi.googleapis.com/datasources/v1/accounts/123456/dataSources");
    expect(call.body).toEqual({ displayName: "Shop sync", primaryProductDataSource: {} });
    expect(res.body.dataSource).toBe("accounts/123456/dataSources/555");
    expect((await h.json("POST", "/api/admin/merchant/data-source", { body: {}, fetchImpl: g.impl })).status).toBe(409);
  });
});

describe("sync", () => {
  it("does nothing while off, and when not ready, without touching Google", async () => {
    const h = harness();
    const g = fakeGoogle();
    expect((await runSync(h.env, { trigger: "cron", fetchImpl: g.impl })).skipped).toBe("off");
    setup(h);
    h.env.GOOGLE_SERVICE_ACCOUNT_JSON = "";
    const r = await runSync(h.env, { trigger: "cron", fetchImpl: g.impl });
    expect(r.skipped).toBe("not_ready");
    expect(g.calls).toHaveLength(0);
  });

  it("sends nothing for draft products", async () => {
    const h = harness();
    setup(h);
    h.db.raw.exec("UPDATE products SET status = 'draft'");
    const g = fakeGoogle();
    const r = await runSync(h.env, { trigger: "cron", fetchImpl: g.impl });
    expect(r.pushed).toBe(0);
    expect(g.productCalls()).toHaveLength(0);
  });

  it("sends every variant to every market in bounded runs, then has nothing left to do", async () => {
    const h = harness();
    setup(h);
    const total = expectedOffers(h);
    expect(total).toBeGreaterThan(0);
    const g = fakeGoogle();
    const first = await runSync(h.env, { trigger: "cron", fetchImpl: g.impl });
    expect(first.pushed).toBe(Math.min(15, total));
    expect(first.remaining).toBe(total - first.pushed);
    // The free plan's 50 subrequests: token + inserts (+ the status read) stay well under it.
    expect(g.calls.length).toBeLessThanOrEqual(1 + 15 + 5);
    const last = await syncAll(h, g.impl);
    expect(last.remaining).toBe(0);
    expect(offerCount(h)).toBe(total);
    expect(h.rows("SELECT COUNT(*) AS n FROM merchant_offers WHERE state = 'synced' AND input_name IS NOT NULL")[0].n).toBe(total);

    // Every request used the stored data source and a bearer token.
    const inserts = g.productCalls().filter((c) => c.method === "POST");
    expect(inserts[0]!.url).toContain("dataSource=accounts%2F123456%2FdataSources%2F789");
    const feedLabels = new Set(inserts.map((c) => c.body.feedLabel));
    expect([...feedLabels].sort()).toEqual(["AU", "GB", "NZ", "US"]);
    const au = inserts.find((c) => c.body.feedLabel === "AU")!;
    expect(au.body.productAttributes.price.currencyCode).toBe("AUD");
    expect(au.body.productAttributes.link).toMatch(/\?variant=var_[^&]+&currency=AUD$/);

    // A further run changes nothing.
    const before = g.calls.length;
    const again = await runSync(h.env, { trigger: "cron", fetchImpl: g.impl });
    expect(again.pushed).toBe(0);
    expect(again.unchanged).toBe(total);
    expect(g.productCalls().filter((c) => c.method === "POST").length).toBe(inserts.length);
    expect(g.calls.length - before).toBeLessThanOrEqual(1); // at most the status read
  });

  it("only advertises in countries the store ships to", async () => {
    const h = harness();
    setup(h, { countries: ["US", "AU"] });
    const g = fakeGoogle();
    await syncAll(h, g.impl);
    const labels = new Set(g.productCalls().filter((c) => c.method === "POST").map((c) => c.body.feedLabel));
    expect([...labels].sort()).toEqual(["AU", "US"]);
    expect(offerCount(h)).toBe(expectedOffers(h));
    // Stop shipping to one of them and its offers come down.
    h.db.raw.exec("UPDATE brands SET allowed_countries = '[\"US\"]'");
    await syncAll(h, g.impl);
    expect(h.rows("SELECT DISTINCT country FROM merchant_offers").map((r) => r.country)).toEqual(["US"]);
    expect(g.calls.some((c) => c.method === "DELETE" && c.url.includes("~AU~"))).toBe(true);
  });

  it("re-sends only the offers whose content changed", async () => {
    const h = harness();
    setup(h);
    const g = fakeGoogle();
    await syncAll(h, g.impl);
    const sent = g.productCalls().filter((c) => c.method === "POST").length;
    const v = h.rows("SELECT id FROM product_variants ORDER BY id LIMIT 1")[0].id;
    h.db.raw.prepare("UPDATE variant_prices SET amount_minor = 29999 WHERE variant_id = ? AND currency = 'AUD'").run(v);
    h.db.raw.prepare("UPDATE product_variants SET in_stock = 0 WHERE id = ?").run(v);
    const r = await syncAll(h, g.impl);
    // The variant's four market offers all change (stock), and nothing else.
    expect(r.pushed).toBeGreaterThan(0);
    const after = g.productCalls().filter((c) => c.method === "POST");
    expect(after.length - sent).toBe(4);
    expect(after.slice(sent).every((c) => c.body.productAttributes.availability === "OUT_OF_STOCK")).toBe(true);
    expect(after.slice(sent).find((c) => c.body.feedLabel === "AU")!.body.productAttributes.price.amountMicros).toBe("299990000");
  });

  it("takes an offer down when its product is unpublished, using the name Google returned", async () => {
    const h = harness();
    setup(h);
    const g = fakeGoogle();
    await syncAll(h, g.impl);
    const pid = h.rows("SELECT id FROM products ORDER BY id LIMIT 1")[0].id;
    const gone = (h.rows("SELECT COUNT(*) AS n FROM merchant_offers o JOIN product_variants v ON v.id = o.variant_id WHERE v.product_id = ?", pid)[0] as { n: number }).n;
    h.db.raw.prepare("UPDATE products SET status = 'archived' WHERE id = ?").run(pid);
    await syncAll(h, g.impl);
    const deletes = g.calls.filter((c) => c.method === "DELETE");
    expect(deletes).toHaveLength(gone);
    expect(deletes[0]!.url).toMatch(/^https:\/\/merchantapi\.googleapis\.com\/products\/v1\/accounts\/123456\/productInputs\/en~[A-Z]{2}~.+\?dataSource=accounts%2F123456%2FdataSources%2F789$/);
    expect(offerCount(h)).toBe(expectedOffers(h));
  });

  it("holds back, rather than sends, a product that cannot be stood behind, and sends it once fixed", async () => {
    const h = harness();
    setup(h);
    const pid = h.rows("SELECT id FROM products ORDER BY id LIMIT 1")[0].id;
    h.db.raw.prepare("UPDATE products SET description_html = '<p>[CONFIRM battery life]</p>' WHERE id = ?").run(pid);
    const g = fakeGoogle();
    await syncAll(h, g.impl);
    const held = h.rows("SELECT state, last_error FROM merchant_offers WHERE state = 'blocked'");
    expect(held.length).toBeGreaterThan(0);
    expect(held[0].last_error).toMatch(/\[CONFIRM/);
    expect(g.productCalls().every((c) => !JSON.stringify(c.body).includes("CONFIRM"))).toBe(true);
    h.db.raw.prepare("UPDATE products SET description_html = '<p>Fixed text.</p>' WHERE id = ?").run(pid);
    await syncAll(h, g.impl);
    expect(h.rows("SELECT COUNT(*) AS n FROM merchant_offers WHERE state = 'blocked'")[0].n).toBe(0);
    expect(offerCount(h)).toBe(expectedOffers(h));
  });

  it("records one offer's rejection, carries on with the rest, and stops retrying it by itself after 5 tries", async () => {
    const h = harness();
    setup(h);
    const bad = h.rows("SELECT sku FROM product_variants ORDER BY id LIMIT 1")[0].sku;
    const g = fakeGoogle({ override: (r) => (r.url.includes("/productInputs:insert") && r.body.offerId === bad && r.body.feedLabel === "US" ? err(400, "Invalid value for [price]") : undefined) });
    const first = await syncAll(h, g.impl);
    expect(first.failed).toBe(1);
    const row = h.rows("SELECT state, attempts, last_error FROM merchant_offers WHERE state = 'error'")[0];
    expect(row).toMatchObject({ state: "error", attempts: 1 });
    expect(row.last_error).toMatch(/Invalid value for \[price\]/);
    expect(offerCount(h)).toBe(expectedOffers(h));
    for (let i = 0; i < 6; i++) await runSync(h.env, { trigger: "cron", fetchImpl: g.impl });
    const stuck = h.rows("SELECT attempts FROM merchant_offers WHERE state = 'error'")[0];
    expect(stuck.attempts).toBe(5);
    const tries = g.productCalls().filter((c) => c.method === "POST" && c.body.offerId === bad && c.body.feedLabel === "US").length;
    expect(tries).toBe(5);
    // The owner's button still retries it.
    await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl: g.impl });
    expect(g.productCalls().filter((c) => c.method === "POST" && c.body.offerId === bad && c.body.feedLabel === "US").length).toBe(6);
  });

  it("stops the whole run on a permission error and does not blame any offer", async () => {
    const h = harness();
    setup(h);
    const g = fakeGoogle({ override: (r) => (r.url.includes("/productInputs:insert") ? err(403, "The caller does not have permission") : undefined) });
    const r = await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl: g.impl });
    expect(r.stopped).toMatch(/does not have permission/);
    expect(g.productCalls()).toHaveLength(1);
    expect(r.remaining).toBeGreaterThan(0);
    expect(h.rows("SELECT COUNT(*) AS n FROM merchant_offers WHERE state = 'error'")[0].n).toBe(0);
    const cfg = h.rows("SELECT last_run_status, last_run_message FROM merchant_center")[0];
    expect(cfg.last_run_status).toBe("error");
    expect(cfg.last_run_message).toMatch(/permission/);
  });

  it("reads Google's verdicts back into the offers", async () => {
    const h = harness();
    setup(h);
    const g0 = fakeGoogle();
    await syncAll(h, g0.impl);
    const rows = h.rows("SELECT offer_id, country FROM merchant_offers ORDER BY offer_id, country");
    const target = rows.find((r) => r.country === "AU")!;
    const g = fakeGoogle({
      products: () =>
        rows.map((r) => ({
          feedLabel: r.country,
          offerId: r.offer_id,
          productStatus:
            r === target
              ? { destinationStatuses: [{ reportingContext: "SHOPPING_ADS", disapprovedCountries: ["AU"] }], itemLevelIssues: [{ code: "misrepresentation", severity: "DISAPPROVED", description: "Misrepresentation of self or product", resolution: "merchant_action", applicableCountries: ["AU"], documentation: "https://support.google.com/merchants/answer/1" }] }
              : { destinationStatuses: [{ reportingContext: "SHOPPING_ADS", approvedCountries: [r.country] }] },
        })),
    });
    const r = await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl: g.impl });
    expect(r.statusPulled).toBe(true);
    // Only a bounded number of rows change per run; manual syncs repeat until Google's picture is complete.
    for (let i = 0; i < 5; i++) await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl: g.impl });
    const bad = h.rows("SELECT approval, issues_json FROM merchant_offers WHERE offer_id = ? AND country = 'AU'", target.offer_id)[0];
    expect(bad.approval).toBe("disapproved");
    expect(JSON.parse(bad.issues_json)[0]).toMatchObject({ code: "misrepresentation", severity: "DISAPPROVED" });
    const us = h.rows("SELECT approval FROM merchant_offers WHERE country = 'US'")[0];
    expect(us.approval).toBe("approved");
    const view = await h.json("GET", "/api/admin/merchant");
    expect(view.body.counts.disapproved).toBe(1);
    expect(view.body.offers[0]).toMatchObject({ approval: "disapproved", country: "AU" });
    expect(view.body.offers[0].issues[0].documentation).toMatch(/support\.google\.com/);
  });

  it("stays inside the free plan's per-run budgets even on the busiest run", async () => {
    const h = harness();
    setup(h);
    const g = fakeGoogle();
    const q = queryCounter(h);
    const r = await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl: g.impl, limit: 20 });
    expect(r.pushed).toBeLessThanOrEqual(20);
    expect(q.count()).toBeLessThanOrEqual(50);
    expect(g.calls.length).toBeLessThanOrEqual(50);
    // Now with everything on Google and a full status page to apply.
    await syncAll(h, g.impl);
    const rows = h.rows("SELECT offer_id, country FROM merchant_offers");
    const g2 = fakeGoogle({ products: () => rows.map((x) => ({ feedLabel: x.country, offerId: x.offer_id, productStatus: { destinationStatuses: [{ approvedCountries: [x.country] }] } })) });
    q.reset();
    await runSync(h.env, { trigger: "manual", actor: "owner@example.com", fetchImpl: g2.impl });
    expect(q.count()).toBeLessThanOrEqual(50);
    expect(g2.calls.length).toBeLessThanOrEqual(50);
  });
});
