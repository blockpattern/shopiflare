import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as M from "../public/js/screens/orders-model.js";
// @ts-expect-error plain JS module shared with the browser
import * as D from "../public/js/screens/dashboard-model.js";

describe("transitionOptions", () => {
  it("staff get forward moves only, owners also backward", () => {
    const s = M.transitionOptions("ordered", { owner: false, hasTracking: false });
    expect(s.forward.map((x: { to: string }) => x.to)).toEqual(["shipped", "delivered"]);
    expect(s.forward[0].primary).toBe(true);
    expect(s.forward[0].needsTracking).toBe(true);
    expect(s.backward).toEqual([]);
    const o = M.transitionOptions("ordered", { owner: true, hasTracking: true });
    expect(o.backward.map((x: { to: string }) => x.to)).toEqual(["exported", "unfulfilled"]);
    expect(o.forward[0].needsTracking).toBe(false);
  });
  it("delivered and cancelled orders", () => {
    expect(M.transitionOptions("delivered", { owner: false }).cancel).toBeNull();
    expect(M.transitionOptions("delivered", { owner: true }).cancel).not.toBeNull();
    expect(M.transitionOptions("cancelled", { owner: false }).reopen).toBeNull();
    expect(M.transitionOptions("cancelled", { owner: true }).reopen.to).toBe("unfulfilled");
  });
  it("mirrors the server rules", () => {
    expect(M.isAllowedTransition("unfulfilled", "ordered", false)).toBe(true);
    expect(M.isAllowedTransition("shipped", "ordered", false)).toBe(false);
    expect(M.isAllowedTransition("shipped", "ordered", true)).toBe(true);
    expect(M.isAllowedTransition("delivered", "cancelled", false)).toBe(false);
    expect(M.isAllowedTransition("cancelled", "unfulfilled", false)).toBe(false);
    expect(M.isAllowedTransition("ordered", "ordered", true)).toBe(false);
  });
});

describe("badges and labels", () => {
  it("always has text and a tone", () => {
    expect(M.fulfilmentBadge("unfulfilled")).toEqual({ label: "Unfulfilled", tone: "y" });
    expect(M.paymentBadge("partially_refunded")).toEqual({ label: "Partially refunded", tone: "y" });
    expect(M.fulfilmentBadge("weird_thing").label).toBe("Weird thing");
  });
  it("order reference", () => {
    expect(M.orderRef("PFX-", 1007)).toBe("PFX-1007");
    expect(M.orderRef("", 1007)).toBe("#1007");
    expect(M.prefixFromReference("PFX-1007", 1007)).toBe("PFX-");
    expect(M.prefixFromReference("", 1007)).toBe("");
  });
  it("stepper", () => {
    expect(M.stepperSteps("ordered").map((s: { state: string }) => s.state)).toEqual(["done", "done", "current", "todo", "todo"]);
    expect(M.stepperSteps("cancelled").every((s: { state: string }) => s.state === "todo")).toBe(true);
  });
});

describe("normalisers", () => {
  it("accepts raw columns and camelCase rows", () => {
    const raw = M.normalizeOrder({ id: "o1", number: 5, customer_name: "A", total_minor: 100, refunded_minor: 20, needs_review: 1, payment_status: "paid", fulfillment_status: "shipped", tracking_number: "T1" });
    const camel = M.normalizeOrder({ id: "o1", number: 5, customerName: "A", totalMinor: 100, refundedMinor: 20, needsReview: true, paymentStatus: "paid", fulfillmentStatus: "shipped", trackingNumber: "T1" });
    expect(raw).toEqual(camel);
    expect(raw.needsReview).toBe(true);
  });
  it("items keep the cost only when present", () => {
    expect(M.normalizeItem({ product_title: "P", unit_price_minor: 5, quantity: 2 }).unitCostUsdMinor).toBeNull();
  });
});

describe("money", () => {
  it("uses symbols from data and integer arithmetic", () => {
    expect(M.moneyIn(14999, "XYZ", { XYZ: "Z$" })).toBe("Z$149.99");
    expect(M.moneyIn(5, "ABC", {})).toBe("ABC 0.05");
  });
  it("validates refund amounts", () => {
    expect(M.validateRefund("25.00", 5000)).toEqual({ ok: true, minor: 2500 });
    expect(M.validateRefund("50.01", 5000).ok).toBe(false);
    expect(M.validateRefund("0", 5000).ok).toBe(false);
    expect(M.validateRefund("abc", 5000).ok).toBe(false);
    expect(M.validateRefund("0.10", 5000).minor).toBe(10);
  });
  it("refundable and margin", () => {
    expect(M.remainingRefundable({ totalMinor: 1000, refundedMinor: 400 })).toBe(600);
    expect(M.canRefund({ totalMinor: 1000, refundedMinor: 1000, paymentStatus: "refunded" })).toBe(false);
    expect(M.itemMarginPct({ unitPriceMinor: 10000, unitCostUsdMinor: 6900 }, "USD")).toBe(31);
    expect(M.itemMarginPct({ unitPriceMinor: 10000, unitCostUsdMinor: 6900 }, "ZZZ")).toBeNull();
    expect(M.itemMarginPct({ unitPriceMinor: 10000, unitCostUsdMinor: null }, "USD")).toBeNull();
  });
});

describe("tracking", () => {
  it("requires a number, carrier optional", () => {
    expect(M.validateTracking({ number: "  ", carrier: "x" }).ok).toBe(false);
    expect(M.validateTracking({ number: " T1 ", carrier: "" })).toEqual({ ok: true, trackingNumber: "T1", trackingCarrier: undefined });
    expect(M.validateTracking({ number: "x".repeat(101) }).ok).toBe(false);
  });
});

describe("list helpers", () => {
  it("tabs map to API params and counts", () => {
    expect(M.tabToQuery("review")).toEqual({ status: "", needsReview: "1" });
    expect(M.tabToQuery("refunded").payment).toBe("refunded");
    expect(M.tabToQuery("shipped")).toEqual({ status: "shipped" });
    const counts = { total: 9, byFulfillment: { shipped: 3 }, byPayment: { refunded: 0 }, needsReview: 1 };
    expect(M.tabCount(counts, "all")).toBe(9);
    expect(M.tabCount(counts, "shipped")).toBe(3);
    expect(M.tabCount(counts, "ordered")).toBe(0);
    expect(M.tabCount(counts, "review")).toBe(1);
    expect(M.tabCount(null, "all")).toBeNull();
  });
  it("sinceDate is an inclusive UTC window", () => {
    expect(M.sinceDate(7, new Date("2026-12-01T10:00:00Z"))).toBe("2025-11-25".replace("2025", "2026"));
    expect(M.sinceDate(0)).toBe("");
  });
  it("listDate", () => {
    const now = new Date(2026, 11, 1, 15, 0);
    expect(M.listDate(new Date(2026, 11, 1, 14, 2).toISOString(), now)).toBe("Today 14:02");
    expect(M.listDate(new Date(2026, 10, 30, 9, 0).toISOString(), now)).toBe("Yesterday");
    expect(M.listDate(new Date(2026, 10, 24, 9, 0).toISOString(), now)).toBe("24 Nov");
    expect(M.listDate(new Date(2025, 10, 24, 9, 0).toISOString(), now)).toBe("24 Nov 2025");
    expect(M.listDate("", now)).toBe("–");
  });
  it("bulk-orderable skips review orders", () => {
    expect(M.bulkOrderable({ needsReview: true, fulfillmentStatus: "unfulfilled" })).toBe(false);
    expect(M.bulkOrderable({ needsReview: false, fulfillmentStatus: "exported" })).toBe(true);
    expect(M.bulkOrderable({ needsReview: false, fulfillmentStatus: "shipped" })).toBe(false);
  });
  it("queue holds review orders apart", () => {
    const q = M.buildQueue([
      { id: "a", needsReview: true, fulfillmentStatus: "unfulfilled" },
      { id: "b", needsReview: false, fulfillmentStatus: "unfulfilled" },
      { id: "c", needsReview: false, fulfillmentStatus: "ordered" },
      { id: "d", needsReview: true, fulfillmentStatus: "delivered" },
    ]);
    expect(q.review.map((o: { id: string }) => o.id)).toEqual(["a"]);
    expect(q.byStatus.unfulfilled.map((o: { id: string }) => o.id)).toEqual(["b"]);
    expect(q.byStatus.ordered).toHaveLength(1);
  });
});

describe("csv", () => {
  it("neutralises formulas like the server writer", () => {
    expect(M.escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(M.escapeCsvCell("+61 400 000 000")).toBe("+61 400 000 000");
    expect(M.escapeCsvCell("-cmd")).toBe("'-cmd");
    expect(M.escapeCsvCell('a "b", c')).toBe('"a ""b"", c"');
  });
  it("orders CSV uses integer minor units as text", () => {
    const csv = M.ordersToCsv([{ number: 1007, customerName: "=Evil", totalMinor: 14999, needsReview: true }], "PFX-");
    const lines = csv.trim().split("\r\n");
    expect(lines[0].startsWith("Order,Date,Name")).toBe(true);
    expect(lines[1]).toContain("PFX-1007");
    expect(lines[1]).toContain("'=Evil");
    expect(lines[1]).toContain("149.99");
  });
});

describe("timeline and notes", () => {
  it("reads the review reason from the checkout note", () => {
    expect(M.reviewReason({ note: "Needs review: country not allowed; no supplier" })).toBe("country not allowed; no supplier");
    expect(M.reviewReason({ note: "call me" })).toBe("");
    expect(M.isSystemNote("Needs review: x")).toBe(true);
    expect(M.timelineOrder([{ a: 1 }, { a: 2 }])).toEqual([{ a: 2 }, { a: 1 }]);
    expect(M.eventTone("refund")).toBe("#DC2626");
  });
});

describe("customers", () => {
  it("never adds money across currencies", () => {
    const t = [{ currency: "AAA", spentMinor: 3000, refundedMinor: 500 }, { currency: "BBB", spentMinor: 100, refundedMinor: 0 }];
    expect(M.spentText(t, { AAA: "A", BBB: "B" })).toBe("A25.00 · B1.00");
    expect(M.spentText([], {})).toBe("–");
    expect(M.initials("Kari Berg", "")).toBe("KB");
    expect(M.initials("", "kari@example.com")).toBe("K");
  });
});

describe("dashboard model", () => {
  const raw = {
    today: "2026-12-01",
    currencies: ["AAA"],
    periods: {
      today: [{ currency: "AAA", orders: 2, revenueMinor: 3000 }],
      last7: [{ currency: "AAA", orders: 4, revenueMinor: 8000 }],
      last30: [{ currency: "AAA", orders: 10, revenueMinor: 20000 }],
      previous30: [{ currency: "AAA", orders: 5, revenueMinor: 10000 }],
    },
    series: [{ day: "2026-12-01", currency: "AAA", orders: 2, revenueMinor: 3000 }, { day: "2026-11-30", currency: "AAA", orders: 1, revenueMinor: 1000 }],
    needsReviewCount: 1, unfulfilledCount: 6,
    recentOrders: [{ id: "o", number: 1, reference: "PFX-1", customerName: "A", totalMinor: 5, needsReview: true }],
    setup: { complete: false, items: [{ key: "x", label: "X", status: "warn", detail: "d", area: "settings" }] },
    webhook: { secretConfigured: true, lastEvent: { id: "e", type: "t", processedAt: "2026-12-01 10:00:00" }, recent: { windowSize: 50, byType: { t: 1 } } },
  };
  const dash = D.normalizeDashboard(raw);
  it("normalises", () => {
    expect(dash.periods.days30.AAA.revenueMinor).toBe(20000);
    expect(dash.recent[0].needsReview).toBe(true);
    expect(dash.setup.items[0].status).toBe("warn");
    expect(D.normalizeDashboard(null).currencies).toEqual([]);
  });
  it("stats and average order value", () => {
    expect(D.periodStats(dash, "days30", "AAA")).toEqual({ orders: 10, revenueMinor: 20000, aovMinor: 2000 });
    expect(D.periodStats(dash, "today", "ZZZ")).toEqual({ orders: 0, revenueMinor: 0, aovMinor: null });
  });
  it("30-day delta uses previous30; no previous means no trend", () => {
    expect(D.kpiDelta(dash, "days30", "AAA", "revenueMinor")).toMatchObject({ pct: 100, dir: "up" });
    expect(D.kpiDelta(dash, "days30", "BBB", "revenueMinor")).toBeNull();
  });
  it("zero-fills the series", () => {
    const rows = D.dailySeries(dash, "AAA", 3, new Date("2026-12-01T00:00:00Z"));
    expect(rows.map((r: { day: string }) => r.day)).toEqual(["2026-11-29", "2026-11-30", "2026-12-01"]);
    expect(rows.map((r: { revenueMinor: number }) => r.revenueMinor)).toEqual([0, 1000, 3000]);
  });
  it("bars stay inside their box", () => {
    const g = D.barGeometry(D.dailySeries(dash, "AAA", 30, new Date("2026-12-01T00:00:00Z")));
    expect(g.bars).toHaveLength(30);
    for (const b of g.bars) { expect(b.y + b.h).toBeLessThanOrEqual(230.1); expect(b.h).toBeGreaterThanOrEqual(0); }
    expect(g.maxMinor).toBeGreaterThanOrEqual(3000);
    expect(D.niceMax(0)).toBe(400);
  });
  it("text alternative describes the chart", () => {
    const rows = D.dailySeries(dash, "AAA", 30, new Date("2026-12-01T00:00:00Z"));
    const t = D.chartSummary(rows, "AAA", (m: number) => `$${m / 100}`);
    expect(t).toContain("last 30 days");
    expect(t).toContain("$40");
    expect(t).toContain("3 orders");
    expect(D.chartSummary(rows.map((r: object) => ({ ...r, revenueMinor: 0, orders: 0 })), "AAA")).toContain("no sales yet");
  });
  it("webhook state", () => {
    const now = Date.parse("2026-12-02T00:00:00Z");
    expect(D.webhookState(dash.webhook, now).state).toBe("ok");
    expect(D.webhookState({ ...dash.webhook, secretConfigured: false }, now).tone).toBe("r");
    expect(D.webhookState({ ...dash.webhook, lastEvent: null }, now).state).toBe("none");
    expect(D.webhookState(dash.webhook, Date.parse("2027-03-01T00:00:00Z")).state).toBe("stale");
    expect(D.attentionHref({ key: "orders_need_review", area: "orders" })).toBe("#/orders?tab=review");
  });
});

describe("DSers language and supplier data", () => {
  it("exported reads Sent to supplier everywhere", () => {
    expect(M.FULFILMENT_LABELS.exported).toBe("Sent to supplier");
    expect(M.fulfilmentBadge("exported").label).toBe("Sent to supplier");
    expect(M.STATUS_TABS.find((t: { id: string }) => t.id === "exported").label).toBe("Sent to supplier");
    expect(M.QUEUE_COLUMNS.map((c: { title: string }) => c.title)).toEqual(["To send", "Sent to supplier", "Ordered", "Shipped"]);
    expect(M.stepperSteps("exported")[1].label).toBe("Sent to supplier");
    expect(M.transitionOptions("unfulfilled").forward[0].label).toBe("Mark as sent to supplier");
    expect(M.statusPhrase("exported")).toBe("sent to supplier");
    expect(M.statusPhrase("ordered")).toBe("ordered");
    const all = JSON.stringify([M.FULFILMENT_LABELS, M.STATUS_TABS, M.QUEUE_COLUMNS, M.FLOW_STEPS]);
    expect(all).not.toMatch(/Exported/);
  });
  it("the flow has the four DSers steps", () => {
    expect(M.FLOW_STEPS.map((s: string[]) => s[0])).toEqual(["Check and send", "Order in DSers", "Mark as ordered", "Add tracking"]);
  });
  it("normalises the supplier block and the snapshot", () => {
    const i = M.normalizeItem({ id: "i1", product_id: "p1", supplier_sku: "OLD", quantity: 1, supplierSkuAtPurchase: "OLD", supplier: { sourceId: "s1", supplierName: "DSers", supplierKind: "dsers", supplierUrl: "https://x.test/1", supplierSku: "NEW", dsersProductId: "slug", dsersState: "sent" } });
    expect(i.productId).toBe("p1");
    expect(i.supplier.dsersState).toBe("sent");
    expect(i.supplierSkuAtPurchase).toBe("OLD");
    expect(M.supplierSkuChanged(i)).toBe(true);
    expect(M.supplierSkuChanged({ ...i, supplierSkuAtPurchase: "NEW" })).toBe(false);
    expect(M.supplierSkuChanged({ ...i, supplier: null })).toBe(false);
  });
  it("works before the API adds supplier fields", () => {
    const i = M.normalizeItem({ id: "i1", supplier_sku: "OLD", quantity: 1 });
    expect(i.supplier).toBeNull();
    expect(i.supplierSkuAtPurchase).toBe("OLD");
    expect(M.supplierSkuChanged(i)).toBe(false);
    expect(M.normalizeOrder({ id: "o", number: 1 }).exportBatch).toBeNull();
  });
  it("export batch line and next step", () => {
    const o = M.normalizeOrder({ id: "o", number: 1, exportBatch: { id: "b1", kind: "dsers_orders", fileName: "f.xlsx", createdAt: "2026-12-10 04:32:00" } });
    expect(o.exportBatch).toEqual({ id: "b1", kind: "dsers_orders", fileName: "f.xlsx", createdAt: "2026-12-10 04:32:00" });
    expect(M.exportBatchText(o.exportBatch, () => "10 Dec 2026")).toBe("Sent to supplier in f.xlsx, 10 Dec 2026");
    expect(M.exportBatchText({ id: "b", kind: "", fileName: "", createdAt: "" })).toBe("Sent to supplier");
    expect(M.dsersNextStep({ fulfillmentStatus: "unfulfilled" })).toEqual({ label: "Check and send to DSers", to: "#/orders/fulfilment" });
    expect(M.dsersNextStep({ fulfillmentStatus: "exported" })).toBeNull();
  });
});
