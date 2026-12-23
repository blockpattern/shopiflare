import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import { agoText, arrivalText, fromFilterValue, offsetText, parseSessionPage, segmentState, timelineOf, toFilterValue, visitMeta } from "../public/js/screens/analytics-drill.js";

const T0 = 1_765_000_000_000;
const detail = (over: object = {}) => ({
  id: "v1", startedAt: T0, country: "AU", region: "New South Wales", device: "mobile", browser: "Safari", os: "iOS", channel: "organic_search", source: "google",
  pageviews: 3, durationMs: 95_000, entryPath: "/", exitPath: "/checkout", orderId: null, revenueMinor: 0, currency: null,
  screen: "390x844", language: "en-AU", campaign: "", medium: "", referrerHost: "www.google.com",
  pages: [{ path: "/", t: T0 }, { path: "/products/x", t: T0 + 42_000 }, { path: "/checkout", t: T0 + 95_000 }], cartAdded: true, checkoutStarted: true, ...over,
});

describe("timestamps", () => {
  it("words how long ago and the offset into a visit (all unix milliseconds)", () => {
    expect(agoText(T0 - 10_000, T0)).toBe("just now");
    expect(agoText(T0 - 5 * 60_000, T0)).toBe("5 min ago");
    expect(agoText(T0 - 3 * 3600_000, T0)).toBe("3 h ago");
    expect(agoText(T0 - 2 * 86400_000, T0)).toBe("2 d ago");
    expect(agoText(null)).toBe("\u2013");
    expect(offsetText(0)).toBe("0:00");
    expect(offsetText(42_000)).toBe("+0:42");
    expect(offsetText(12 * 60_000 + 3000)).toBe("+12:03");
  });
});

describe("visit timeline", () => {
  it("groups a visit into arrival, ordered pages with dwell, and per-visit outcomes", () => {
    const t = timelineOf(detail());
    expect(t.arrive.title).toBe("Arrived from www.google.com");
    expect(t.pages.map((p: { path: string }) => p.path)).toEqual(["/", "/products/x", "/checkout"]);
    expect(t.pages.map((p: { offsetMs: number }) => p.offsetMs)).toEqual([0, 42_000, 95_000]);
    expect(t.pages.map((p: { dwellMs: number | null }) => p.dwellMs)).toEqual([42_000, 53_000, null]);
    expect(t.pages[0].entry).toBe(true);
    expect(t.pages[2].exit).toBe(true);
    expect(t.outcomes.map((o: { kind: string }) => o.kind)).toEqual(["cart", "checkout"]);
  });
  it("adds the order with its revenue", () => {
    const t = timelineOf(detail({ orderId: "o1", revenueMinor: 12900, currency: "AUD" }));
    expect(t.outcomes.at(-1)).toMatchObject({ kind: "order", revenueMinor: 12900, currency: "AUD" });
  });
  it("uses the stored page times as absolute milliseconds, never as offsets", () => {
    const t = timelineOf(detail({ startedAt: T0, pages: [{ path: "/", t: T0 }, { path: "/a", t: T0 + 1500 }] }));
    expect(t.pages.map((p: { atMs: number }) => p.atMs)).toEqual([T0, T0 + 1500]);
    expect(t.pages[1].offsetMs).toBe(1500);
  });
  it("never shows a negative offset when a page time precedes the start", () => {
    const t = timelineOf(detail({ pages: [{ path: "/", t: T0 - 5 }] }));
    expect(t.pages[0].offsetMs).toBe(0);
  });
  it("has no outcomes for a bounce and tolerates no pages", () => {
    const t = timelineOf(detail({ cartAdded: false, checkoutStarted: false, pages: [] }));
    expect(t.outcomes).toEqual([]);
    expect(t.pages).toEqual([]);
  });
  it("describes how the visit began", () => {
    expect(arrivalText(detail({ referrerHost: "", channel: "direct", source: "(direct)" })).title).toBe("Arrived directly");
    expect(arrivalText(detail({ campaign: "black-friday", medium: "email", referrerHost: "" }))).toMatchObject({ title: "Campaign: black-friday" });
    expect(arrivalText(detail({ referrerHost: "", channel: "social", source: "instagram" })).title).toBe("Arrived from instagram");
  });
});

describe("visit lists", () => {
  it("reads exactly { sessions, nextCursor }", () => {
    expect(parseSessionPage({ sessions: [{ id: "a" }], nextCursor: "c2" })).toEqual({ items: [{ id: "a" }], next: "c2" });
    expect(parseSessionPage({ sessions: [], nextCursor: null })).toEqual({ items: [], next: null });
    expect(parseSessionPage(null)).toEqual({ items: [], next: null });
  });
  it("summarises a visit on one line", () => {
    expect(visitMeta({ device: "mobile", browser: "Safari", channel: "organic_search", country: "AU" })).toBe("Mobile · Safari · Organic search · Australia");
  });
  it("maps blank values to the literal (none) filter and back", () => {
    expect(toFilterValue("")).toBe("(none)");
    expect(toFilterValue("x")).toBe("x");
    expect(fromFilterValue("(none)")).toBe("");
    expect(fromFilterValue("x")).toBe("x");
    expect(segmentState({ filters: {} }, "campaign", "").filters).toEqual({ campaign: "(none)" });
  });
  it("applies a segment on top of the current filters", () => {
    const s = segmentState({ from: "a", to: "b", filters: { device: "mobile" } }, "country", "AU");
    expect(s.filters).toEqual({ device: "mobile", country: "AU" });
  });
});
