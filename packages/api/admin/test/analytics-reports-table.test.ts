import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import { VISITOR_DIMS, barRatio, breakdownColumns, ariaSort, cellText, deltaOf, exportToast, fmtDuration, fmtPct, hasVisitors, nextSort, pagingText, visitorsReason } from "../public/js/screens/analytics-table.js";

describe("report table: formatters", () => {
  it("formats rates with one decimal and nulls as a dash", () => {
    expect(fmtPct(0.4231)).toBe("42.3%");
    expect(fmtPct(0)).toBe("0.0%");
    expect(fmtPct(0.0214, 2)).toBe("2.14%");
    expect(fmtPct(null)).toBe("–");
  });
  it("formats engaged time", () => {
    expect(fmtDuration(48_000)).toBe("48s");
    expect(fmtDuration(125_000)).toBe("2m 05s");
    expect(fmtDuration(4_320_000)).toBe("1h 12m");
    expect(fmtDuration(null)).toBe("–");
  });
  it("describes paging", () => {
    expect(pagingText(25, 140)).toBe("Showing 25 of 140");
    expect(pagingText(0, 0)).toBe("");
  });
});

describe("report table: sorting", () => {
  it("first click on a numeric column sorts descending, on a text column ascending", () => {
    expect(nextSort({ sort: "sessions", dir: "desc" }, "revenueMinor", true)).toEqual({ sort: "revenueMinor", dir: "desc" });
    expect(nextSort({ sort: "sessions", dir: "desc" }, "label", false)).toEqual({ sort: "label", dir: "asc" });
  });
  it("clicking the active column flips the direction", () => {
    expect(nextSort({ sort: "sessions", dir: "desc" }, "sessions", true)).toEqual({ sort: "sessions", dir: "asc" });
    expect(nextSort({ sort: "sessions", dir: "asc" }, "sessions", true)).toEqual({ sort: "sessions", dir: "desc" });
    expect(nextSort({ sort: "label", dir: "asc" }, "label", false)).toEqual({ sort: "label", dir: "desc" });
  });
  it("maps the sort state to aria-sort", () => {
    const c = { sortKey: "sessions" };
    expect(ariaSort(c, "sessions", "desc")).toBe("descending");
    expect(ariaSort(c, "sessions", "asc")).toBe("ascending");
    expect(ariaSort(c, "orders", "asc")).toBe("none");
  });
});

describe("report table: comparison deltas", () => {
  it("shows relative change with sign and direction", () => {
    expect(deltaOf("relative", 120, 100)).toMatchObject({ dir: "up", text: "+20.0%" });
    expect(deltaOf("relative", 75, 100)).toMatchObject({ dir: "down", text: "−25.0%" });
    expect(deltaOf("relative", 100, 100)).toMatchObject({ dir: "flat", text: "0.0%" });
  });
  it("says New when there was nothing before, and nothing when both are zero", () => {
    expect(deltaOf("relative", 40, 0)).toMatchObject({ dir: "new", text: "New" });
    expect(deltaOf("relative", 0, 0)).toBeNull();
  });
  it("uses percentage points for rates", () => {
    expect(deltaOf("points", 0.024, 0.02)).toMatchObject({ dir: "up", text: "+0.4 pts" });
    expect(deltaOf("points", 0.02, 0.025)).toMatchObject({ dir: "down", text: "−0.5 pts" });
  });
  it("is null when either side is unknown", () => {
    expect(deltaOf("relative", null, 5)).toBeNull();
    expect(deltaOf("points", 0.1, null)).toBeNull();
  });
});

describe("report table: columns", () => {
  const keys = (dim: string, o?: object) => breakdownColumns(dim, o).map((c: { key: string }) => c.key);
  it("session dimensions get the full metric set, visitors only when asked", () => {
    expect(keys("channel")).toEqual(["label", "sessions", "bounceRate", "avgDurationMs", "conversionRate", "orders", "revenueMinor"]);
    expect(keys("country", { visitors: true })).toContain("visitors");
  });
  it("page and exit dimensions use the page roll-up columns", () => {
    expect(keys("page")).toEqual(["label", "views", "sessions", "entrances", "exits", "exitRate"]);
    expect(keys("exit")).toEqual(["label", "exits", "exitRate", "views", "sessions"]);
  });
  it("compact tables are short", () => {
    expect(keys("browser", { compact: true })).toEqual(["label", "sessions", "share", "conversionRate"]);
  });
  it("numeric columns are right aligned and sortable by their own key, names sort by label", () => {
    const cols = breakdownColumns("country", { visitors: true });
    expect(cols[0]).toMatchObject({ align: "left", numeric: false, sortKey: "label" });
    for (const c of cols.slice(1)) expect(c).toMatchObject({ align: "right", numeric: true, sortKey: c.key });
  });
  it("only sessions, conversion and revenue carry a comparison", () => {
    const withDelta = breakdownColumns("country").filter((c: { delta?: string }) => c.delta).map((c: { key: string }) => c.key);
    expect(withDelta).toEqual(["sessions", "conversionRate", "revenueMinor"]);
  });
  it("page tables hide the session-only metrics and compare sessions", () => {
    for (const dim of ["page", "exit"]) {
      const cols = breakdownColumns(dim);
      for (const k of ["bounceRate", "avgDurationMs", "conversionRate", "orders", "revenueMinor", "visitors"]) expect(cols.map((c: { key: string }) => c.key)).not.toContain(k);
      expect(cols.find((c: { key: string }) => c.key === "sessions")).toMatchObject({ delta: "relative" });
    }
  });
  it("only country, device, browser and OS have visitors", () => {
    expect([...VISITOR_DIMS].sort()).toEqual(["browser", "country", "device", "os"]);
  });
  it("explains a missing visitors figure", () => {
    expect(visitorsReason("channel", {})).toMatch(/only counted for country, device, browser and operating system/);
    expect(visitorsReason("country", { channel: "paid" })).toBe("Not available while filtering by channel: visitors cannot be added up for that combination.");
    expect(visitorsReason("device", { landing: "/", region: "x" })).toMatch(/region or landing page/);
    expect(visitorsReason("country", { device: "mobile" })).toBe("Not available for this selection.");
  });
  it("notes when an export was cut", () => {
    expect(exportToast({ name: "a.csv", truncated: null })).toBe("Exported a.csv");
    expect(exportToast({ name: "a.csv", truncated: 50000 })).toMatch(/first 50,000 rows/);
  });
  it("detects whether visitors exist in the rows", () => {
    expect(hasVisitors([{ visitors: null }, { visitors: null }])).toBe(false);
    expect(hasVisitors([{ visitors: null }, { visitors: 4 }])).toBe(true);
  });
  it("renders cell text per type and shows a blank key as (none)", () => {
    const row = { label: "", key: "", sessions: 1234, conversionRate: 0.0125, avgDurationMs: 61_000 };
    expect(cellText({ type: "name", key: "label" }, row)).toBe("(none)");
    expect(cellText({ key: "sessions" }, row)).toBe("1,234");
    expect(cellText({ type: "pct", key: "conversionRate" }, row)).toBe("1.3%");
    expect(cellText({ type: "dur", key: "avgDurationMs" }, row)).toBe("1m 01s");
  });
  it("sizes in-cell bars relative to the largest row", () => {
    const rows = [{ sessions: 200 }, { sessions: 50 }, { sessions: 0 }];
    expect(barRatio({ key: "sessions" }, rows[0], rows)).toBe(1);
    expect(barRatio({ key: "sessions" }, rows[1], rows)).toBe(0.25);
    expect(barRatio({ key: "sessions" }, rows[2], rows)).toBe(0);
  });
});
