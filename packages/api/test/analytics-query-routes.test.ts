import { describe, expect, it } from "vitest";
import { handleAdmin } from "../src/admin/routes.ts";
import { D1, D2, D3, seedFixture } from "./analytics-query-fixture.ts";
import { HOST, harness } from "./ops-harness.ts";

const range = `from=${D1}&to=${D3}`;
const base = "/api/admin/analytics";

type H = ReturnType<typeof harness>;

/**
 * Calls the admin router with a real `waitUntil` that is awaited before returning. The summary route starts the roll-up in the
 * background; real D1 serialises its batches with the other requests', but the in-memory test database cannot interleave two
 * batches, so the tests let the background work finish first (which also means later reads use the rolled-up days).
 */
async function api(h: H, method: string, path: string, as = "owner@example.com"): Promise<{ status: number; body: any; res: Response }> {
  h.env.DEV_ADMIN_EMAIL = as;
  const pending: Promise<unknown>[] = [];
  const res = await handleAdmin(new Request(`https://${HOST}${path}`, { method, headers: { "x-shopiflare": "1" } }), h.env, { waitUntil: (p) => void pending.push(p) });
  await Promise.all(pending);
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, body, res };
}

describe("access", () => {
  it("owners and staff can read every analytics route; anyone else is 403", async () => {
    const h = seedFixture(harness());
    const paths = [`summary?${range}`, `breakdown?dim=country&${range}`, `funnel?${range}`, "realtime", `sessions?${range}`, "sessions/s01", `export?report=summary&${range}`];
    for (const p of paths) {
      for (const as of ["owner@example.com", "staff@example.com"]) {
        const res = await api(h, "GET", `${base}/${p}`, as);
        expect(res.status, `${as} ${p}`).toBe(200);
      }
      expect((await api(h, "GET", `${base}/${p}`, "stranger@example.com")).status, p).toBe(403);
    }
  });

  it("only answers on the admin hostname and only to GET", async () => {
    const h = seedFixture(harness());
    const other = await handleAdmin(new Request(`https://shop.example.test${base}/summary`), h.env);
    expect(other.status).toBe(404);
    for (const p of ["summary", "breakdown", "funnel", "realtime", "sessions", "export"]) {
      expect((await api(h, "POST", `${base}/${p}`)).status, p).toBe(405);
    }
    expect((await api(h, "DELETE", `${base}/sessions/s01`)).status).toBe(405);
  });
});

describe("routes return the documented shapes", () => {
  it("summary", async () => {
    const h = seedFixture(harness());
    const { status, body } = await api(h, "GET", `${base}/summary?${range}&by=day&compare=previous&country=US`);
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(["compare", "currencies", "currency", "granularity", "previous", "previousSeries", "range", "sampled", "series", "timezone", "timezoneIsDefault", "totals"]);
    expect(body.totals.sessions).toBe(8);
    expect(body.series).toHaveLength(3);
    expect(body.previousSeries).toHaveLength(3);
    expect(Object.keys(body.totals).sort()).toEqual(["avgDurationMs", "bounceRate", "cartRate", "checkoutRate", "conversionRate", "orders", "pagesPerSession", "pageviews", "revenueMinor", "sessions", "visitors"]);
    expect(Object.keys(body.series[0]).sort()).toEqual(["avgDurationMs", "bounceRate", "cartRate", "checkoutRate", "conversionRate", "orders", "pagesPerSession", "pageviews", "revenueMinor", "sessions", "t", "visitors"]);
  });

  it("summary defaults to the last 30 days; unknown parameters are ignored; empty values count as absent", async () => {
    const h = seedFixture(harness());
    const { status, body } = await api(h, "GET", `${base}/summary?metric=sessions&foo=bar&country=&compare=none`);
    expect(status).toBe(200);
    expect(body.range.days).toBe(30);
    expect(body.granularity).toBe("day");
  });

  it("breakdown, funnel, realtime, sessions, session", async () => {
    const h = seedFixture(harness());
    const b = await api(h, "GET", `${base}/breakdown?dim=device&${range}&sort=sessions&dir=asc&limit=2&offset=1`);
    expect(b.status).toBe(200);
    expect(b.body.rows.map((r: any) => r.key)).toEqual(["mobile", "desktop"]);
    expect(b.body).toMatchObject({ dim: "device", sort: "sessions", dir: "asc", total: 3 });
    expect((await api(h, "GET", `${base}/funnel?${range}`)).body.steps).toHaveLength(5);
    expect((await api(h, "GET", `${base}/realtime`)).body).toMatchObject({ windowMinutes: 5, activeVisitors: 0 });
    const l = await api(h, "GET", `${base}/sessions?${range}&limit=2`);
    expect(l.body.sessions.map((s: any) => s.id)).toEqual(["s12", "s11"]);
    expect(typeof l.body.nextCursor).toBe("string");
    expect((await api(h, "GET", `${base}/sessions/s03`)).body).toMatchObject({ id: "s03", orderId: "o1", pages: [{ path: "/products/a" }, { path: "/checkout" }], cartAdded: true });
    expect((await api(h, "GET", `${base}/sessions?from=${D2}&to=${D2}&limit=1`)).body.sessions[0].id).toBe("s08");
  });

  it("a hostile filter value is just a value", async () => {
    const h = seedFixture(harness());
    const { status, body } = await api(h, "GET", `${base}/summary?${range}&country=${encodeURIComponent("' OR 1=1 --")}&by=day`);
    expect(status).toBe(200);
    expect(body.totals.sessions).toBe(0);
    expect(h.rows("SELECT COUNT(*) AS n FROM an_sessions")[0].n).toBe(12);
  });
});

describe("validation answers 400 with the field named", () => {
  const bad = async (path: string, expectCode = "invalid_input") => {
    const h = seedFixture(harness());
    const res = await api(h, "GET", `${base}/${path}`);
    expect(res.status, path).toBe(400);
    expect(res.body.error, path).toBe(expectCode);
    return res.body;
  };

  it("dates and ranges", async () => {
    expect((await bad("summary?from=2026-11-05&to=2026-11-01")).message).toMatch(/from must not be after to/);
    expect((await bad("summary?from=2026-13-01&to=2026-11-01")).issues[0]).toMatch(/from/);
    expect((await bad("summary?from=nope&to=2026-11-01")).issues[0]).toMatch(/from/);
    expect((await bad("summary?from=2026-02-30&to=2026-03-01")).issues[0]).toMatch(/valid date/);
    expect((await bad("summary?from=2024-01-01&to=2026-11-01")).message).toMatch(/limited to 800 days/);
    await bad("sessions?from=2020-01-01&to=2026-11-01");
    const ok = await api(harness(), "GET", `${base}/summary?from=2024-09-04&to=2026-11-01&by=month`); // exactly 800 days
    expect(ok.status).toBe(200);
  });

  it("enums, currency, filters", async () => {
    expect((await bad(`summary?${range}&compare=sideways`)).issues[0]).toMatch(/compare/);
    expect((await bad(`summary?${range}&by=minute`)).issues[0]).toMatch(/by/);
    expect((await bad(`summary?${range}&currency=US`)).issues[0]).toMatch(/currency/);
    expect((await bad(`summary?${range}&country=${"x".repeat(301)}`)).issues[0]).toMatch(/country/);
    expect((await bad(`summary?from=2026-10-30&to=2026-11-02&by=hour`)).message).toMatch(/up to 3 days/);
  });

  it("breakdown parameters", async () => {
    expect((await bad(`breakdown?${range}`)).issues[0]).toMatch(/dim/);
    expect((await bad(`breakdown?${range}&dim=planet`)).issues[0]).toMatch(/dim/);
    expect((await bad(`breakdown?${range}&dim=country&sort=password`)).message).toMatch(/sort must be one of/);
    expect((await bad(`breakdown?${range}&dim=page&sort=bounceRate`)).message).toMatch(/sort must be one of: label, views/);
    expect((await bad(`breakdown?${range}&dim=country&dir=up`)).issues[0]).toMatch(/dir/);
    expect((await bad(`breakdown?${range}&dim=country&limit=101`)).issues[0]).toMatch(/limit/);
    expect((await bad(`breakdown?${range}&dim=country&limit=0`)).issues[0]).toMatch(/limit/);
    expect((await bad(`breakdown?${range}&dim=country&limit=abc`)).issues[0]).toMatch(/limit/);
    expect((await bad(`breakdown?${range}&dim=country&offset=-1`)).issues[0]).toMatch(/offset/);
    expect((await bad(`breakdown?${range}&dim=country&q=${"x".repeat(101)}`)).issues[0]).toMatch(/q/);
    const f = await bad(`breakdown?${range}&dim=page&country=US`, "filters_not_supported");
    expect(f.unsupported).toEqual(["country"]);
  });

  it("sessions and export parameters", async () => {
    await bad(`sessions?${range}&limit=51`);
    await bad(`sessions?${range}&cursor=%%%`, "invalid_cursor");
    expect((await bad("export?report=xml")).issues[0]).toMatch(/report/);
    expect((await bad(`export?report=summary&format=xlsx`)).issues[0]).toMatch(/format/);
    expect((await bad(`export?report=breakdown&${range}`)).message).toMatch(/dim is required/);
    expect((await bad(`export?report=pages&dim=country&${range}`)).message).toMatch(/page or dim=exit/);
    await bad(`export?report=breakdown&dim=country&sort=nope&${range}`);
  });

  it("an unknown visit is 404", async () => {
    const h = seedFixture(harness());
    const res = await api(h, "GET", `${base}/sessions/does-not-exist`);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("not_found");
  });
});

describe("the summary route starts the roll-up in the background", () => {
  it("calls waitUntil with the roll-up, which completes the old days and never fails the response", async () => {
    const h = seedFixture(harness());
    h.env.DEV_ADMIN_EMAIL = "staff@example.com";
    const pending: Promise<unknown>[] = [];
    const res = await handleAdmin(new Request(`https://${HOST}${base}/summary?${range}`, { headers: { "x-shopiflare": "1" } }), h.env, { waitUntil: (p) => void pending.push(p) });
    expect(res.status).toBe(200);
    expect(pending).toHaveLength(1);
    await Promise.all(pending);
    // The fixture days are all more than 2 days before the real "today" of any later date.
    expect(h.rows("SELECT day FROM an_rollups ORDER BY day").map((r) => r.day)).toEqual([D1, D2, D3]);
    // Breakdown/funnel/realtime do not start roll-ups (only summary does, as in the plan).
    const before = pending.length;
    await handleAdmin(new Request(`https://${HOST}${base}/funnel?${range}`, { headers: { "x-shopiflare": "1" } }), h.env, { waitUntil: (p) => void pending.push(p) });
    expect(pending.length).toBe(before);
    // A failing roll-up is swallowed (logged), not thrown into waitUntil.
    h.db.raw.exec("DROP TABLE an_daily_pages");
    h.db.raw.exec("DELETE FROM an_rollups");
    h.db.raw.exec("DELETE FROM an_daily_sessions");
    h.db.raw.exec("DELETE FROM an_daily_visitors");
    const errors: unknown[] = [];
    const spy = console.error;
    console.error = (...a: unknown[]) => void errors.push(a);
    try {
      const p2: Promise<unknown>[] = [];
      await handleAdmin(new Request(`https://${HOST}${base}/summary?${range}`, { headers: { "x-shopiflare": "1" } }), h.env, { waitUntil: (p) => void p2.push(p) });
      await expect(Promise.all(p2)).resolves.toBeDefined();
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      console.error = spy;
    }
  });
});
