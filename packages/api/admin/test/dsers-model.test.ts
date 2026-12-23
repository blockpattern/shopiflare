import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as M from "../public/js/screens/dsers-model.js";

const REAL_HEADERS = ["product_id", "SKU（your product SKU）", "Supplier_url（Optional）", "SKU（Supplier SKU）（Optional）"];

describe("norm", () => {
  it("lower-cases, folds full-width characters and strips everything but letters and digits", () => {
    expect(M.norm("SKU（your product SKU）")).toBe("skuyourproductsku");
    expect(M.norm("Supplier_url（Optional）")).toBe("supplierurloptional");
    expect(M.norm("  Ｐｒｏｄｕｃｔ ID ")).toBe("productid");
    expect(M.norm(null)).toBe("");
  });
});

describe("detectColumns", () => {
  it("reads the real DSers import_products headers", () => {
    expect(M.detectColumns(REAL_HEADERS)).toEqual({ productId: 0, sku: 1, supplierUrl: 2, supplierSku: 3 });
  });
  it("does not let SKU take the supplier SKU column, whatever the order", () => {
    expect(M.detectColumns([...REAL_HEADERS].reverse())).toEqual({ productId: 3, sku: 2, supplierUrl: 1, supplierSku: 0 });
    expect(M.detectColumns(["Supplier SKU", "SKU"])).toEqual({ productId: -1, sku: 1, supplierUrl: -1, supplierSku: 0 });
  });
  it("accepts common spreadsheet headings", () => {
    expect(M.detectColumns(["Handle", "Variant SKU", "AliExpress", "supplier sku"])).toEqual({ productId: 0, sku: 1, supplierUrl: 2, supplierSku: 3 });
    expect(M.detectColumns(["id", "sku", "url", "link"])).toEqual({ productId: 0, sku: 1, supplierUrl: 2, supplierSku: -1 });
    expect(M.detectColumns(["Product ID", "Your SKU", "Supplier Link", "Supplier Item SKU"])).toEqual({ productId: 0, sku: 1, supplierUrl: 2, supplierSku: 3 });
  });
  it("falls back to loose matches and uses each column once", () => {
    const d = M.detectColumns(["Our SKU code", "AliExpress product page URL", "Supplier variant SKU code"]);
    expect(d.sku).toBe(0);
    expect(d.supplierUrl).toBe(1);
    expect(d.supplierSku).toBe(2);
    const used = Object.values(d).filter((i) => i >= 0);
    expect(new Set(used).size).toBe(used.length);
  });
  it("returns -1 when nothing fits and copes with blank headings", () => {
    expect(M.detectColumns(["Title", "Price", ""])).toEqual({ productId: -1, sku: -1, supplierUrl: -1, supplierSku: -1 });
    expect(M.detectColumns(undefined)).toEqual({ productId: -1, sku: -1, supplierUrl: -1, supplierSku: -1 });
  });
});

describe("validateMapping", () => {
  it("requires the SKU column and one more field", () => {
    expect(M.validateMapping({ productId: -1, sku: -1, supplierUrl: 1, supplierSku: -1 }, 3).errors[0]).toMatch(/SKU/);
    expect(M.validateMapping({ productId: -1, sku: 0, supplierUrl: -1, supplierSku: -1 }, 3).ok).toBe(false);
    expect(M.validateMapping({ productId: -1, sku: 0, supplierUrl: 1, supplierSku: -1 }, 3).ok).toBe(true);
  });
  it("rejects one column used for two fields", () => {
    const v = M.validateMapping({ productId: -1, sku: 1, supplierUrl: 1, supplierSku: -1 }, 3);
    expect(v.ok).toBe(false);
    expect(v.errors.join(" ")).toMatch(/same column/);
  });
  it("ignores a column index that is out of range", () => {
    expect(M.validateMapping({ productId: -1, sku: 5, supplierUrl: 1, supplierSku: -1 }, 3).ok).toBe(false);
  });
});

describe("small helpers", () => {
  it("chunks", () => {
    expect(M.chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(M.chunk([], 90)).toEqual([]);
    expect(M.chunk(Array.from({ length: 1200 }, (_, i) => i), M.PREVIEW_CHUNK).map((c: number[]) => c.length)).toEqual([500, 500, 200]);
    expect(M.chunk(Array.from({ length: 181 }, (_, i) => i), M.APPLY_CHUNK).map((c: number[]) => c.length)).toEqual([90, 90, 1]);
  });
  it("shows a link's host and refuses unsafe schemes", () => {
    expect(M.hostOf("https://www.aliexpress.com/item/100500.html?x=1")).toBe("aliexpress.com");
    expect(M.hostOf("http://m.aliexpress.us/item/1.html")).toBe("m.aliexpress.us");
    expect(M.hostOf("aliexpress.com/item/1")).toBeNull();
    expect(M.safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(M.safeHttpUrl("  https://a.example/x ")).toBe("https://a.example/x");
    expect(M.safeHttpUrl("")).toBeNull();
  });
  it("percent and row numbers", () => {
    expect(M.percent(0.824)).toBe("82%");
    expect(M.percent(2)).toBe("100%");
    expect(M.rowNumber(0)).toBe(2);
  });
  it("column letters", () => {
    expect([0, 1, 25, 26, 27, 701, 702].map(M.columnLetter)).toEqual(["A", "B", "Z", "AA", "AB", "ZZ", "AAA"]);
  });
});

describe("state labels", () => {
  it("every state has a text label, and an unknown one still does", () => {
    for (const s of ["no_source", "unsent", "changed", "sent", "mapped"]) {
      const i = M.stateInfo(s);
      expect(i.label.length).toBeGreaterThan(2);
      expect(["", "g", "y", "bl", "r", "k"]).toContain(i.tone);
    }
    expect(M.stateInfo("mapped")).toMatchObject({ label: "Mapped", tone: "g" });
    expect(M.stateInfo("sent").label).toBe("Sent, not mapped");
    expect(M.stateInfo("changed").label).toBe("Changed since sent");
    expect(M.stateInfo("weird_state")).toMatchObject({ label: "Weird state", tone: "" });
    expect(M.stateInfo(null).label).toBe("Unknown");
  });
  it("tells the states apart by label, not only by tone", () => {
    const labels = ["no_source", "unsent", "changed", "sent", "mapped"].map((s) => M.stateInfo(s).label);
    expect(new Set(labels).size).toBe(5);
  });
  it("derives a state when the backend has not sent one", () => {
    expect(M.deriveState({ hasSource: false })).toBe("no_source");
    expect(M.deriveState({ hasSource: true })).toBe("unsent");
    expect(M.deriveState({ hasSource: true, sentAt: "2026-12-01 10:00:00" })).toBe("sent");
    expect(M.deriveState({ hasSource: true, sentAt: "x", mappedAt: "y" })).toBe("mapped");
    expect(M.deriveState({ hasSource: true, sentAt: "x", state: "changed" })).toBe("changed");
    expect(M.deriveState()).toBe("no_source");
  });
  it("phrases missing details plainly", () => {
    expect(M.missingText([])).toBeNull();
    expect(M.missingText(["supplierUrl"])).toBe("No supplier link");
    expect(M.missingText(["supplierUrl", "supplierSku"])).toBe("No supplier link or supplier SKU");
  });
});

const SUMMARY = { dsersSupplier: { id: "s1", name: "DSers" }, variants: { total: 40, noSource: 5, unsent: 10, changed: 2, sent: 8, mapped: 15, incomplete: 3 }, orders: { toSend: 4, needsReview: 1, exported: 2, ordered: 3, shippedLast30Days: 9 } };

describe("filters and counts", () => {
  it("maps chips to counts and API params", () => {
    expect(M.filterCounts(SUMMARY)).toEqual({ all: 40, no_source: 5, unsent: 10, changed: 2, sent: 8, mapped: 15, incomplete: 3 });
    expect(M.filterCounts(null)).toBeNull();
    expect(M.filterParam("all")).toBeUndefined();
    expect(M.filterParam("unsent")).toBe("unsent");
    expect(M.normFilter("nonsense")).toBe("all");
    expect(M.VARIANT_FILTERS.map((f: { label: string }) => f.label)).toEqual(["All", "Not linked", "To send", "Changed", "Sent", "Mapped", "Incomplete"]);
  });
  it("counts what the main button sends", () => {
    expect(M.exportableCount(SUMMARY)).toBe(12);
    expect(M.exportableCount(null)).toBe(0);
  });
  it("builds the export request: selected ids win, otherwise the default scope", () => {
    expect(M.exportBody(["a", "b"])).toEqual({ variantIds: ["a", "b"] });
    expect(M.exportBody([])).toEqual({ scope: "unsent_or_changed" });
    expect(M.exportFileName("dsers-products-2026", "csv")).toBe("dsers-products-2026.csv");
    expect(M.exportFileName("dsers-products-2026", "xlsx")).toBe("dsers-products-2026.xlsx");
    expect(M.exportPlan({ selected: 3, summary: SUMMARY })).toMatchObject({ count: 3, selected: true });
    expect(M.exportPlan({ selected: 0, summary: SUMMARY }).count).toBe(12);
    expect(M.exportPlan({ selected: 1 }).scopeText).toMatch(/1 variant you selected/);
  });
});

describe("tabs", () => {
  it("falls back to Overview", () => {
    expect(M.normTab("orders")).toBe("orders");
    expect(M.normTab("nope")).toBe("overview");
    expect(M.normTab(null)).toBe("overview");
    expect(M.HUB_TABS.map((t: { id: string }) => t.id)).toEqual(["overview", "products", "orders", "tracking", "history"]);
  });
});

describe("overview checklist", () => {
  it("ticks only what is really done", () => {
    const s = M.checklistSteps(SUMMARY);
    expect(s.map((x: { done: boolean }) => x.done)).toEqual([false, false, false, false]);
    expect(s[0].detail).toMatch(/35 of 40 variants linked/);
    expect(s[1].detail).toMatch(/15 of 35 mapped/);
    expect(s[2].detail).toMatch(/5 orders are waiting/);
    expect(s[3].detail).toMatch(/5 orders are waiting for tracking/);
  });
  it("completes every step when nothing is waiting", () => {
    const done = { ...SUMMARY, variants: { total: 10, noSource: 0, unsent: 0, changed: 0, sent: 0, mapped: 10, incomplete: 0 }, orders: { toSend: 0, needsReview: 0, exported: 0, ordered: 0, shippedLast30Days: 6 } };
    expect(M.checklistSteps(done).map((x: { done: boolean }) => x.done)).toEqual([true, true, true, true]);
  });
  it("an empty store has nothing ticked", () => {
    const empty = { dsersSupplier: null, variants: { total: 0, noSource: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 }, orders: { toSend: 0, needsReview: 0, exported: 0, ordered: 0, shippedLast30Days: 0 } };
    expect(M.checklistSteps(empty).map((x: { done: boolean }) => x.done)).toEqual([false, false, false, false]);
    expect(M.checklistSteps(null)).toHaveLength(4);
  });
  it("points each step at the right place", () => {
    const s = M.checklistSteps(SUMMARY);
    expect(s[0]).toMatchObject({ tab: "products", filter: "no_source" });
    expect(s[1]).toMatchObject({ tab: "products", filter: "unsent" });
    expect(s[2]).toMatchObject({ tab: "orders", view: "toSend" });
    expect(s[3].tab).toBe("tracking");
  });
  it("says what is not automatic", () => {
    const t = M.NOT_AUTOMATIC.join(" ");
    expect(t).toMatch(/Tracking comes back by file/);
    expect(t).toMatch(/payment is separate/);
    expect(t).toMatch(/refund or cancel/);
  });
});

describe("editor helpers", () => {
  it("lists the four ticks", () => {
    const c = M.variantChecklist({ supplierUrl: "https://x", supplierSku: " ", dsersSentAt: "2026-12-01 10:00:00" });
    expect(c.map((x: { done: boolean }) => x.done)).toEqual([true, false, true, false]);
    expect(c.map((x: { label: string }) => x.label)).toEqual(["Supplier link added", "Supplier SKU added", "Sent to DSers", "Mapped in DSers"]);
    expect(M.variantChecklist(undefined).every((x: { done: boolean }) => !x.done)).toBe(true);
  });
  it("warns about a SKU edit only after sending", () => {
    expect(M.skuBreaksMapping("2026-12-01", "ABC-1", "ABC-2")).toBe(true);
    expect(M.skuBreaksMapping("2026-12-01", "ABC-1", " ABC-1 ")).toBe(false);
    expect(M.skuBreaksMapping(null, "ABC-1", "ABC-2")).toBe(false);
    expect(M.skuBreaksMapping("2026-12-01", "", "ABC-2")).toBe(false);
    expect(M.skuBreaksMapping(undefined, undefined, undefined)).toBe(false);
  });
});

describe("hubSubtitle", () => {
  it("is one short line: variants and how many were ever sent", () => {
    expect(M.hubSubtitle({ variants: { total: 3, sent: 1, mapped: 1, changed: 0 } })).toBe("3 variants, 2 sent");
    expect(M.hubSubtitle({ variants: { total: 1, sent: 0, mapped: 0, changed: 1 } })).toBe("1 variant, 1 sent");
  });
  it("is empty until the summary has loaded", () => {
    expect(M.hubSubtitle(null)).toBe("");
    expect(M.hubSubtitle({})).toBe("");
  });
});
