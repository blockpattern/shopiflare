import { describe, expect, it } from "vitest";
import { exportReport } from "../src/analytics/export.ts";
import { countryNameLookups, daysBetween, mondayOf, resetCountryNameCache, yearEarlier } from "../src/analytics/query.ts";
import { getAnalyticsBreakdown, getAnalyticsFunnel, getAnalyticsRealtime, getAnalyticsSession, getAnalyticsSummary, listAnalyticsSessions } from "../src/services/analytics.ts";
import { D1, D2, D3, NOW, TODAY, counted, insertSession, seedFixture } from "./analytics-query-fixture.ts";
import { harness } from "./ops-harness.ts";

// Every expected number below is computed by hand from the table at the top of analytics-query-fixture.ts.
const opts = { now: NOW };
const full = { from: D1, to: D3 };

describe("summary: KPIs, series and comparison", () => {
  it("totals for the whole fixture (weights, bounce, visitors, rates)", async () => {
    const h = seedFixture(harness());
    const s = await getAnalyticsSummary(h.env, full, opts);
    expect(s.range).toEqual({ from: D1, to: D3, days: 3 });
    expect(s.timezone).toBe("Australia/Sydney");
    expect(s.timezoneIsDefault).toBe(false);
    expect(s.currency).toBe("USD");
    expect(s.sampled).toBe(true); // s07 has weight 4
    expect(s.compare).toBeNull();
    expect(s.previous).toBeNull();
    expect(s.previousSeries).toBeNull();
    // 12 stored visits, one with weight 4: 11 + 4 = 15 sessions; vE had two visits on one day: 14 visitors.
    expect(s.totals).toEqual({
      visitors: 14,
      sessions: 15,
      pageviews: 24, // 7 + 9 + 8 (s07 counts 4 views)
      bounceRate: 9 / 15, // s01 s04 | s06 s07(x4) | s09 s12
      avgDurationMs: 28333, // 425000 / 15 = 28333.33
      pagesPerSession: 24 / 15,
      cartRate: 4 / 15,
      checkoutRate: 2 / 15,
      conversionRate: 1 / 15,
      orders: 1,
      revenueMinor: 12000,
    });
  });

  it("a day series, in order, with every KPI", async () => {
    const h = seedFixture(harness());
    const s = await getAnalyticsSummary(h.env, { ...full, by: "day" }, opts);
    expect(s.granularity).toBe("day");
    expect(s.series.map((p) => p.t)).toEqual([D1, D2, D3]);
    expect(s.series[0]).toEqual({ t: D1, visitors: 4, sessions: 4, pageviews: 7, bounceRate: 0.5, avgDurationMs: 26250, pagesPerSession: 1.75, cartRate: 0.5, checkoutRate: 0.25, conversionRate: 0.25, orders: 1, revenueMinor: 12000 });
    expect(s.series[1]).toEqual({ t: D2, visitors: 6, sessions: 7, pageviews: 9, bounceRate: 5 / 7, avgDurationMs: 24286, pagesPerSession: 9 / 7, cartRate: 1 / 7, checkoutRate: 0, conversionRate: 0, orders: 0, revenueMinor: 0 });
    expect(s.series[2]).toEqual({ t: D3, visitors: 4, sessions: 4, pageviews: 8, bounceRate: 0.5, avgDurationMs: 37500, pagesPerSession: 2, cartRate: 0.25, checkoutRate: 0.25, conversionRate: 0, orders: 0, revenueMinor: 0 });
    // The series always adds up to the totals.
    expect(s.series.reduce((n, p) => n + p.sessions, 0)).toBe(s.totals.sessions);
    expect(s.series.reduce((n, p) => n + p.visitors, 0)).toBe(s.totals.visitors);
  });

  it("weeks start on Monday and months on the 1st, across the 31 Oct / 1 Nov boundary", async () => {
    const h = seedFixture(harness());
    expect(mondayOf(D1)).toBe("2026-10-26");
    expect(mondayOf(D2)).toBe("2026-10-26"); // Sunday belongs to the week that started on Monday 26 Oct
    expect(mondayOf(D3)).toBe("2026-11-02");
    const w = await getAnalyticsSummary(h.env, { ...full, by: "week" }, opts);
    expect(w.series.map((p) => [p.t, p.sessions, p.visitors, p.pageviews, p.orders, p.revenueMinor])).toEqual([
      ["2026-10-26", 11, 10, 16, 1, 12000], // Sat 31 Oct + Sun 1 Nov
      ["2026-11-02", 4, 4, 8, 0, 0],
    ]);
    expect(w.series[0]!.bounceRate).toBe(7 / 11);
    expect(w.series[0]!.avgDurationMs).toBe(25000); // 275000 / 11
    const m = await getAnalyticsSummary(h.env, { ...full, by: "month" }, opts);
    expect(m.series.map((p) => [p.t, p.sessions, p.visitors, p.pageviews, p.orders, p.revenueMinor])).toEqual([
      ["2026-10-01", 4, 4, 7, 1, 12000],
      ["2026-11-01", 11, 10, 17, 0, 0],
    ]);
    expect(m.series[1]!.cartRate).toBe(2 / 11);
    expect(w.totals).toEqual(m.totals);
  });

  it("hourly series from raw visits, zero-filled, only for up to 3 days", async () => {
    const h = seedFixture(harness());
    const s = await getAnalyticsSummary(h.env, { from: D3, to: D3, by: "hour" }, opts);
    expect(s.granularity).toBe("hour");
    expect(s.series).toHaveLength(24);
    expect(s.series[0]!.t).toBe("2026-11-02T00");
    const busy = s.series.filter((p) => p.sessions > 0).map((p) => [p.t, p.sessions, p.visitors, p.pageviews]);
    expect(busy).toEqual([["2026-11-02T08", 1, 1, 1], ["2026-11-02T12", 1, 1, 4], ["2026-11-02T13", 1, 1, 2], ["2026-11-02T20", 1, 1, 1]]);
    expect(s.series[10]).toMatchObject({ sessions: 0, visitors: 0, bounceRate: null, avgDurationMs: null, conversionRate: null });
    expect(s.series[12]!.avgDurationMs).toBe(120000);
    expect(s.totals.sessions).toBe(4);
    // A longer range is refused, and so is a range older than the raw retention.
    await expect(getAnalyticsSummary(h.env, { from: D1, to: "2026-11-03", by: "hour" }, opts)).rejects.toThrow(/up to 3 days/);
    await expect(getAnalyticsSummary(h.env, { from: "2026-01-01", to: "2026-01-01", by: "hour" }, opts)).rejects.toThrow(/last 180 days/);
  });

  it("chooses the granularity from the range when none is given", async () => {
    const h = seedFixture(harness());
    expect((await getAnalyticsSummary(h.env, { from: D3, to: D3 }, opts)).granularity).toBe("hour");
    expect((await getAnalyticsSummary(h.env, full, opts)).granularity).toBe("day");
    expect((await getAnalyticsSummary(h.env, { from: "2026-01-01", to: "2026-11-02" }, opts)).granularity).toBe("week"); // 306 days
    expect((await getAnalyticsSummary(h.env, { from: "2025-01-01", to: "2026-11-02" }, opts)).granularity).toBe("month");
  });

  it("previous period: totals, aligned series and the compare range", async () => {
    const h = seedFixture(harness());
    const s = await getAnalyticsSummary(h.env, { from: D2, to: D3, compare: "previous", by: "day" }, opts);
    expect(s.compare).toEqual({ from: "2026-10-30", to: "2026-10-31" });
    expect(s.totals).toEqual({
      visitors: 10, sessions: 11, pageviews: 17, bounceRate: 7 / 11, avgDurationMs: 29091, pagesPerSession: 17 / 11, cartRate: 2 / 11, checkoutRate: 1 / 11, conversionRate: 0, orders: 0, revenueMinor: 0,
    });
    expect(s.previous).toEqual({
      visitors: 4, sessions: 4, pageviews: 7, bounceRate: 0.5, avgDurationMs: 26250, pagesPerSession: 1.75, cartRate: 0.5, checkoutRate: 0.25, conversionRate: 0.25, orders: 1, revenueMinor: 12000,
    });
    expect(s.series.map((p) => p.t)).toEqual([D2, D3]);
    expect(s.previousSeries!.map((p) => [p.t, p.sessions])).toEqual([["2026-10-30", 0], ["2026-10-31", 4]]);
    expect(s.previousSeries![0]).toMatchObject({ visitors: 0, bounceRate: null, avgDurationMs: null, pagesPerSession: null, conversionRate: null });
  });

  it("previous series is aligned to the partner days when the buckets are weeks", async () => {
    const h = seedFixture(harness());
    // Range 2 Nov only (a one-day Monday bucket) vs the previous day, Sunday 1 Nov (7 sessions, 6 visitors).
    const s = await getAnalyticsSummary(h.env, { from: D3, to: D3, compare: "previous", by: "week" }, opts);
    expect(s.series.map((p) => [p.t, p.sessions])).toEqual([["2026-11-02", 4]]);
    expect(s.previousSeries!.map((p) => [p.t, p.sessions, p.visitors])).toEqual([["2026-11-01", 7, 6]]);
  });

  it("same period last year: equal length, Feb 29 maps to Feb 28", async () => {
    const h = seedFixture(harness());
    const s = await getAnalyticsSummary(h.env, { from: D2, to: D3, compare: "year" }, opts);
    expect(s.compare).toEqual({ from: "2025-11-01", to: "2025-11-02" });
    expect(s.previous).toMatchObject({ visitors: 0, sessions: 0, bounceRate: null, conversionRate: null, orders: 0 });
    expect(yearEarlier("2024-02-29")).toBe("2023-02-28");
    expect(daysBetween("2024-02-01", "2024-03-01")).toBe(30);
    const leap = await getAnalyticsSummary(h.env, { from: "2024-02-01", to: "2024-03-01", compare: "year" }, opts);
    expect(leap.compare).toEqual({ from: "2023-02-01", to: "2023-03-02" }); // 30 days, like the range
  });

  it("hourly comparison aligns hour by hour; refuses a comparison older than the raw visits", async () => {
    const h = seedFixture(harness());
    const s = await getAnalyticsSummary(h.env, { from: D2, to: D3, compare: "previous", by: "hour" }, opts);
    expect(s.series).toHaveLength(48);
    expect(s.previousSeries).toHaveLength(48);
    const i = 24 + 9; // 2 Nov 09:00 partners 31 Oct 09:00 (s01)
    expect(s.series[i]!.t).toBe("2026-11-02T09");
    expect(s.previousSeries![i]!.t).toBe("2026-10-31T09");
    expect(s.previousSeries![i]!.sessions).toBe(1);
    const old = await getAnalyticsSummary(h.env, { from: D2, to: D3, compare: "year", by: "hour" }, opts);
    expect(old.previous).not.toBeNull(); // totals come from the roll-up path
    expect(old.previousSeries).toBeNull(); // no raw visits to draw an hourly line from
  });

  it("revenue is in one currency; sessions and orders count whatever the currency; the currency list", async () => {
    const h = seedFixture(harness());
    const usd = await getAnalyticsSummary(h.env, { ...full, currency: "usd" }, opts);
    expect(usd.currency).toBe("USD");
    expect(usd.totals.revenueMinor).toBe(12000);
    expect(usd.currencies).toContain("USD");
    const aud = await getAnalyticsSummary(h.env, { ...full, currency: "AUD" }, opts);
    expect(aud.currency).toBe("AUD");
    expect(aud.totals).toMatchObject({ revenueMinor: 0, orders: 1, sessions: 15 });
    // A currency that has revenue in the range is listed even when it is not enabled.
    h.db.raw.exec("UPDATE an_sessions SET currency = 'EUR' WHERE id = 's03'");
    const eur = await getAnalyticsSummary(h.env, { ...full, currency: "EUR" }, opts);
    expect(eur.totals.revenueMinor).toBe(12000);
    expect(eur.currencies).toEqual(expect.arrayContaining(["EUR", "USD"]));
    expect(eur.currencies).toEqual([...eur.currencies].sort());
  });

  it("empty ranges: zeros, null rates, the UTC nudge flag, no sampled badge", async () => {
    const h = harness();
    const s = await getAnalyticsSummary(h.env, { from: "2026-11-05", to: "2026-11-06", by: "day" }, opts);
    expect(s.timezoneIsDefault).toBe(true);
    expect(s.sampled).toBe(false);
    expect(s.totals).toEqual({ visitors: 0, sessions: 0, pageviews: 0, bounceRate: null, avgDurationMs: null, pagesPerSession: null, cartRate: null, checkoutRate: null, conversionRate: null, orders: 0, revenueMinor: 0 });
    expect(s.series.map((p) => p.sessions)).toEqual([0, 0]);
  });
});

describe("filters and the visitors rule", () => {
  it("visitor dimensions filter visitors too; vE's two visits are one visitor", async () => {
    const h = seedFixture(harness());
    const us = await getAnalyticsSummary(h.env, { ...full, country: "US" }, opts);
    expect(us.totals).toMatchObject({ sessions: 8, visitors: 8, pageviews: 12, orders: 1, revenueMinor: 12000 }); // vC vD vF(x4) vI vK
    const both = await getAnalyticsSummary(h.env, { ...full, country: "AU", device: "mobile" }, opts);
    expect(both.totals).toMatchObject({ sessions: 4, visitors: 3 }); // s01 s05 s06 s09 -> vA vE vH
  });

  it("a filter on a non-visitor dimension makes visitors null (totals, series) and sessions still exact", async () => {
    const h = seedFixture(harness());
    const direct = await getAnalyticsSummary(h.env, { ...full, channel: "direct", by: "day" }, opts);
    expect(direct.totals.sessions).toBe(5);
    expect(direct.totals.visitors).toBeNull();
    expect(direct.series.map((p) => p.visitors)).toEqual([null, null, null]);
    expect(direct.series.map((p) => p.sessions)).toEqual([1, 2, 2]);
    for (const f of [{ region: "NSW" }, { source: "google" }, { campaign: "summer" }, { landing: "/products/a" }]) {
      const r = await getAnalyticsSummary(h.env, { ...full, ...f }, opts);
      expect(r.totals.visitors).toBeNull();
    }
    expect((await getAnalyticsSummary(h.env, { ...full, landing: "/products/a" }, opts)).totals).toMatchObject({ sessions: 2, pageviews: 6, orders: 1 });
    // A visitor filter combined with a non-visitor one is also null.
    expect((await getAnalyticsSummary(h.env, { ...full, country: "US", channel: "social" }, opts)).totals).toMatchObject({ sessions: 2, visitors: null });
  });

  it("'(none)' filters on a blank dimension", async () => {
    const h = seedFixture(harness());
    const r = await getAnalyticsSummary(h.env, { ...full, region: "(none)" }, opts);
    expect(r.totals.sessions).toBe(1); // s04 has no region
  });
});

describe("breakdown", () => {
  const bd = (h: ReturnType<typeof harness>, p: Record<string, unknown>) => getAnalyticsBreakdown(h.env, { ...full, ...p }, opts);

  it("countries: every column, share, labels, sort, paging", async () => {
    const h = seedFixture(harness());
    const r = await bd(h, { dim: "country" });
    expect(r).toMatchObject({ dim: "country", sort: "sessions", dir: "desc", total: 2, currency: "USD", sampled: true });
    expect(r.totals.sessions).toBe(15);
    expect(r.rows[0]).toEqual({
      key: "US", label: "United States", sessions: 8, visitors: 8, pageviews: 12, bounceRate: 0.75, avgDurationMs: 29375, conversionRate: 0.125, orders: 1, revenueMinor: 12000, share: 8 / 15, previous: null,
    });
    expect(r.rows[1]).toEqual({
      key: "AU", label: "Australia", sessions: 7, visitors: 6, pageviews: 12, bounceRate: 3 / 7, avgDurationMs: 27143, conversionRate: 0, orders: 0, revenueMinor: 0, share: 7 / 15, previous: null,
    });
    // Sort by name, ascending (names, not codes), and by visitors.
    expect((await bd(h, { dim: "country", sort: "label", dir: "asc" })).rows.map((x) => x.label)).toEqual(["Australia", "United States"]);
    expect((await bd(h, { dim: "country", sort: "label", dir: "desc" })).rows.map((x) => x.key)).toEqual(["US", "AU"]);
    expect((await bd(h, { dim: "country", sort: "visitors", dir: "asc" })).rows.map((x) => x.key)).toEqual(["AU", "US"]);
    expect((await bd(h, { dim: "country", sort: "revenueMinor" })).rows.map((x) => x.key)).toEqual(["US", "AU"]);
    expect((await bd(h, { dim: "country", sort: "bounceRate", dir: "asc" })).rows.map((x) => x.key)).toEqual(["AU", "US"]);
    expect((await bd(h, { dim: "country", sort: "avgDurationMs", dir: "asc" })).rows.map((x) => x.key)).toEqual(["AU", "US"]);
    expect((await bd(h, { dim: "country", sort: "conversionRate" })).rows.map((x) => x.key)).toEqual(["US", "AU"]);
    // Paging.
    const p1 = await bd(h, { dim: "country", limit: 1 });
    expect(p1.rows.map((x) => x.key)).toEqual(["US"]);
    expect(p1.total).toBe(2);
    expect((await bd(h, { dim: "country", limit: 1, offset: 1 })).rows.map((x) => x.key)).toEqual(["AU"]);
    expect((await bd(h, { dim: "country", limit: 1, offset: 5 })).rows).toEqual([]);
    expect((await bd(h, { dim: "country", limit: 1, offset: 5 })).total).toBe(2);
  });

  it("search on the label (country names and codes, '(none)'), case-insensitive, escaped", async () => {
    const h = seedFixture(harness());
    expect((await bd(h, { dim: "country", q: "austr" })).rows.map((x) => x.key)).toEqual(["AU"]);
    expect((await bd(h, { dim: "country", q: "UNITED" })).total).toBe(1);
    expect((await bd(h, { dim: "country", q: "us" })).rows.map((x) => x.key)).toEqual(["US", "AU"]); // "us" is in the code US and in "Australia"
    expect((await bd(h, { dim: "country", q: "zzz" })).rows).toEqual([]);
    expect((await bd(h, { dim: "region", q: "none" })).rows.map((x) => x.key)).toEqual([""]);
    expect((await bd(h, { dim: "landing", q: "products" })).rows.map((x) => x.key)).toEqual(["/products/a", "/products/b"]);
    expect((await bd(h, { dim: "landing", q: "%" })).rows).toEqual([]); // a wildcard is a literal
    expect((await bd(h, { dim: "channel", q: "organic" })).rows.map((x) => x.label)).toEqual(["Organic search"]);
  });

  it("country names are looked up only for codes that are in the result (and cached), never for the whole alphabet", async () => {
    const h = seedFixture(harness());
    resetCountryNameCache();
    // Default sort, no search: names only for the returned rows (limit 1 -> one code).
    expect((await bd(h, { dim: "country", limit: 1 })).rows[0]!.label).toBe("United States");
    expect(countryNameLookups()).toBe(1);
    // Both rows: only AU is new.
    await bd(h, { dim: "country" });
    expect(countryNameLookups()).toBe(2);
    // A name search or label sort resolves the distinct codes of the range (2 here), and nothing is looked up twice.
    resetCountryNameCache();
    expect((await bd(h, { dim: "country", q: "austr" })).rows.map((x) => x.key)).toEqual(["AU"]);
    expect(countryNameLookups()).toBe(2);
    await bd(h, { dim: "country", sort: "label" });
    expect(countryNameLookups()).toBe(2);
    // Other dimensions do no name work at all.
    resetCountryNameCache();
    await bd(h, { dim: "channel", q: "dir" });
    await bd(h, { dim: "region", sort: "label" });
    expect(countryNameLookups()).toBe(0);
  });

  it("devices, channels, browsers, OS, regions, sources, campaigns, landing pages", async () => {
    const h = seedFixture(harness());
    const keys = async (dim: string, extra: Record<string, unknown> = {}) => (await bd(h, { dim, ...extra })).rows.map((x) => [x.key, x.sessions]);
    const device = await bd(h, { dim: "device" });
    expect(device.rows.map((x) => [x.key, x.label, x.sessions, x.visitors])).toEqual([["desktop", "Desktop", 9, 9], ["mobile", "Mobile", 5, 4], ["tablet", "Tablet", 1, 1]]);
    expect(await keys("channel")).toEqual([["direct", 5], ["organic_search", 5], ["social", 2], ["email", 1], ["paid", 1], ["referral", 1]]);
    expect((await bd(h, { dim: "channel" })).rows.map((x) => x.label)).toEqual(["Direct", "Organic search", "Social", "Email", "Paid", "Referral"]);
    expect(await keys("browser")).toEqual([["Chrome", 8], ["Firefox", 4], ["Safari", 3]]);
    expect(await keys("os")).toEqual([["Android", 4], ["Linux", 4], ["Windows", 4], ["iOS", 2], ["macOS", 1]]);
    expect(await keys("region")).toEqual([["NSW", 5], ["TX", 4], ["CA", 3], ["VIC", 2], ["", 1]]);
    expect(await keys("source")).toEqual([["", 5], ["bing", 4], ["facebook", 2], ["google", 2], ["newsletter", 1], ["reddit.com", 1]]);
    expect(await keys("campaign")).toEqual([["", 13], ["nov", 1], ["summer", 1]]);
    expect(await keys("landing")).toEqual([["/", 12], ["/products/a", 2], ["/products/b", 1]]);
    expect((await bd(h, { dim: "region" })).rows.at(-1)!.label).toBe("(none)");
    // The channel row's conversion and revenue: the one order came from the paid channel.
    const paid = (await bd(h, { dim: "channel" })).rows.find((x) => x.key === "paid")!;
    expect(paid).toMatchObject({ sessions: 1, orders: 1, conversionRate: 1, revenueMinor: 12000, bounceRate: 0, avgDurationMs: 30000 });
  });

  it("visitors are null for dimensions that are not fixed per visitor (and for every dimension under a non-visitor filter)", async () => {
    const h = seedFixture(harness());
    for (const dim of ["region", "channel", "source", "campaign", "landing"]) {
      const r = await bd(h, { dim });
      expect(r.rows.every((x) => x.visitors === null)).toBe(true);
      expect(r.totals.visitors).toBe(14); // the unfiltered total is still known
    }
    const r = await bd(h, { dim: "country", channel: "direct" });
    expect(r.totals).toMatchObject({ sessions: 5, visitors: null });
    expect(r.rows.map((x) => [x.key, x.sessions, x.visitors])).toEqual([["AU", 5, null]]);
    const ok = await bd(h, { dim: "device", country: "AU" });
    expect(ok.rows.map((x) => [x.key, x.sessions, x.visitors])).toEqual([["mobile", 4, 3], ["desktop", 3, 3]]);
    // Sorting by an unavailable column falls back to sessions and says so.
    const fb = await bd(h, { dim: "channel", sort: "visitors" });
    expect(fb.sort).toBe("sessions");
  });

  it("the rows add up to the totals for every dimension and filter combination", async () => {
    const h = seedFixture(harness());
    const dims = ["country", "region", "device", "browser", "os", "channel", "source", "campaign", "landing"];
    const filters: Record<string, unknown>[] = [{}, { country: "US" }, { channel: "direct" }, { device: "mobile", country: "AU" }, { landing: "/products/a" }, { region: "(none)" }];
    for (const f of filters) {
      const total = (await getAnalyticsSummary(h.env, { ...full, ...f }, opts)).totals;
      for (const dim of dims) {
        const r = await bd(h, { dim, limit: 100, ...f });
        expect(r.totals).toEqual(total);
        expect(r.rows.reduce((n, x) => n + x.sessions, 0)).toBe(total.sessions);
        expect(r.rows.reduce((n, x) => n + x.pageviews, 0)).toBe(total.pageviews);
        expect(r.rows.reduce((n, x) => n + x.orders, 0)).toBe(total.orders);
        expect(r.rows.reduce((n, x) => n + x.revenueMinor, 0)).toBe(total.revenueMinor);
        expect(r.rows.reduce((n, x) => n + x.share, 0)).toBeCloseTo(total.sessions > 0 ? 1 : 0, 10);
        if (r.rows.every((x) => x.visitors !== null) && r.rows.length > 0) expect(r.rows.reduce((n, x) => n + (x.visitors as number), 0)).toBe(total.visitors);
      }
    }
  });

  it("previous-period compare per row", async () => {
    const h = seedFixture(harness());
    const r = await getAnalyticsBreakdown(h.env, { from: D2, to: D3, compare: "previous", dim: "country" }, opts);
    // Now: US = s07(4) + s10 + s12 = 6 ; AU = s05 s06 s08 s09 s11 = 5. Before (31 Oct): US = s03 s04 = 2 (one order, 12000); AU = s01 s02 = 2.
    expect(r.rows.map((x) => [x.key, x.sessions, x.previous])).toEqual([
      ["US", 6, { sessions: 2, conversionRate: 0.5, revenueMinor: 12000 }],
      ["AU", 5, { sessions: 2, conversionRate: 0, revenueMinor: 0 }],
    ]);
    // A key that did not exist before has a zero previous.
    const none = await getAnalyticsBreakdown(h.env, { from: D2, to: D3, compare: "year", dim: "country" }, opts);
    expect(none.rows[0]!.previous).toEqual({ sessions: 0, conversionRate: null, revenueMinor: 0 });
  });

  it("pages: views, sessions, entrances, exits, exit rate, prefix filter, search", async () => {
    const h = seedFixture(harness());
    const r = await bd(h, { dim: "page" });
    expect(r.sort).toBe("views");
    expect(r.total).toBe(5);
    expect(r.totals.sessions).toBe(15);
    expect(r.rows.map((x) => [x.key, x.views, x.sessions, x.entrances, x.exits, x.exitRate])).toEqual([
      ["/", 12, 12, 12, 9, 0.75],
      ["/cart", 3, 3, 0, 2, 2 / 3],
      ["/products/b", 3, 3, 1, 1, 1 / 3],
      ["/products/a", 4, 4, 2, 1, 0.25],
      ["/checkout", 2, 2, 0, 2, 1],
    ].sort((a, b) => (b[1] as number) - (a[1] as number) || String(a[0]).localeCompare(String(b[0]))));
    expect(r.rows[0]).toMatchObject({ visitors: null, bounceRate: null, avgDurationMs: null, conversionRate: null, orders: 0, revenueMinor: 0, pageviews: 12, share: 12 / 15 });
    expect((await bd(h, { dim: "page", page: "/products" })).rows.map((x) => x.key)).toEqual(["/products/a", "/products/b"]);
    expect((await bd(h, { dim: "page", q: "check" })).rows.map((x) => x.key)).toEqual(["/checkout"]);
    expect((await bd(h, { dim: "page", sort: "exitRate", dir: "desc" })).rows.map((x) => x.key)).toEqual(["/checkout", "/", "/cart", "/products/b", "/products/a"]);
    expect((await bd(h, { dim: "page", sort: "label", dir: "asc" })).rows.map((x) => x.key)).toEqual(["/", "/cart", "/checkout", "/products/a", "/products/b"]);
    expect((await bd(h, { dim: "page", sort: "entrances", limit: 2 })).rows.map((x) => x.key)).toEqual(["/", "/products/a"]);
    // Page views add up to the pageviews total (the stored journeys are complete in the fixture).
    expect(r.rows.reduce((n, x) => n + (x.views as number), 0)).toBe(24);
  });

  it("exit pages: exits add up to the sessions total", async () => {
    const h = seedFixture(harness());
    const r = await bd(h, { dim: "exit" });
    expect(r.sort).toBe("exits");
    expect(r.rows.map((x) => [x.key, x.exits])).toEqual([["/", 9], ["/cart", 2], ["/checkout", 2], ["/products/a", 1], ["/products/b", 1]]);
    expect(r.rows.reduce((n, x) => n + (x.exits as number), 0)).toBe(r.totals.sessions);
    expect(r.rows[0]).toMatchObject({ share: 9 / 15, views: 12, sessions: 12, exitRate: 0.75 });
    expect((await getAnalyticsBreakdown(h.env, { from: D2, to: D3, compare: "previous", dim: "exit" }, opts)).rows[0]!.previous).toEqual({ sessions: 3, conversionRate: null, revenueMinor: 0 }); // s01 s02 s04 saw "/" on 31 Oct
  });

  it("pages refuse session filters instead of ignoring them; page prefix is only for page reports", async () => {
    const h = seedFixture(harness());
    await expect(bd(h, { dim: "page", country: "US" })).rejects.toMatchObject({ code: "filters_not_supported", status: 400, extra: { unsupported: ["country"] } });
    await expect(bd(h, { dim: "country", page: "/x" })).rejects.toThrow(/dim=page/);
  });
});

describe("funnel", () => {
  it("steps, step rates, overall rates, previous counts", async () => {
    const h = seedFixture(harness());
    const f = await getAnalyticsFunnel(h.env, full, opts);
    expect(f.sampled).toBe(true);
    expect(f.steps).toEqual([
      { id: "sessions", label: "Sessions", count: 15, rate: 1, overall: 1, previousCount: null },
      { id: "product", label: "Viewed a product", count: 6, rate: 6 / 15, overall: 6 / 15, previousCount: null },
      { id: "cart", label: "Added to cart", count: 4, rate: 4 / 6, overall: 4 / 15, previousCount: null },
      { id: "checkout", label: "Started checkout", count: 2, rate: 0.5, overall: 2 / 15, previousCount: null },
      { id: "order", label: "Ordered", count: 1, rate: 0.5, overall: 1 / 15, previousCount: null },
    ]);
  });

  it("previous period, filters, and null rates under a zero denominator", async () => {
    const h = seedFixture(harness());
    const f = await getAnalyticsFunnel(h.env, { from: D2, to: D3, compare: "previous" }, opts);
    expect(f.steps.map((s) => [s.count, s.previousCount])).toEqual([[11, 4], [4, 2], [2, 2], [1, 1], [0, 1]]);
    expect(f.steps.map((s) => s.rate)).toEqual([1, 4 / 11, 0.5, 0.5, 0]);
    const us = await getAnalyticsFunnel(h.env, { ...full, country: "US" }, opts);
    expect(us.steps.map((s) => s.count)).toEqual([8, 2, 2, 2, 1]);
    const none = await getAnalyticsFunnel(h.env, { ...full, country: "NZ" }, opts);
    expect(none.steps.map((s) => [s.count, s.rate, s.overall])).toEqual([[0, null, null], [0, null, null], [0, null, null], [0, null, null], [0, null, null]]);
  });
});

describe("realtime", () => {
  it("active visitors (5 min), per-minute pageviews (30 min), top pages and countries; weighted", async () => {
    const h = seedFixture(harness());
    const m = 60_000;
    const live = (id: string, v: string, country: string, pages: [string, number][], lastSeenAgo: number, w = 1, startedAgo = 40 * m) =>
      insertSession(h, {
        id, day: TODAY, hour: 22, v, country, entry: pages[0]![0], pages: [], pv: pages.length, eng: 0, w, startedAt: NOW - startedAgo, lastSeenAt: NOW - lastSeenAgo,
        pagesJson: JSON.stringify(pages.map(([p, ago]) => ({ p, t: NOW - ago }))), exit: pages.at(-1)![0], device: "mobile",
      });
    live("r1", "vR1", "US", [["/", 10 * m], ["/products/a", 2 * m]], 2 * m);
    live("r2", "vR2", "AU", [["/", 4 * m]], 4 * m);
    live("r3", "vR3", "AU", [["/", 6 * m]], 6 * m); // seen 6 minutes ago: not active, but its page view is in the chart
    live("r4", "vR4", "US", [["/", 30_000]], 30_000, 4); // weight 4
    live("r5", "vR5", "US", [["/", 40 * m]], 40 * m); // too old for both
    const rt = await getAnalyticsRealtime(h.env, opts);
    expect(rt.windowMinutes).toBe(5);
    expect(rt.activeVisitors).toBe(6); // r1 + r2 + r4 (x4)
    expect(rt.activeSessions).toEqual([
      { id: "r4", country: "US", device: "mobile", path: "/", secondsAgo: 30 },
      { id: "r1", country: "US", device: "mobile", path: "/products/a", secondsAgo: 120 },
      { id: "r2", country: "AU", device: "mobile", path: "/", secondsAgo: 240 },
    ]);
    expect(rt.topPages).toEqual([{ path: "/", visitors: 5 }, { path: "/products/a", visitors: 1 }]);
    expect(rt.topCountries).toEqual([{ country: "US", visitors: 5 }, { country: "AU", visitors: 1 }]);
    expect(rt.perMinute).toHaveLength(30);
    expect(rt.perMinute[0]).toEqual({ minutesAgo: 29, pageviews: 0 }); // oldest first
    expect(rt.perMinute[29]).toEqual({ minutesAgo: 0, pageviews: 4 });
    expect(rt.perMinute.filter((x) => x.pageviews > 0).map((x) => [x.minutesAgo, x.pageviews])).toEqual([[10, 1], [6, 1], [4, 1], [2, 1], [0, 4]]);
  });

  it("an empty store: zeros", async () => {
    const h = harness();
    const rt = await getAnalyticsRealtime(h.env, opts);
    expect(rt).toMatchObject({ windowMinutes: 5, activeVisitors: 0, activeSessions: [], topPages: [], topCountries: [] });
    expect(rt.perMinute).toHaveLength(30);
  });
});

describe("sessions list and detail", () => {
  const ids = (r: { sessions: { id: string }[] }) => r.sessions.map((s) => s.id);

  it("newest first, keyset paged, filters apply", async () => {
    const h = seedFixture(harness());
    const p1 = await listAnalyticsSessions(h.env, { ...full, limit: 5 }, opts);
    expect(ids(p1)).toEqual(["s12", "s11", "s10", "s09", "s08"]);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await listAnalyticsSessions(h.env, { ...full, limit: 5, cursor: p1.nextCursor! }, opts);
    expect(ids(p2)).toEqual(["s07", "s06", "s05", "s04", "s03"]);
    const p3 = await listAnalyticsSessions(h.env, { ...full, limit: 5, cursor: p2.nextCursor! }, opts);
    expect(ids(p3)).toEqual(["s02", "s01"]);
    expect(p3.nextCursor).toBeNull();
    expect(ids(await listAnalyticsSessions(h.env, { ...full, country: "US", limit: 10 }, opts))).toEqual(["s12", "s10", "s07", "s04", "s03"]);
    expect(ids(await listAnalyticsSessions(h.env, { ...full, channel: "paid" }, opts))).toEqual(["s03"]);
    expect(ids(await listAnalyticsSessions(h.env, { from: D2, to: D2 }, opts))).toEqual(["s08", "s07", "s06", "s05"]);
    expect(ids(await listAnalyticsSessions(h.env, { ...full, region: "(none)" }, opts))).toEqual(["s04"]);
  });

  it("items carry the contract fields; blanks are ''", async () => {
    const h = seedFixture(harness());
    const r = await listAnalyticsSessions(h.env, { ...full, limit: 50 }, opts);
    const s03 = r.sessions.find((s) => s.id === "s03")!;
    expect(s03).toEqual({
      id: "s03", startedAt: Date.parse("2026-10-31T11:00:00Z") + 3000, country: "US", region: "CA", device: "desktop", browser: "Chrome", os: "Windows", channel: "paid", source: "google",
      pageviews: 2, durationMs: 30000, entryPath: "/products/a", exitPath: "/checkout", orderId: "o1", revenueMinor: 12000, currency: "USD",
    });
    expect(r.sessions.find((s) => s.id === "s04")).toMatchObject({ region: "", orderId: null, revenueMinor: 0, currency: null });
  });

  it("bad cursor and limit are 400s", async () => {
    const h = seedFixture(harness());
    await expect(listAnalyticsSessions(h.env, { ...full, cursor: "!!!" }, opts)).rejects.toMatchObject({ code: "invalid_cursor", status: 400 });
    await expect(listAnalyticsSessions(h.env, { ...full, cursor: btoa(JSON.stringify([1, 2, 3])) }, opts)).rejects.toMatchObject({ status: 400 });
    await expect(listAnalyticsSessions(h.env, { ...full, limit: 51 }, opts)).rejects.toThrow();
  });

  it("detail: the journey, flags, 404", async () => {
    const h = seedFixture(harness());
    const d = await getAnalyticsSession(h.env, "s10");
    expect(d).toMatchObject({ id: "s10", country: "US", channel: "social", source: "facebook", cartAdded: true, checkoutStarted: true, orderId: null, screen: "", language: "", campaign: "", medium: "", referrerHost: "" });
    expect(d.pages.map((p) => p.path)).toEqual(["/products/a", "/products/b", "/cart", "/checkout"]);
    expect(d.pages[1]!.t - d.pages[0]!.t).toBe(1000);
    await expect(getAnalyticsSession(h.env, "nope")).rejects.toMatchObject({ code: "not_found", status: 404 });
    // A malformed journey does not break the detail.
    h.db.raw.exec("UPDATE an_sessions SET pages_json = 'not json' WHERE id = 's01'");
    expect((await getAnalyticsSession(h.env, "s01")).pages).toEqual([]);
  });
});

describe("D1 query budget", () => {
  it("every report stays far inside 50 queries (with comparison and all filters on)", async () => {
    const h = seedFixture(harness());
    const c = counted(h);
    const all = { ...full, compare: "previous", country: "US", device: "desktop", browser: "Chrome", os: "Windows" };
    const cases: [string, () => Promise<unknown>, number][] = [
      ["summary (day, compare)", () => getAnalyticsSummary(c.env, { ...all, by: "day" }, opts), 7],
      ["summary (hour, compare)", () => getAnalyticsSummary(c.env, { ...all, from: D2, by: "hour" }, opts), 11],
      ["breakdown (session dim, compare, visitors)", () => getAnalyticsBreakdown(c.env, { ...all, dim: "country", q: "u" }, opts), 7], // 6, plus one query for the distinct country codes a name search needs
      ["breakdown (page dim)", () => getAnalyticsBreakdown(c.env, { ...full, compare: "previous", dim: "page" }, opts), 6],
      ["funnel", () => getAnalyticsFunnel(c.env, all, opts), 4],
      ["realtime", () => getAnalyticsRealtime(c.env, opts), 3],
      ["sessions", () => listAnalyticsSessions(c.env, all, opts), 2],
    ];
    for (const [name, run, expected] of cases) {
      c.reset();
      await run();
      expect(c.count(), name).toBe(expected);
      expect(c.count(), name).toBeLessThan(50);
    }
  });

  it("a request that also starts the roll-up (summary + waitUntil) stays under 50", async () => {
    const h = seedFixture(harness());
    h.db.raw.exec("INSERT INTO an_sessions (id, visitor_hash, day, hour, started_at, last_seen_at, entry_path, exit_path) VALUES ('x1','vx','2026-10-20',1,1,1,'/','/'),('x2','vx','2026-10-21',1,1,1,'/','/'),('x3','vx','2026-10-22',1,1,1,'/','/'),('x4','vx','2026-10-23',1,1,1,'/','/'),('x5','vx','2026-10-24',1,1,1,'/','/'),('x6','vx','2026-10-25',1,1,1,'/','/')");
    const c = counted(h);
    const pending: Promise<unknown>[] = [];
    await getAnalyticsSummary(c.env, { ...full, compare: "year" }, { ...opts, waitUntil: (p) => void pending.push(p) });
    await Promise.all(pending);
    expect(c.count()).toBeLessThan(50);
    expect(c.count()).toBeLessThanOrEqual(40);
  });
});

describe("exports use the same numbers", () => {
  it("the summary export has one row per series bucket", async () => {
    const h = seedFixture(harness());
    const q = { from: D1, to: D3, compare: "none" as const, granularity: "day" as const, currency: null, filters: {} };
    const ctx = { timezone: "Australia/Sydney", timezoneIsDefault: false, today: TODAY, defaultCurrency: "USD", nowMs: NOW };
    const out = await exportReport(h.env, { report: "summary", query: q, dim: null, sort: null, dir: null, search: null, pagePrefix: null }, ctx);
    expect(out.rows).toBe(3);
  });
});
