import { describe, expect, it } from "vitest";
import { MAX_DELETE_PER_CALL, rollupDay, rollupPending } from "../src/analytics/rollup.ts";
import { getAnalyticsBreakdown, getAnalyticsFunnel, getAnalyticsSummary, listAnalyticsSessions } from "../src/services/analytics.ts";
import { D1, D2, D3, NOW, TODAY, counted, insertSession, seedFixture } from "./analytics-query-fixture.ts";
import { harness } from "./ops-harness.ts";

const opts = { now: NOW };
const full = { from: D1, to: D3 };
const tz = "Australia/Sydney";

type H = ReturnType<typeof harness>;

/** Every report the UI can ask for, over ranges that include and straddle rolled-up days. */
async function bundle(h: H): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const range of [full, { from: D2, to: D3 }, { from: D1, to: D1 }]) {
    for (const by of ["day", "week", "month"]) {
      for (const compare of ["none", "previous", "year"]) {
        out[`summary ${range.from}..${range.to} ${by} ${compare}`] = await getAnalyticsSummary(h.env, { ...range, by, compare }, opts);
      }
    }
    for (const filters of [{}, { country: "US" }, { channel: "direct" }, { device: "mobile", country: "AU" }, { landing: "/products/a" }, { region: "(none)" }]) {
      out[`summary ${range.from}..${range.to} ${JSON.stringify(filters)}`] = await getAnalyticsSummary(h.env, { ...range, by: "day", compare: "previous", ...filters }, opts);
      out[`funnel ${range.from}..${range.to} ${JSON.stringify(filters)}`] = await getAnalyticsFunnel(h.env, { ...range, compare: "previous", ...filters }, opts);
      for (const dim of ["country", "region", "device", "browser", "os", "channel", "source", "campaign", "landing"]) {
        out[`breakdown ${range.from}..${range.to} ${dim} ${JSON.stringify(filters)}`] = await getAnalyticsBreakdown(h.env, { ...range, dim, limit: 100, compare: "previous", ...filters }, opts);
      }
    }
    for (const dim of ["page", "exit"]) {
      out[`breakdown ${range.from}..${range.to} ${dim}`] = await getAnalyticsBreakdown(h.env, { ...range, dim, limit: 100, compare: "previous" }, opts);
    }
  }
  return out;
}

const n = (h: H, table: string): number => (h.db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
const rolled = (h: H): string[] => (h.db.raw.prepare("SELECT day FROM an_rollups ORDER BY day").all() as { day: string }[]).map((r) => r.day);

describe("roll-up equals live", () => {
  it("every report is identical before and after the days are rolled up, and after the raw visits are gone", async () => {
    const h = seedFixture(harness());
    const before = await bundle(h);
    expect(Object.keys(before).length).toBeGreaterThan(200);
    expect(n(h, "an_rollups")).toBe(0);

    const r = await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW });
    expect(r.rolledDays).toEqual([D1, D2, D3]);
    expect(rolled(h)).toEqual([D1, D2, D3]);
    // The tables hold the same weighted figures the live query computed.
    expect(h.db.raw.prepare("SELECT SUM(sessions) AS s, SUM(bounces) AS b, SUM(pageviews) AS p, SUM(engaged_ms) AS e, SUM(orders) AS o, SUM(revenue_minor) AS r FROM an_daily_sessions").get()).toEqual({ s: 15, b: 9, p: 24, e: 425000, o: 1, r: 12000 });
    expect(h.db.raw.prepare("SELECT SUM(visitors) AS v FROM an_daily_visitors").get()).toEqual({ v: 14 });
    expect(h.db.raw.prepare("SELECT SUM(views) AS v, SUM(entrances) AS en, SUM(exits) AS ex FROM an_daily_pages").get()).toEqual({ v: 24, en: 15, ex: 15 });
    expect(await bundle(h)).toEqual(before);

    // Remove the raw visits: now ONLY the roll-up can answer (this is what proves the roll-up path is complete).
    h.db.raw.exec("DELETE FROM an_sessions");
    expect(await bundle(h)).toEqual(before);
  });

  it("a mix of rolled-up and live days (today = 3 Nov: 31 Oct and 1 Nov rolled, 2 Nov live) is identical too", async () => {
    const h = seedFixture(harness());
    const before = await bundle(h);
    const r = await rollupPending(h.env, { today: "2026-11-03", timezone: tz, nowMs: NOW });
    expect(r.rolledDays).toEqual([D1, D2]); // today and yesterday stay live: 2 Nov is yesterday
    expect(rolled(h)).toEqual([D1, D2]);
    expect(await bundle(h)).toEqual(before);
    h.db.raw.exec("DELETE FROM an_sessions WHERE day IN ('2026-10-31', '2026-11-01')");
    expect(await bundle(h)).toEqual(before);
  });

  it("the sampled flag survives the roll-up and the deletion of raw visits (only 1 Nov holds a sampled visit)", async () => {
    const h = seedFixture(harness());
    const flag = async (from: string, to: string) => (await getAnalyticsFunnel(h.env, { from, to }, opts)).sampled;
    expect([await flag(D1, D1), await flag(D2, D2), await flag(D3, D3)]).toEqual([false, true, false]);
    await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW });
    h.db.raw.exec("DELETE FROM an_sessions");
    expect([await flag(D1, D1), await flag(D2, D2), await flag(D3, D3), await flag(D1, D3)]).toEqual([false, true, false, true]);
    expect((h.db.raw.prepare("SELECT day, sampled, rolled_at FROM an_rollups ORDER BY day").all() as any[]).map((x) => [x.day, x.sampled, x.rolled_at > 0])).toEqual([[D1, 0, true], [D2, 1, true], [D3, 0, true]]);
  });

  it("blank dimensions (NULL raw, '' rolled), malformed journeys and a long journey do not break or change the roll-up", async () => {
    const h = seedFixture(harness());
    insertSession(h, { id: "bad1", day: D2, hour: 5, v: "vZ", entry: "/x", pages: [], exit: "/y", pv: 1, eng: 0, pagesJson: "garbage" });
    insertSession(h, { id: "bad2", day: D2, hour: 5, v: "vZ2", entry: "/x", pages: [], exit: "/x", pv: 2, eng: 0, pagesJson: '[{"p":5},{"t":1},"str",{"p":"/ok","t":1}]' });
    const before = await bundle(h);
    await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW });
    expect(await bundle(h)).toEqual(before);
    const pages = Object.fromEntries((h.db.raw.prepare("SELECT path, views, sessions, entrances, exits FROM an_daily_pages WHERE day = ?").all(D2) as any[]).map((r) => [r.path, r]));
    expect(pages["/x"]).toMatchObject({ views: 0, sessions: 0, entrances: 2, exits: 1 }); // entrances/exits come from entry_path/exit_path
    expect(pages["/y"]).toMatchObject({ views: 0, entrances: 0, exits: 1 });
    expect(pages["/ok"]).toMatchObject({ views: 1, sessions: 1 });
  });
});

describe("roll-up mechanics", () => {
  it("is idempotent and a stale second run (the race) cannot double count", async () => {
    const h = seedFixture(harness());
    expect(await rollupDay(h.env, D1, NOW)).toBe(true);
    const sessionsRows = n(h, "an_daily_sessions");
    const pagesRows = n(h, "an_daily_pages");
    const visitorsRows = n(h, "an_daily_visitors");
    // Two runs picked the same day before either finished: the second one's batch arrives after the first one's. It must write nothing.
    expect(await rollupDay(h.env, D1, NOW + 1)).toBe(false);
    expect([n(h, "an_daily_sessions"), n(h, "an_daily_pages"), n(h, "an_daily_visitors"), n(h, "an_rollups")]).toEqual([sessionsRows, pagesRows, visitorsRows, 1]);
    expect(h.db.raw.prepare("SELECT SUM(sessions) AS s FROM an_daily_sessions WHERE day = ?").get(D1)).toEqual({ s: 4 });
    expect(h.db.raw.prepare("SELECT rolled_at FROM an_rollups WHERE day = ?").get(D1)).toEqual({ rolled_at: NOW }); // the first run's row stays
    // And whole runs: the second does nothing.
    expect((await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW })).rolledDays).toEqual([D2, D3]);
    expect((await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW })).rolledDays).toEqual([]);
    expect(h.db.raw.prepare("SELECT SUM(sessions) AS s FROM an_daily_sessions").get()).toEqual({ s: 15 });
  });

  it("two runs started together leave one correct set of rows", async () => {
    const h = seedFixture(harness());
    // The test database cannot interleave two batches (one connection), so run them back to back from the same starting list,
    // which is what the race looks like to the second run: its day list was read before the first one wrote.
    const [a, b] = [await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW }), await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW })];
    expect(a.rolledDays).toEqual([D1, D2, D3]);
    expect(b.rolledDays).toEqual([]);
    expect(n(h, "an_rollups")).toBe(3);
    expect(h.db.raw.prepare("SELECT SUM(sessions) AS s FROM an_daily_sessions").get()).toEqual({ s: 15 });
  });

  it("does not roll up today or yesterday, and does nothing for an empty store", async () => {
    const h = seedFixture(harness());
    expect((await rollupPending(h.env, { today: D2, timezone: tz, nowMs: NOW })).rolledDays).toEqual([]); // cutoff is 30 Oct
    expect((await rollupPending(h.env, { today: "2026-11-02", timezone: tz, nowMs: NOW })).rolledDays).toEqual([D1]); // cutoff 31 Oct
    expect((await rollupPending(harness().env, { today: TODAY, timezone: tz })).rolledDays).toEqual([]);
    await expect(rollupPending(h.env, { today: "yesterday", timezone: tz })).rejects.toThrow(/YYYY-MM-DD/);
  });

  it("rolls up at most 7 days per call, oldest first", async () => {
    const h = harness();
    for (let i = 1; i <= 10; i++) insertSession(h, { id: `d${i}`, day: `2026-09-${String(i).padStart(2, "0")}`, hour: 1, v: `v${i}`, entry: "/", pages: ["/"], pv: 1, eng: 0 });
    const a = await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW });
    expect(a.rolledDays).toHaveLength(7);
    expect(a.rolledDays[0]).toBe("2026-09-01");
    expect(rolled(h)).toHaveLength(7);
    expect((await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW })).rolledDays).toEqual(["2026-09-08", "2026-09-09", "2026-09-10"]);
    expect((await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW, maxDays: 0 })).rolledDays).toEqual([]);
  });

  it("one batch of 4 statements per day, 1 query to find the days, 1 for the retention sweep", async () => {
    const h = seedFixture(harness());
    const c = counted(h);
    await rollupPending(c.env, { today: TODAY, timezone: tz, nowMs: NOW });
    expect(c.batches()).toEqual([4, 4, 4]);
    expect(c.count()).toBe(1 + 12 + 1);
    c.reset();
    await rollupPending(c.env, { today: TODAY, timezone: tz, nowMs: NOW }); // nothing left: 2 cheap queries
    expect(c.count()).toBe(2);
  });

  it("deletes raw visits older than 180 days that are rolled up, 500 at a time, and never an unrolled one", async () => {
    const h = harness();
    h.db.raw.exec(
      "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1100) " +
        "INSERT INTO an_sessions (id, visitor_hash, day, hour, started_at, last_seen_at, entry_path, exit_path, country) SELECT 'old' || i, 'v' || i, '2025-01-05', 3, i, i, '/', '/', 'US' FROM n",
    );
    insertSession(h, { id: "recent", day: "2026-11-01", hour: 1, v: "vr", entry: "/", pages: ["/"], pv: 1, eng: 0 });
    const a = await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW });
    expect(MAX_DELETE_PER_CALL).toBe(500);
    expect(a.rolledDays).toEqual(["2025-01-05", "2026-11-01"]);
    expect(a.deletedSessions).toBe(500);
    expect(n(h, "an_sessions")).toBe(601);
    expect((await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW })).deletedSessions).toBe(500);
    expect((await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW })).deletedSessions).toBe(100);
    expect((await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW })).deletedSessions).toBe(0);
    expect(n(h, "an_sessions")).toBe(1); // the recent visit is inside the retention window and stays
    // The old day is still reported, from the roll-up, with the same weighted figures.
    const s = await getAnalyticsSummary(h.env, { from: "2025-01-05", to: "2025-01-05", by: "day" }, opts);
    expect(s.totals).toMatchObject({ sessions: 1100, visitors: 1100 });
    expect((await getAnalyticsBreakdown(h.env, { from: "2025-01-05", to: "2025-01-05", dim: "country" }, opts)).rows).toMatchObject([{ key: "US", sessions: 1100, visitors: 1100 }]);
    // An old visit whose day is NOT rolled up (it arrived after the roll-up passed that day) is neither deleted nor lost: it is counted live.
    insertSession(h, { id: "late", day: "2024-12-31", hour: 1, v: "vl", entry: "/", pages: ["/"], pv: 1, eng: 0 });
    await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW });
    expect(n(h, "an_sessions")).toBe(2);
    expect((await getAnalyticsSummary(h.env, { from: "2024-12-31", to: "2024-12-31", by: "day" }, opts)).totals.sessions).toBe(1);
  });

  it("raw list and detail are unaffected by the roll-up (raw visits stay until the retention)", async () => {
    const h = seedFixture(harness());
    await rollupPending(h.env, { today: TODAY, timezone: tz, nowMs: NOW });
    expect((await listAnalyticsSessions(h.env, { ...full, limit: 50 }, opts)).sessions).toHaveLength(12);
  });
});
