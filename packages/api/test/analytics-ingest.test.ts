import { beforeEach, describe, expect, it } from "vitest";
import { createWorker } from "../src/index.ts";
import { MAX_ENGAGED_MS, MAX_PING_MS, normalizePath } from "../src/analytics/ingest.ts";
import { forgetAnalyticsConfig } from "../src/analytics/salt.ts";
import { LIMITS } from "../src/analytics/types.ts";
import { type Ctx, IP, MIN, T0, UA, beaconRequest, pv, setup } from "./analytics-ingest-harness.ts";
import { fakeTheme } from "./storefront-harness.ts";

describe("normalizePath", () => {
  it.each([
    ["/", "/"],
    ["/Products/Retro-Handheld?utm_source=x#top", "/products/retro-handheld"],
    ["/collections/", "/collections"],
    ["/checkout/success?session_id=cs_live_secret", "/checkout/success"],
    ["/order/AbC123_secretTOKEN", "/order/*"],
    ["/order/a/b/c?x=1", "/order/*"],
    ["/order/abc.def", "/order/*"],
    ["/x/email/c/AbC123_secretTOKEN", "/x/email/*"],
    ["https://shop.example.test/Track?o=1", "/track"],
    ["/checkout", "/checkout"],
  ])("%s becomes %s", (input, out) => expect(normalizePath(input)).toBe(out));

  it.each(["/api/t", "/api", "/_admin/x", "/media/media/2026/a.png", "/s/anything", "/favicon.ico", "/robots.txt", "/sitemap.xml", "/.well-known/x", "/cdn-cgi/trace", "/assets/app.js", "/js/analytics.js", "products/x", "//evil.example/x", "", "/a b", "/a\u0000b", "/x\\y"])(
    "%j is not a storefront page",
    (input) => expect(normalizePath(input)).toBeNull(),
  );

  it("truncates to 200 characters", () => {
    expect(normalizePath("/products/" + "a".repeat(500))).toHaveLength(200);
  });
});

describe("POST /api/t: visits", () => {
  let c: Ctx;
  beforeEach(() => {
    c = setup();
  });

  it("starts a visit with every dimension, and answers 204 with no body and no cookie", async () => {
    const res = await c.send(pv("/products/go-max?utm_source=ignored", { r: "https://www.google.com/search?q=handheld", w: 1200, l: "en-AU" }), { region: "New South Wales" });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(res.headers.get("set-cookie")).toBeNull();
    const [s] = c.sessions();
    expect(s).toMatchObject({
      brand_id: 1,
      day: "2026-12-08",
      hour: 3,
      started_at: T0,
      last_seen_at: T0,
      pageviews: 1,
      engaged_ms: 0,
      interacted: 0,
      entry_path: "/products/go-max",
      exit_path: "/products/go-max",
      referrer_host: "google.com",
      channel: "organic_search",
      source: "google.com",
      medium: "organic",
      campaign: null,
      country: "AU",
      region: "New South Wales",
      device: "desktop",
      browser: "Chrome",
      os: "Windows",
      screen: "lg",
      language: "en",
      weight: 1,
      product_viewed: 1,
      cart_added: 0,
      checkout_started: 0,
      order_id: null,
      revenue_minor: 0,
    });
    expect(s.visitor_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.parse(s.pages_json)).toEqual([{ p: "/products/go-max", t: T0 }]);
    expect(c.count("an_budget")).toBe(1);
  });

  it("takes attribution from the pv, utm tags beat the referrer, click ids count as paid", async () => {
    await c.send(pv("/", { r: "https://l.facebook.com/", q: { utm_source: "Newsletter", utm_medium: "email", utm_campaign: "X".repeat(200), gclid: "1" } }));
    expect(c.sessions()[0]).toMatchObject({ channel: "paid", source: "newsletter", medium: "email", referrer_host: "l.facebook.com" });
    expect(c.sessions()[0].campaign).toHaveLength(80);
  });

  it("an own-host referrer is not a source", async () => {
    await c.send(pv("/products/x", { r: "https://shop.example.test/collections" }));
    expect(c.sessions()[0]).toMatchObject({ channel: "direct", source: null, referrer_host: null });
  });

  it("never stores the raw width, only the size band", async () => {
    await c.send(pv("/", { w: 1337 }));
    const s = c.sessions()[0];
    expect(s.screen).toBe("lg");
    expect(JSON.stringify(s)).not.toContain("1337");
  });

  it("a second page view updates the same row", async () => {
    await c.send(pv("/"));
    await c.send(pv("/products/go-max"), { now: T0 + 2 * MIN });
    await c.send(pv("/checkout"), { now: T0 + 4 * MIN });
    const rows = c.sessions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ pageviews: 3, entry_path: "/", exit_path: "/checkout", interacted: 1, product_viewed: 1, checkout_started: 1, last_seen_at: T0 + 4 * MIN, started_at: T0 });
    expect(JSON.parse(rows[0].pages_json)).toEqual([
      { p: "/", t: T0 },
      { p: "/products/go-max", t: T0 + 2 * MIN },
      { p: "/checkout", t: T0 + 4 * MIN },
    ]);
    expect(c.count("an_budget")).toBe(1);
    expect((c.db.raw.prepare("SELECT sessions FROM an_budget").get() as any).sessions).toBe(1);
  });

  it("caps pages_json at the maximum but keeps counting page views", async () => {
    for (let i = 0; i < LIMITS.maxPagesPerSession + 5; i++) await c.send(pv(`/products/p${i}`), { now: T0 + i * 1000 });
    const [s] = c.sessions();
    expect(JSON.parse(s.pages_json)).toHaveLength(LIMITS.maxPagesPerSession);
    expect(s.pageviews).toBe(LIMITS.maxPagesPerSession + 5);
    expect(s.exit_path).toBe(`/products/p${LIMITS.maxPagesPerSession + 4}`);
  });

  it("more than 30 minutes idle starts a new visit; exactly 30 minutes does not", async () => {
    await c.send(pv("/"));
    await c.send(pv("/a"), { now: T0 + LIMITS.sessionIdleMs });
    expect(c.sessions()).toHaveLength(1);
    await c.send(pv("/b"), { now: T0 + LIMITS.sessionIdleMs + LIMITS.sessionIdleMs + 1 });
    const rows = c.sessions();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ entry_path: "/b", pageviews: 1 });
    expect(c.count("an_budget")).toBe(1);
    expect((c.db.raw.prepare("SELECT sessions FROM an_budget").get() as any).sessions).toBe(2);
  });

  it("different visitors (IP or user agent) get different visits", async () => {
    await c.send(pv("/"));
    await c.send(pv("/"), { ip: "198.51.100.9" });
    await c.send(pv("/"), { ua: UA.replace("126", "125") });
    expect(c.sessions()).toHaveLength(3);
    expect(new Set(c.sessions().map((s) => s.visitor_hash)).size).toBe(3);
  });

  it("starts a new day at local midnight in the store's zone, not at UTC midnight", async () => {
    c.db.raw.exec("UPDATE brands SET timezone = 'Australia/Sydney'");
    forgetAnalyticsConfig(c.env);
    const before = Date.UTC(2026, 11, 8, 12, 59); // 23:59 on the 8th in Sydney
    const after = before + 2 * MIN; // 00:01 on the 9th in Sydney; still the 8th in UTC
    await c.send(pv("/"), { now: before });
    await c.send(pv("/a"), { now: after });
    const rows = c.sessions();
    expect(rows).toHaveLength(2);
    expect(rows.map((s) => [s.day, s.hour])).toEqual([["2026-12-08", 23], ["2026-12-09", 0]]);
    expect(rows[0].visitor_hash).not.toBe(rows[1].visitor_hash);
  });

  it("the same two instants are one visit in UTC", async () => {
    await c.send(pv("/"), { now: Date.UTC(2026, 11, 8, 12, 59) });
    await c.send(pv("/a"), { now: Date.UTC(2026, 11, 8, 13, 1) });
    expect(c.sessions()).toHaveLength(1);
  });

  it("country comes from Cloudflare only, and unknown values are null", async () => {
    await c.send(pv("/"), { country: "nz" });
    await c.send(pv("/"), { country: "XX", ip: "198.51.100.1" });
    await c.send(pv("/"), { country: "T1", ip: "198.51.100.2" });
    await c.send(pv("/"), { country: null, ip: "198.51.100.3" });
    expect(c.sessions().map((s) => s.country)).toEqual(["NZ", null, null, null]);
  });

  it("every row is scoped to the install's brand", async () => {
    c.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) SELECT 2, 'B', 'b.example', 'BB', default_currency, allowed_countries, support_email FROM brands WHERE id = 1");
    const two = setup();
    two.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) SELECT 2, 'B', 'b.example', 'BB', default_currency, allowed_countries, support_email FROM brands WHERE id = 1");
    two.env.BRAND_ID = "2";
    await two.send(pv("/"));
    expect(two.sessions()[0].brand_id).toBe(2);
    expect((two.db.raw.prepare("SELECT brand_id FROM an_budget").get() as any).brand_id).toBe(2);
  });
});

describe("POST /api/t: what is dropped (always 204, never a row)", () => {
  let c: Ctx;
  beforeEach(() => {
    c = setup();
  });
  const dropped = async (body: unknown, opts = {}) => {
    const res = await c.send(body, opts);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(c.count("an_sessions")).toBe(0);
    expect(c.count("an_budget")).toBe(0);
  };

  it("honours Do Not Track and Global Privacy Control", async () => {
    await dropped(pv("/"), { headers: { dnt: "1" } });
    await dropped(pv("/"), { headers: { "sec-gpc": "1" } });
    // DNT: 0 is an explicit "track me" and is recorded
    await c.send(pv("/"), { headers: { dnt: "0" } });
    expect(c.sessions()).toHaveLength(1);
  });

  it("drops bots and a missing user agent", async () => {
    await dropped(pv("/"), { ua: "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" });
    await dropped(pv("/"), { ua: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/126.0.0.0 Safari/537.36" });
    await dropped(pv("/"), { ua: "curl/8.5.0" });
    await dropped(pv("/"), { ua: null });
  });

  it("drops prefetch requests", async () => {
    await dropped(pv("/"), { headers: { purpose: "prefetch" } });
    await dropped(pv("/"), { headers: { "sec-purpose": "prefetch;prerender" } });
  });

  it("drops non-storefront paths", async () => {
    for (const p of ["/api/cart/quote", "/_admin/x", "/media/media/2026/12/a.jpg", "/s/x", "/favicon.ico", "/robots.txt", "/js/cart.js", "relative", ""]) await dropped(pv(p));
  });

  it("drops oversized and malformed bodies and wrong shapes", async () => {
    await dropped(null, { raw: JSON.stringify(pv("/", { r: "https://x.example/" + "a".repeat(3000) })) });
    await dropped(null, { raw: "x".repeat(2049) });
    await dropped(null, { raw: "{not json" });
    await dropped(null, { raw: "" });
    await dropped(null, { raw: "[]" });
    await dropped(null, { raw: "null" });
    await dropped({ e: "nope", p: "/" });
    await dropped({ e: "pv" });
    await dropped({ e: "pv", p: 5 });
  });

  it("answers 204 even when the database fails", async () => {
    const broken = setup();
    broken.env.DB = { prepare: () => { throw new Error("db down"); } } as unknown as D1Database;
    const res = await broken.send(pv("/"));
    expect(res.status).toBe(204);
  });

  it("ignores junk in optional fields instead of dropping the visit", async () => {
    await c.send({ e: "pv", p: "/", r: 5, q: "nope", w: "wide", l: {}, d: "x" });
    const [s] = c.sessions();
    expect(s).toMatchObject({ entry_path: "/", channel: "direct", screen: null, language: null });
  });
});

describe("POST /api/t: privacy", () => {
  it("masks order tokens and checkout session ids in every stored column", async () => {
    const c = setup();
    await c.send(pv("/order/SecretTokenAbC123xyz?x=1"));
    await c.send(pv("/checkout/success?session_id=cs_live_a1b2c3"), { now: T0 + MIN });
    const [s] = c.sessions();
    expect(s.entry_path).toBe("/order/*");
    expect(s.exit_path).toBe("/checkout/success");
    const all = JSON.stringify(s);
    for (const secret of ["SecretToken", "secrettoken", "cs_live", "a1b2c3", "session_id"]) expect(all).not.toContain(secret);
  });

  it("keeps only the referrer host, never its path or query", async () => {
    const c = setup();
    await c.send(pv("/", { r: "https://blog.example.org/private/path?email=me@example.com#frag" }));
    const [s] = c.sessions();
    expect(s.referrer_host).toBe("blog.example.org");
    expect(JSON.stringify(s)).not.toMatch(/private|email|frag/);
  });

  it("does not store the IP address or the user agent anywhere", async () => {
    const c = setup();
    await c.send(pv("/products/x", { r: "https://www.google.com/" }), { region: "New South Wales" });
    await c.send({ e: "ping", p: "/products/x", d: 5000 }, { now: T0 + MIN });
    await c.send({ e: "cart", p: "/products/x" }, { now: T0 + 2 * MIN });
    // every column of every analytics row, plus the brand row that holds the salt
    const dump = JSON.stringify([c.sessions(), c.db.raw.prepare("SELECT * FROM an_budget").all(), c.db.raw.prepare("SELECT * FROM audit_log").all()]);
    for (const needle of [IP, "203.0.113", UA, "Mozilla", "Chrome/126", "Windows NT", "AppleWebKit"]) expect(dump).not.toContain(needle);
  });
});

describe("POST /api/t: engagement and cart events", () => {
  let c: Ctx;
  beforeEach(async () => {
    c = setup();
    await c.send(pv("/products/x"));
  });

  it("adds engaged time and refreshes last_seen_at", async () => {
    await c.send({ e: "ping", p: "/products/x", d: 12_345.9 }, { now: T0 + 3 * MIN });
    await c.send({ e: "ping", p: "/products/x", d: 1000 }, { now: T0 + 4 * MIN });
    expect(c.sessions()[0]).toMatchObject({ engaged_ms: 13_345, last_seen_at: T0 + 4 * MIN, pageviews: 1 });
  });

  it("clamps each ping to 30 minutes and the visit total to 4 hours", async () => {
    await c.send({ e: "ping", p: "/", d: 99 * MIN * 60 }, { now: T0 + MIN });
    expect(c.sessions()[0].engaged_ms).toBe(MAX_PING_MS);
    for (let i = 0; i < 12; i++) await c.send({ e: "ping", p: "/", d: MAX_PING_MS }, { now: T0 + (2 + i) * MIN });
    expect(c.sessions()[0].engaged_ms).toBe(MAX_ENGAGED_MS);
  });

  it("ignores zero, negative and non-numeric durations", async () => {
    for (const d of [0, -5, "abc", null, 0.4]) await c.send({ e: "ping", p: "/", d }, { now: T0 + MIN });
    expect(c.sessions()[0]).toMatchObject({ engaged_ms: 0, last_seen_at: T0 });
  });

  it("a ping sent after a long read still lands on the visit (within one idle window plus one ping)", async () => {
    await c.send({ e: "ping", p: "/", d: 25 * MIN }, { now: T0 + 40 * MIN });
    expect(c.sessions()[0].engaged_ms).toBe(25 * MIN);
    await c.send({ e: "ping", p: "/", d: 5 * MIN }, { now: T0 + 40 * MIN + LIMITS.sessionIdleMs + MAX_PING_MS + 1 });
    expect(c.sessions()[0].engaged_ms).toBe(25 * MIN); // too late: dropped
  });

  it("a ping or cart event without a recorded visit is dropped, not turned into one", async () => {
    await c.send({ e: "ping", p: "/", d: 5000 }, { ip: "198.51.100.5" });
    await c.send({ e: "cart", p: "/" }, { ip: "198.51.100.5" });
    expect(c.sessions()).toHaveLength(1);
  });

  it("cart marks the visit as carted and interacted", async () => {
    expect(c.sessions()[0]).toMatchObject({ cart_added: 0, interacted: 0 });
    const res = await c.send({ e: "cart", p: "/products/x", r: "https://www.google.com/", q: { utm_medium: "cpc" } }, { now: T0 + MIN });
    expect(res.status).toBe(204);
    expect(c.sessions()[0]).toMatchObject({ cart_added: 1, interacted: 1, pageviews: 1, last_seen_at: T0 + MIN });
    // attribution is the pv's job: a cart beacon's referrer and utm tags change nothing
    expect(c.sessions()[0]).toMatchObject({ channel: "direct", medium: null });
  });

  it("does not let an out-of-order beacon move last_seen_at backwards", async () => {
    await c.send({ e: "ping", p: "/", d: 1000 }, { now: T0 + 5 * MIN });
    await c.send({ e: "ping", p: "/", d: 1000 }, { now: T0 + 2 * MIN });
    expect(c.sessions()[0].last_seen_at).toBe(T0 + 5 * MIN);
  });
});

describe("POST /api/t: sampling", () => {
  const cap = LIMITS.sessionsPerUtcDayBeforeSampling;
  const seed = (c: Ctx, sessions: number) => c.db.raw.exec(`INSERT INTO an_budget (brand_id, utc_day, sessions) VALUES (1, '2026-12-08', ${sessions})`);
  const visitors = (n: number) => Array.from({ length: n }, (_, i) => `198.51.100.${i + 1}`);

  it("stores everything up to the cap, with weight 1", async () => {
    const c = setup();
    seed(c, cap - 1);
    await c.send(pv("/"));
    expect(c.sessions()).toHaveLength(1);
    expect(c.sessions()[0].weight).toBe(1);
    expect((c.db.raw.prepare("SELECT sessions FROM an_budget").get() as any).sessions).toBe(cap);
  });

  it("past the cap stores 1 visitor in N with weight N, chosen by the visitor hash", async () => {
    const c = setup();
    seed(c, cap); // the next visit is number cap + 1: N = 2
    const ips = visitors(60);
    for (const ip of ips) await c.send(pv("/"), { ip });
    const rows = c.sessions();
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.length).toBeLessThan(50);
    expect(new Set(rows.map((r) => r.weight))).toEqual(new Set([2]));
    // a stored visitor's next page view continues their visit, it does not start another
    const keep = rows.length;
    for (const ip of ips) await c.send(pv("/a"), { ip, now: T0 + MIN });
    const after = c.sessions();
    expect(after.filter((r) => r.pageviews > 1).length).toBe(keep);
    expect(after.every((r) => r.weight === 2)).toBe(true);
  });

  it("the decision is deterministic: a dropped visitor is dropped again, a kept visitor is kept", async () => {
    const c = setup();
    seed(c, cap);
    const outcome = new Map<string, boolean>();
    for (const ip of visitors(30)) {
      const before = c.sessions().length;
      await c.send(pv("/"), { ip });
      outcome.set(ip, c.sessions().length > before);
    }
    expect([...outcome.values()]).toContain(true);
    expect([...outcome.values()]).toContain(false);
    const stored = c.sessions().length;
    for (const ip of visitors(30)) await c.send(pv("/again"), { ip, now: T0 + 5000 });
    expect(c.sessions()).toHaveLength(stored); // nobody new got in on a second page view
  });

  it("N grows with demand: three times the cap means weight 4", async () => {
    const c = setup();
    seed(c, cap * 3);
    for (const ip of visitors(200)) await c.send(pv("/"), { ip });
    const rows = c.sessions();
    expect(rows.length).toBeGreaterThan(0);
    // the counter moved on every visit, so N is 4 at the start and rises slowly; every stored weight is the N in force
    for (const r of rows) expect(r.weight).toBeGreaterThanOrEqual(4);
    expect(rows.length).toBeLessThan(120);
    // the estimate is roughly unbiased: stored weight sums to about the visits received
    const estimate = rows.reduce((n, r) => n + r.weight, 0);
    expect(estimate).toBeGreaterThan(100);
    expect(estimate).toBeLessThan(400);
  });

  it("the budget is per UTC day", async () => {
    const c = setup();
    seed(c, cap * 5);
    await c.send(pv("/"), { now: Date.UTC(2026, 11, 9, 3, 0) });
    expect(c.sessions()[0].weight).toBe(1);
  });
});

describe("POST /api/t: write cost", () => {
  it("a page view of a known visit is one read and one write; a new visit adds the budget row", async () => {
    const c = setup();
    const log: string[] = [];
    const real = c.env.DB;
    c.env.DB = new Proxy(real, { get: (t, k) => (k === "prepare" ? (sql: string) => (log.push(sql.trim().split(/\s+/)[0]!.toUpperCase()), t.prepare(sql)) : (t as any)[k]) }) as D1Database;
    await c.send(pv("/")); // warms the per-isolate salt cache (extra brands statements)
    log.length = 0;
    await c.send(pv("/a"), { now: T0 + 10_000 });
    expect(log).toEqual(["SELECT", "UPDATE"]);
    log.length = 0;
    await c.send({ e: "ping", p: "/a", d: 3000 }, { now: T0 + 20_000 });
    expect(log).toEqual(["SELECT", "UPDATE"]);
    log.length = 0;
    await c.send({ e: "cart", p: "/a" }, { now: T0 + 30_000 });
    expect(log).toEqual(["SELECT", "UPDATE"]);
    log.length = 0;
    await c.send(pv("/"), { ip: "198.51.100.200", now: T0 + 40_000 }); // all inside the 60 s time zone cache window
    expect(log).toEqual(["SELECT", "INSERT", "INSERT"]); // find, budget row, session row
  });
});

describe("the Worker route", () => {
  const worker = createWorker({ theme: fakeTheme() });
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

  it("POST /api/t answers 204 and records a visit; other methods are 405", async () => {
    const c = setup();
    const res = await worker.fetch!(beaconRequest(pv("/products/x")) as never, c.env, ctx);
    expect(res.status).toBe(204);
    expect(c.sessions()).toHaveLength(1);
    for (const method of ["GET", "PUT", "DELETE", "HEAD"]) {
      const r = await worker.fetch!(new Request("https://shop.example.test/api/t", { method }) as never, c.env, ctx);
      expect(r.status).toBe(405);
    }
    expect(c.sessions()).toHaveLength(1);
  });
});
