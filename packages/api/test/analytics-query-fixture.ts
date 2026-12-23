import type { Harness } from "./ops-harness.ts";

// The fixture for the analytics query tests: 12 stored visits over 3 store-local days, written straight into `an_sessions`
// (the ingest side is tested elsewhere). Every expected number in the tests is computed by hand from THIS table.
//
//   day 1  2026-10-31 (Saturday)   s01..s04
//   day 2  2026-11-01 (Sunday)     s05..s08   (s07 is sampled, weight 4)
//   day 3  2026-11-02 (Monday)     s09..s12
//
// The days straddle a month boundary (31 Oct / 1 Nov) and a week boundary (Sunday 1 Nov / Monday 2 Nov).
//
//  id   day hr visitor country region device  browser  os      channel        source      campaign entry            pages (journey)                              exit           pv  engaged  inter prod cart chk order    w
//  s01  d1  09 vA      AU      NSW    mobile  Chrome   Android direct         -           -        /                 /                                            /              1   10000    0     0    0    0   -        1   bounce
//  s02  d1  10 vB      AU      NSW    desktop Safari   macOS   organic_search google      -        /                 / /products/a /cart                          /cart          3   60000    1     1    1    0   -        1
//  s03  d1  11 vC      US      CA     desktop Chrome   Windows paid           google      summer   /products/a       /products/a /checkout                        /checkout      2   30000    1     1    1    1   o1 USD 12000 1
//  s04  d1  23 vD      US      -      tablet  Safari   iOS     social         facebook    -        /                 /                                            /              1   5000     0     0    0    0   -        1   bounce
//  s05  d2  00 vE      AU      VIC    mobile  Chrome   Android direct         -           -        /                 / /products/b                                /products/b    2   40000    1     1    0    0   -        1
//  s06  d2  01 vE      AU      VIC    mobile  Chrome   Android direct         -           -        /                 /                                            /              1   0        0     0    0    0   -        1   bounce (same visitor as s05)
//  s07  d2  14 vF      US      TX     desktop Firefox  Linux   organic_search bing        -        /                 /                                            /              1   20000    0     0    0    0   -        4   bounce, sampled
//  s08  d2  15 vG      AU      NSW    desktop Chrome   Windows email          newsletter  nov      /products/b       /products/b /cart                            /cart          2   50000    1     1    1    0   -        1
//  s09  d3  08 vH      AU      NSW    mobile  Chrome   Android direct         -           -        /                 /                                            /              1   0        0     0    0    0   -        1   bounce
//  s10  d3  12 vI      US      CA     mobile  Safari   iOS     social         facebook    -        /products/a       /products/a /products/b /cart /checkout      /checkout      4   120000   1     1    1    1   -        1   (abandoned checkout)
//  s11  d3  13 vJ      AU      NSW    desktop Chrome   Windows direct         -           -        /                 / /products/a                                /products/a    2   30000    1     1    0    0   -        1
//  s12  d3  20 vK      US      CA     desktop Chrome   Windows referral       reddit.com  -        /                 /                                            /              1   0        0     0    0    0   -        1   bounce

export const D1 = "2026-10-31";
export const D2 = "2026-11-01";
export const D3 = "2026-11-02";

export interface Seed {
  id: string;
  day: string;
  hour: number;
  v: string;
  country?: string | null;
  region?: string | null;
  device?: string;
  browser?: string | null;
  os?: string | null;
  channel?: string;
  source?: string | null;
  campaign?: string | null;
  entry: string;
  pages: string[];
  exit?: string;
  pv: number;
  eng: number;
  inter?: number;
  prod?: number;
  cart?: number;
  chk?: number;
  order?: string | null;
  currency?: string | null;
  revenue?: number;
  w?: number;
  startedAt?: number;
  lastSeenAt?: number;
  pagesJson?: string;
}

export function insertSession(h: Harness, s: Seed): void {
  const startedAt = s.startedAt ?? Date.parse(`${s.day}T${String(s.hour).padStart(2, "0")}:00:00Z`) + Number(s.id.replace(/\D/g, "")) * 1000;
  const pages = JSON.stringify(s.pages.map((p, i) => ({ p, t: startedAt + i * 1000 })));
  h.db.raw
    .prepare(
      "INSERT INTO an_sessions (id, brand_id, visitor_hash, day, hour, started_at, last_seen_at, pageviews, engaged_ms, interacted, entry_path, exit_path, pages_json, referrer_host, channel, source, medium, campaign, country, region, device, browser, os, weight, product_viewed, cart_added, checkout_started, order_id, currency, revenue_minor) " +
        "VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      s.id, s.v, s.day, s.hour, startedAt, s.lastSeenAt ?? startedAt + 60_000, s.pv, s.eng, s.inter ?? 0, s.entry, s.exit ?? s.pages[s.pages.length - 1] ?? s.entry, s.pagesJson ?? pages,
      s.channel ?? "direct", s.source ?? null, s.campaign ?? null, s.country === undefined ? null : s.country, s.region ?? null, s.device ?? "desktop", s.browser ?? null, s.os ?? null,
      s.w ?? 1, s.prod ?? 0, s.cart ?? 0, s.chk ?? 0, s.order ?? null, s.currency ?? null, s.revenue ?? 0,
    );
}

export const FIXTURE: Seed[] = [
  { id: "s01", day: D1, hour: 9, v: "vA", country: "AU", region: "NSW", device: "mobile", browser: "Chrome", os: "Android", channel: "direct", entry: "/", pages: ["/"], pv: 1, eng: 10000 },
  { id: "s02", day: D1, hour: 10, v: "vB", country: "AU", region: "NSW", device: "desktop", browser: "Safari", os: "macOS", channel: "organic_search", source: "google", entry: "/", pages: ["/", "/products/a", "/cart"], pv: 3, eng: 60000, inter: 1, prod: 1, cart: 1 },
  { id: "s03", day: D1, hour: 11, v: "vC", country: "US", region: "CA", device: "desktop", browser: "Chrome", os: "Windows", channel: "paid", source: "google", campaign: "summer", entry: "/products/a", pages: ["/products/a", "/checkout"], pv: 2, eng: 30000, inter: 1, prod: 1, cart: 1, chk: 1, order: "o1", currency: "USD", revenue: 12000 },
  { id: "s04", day: D1, hour: 23, v: "vD", country: "US", region: null, device: "tablet", browser: "Safari", os: "iOS", channel: "social", source: "facebook", entry: "/", pages: ["/"], pv: 1, eng: 5000 },
  { id: "s05", day: D2, hour: 0, v: "vE", country: "AU", region: "VIC", device: "mobile", browser: "Chrome", os: "Android", channel: "direct", entry: "/", pages: ["/", "/products/b"], pv: 2, eng: 40000, inter: 1, prod: 1 },
  { id: "s06", day: D2, hour: 1, v: "vE", country: "AU", region: "VIC", device: "mobile", browser: "Chrome", os: "Android", channel: "direct", entry: "/", pages: ["/"], pv: 1, eng: 0 },
  { id: "s07", day: D2, hour: 14, v: "vF", country: "US", region: "TX", device: "desktop", browser: "Firefox", os: "Linux", channel: "organic_search", source: "bing", entry: "/", pages: ["/"], pv: 1, eng: 20000, w: 4 },
  { id: "s08", day: D2, hour: 15, v: "vG", country: "AU", region: "NSW", device: "desktop", browser: "Chrome", os: "Windows", channel: "email", source: "newsletter", campaign: "nov", entry: "/products/b", pages: ["/products/b", "/cart"], pv: 2, eng: 50000, inter: 1, prod: 1, cart: 1 },
  { id: "s09", day: D3, hour: 8, v: "vH", country: "AU", region: "NSW", device: "mobile", browser: "Chrome", os: "Android", channel: "direct", entry: "/", pages: ["/"], pv: 1, eng: 0 },
  { id: "s10", day: D3, hour: 12, v: "vI", country: "US", region: "CA", device: "mobile", browser: "Safari", os: "iOS", channel: "social", source: "facebook", entry: "/products/a", pages: ["/products/a", "/products/b", "/cart", "/checkout"], pv: 4, eng: 120000, inter: 1, prod: 1, cart: 1, chk: 1 },
  { id: "s11", day: D3, hour: 13, v: "vJ", country: "AU", region: "NSW", device: "desktop", browser: "Chrome", os: "Windows", channel: "direct", entry: "/", pages: ["/", "/products/a"], pv: 2, eng: 30000, inter: 1, prod: 1 },
  { id: "s12", day: D3, hour: 20, v: "vK", country: "US", region: "CA", device: "desktop", browser: "Chrome", os: "Windows", channel: "referral", source: "reddit.com", entry: "/", pages: ["/"], pv: 1, eng: 0 },
];

/** Seeds the fixture, sets the store time zone (so the "still UTC" nudge is off) and returns the harness. */
export function seedFixture(h: Harness): Harness {
  h.db.raw.exec("UPDATE brands SET timezone = 'Australia/Sydney' WHERE id = 1");
  for (const s of FIXTURE) insertSession(h, s);
  return h;
}

/** A clock for the service functions: Sydney is UTC+11 on 2026-11-10, so noon UTC is 23:00 local on the 10th. */
export const NOW = Date.parse("2026-11-10T12:00:00Z");
export const TODAY = "2026-11-10";

/** Wraps a harness's database to count every statement that runs (a batch counts each of its statements) and the size of each batch. D1 Free allows 50 queries per invocation. */
export function counted(h: Harness) {
  const real = h.env.DB as any;
  let n = 0;
  const batches: number[] = [];
  const wrap = (st: any): any => ({
    inner: st,
    bind: (...a: unknown[]) => wrap(st.bind(...a)),
    first: (...a: unknown[]) => (n++, st.first(...a)),
    all: (...a: unknown[]) => (n++, st.all(...a)),
    run: (...a: unknown[]) => (n++, st.run(...a)),
  });
  const db = {
    prepare: (sql: string) => wrap(real.prepare(sql)),
    batch: (sts: any[]) => ((n += sts.length), batches.push(sts.length), real.batch(sts.map((x) => x.inner))),
  };
  return { env: { ...h.env, DB: db as unknown as D1Database }, count: () => n, batches: () => batches, reset: () => ((n = 0), (batches.length = 0)) };
}
