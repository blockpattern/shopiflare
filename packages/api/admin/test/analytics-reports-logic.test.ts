import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import { createPoller, exportReportFor, isFilterDim, liveAgo, liveRows, mixItems } from "../public/js/screens/analytics-reports.js";
// @ts-expect-error plain browser JS module
import { CHANNEL_SLOT, dropoffText, funnelModel, minuteSeries, niceScale } from "../public/js/screens/analytics-viz.js";

const step = (id: string, label: string, count: number, extra: object = {}) => ({ id, label, count, rate: null, overall: null, previousCount: null, ...extra });

describe("funnel maths", () => {
  const res = { steps: [step("sessions", "Sessions", 1000), step("product", "Viewed a product", 400), step("cart", "Added to cart", 100), step("checkout", "Started checkout", 50), step("order", "Placed an order", 20)] };
  it("derives step conversion, drop-off and overall from the counts when the API leaves them out", () => {
    const m = funnelModel(res);
    expect(m.rows.map((r: { rate: number | null }) => r.rate)).toEqual([1, 0.4, 0.25, 0.5, 0.4]);
    expect(m.rows.map((r: { dropCount: number | null }) => r.dropCount)).toEqual([null, 600, 300, 50, 30]);
    expect(m.rows[4].overall).toBeCloseTo(0.02);
    expect(m.overall).toBeCloseTo(0.02);
    expect(m.rows[1].widthPct).toBe(40);
  });
  it("prefers the rates the API sends", () => {
    const m = funnelModel({ steps: [step("sessions", "Sessions", 10, { rate: 1, overall: 1 }), step("product", "Viewed a product", 5, { rate: 0.55, overall: 0.5 })] });
    expect(m.rows[1].rate).toBe(0.55);
    expect(m.rows[1].overall).toBe(0.5);
  });
  it("finds the biggest drop-off", () => {
    expect(funnelModel(res).biggest.id).toBe("cart");
  });
  it("labels drop-off in words, including steps that exceed the one before", () => {
    const m = funnelModel(res);
    expect(dropoffText(m.rows[1])).toBe("60.0% leave here (600 sessions)");
    expect(dropoffText(m.rows[0])).toBe("");
    const odd = funnelModel({ steps: [step("sessions", "Sessions", 10), step("product", "Viewed a product", 4), step("cart", "Added to cart", 6)] });
    expect(odd.rows[2].exceeds).toBe(true);
    expect(dropoffText(odd.rows[2])).toMatch(/More than the step before/);
    expect(dropoffText({ dropCount: 0, exceeds: false })).toBe("No drop-off");
    expect(dropoffText({ dropCount: 1, dropRate: 0.5, exceeds: false })).toBe("50.0% leave here (1 session)");
  });
  it("compares overall conversion with the previous period", () => {
    const m = funnelModel({ steps: [step("sessions", "Sessions", 1000, { previousCount: 800 }), step("order", "Placed an order", 20, { previousCount: 8 })] });
    expect(m.previousOverall).toBeCloseTo(0.01);
    expect(m.overallDelta).toMatchObject({ dir: "up", text: "+1.0 pts" });
    expect(m.rows[1].countDelta).toMatchObject({ dir: "up", text: "+150.0%" });
  });
  it("copes with an empty funnel", () => {
    const m = funnelModel({ steps: [step("sessions", "Sessions", 0), step("order", "Placed an order", 0)] });
    expect(m.empty).toBe(true);
    expect(m.rows[1].rate).toBeNull();
    expect(m.biggest).toBeNull();
  });
});

describe("mix items", () => {
  it("orders by fixed colour slot, not by size, and drops empty segments", () => {
    const rows = [
      { key: "direct", label: "Direct", sessions: 500, share: 0.5 },
      { key: "organic_search", label: "Organic search", sessions: 300, share: 0.3 },
      { key: "email", label: "Email", sessions: 0, share: 0 },
      { key: "other", label: "Other", sessions: 200, share: 0.2 },
    ];
    const items = mixItems(rows, CHANNEL_SLOT);
    expect(items.map((i: { key: string }) => i.key)).toEqual(["organic_search", "direct", "other"]);
    expect(items.map((i: { slot: number }) => i.slot)).toEqual([1, 2, 0]);
  });
});

describe("live view logic", () => {
  it("fills the 30 minute series oldest first with zeros for missing minutes", () => {
    const m = minuteSeries([{ minutesAgo: 0, pageviews: 4 }, { minutesAgo: 29, pageviews: 2 }, { minutesAgo: 5, pageviews: 7 }]);
    expect(m.cols).toHaveLength(30);
    expect(m.cols[0]).toEqual({ minutesAgo: 29, pageviews: 2 });
    expect(m.cols[29]).toEqual({ minutesAgo: 0, pageviews: 4 });
    expect(m.cols[10].pageviews).toBe(0);
    expect(m.total).toBe(13);
    expect(m.peak).toBe(7);
  });
  it("words relative times", () => {
    expect(liveAgo(12)).toBe("12s ago");
    expect(liveAgo(59.6)).toBe("1m ago");
    expect(liveAgo(125)).toBe("2m ago");
    expect(liveAgo(7300)).toBe("2h ago");
    expect(liveAgo(-3)).toBe("0s ago");
  });
  it("turns active sessions into table rows keyed by session id", () => {
    const rows = liveRows({ activeSessions: [{ id: "a1", country: "AU", device: "mobile", path: "/", secondsAgo: 9 }] }, 1000);
    expect(rows).toEqual([{ key: "a1", id: "a1", label: "/", country: "AU", device: "mobile", secondsAgo: 9, fetchedAt: 1000 }]);
  });
  it("scales axes to clean numbers", () => {
    expect(niceScale(11, { ticks: 3 }).ticks).toEqual([0, 5, 10, 15]);
    expect(niceScale(0, { ticks: 2 }).ticks).toEqual([0, 1, 2]);
    expect(niceScale(3, { ticks: 4 }).step).toBe(1);
  });
});

describe("tab wiring helpers", () => {
  it("uses the page roll-up export for page dimensions and the breakdown export otherwise", () => {
    expect(exportReportFor("page")).toBe("pages");
    expect(exportReportFor("exit")).toBe("pages");
    expect(exportReportFor("country")).toBe("breakdown");
  });
  it("only session dimensions can become filters", () => {
    expect(isFilterDim("country")).toBe(true);
    expect(isFilterDim("landing")).toBe(true);
    expect(isFilterDim("page")).toBe(false);
    expect(isFilterDim("exit")).toBe(false);
  });
});

// A fake clock: timers are collected and fired by hand, so the poll lifecycle is deterministic.
function fakeClock() {
  let id = 0;
  const pending = new Map<number, () => void>();
  return {
    timers: { setTimeout: (f: () => void) => { pending.set(++id, f); return id; }, clearTimeout: (t: number) => { pending.delete(t); } },
    get count() { return pending.size; },
    async fire() { const [k, f] = [...pending][0] ?? []; if (k === undefined) return; pending.delete(k); await (f as () => Promise<void>)(); },
  };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("poller lifecycle", () => {
  it("runs at once, then once per interval, never overlapping", async () => {
    const clock = fakeClock();
    let runs = 0;
    const p = createPoller({ run: async () => { runs++; }, timers: clock.timers });
    await p.start();
    expect(runs).toBe(1);
    expect(clock.count).toBe(1);
    await clock.fire();
    expect(runs).toBe(2);
    expect(p.status).toBe("running");
  });
  it("does not start a second run while one is in flight", async () => {
    const clock = fakeClock();
    let runs = 0;
    let release: () => void = () => {};
    const p = createPoller({ run: () => { runs++; return new Promise<void>((r) => { release = r; }); }, timers: clock.timers });
    p.start();
    await flush();
    p.refresh();
    await flush();
    expect(runs).toBe(1);
    release();
    await flush();
  });
  it("pause clears the timer and resume polls immediately", async () => {
    const clock = fakeClock();
    let runs = 0;
    const p = createPoller({ run: async () => { runs++; }, timers: clock.timers });
    await p.start();
    p.pause();
    expect(p.status).toBe("paused");
    expect(clock.count).toBe(0);
    await p.resume();
    expect(runs).toBe(2);
    expect(clock.count).toBe(1);
  });
  it("goes idle with no timer while the tab is hidden and wakes when visible again", async () => {
    const clock = fakeClock();
    let visible = true;
    let runs = 0;
    const p = createPoller({ run: async () => { runs++; }, canRun: () => visible, timers: clock.timers });
    await p.start();
    visible = false;
    await clock.fire();
    expect(runs).toBe(1);
    expect(p.status).toBe("idle");
    expect(clock.count).toBe(0);
    visible = true;
    await p.wake();
    expect(runs).toBe(2);
    expect(p.status).toBe("running");
  });
  it("stop clears the timer for good and ignores later wake or resume", async () => {
    const clock = fakeClock();
    let runs = 0;
    const p = createPoller({ run: async () => { runs++; }, timers: clock.timers });
    await p.start();
    p.stop();
    expect(clock.count).toBe(0);
    expect(p.status).toBe("stopped");
    await p.wake();
    await p.resume();
    await p.refresh();
    expect(runs).toBe(1);
  });
  it("keeps polling after a failed run", async () => {
    const clock = fakeClock();
    let runs = 0;
    const p = createPoller({ run: async () => { runs++; throw new Error("network"); }, timers: clock.timers });
    await p.start();
    expect(clock.count).toBe(1);
    await clock.fire();
    expect(runs).toBe(2);
  });
});
