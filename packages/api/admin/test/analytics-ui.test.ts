import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import * as st from "../public/js/screens/analytics-state.js";
// @ts-expect-error plain browser JS module
import * as bar from "../public/js/screens/analytics-bar.js";
// @ts-expect-error plain browser JS module
import * as an from "../public/js/screens/analytics.js";

const base = { from: "2026-11-09", to: "2026-12-08", compare: "none", granularity: null, currency: null, filters: {}, metric: "sessions", sort: "", dir: "desc", q: "" };

describe("date presets", () => {
  const today = "2026-12-08";
  it("resolves presets relative to the store's today", () => {
    expect(st.presetRange("today", today)).toEqual({ from: today, to: today });
    expect(st.presetRange("yesterday", today)).toEqual({ from: "2026-12-07", to: "2026-12-07" });
    expect(st.presetRange("7d", today)).toEqual({ from: "2026-12-02", to: today });
    expect(st.presetRange("30d", today)).toEqual({ from: "2026-11-09", to: today });
    expect(st.presetRange("90d", today).from).toBe("2026-09-10");
    expect(st.presetRange("12m", today)).toEqual({ from: "2025-12-09", to: today });
  });
  it("crosses month and year boundaries", () => {
    expect(st.presetRange("7d", "2027-01-03").from).toBe("2026-12-28");
    expect(st.addDays("2024-03-01", -1)).toBe("2024-02-29");
    expect(st.daysBetween("2026-11-09", "2026-12-08")).toBe(30);
  });
  it("names the matching preset, or none for a custom range", () => {
    expect(st.presetOf("2026-11-09", "2026-12-08", today)).toBe("30d");
    expect(st.presetOf("2026-11-10", "2026-12-08", today)).toBeNull();
    expect(bar.rangeLabel("2026-11-09", "2026-12-08", today)).toEqual({ preset: "Last 30 days", range: "9 Nov – 8 Dec 2026" });
    expect(bar.rangeLabel("2026-11-10", "2026-12-08", today).preset).toBeNull();
  });
  it("today in a zone is a YYYY-MM-DD date", () => {
    expect(st.todayIn("Pacific/Auckland")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(st.todayIn("Not/AZone")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("range validation", () => {
  it("accepts a sane range and explains the rest", () => {
    expect(bar.validateRange("2026-11-09", "2026-12-08", "2026-12-08")).toBeNull();
    expect(bar.validateRange("", "2026-12-08", "2026-12-08")).toMatch(/both/i);
    expect(bar.validateRange("2026-12-09", "2026-12-08", "2026-12-08")).toMatch(/before/);
    expect(bar.validateRange("2026-12-01", "2026-12-20", "2026-12-08")).toMatch(/future/);
    expect(bar.validateRange("2020-01-01", "2026-12-08", "2026-12-08")).toMatch(/limited/);
  });
});

describe("state to API parameters", () => {
  it("omits empty values and no-comparison, keeps filters", () => {
    expect(st.apiParams({ ...base, filters: { device: "mobile" } })).toEqual({ from: base.from, to: base.to, device: "mobile" });
    expect(st.apiParams({ ...base, compare: "year", granularity: "week", currency: "NZD" }, { limit: 8 })).toEqual({ from: base.from, to: base.to, compare: "year", by: "week", currency: "NZD", limit: 8 });
  });
  it("compare text", () => {
    expect(st.compareText(base)).toBe("");
    expect(st.compareText({ ...base, compare: "previous" })).toBe("vs previous 30 days");
    expect(st.compareText({ ...base, compare: "year" })).toBe("vs same period last year");
    expect(st.compareText({ ...base, compare: "previous", from: "2026-12-08", to: "2026-12-08" })).toBe("vs the day before");
  });
});

describe("filter labels and export menu", () => {
  it("labels values for chips", () => {
    expect(bar.dimLabel("channel", "organic_search")).toBe("Organic search");
    expect(bar.dimLabel("device", "mobile")).toBe("Mobile");
    expect(bar.dimLabel("country", "")).toBe("(none)");
    expect(bar.dimLabel("browser", "Firefox")).toBe("Firefox");
    expect(bar.dimLabel("country", "??")).toBeTruthy();
    expect(bar.dimLabel("country", "(none)")).toBe("(none)");
  });
  it("writes a blank as the literal (none) and keeps real values", () => {
    expect(bar.filterValue("")).toBe("(none)");
    expect(bar.filterValue("mobile")).toBe("mobile");
    expect(bar.isPageReport({ report: "pages" })).toBe(true);
    expect(bar.isPageReport({ report: "breakdown", dim: "exit" })).toBe(true);
    expect(bar.isPageReport({ report: "breakdown", dim: "country" })).toBe(false);
  });
  it("offers a report list per tab and none for Live", () => {
    expect(bar.exportItems("overview")[0]).toMatchObject({ report: "summary" });
    expect(bar.exportItems("acquisition").map((i: { dim: string }) => i.dim)).toEqual(["channel", "source", "campaign"]);
    expect(bar.exportItems("behaviour")[0]).toMatchObject({ report: "pages" });
    expect(bar.exportItems("funnel")).toEqual([{ label: "Funnel", report: "funnel" }]);
    expect(bar.exportItems("live")).toEqual([]);
  });
});

describe("overview helpers", () => {
  it("explains a missing visitors figure", () => {
    expect(an.nullReason("visitors", { ...base, filters: { channel: "paid" } }, { sessions: 10 })).toMatch(/channel filter/);
    expect(an.nullReason("visitors", { ...base, filters: { region: "x" } }, { sessions: 10 })).toMatch(/region filter/);
    expect(an.nullReason("bounceRate", base, { sessions: 0 })).toMatch(/No visits/);
    expect(an.nullReason("bounceRate", base, { sessions: 5 })).toMatch(/Not available/);
  });
  it("only a change in data-shaping state needs a refetch", () => {
    expect(an.dataKey({ ...base, metric: "revenueMinor", sort: "x", q: "y" })).toBe(an.dataKey(base));
    expect(an.dataKey({ ...base, compare: "previous" })).not.toBe(an.dataKey(base));
    expect(an.dataKey({ ...base, filters: { device: "mobile" } })).not.toBe(an.dataKey(base));
  });
  it("tab links carry the range and filters but drop per-table state", () => {
    expect(an.tabHref("overview", "from=2026-11-09&sort=sessions&q=x")).toBe("#/analytics?from=2026-11-09");
    expect(an.tabHref("audience", "device=mobile&dir=asc")).toBe("#/analytics/audience?device=mobile");
    expect(an.tabHref("live", "")).toBe("#/analytics/live");
  });
  it("falls back to sessions for an unknown metric and limits granularity sensibly", () => {
    expect(an.validMetric("revenueMinor")).toBe("revenueMinor");
    expect(an.validMetric("nope")).toBe("sessions");
    expect(an.granularityAllowed("hour", 4, "day")).toBe(false);
    expect(an.granularityAllowed("hour", 3, "day")).toBe(true);
    expect(an.granularityAllowed("hour", 30, "hour")).toBe(true);
    expect(an.granularityAllowed("month", 10, "day")).toBe(false);
    expect(an.granularityAllowed("week", 30, "day")).toBe(true);
  });
});
