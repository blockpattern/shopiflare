import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import * as c from "../public/js/lib/charts.js";

describe("nice axis ticks", () => {
  it("picks 1/2/5 steps with about five intervals and covers the data", () => {
    expect(c.niceTicks(0, 812).ticks).toEqual([0, 200, 400, 600, 800, 1000]);
    expect(c.niceTicks(0, 99).ticks).toEqual([0, 20, 40, 60, 80, 100]);
    expect(c.niceTicks(0, 12345).ticks).toEqual([0, 5000, 10000, 15000]);
    expect(c.niceTicks(0, 0.43).ticks).toEqual([0, 0.1, 0.2, 0.3, 0.4, 0.5]);
  });
  it("never steps below 1 for counts and has no float noise", () => {
    expect(c.niceTicks(0, 3, { integer: true }).ticks).toEqual([0, 1, 2, 3]);
    expect(c.niceTicks(0, 0.3, { integer: true }).step).toBe(1);
    expect(c.niceTicks(0, 0.6).ticks).toEqual([0, 0.2, 0.4, 0.6]);
  });
  it("handles an empty or flat range", () => {
    expect(c.niceTicks(0, 0).max).toBeGreaterThan(0);
    expect(c.niceTicks(5, 5).max).toBeGreaterThan(5);
  });
  it("durations step on clock-friendly values", () => {
    expect(c.durationTicks(97000).ticks).toEqual([0, 30000, 60000, 90000, 120000]);
    expect(c.durationTicks(0).max).toBeGreaterThan(0);
    expect(c.durationTicks(3 * 3600000).step).toBe(3600000);
  });
  it("metric ticks: rates stay within 100%, money moves in whole major units", () => {
    expect(Math.max(...c.metricTicks("bounceRate", 0.97).ticks)).toBeLessThanOrEqual(1);
    expect(c.metricTicks("revenueMinor", 123456).step % 100).toBe(0);
    expect(c.metricTicks("sessions", 0).ticks).toEqual([0, 1, 2, 3, 4]);
  });
});

describe("metric formatters", () => {
  it("compacts counts without printing 1000k", () => {
    expect(c.compactNumber(999)).toBe("999");
    expect(c.compactNumber(1234)).toBe("1.2k");
    expect(c.compactNumber(12500)).toBe("13k");
    expect(c.compactNumber(999999)).toBe("1M");
    expect(c.compactNumber(1500000)).toBe("1.5M");
    expect(c.formatCount(12345)).toBe("12,345");
    expect(c.formatCount(12345, { compact: true })).toBe("12k");
  });
  it("percent, share, duration", () => {
    expect(c.formatPercent(0.4231)).toBe("42.3%");
    expect(c.formatPercent(0.1, { digits: 1, trim: true })).toBe("10%");
    expect(c.formatShare(0.0421)).toBe("4.2%");
    expect(c.formatShare(0.42)).toBe("42%");
    expect(c.formatShare(0.0004)).toBe("<0.1%");
    expect(c.formatShare(0)).toBe("0%");
    expect(c.formatDuration(92000)).toBe("1m 32s");
    expect(c.formatDuration(45000)).toBe("45s");
    expect(c.formatDuration(125000, { short: true })).toBe("2m 05s");
    expect(c.formatDuration(120000, { short: true })).toBe("2m");
    expect(c.formatDuration(3900000)).toBe("1h 05m");
  });
  it("money uses integer minor units", () => {
    expect(c.formatMoney(2599, { symbol: "A$" })).toBe("A$25.99");
    expect(c.formatMoney(150000, { symbol: "$", compact: true })).toBe("$1.5k");
    expect(c.formatMoney(50000, { symbol: "$", compact: true })).toBe("$500");
    expect(c.formatMoney(50, { symbol: "$", compact: true })).toBe("$0.50");
  });
  it("null and NaN are an em dash for every kind", () => {
    for (const m of ["sessions", "bounceRate", "avgDurationMs", "revenueMinor", "pagesPerSession"]) {
      expect(c.formatMetric(m, null)).toBe("—");
      expect(c.formatMetric(m, Number.NaN)).toBe("—");
    }
    expect(c.formatMetric("bounceRate", 0.5)).toBe("50.0%");
    expect(c.formatMetric("revenueMinor", 12345, { symbol: "A$" })).toBe("A$123.45");
  });
});

describe("delta and invert", () => {
  it("relative change for counts, with good/bad from the direction", () => {
    const up = c.deltaInfo(120, 100);
    expect(up).toMatchObject({ dir: "up", good: true, text: "+20.0%" });
    expect(c.deltaInfo(80, 100)).toMatchObject({ dir: "down", good: false, text: "−20.0%" });
  });
  it("invert flips which direction is good (bounce rate)", () => {
    expect(c.deltaInfo(0.4, 0.5, { invert: true, rate: true })).toMatchObject({ dir: "down", good: true });
    expect(c.deltaInfo(0.6, 0.5, { invert: true, rate: true })).toMatchObject({ dir: "up", good: false });
  });
  it("rates use percentage points, not a relative percent", () => {
    expect(c.deltaInfo(0.025, 0.02, { rate: true }).text).toBe("+0.5 pts");
  });
  it("flat, new and missing comparisons", () => {
    expect(c.deltaInfo(100, 100)).toMatchObject({ dir: "flat", good: null, text: "0.0%" });
    expect(c.deltaInfo(100.01, 100)).toMatchObject({ dir: "flat" });
    expect(c.deltaInfo(5, 0)).toMatchObject({ dir: "up", text: "New" });
    expect(c.deltaInfo(0, 0)).toMatchObject({ dir: "flat" });
    expect(c.deltaInfo(5, null)).toMatchObject({ dir: "none", good: null });
    expect(c.deltaInfo(null, 5).dir).toBe("none");
  });
  it("large changes drop the decimal and group digits; the label says better or worse in words", () => {
    expect(c.deltaInfo(1300, 100).text).toBe("+1,200%");
    expect(c.deltaInfo(120, 100).label).toContain("improvement");
    expect(c.deltaInfo(80, 100).label).toContain("decline");
  });
});

describe("path geometry", () => {
  const pts = (ys: (number | null)[]) => ys.map((y, i) => ({ x: i * 10, y }));
  it("draws one polyline for a continuous series", () => {
    expect(c.linePath(pts([5, 6, 7]))).toBe("M0 5L10 6L20 7");
  });
  it("a null breaks the line instead of dropping to zero", () => {
    expect(c.linePath(pts([5, 6, null, 8, 9]))).toBe("M0 5L10 6M30 8L40 9");
    expect(c.runsOf(pts([null, 1, null, null, 2, 3])).map((r: unknown[]) => r.length)).toEqual([1, 2]);
  });
  it("an isolated point becomes a zero-length segment so the round cap draws a dot", () => {
    expect(c.linePath(pts([null, 4, null]))).toBe("M10 4L10 4");
  });
  it("area fills each run down to the baseline and skips single points", () => {
    expect(c.areaPath(pts([5, 6, null, 8]), 20)).toBe("M0 20L0 5L10 6L10 20Z");
    expect(c.linePath([])).toBe("");
  });
});

describe("dates and descriptions", () => {
  it("formats store-local buckets", () => {
    expect(c.formatBucket("2026-11-14", "day", "axis")).toBe("14 Nov");
    expect(c.formatBucket("2026-11-14", "day", "long")).toBe("Sat 14 Nov 2026");
    expect(c.formatBucket("2026-11-09", "week", "long")).toBe("Week of Mon 9 Nov 2026");
    expect(c.formatBucket("2026-11-01", "month", "long")).toBe("November 2026");
    expect(c.formatBucket("2026-01-01", "month", "axis")).toBe("Jan 2026");
    expect(c.formatBucket("2026-11-14T14", "hour", "axis")).toBe("2 pm");
    expect(c.formatBucket("2026-11-14T00", "hour", "axis")).toBe("14 Nov");
    expect(c.formatBucket("2026-11-14T00", "hour", "long")).toBe("Sat 14 Nov, 12 am");
  });
  it("formats ranges", () => {
    expect(c.formatRange("2026-11-09", "2026-12-08")).toBe("9 Nov – 8 Dec 2026");
    expect(c.formatRange("2025-12-09", "2026-12-08")).toBe("9 Dec 2025 – 8 Dec 2026");
    expect(c.formatRange("2026-12-08", "2026-12-08")).toBe("8 Dec 2026");
  });
  it("describes a series in words and tolerates gaps", () => {
    const dates = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04"];
    expect(c.describeSeries([4, 9, null, 6], dates, (v: number) => String(v))).toBe("Ranges from 4 on 1 Nov to 9 on 2 Nov; most recent 6 on 4 Nov.");
    expect(c.describeSeries([null, null], dates, String)).toBe("No data for this period.");
  });
});
