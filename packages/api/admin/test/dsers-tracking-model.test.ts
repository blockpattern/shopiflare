import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import * as M from "../public/js/screens/dsers-orders-model.js";

describe("tracking column detection", () => {
  it("finds the plain headers", () => {
    expect(M.detectTrackingColumns(["Order_number", "Tracking Number", "Carrier"])).toEqual({ orderRef: 0, tracking: 1, carrier: 2 });
  });
  it("accepts every spelling in the brief, regardless of case, spaces, underscores and hyphens", () => {
    const refs = ["order_number", "OrderNumber", "Order Number", "order no", "Store Order Number", "Order ID", "orderid", "order", "Reference", "ORDER-NUMBER"];
    for (const r of refs) expect(M.detectTrackingColumns(["x", r, "Tracking"]).orderRef, r).toBe(1);
    const tracks = ["Tracking Number", "trackingnumber", "TRACKING_NO", "tracking", "Tracking Code", "Waybill"];
    for (const t of tracks) expect(M.detectTrackingColumns(["Order", t]).tracking, t).toBe(1);
    const carriers = ["carrier", "Shipping Carrier", "Logistics", "Logistics Company", "shipping company", "Shipping Method", "Courier"];
    for (const c of carriers) expect(M.detectTrackingColumns(["Order", "Tracking", c]).carrier, c).toBe(2);
  });
  it("prefers the more specific header over an earlier column", () => {
    const cols = M.detectTrackingColumns(["Order", "Store Order Number", "Tracking", "Tracking Number"]);
    expect(cols.orderRef).toBe(1);
    expect(cols.tracking).toBe(3);
  });
  it("finds a header with extra words, but not one about something else", () => {
    expect(M.detectTrackingColumns(["Order Number (Store)", "Tracking Number (Optional)"])).toMatchObject({ orderRef: 0, tracking: 1 });
    const cols = M.detectTrackingColumns(["Order Date", "Order Status", "AliExpress Order ID", "Tracking Status", "Tracking URL"]);
    expect(cols).toEqual({ orderRef: -1, tracking: -1, carrier: -1 });
    expect(M.detectTrackingColumns(["Order Notes", "Tracking"]).orderRef).toBe(-1);
  });
  it("never uses one column for two roles and reports what is missing", () => {
    const cols = M.detectTrackingColumns(["Order", "Shipping"]);
    expect(cols).toEqual({ orderRef: 0, tracking: -1, carrier: -1 });
    expect(M.detectTrackingColumns([])).toEqual({ orderRef: -1, tracking: -1, carrier: -1 });
    expect(M.detectTrackingColumns(["Tracking"]).orderRef).toBe(-1);
  });
  it("copes with accents and blank headers", () => {
    expect(M.detectTrackingColumns(["", "Número de pedido", "Tracking", null as unknown as string])).toMatchObject({ tracking: 2 });
    expect(M.normText("  Order_Number-1 ")).toBe("order number 1");
  });
});

describe("column letters", () => {
  it("counts like a spreadsheet", () => {
    expect(["A", "Z", "AA", "AZ", "BA"].map((_, i) => i).length).toBe(5);
    expect([0, 25, 26, 51, 52, 701, 702].map(M.columnLetter)).toEqual(["A", "Z", "AA", "AZ", "BA", "ZZ", "AAA"]);
  });
});

describe("column choices", () => {
  it("asks for what is missing in plain words", () => {
    expect(M.validateColumns({ orderRef: -1, tracking: 1, carrier: -1 }, 3)).toMatch(/order number/);
    expect(M.validateColumns({ orderRef: 0, tracking: -1, carrier: -1 }, 3)).toMatch(/tracking number/);
    expect(M.validateColumns({ orderRef: 1, tracking: 1, carrier: -1 }, 3)).toMatch(/different columns/);
    expect(M.validateColumns({ orderRef: 0, tracking: 1, carrier: 1 }, 3)).toMatch(/own column/);
    expect(M.validateColumns({ orderRef: 0, tracking: 1, carrier: -1 }, 3)).toBeNull();
    expect(M.validateColumns({ orderRef: 0, tracking: 5, carrier: -1 }, 3)).toMatch(/tracking number/);
  });
  it("names the roles with text for the preview header", () => {
    expect([...M.columnRoles({ orderRef: 0, tracking: 2, carrier: -1 })]).toEqual([[0, "Order"], [2, "Tracking"]]);
  });
});

describe("rows to send for preview", () => {
  const cols = { orderRef: 0, tracking: 1, carrier: 2 };
  it("trims, keeps file positions, drops blanks and exact repeats (one row per item in a multi-item order)", () => {
    const rows = [
      [" PFX-1 ", " T1 ", "DHL"],
      ["PFX-1", "T1", "dhl"],
      ["", "", ""],
      ["PFX-2", "T2", ""],
      ["PFX-1", "T9", "DHL"],
      ["PFX-3", "", ""],
    ];
    const out = M.buildTrackingRows(rows, cols);
    expect(out.rows.map((r: { index: number }) => r.index)).toEqual([0, 3, 4, 5]);
    expect(out.rows[0]).toEqual({ index: 0, orderRef: "PFX-1", tracking: "T1", carrier: "DHL" });
    expect(out.blank).toBe(1);
    expect(out.duplicates).toBe(1);
  });
  it("works without a carrier column and counts usable rows", () => {
    const rows = [["A", "T"], ["B", ""], ["", "X"]];
    const c = { orderRef: 0, tracking: 1, carrier: -1 };
    expect(M.buildTrackingRows(rows, c).rows[0]).toEqual({ index: 0, orderRef: "A", tracking: "T", carrier: "" });
    expect(M.countUsableRows(rows, c)).toBe(1);
  });
  it("spots a tracking number that Excel turned into scientific notation", () => {
    expect(M.suspectTracking("1.23457E+15")).toMatch(/Excel/);
    expect(M.suspectTracking("9400111899223197428490")).toBe("");
    expect(M.suspectTracking("LP00123456789CN")).toBe("");
  });
});

describe("preview groups", () => {
  const r = (index: number, action: string, extra: object = {}) => ({ index, in: { index, orderRef: `PFX-${index}`, tracking: `T${index}`, carrier: "DHL" }, action, orderId: `o${index}`, ref: `PFX-${index}`, customerName: "A", currentStatus: "ordered", currentTracking: null, note: null, ...extra });
  const rows = [r(5, "invalid", { orderId: null }), r(0, "ship"), r(1, "update_tracking"), r(2, "skip_same"), r(3, "skip_status"), r(4, "no_match", { orderId: null }), r(6, "ambiguous", { orderId: null }), r(7, "ship"), r(8, "something_new")];
  it("groups in the documented order, hides empty groups, sorts by file row", () => {
    const g = M.groupTrackingPreview(rows);
    expect(g.map((x: { id: string }) => x.id)).toEqual(["ship", "update", "same", "status", "nomatch", "ambiguous", "invalid"]);
    expect(g[0].rows.map((x: { index: number }) => x.index)).toEqual([0, 7]);
    expect(g[6].rows.map((x: { index: number }) => x.index)).toEqual([5, 8]);
    expect(M.groupTrackingPreview([r(0, "ship")]).map((x: { id: string }) => x.id)).toEqual(["ship"]);
    expect(M.groupTrackingPreview([])).toEqual([]);
  });
  it("only ship and update can be ticked, and both start ticked", () => {
    const g = M.groupTrackingPreview(rows);
    expect(g.filter((x: { selectable: boolean }) => x.selectable).map((x: { id: string }) => x.id)).toEqual(["ship", "update"]);
    expect([...M.defaultTrackingSelection(rows)].sort((a, b) => a - b)).toEqual([0, 1, 7]);
    expect(M.defaultTrackingSelection([r(0, "ship", { orderId: null })]).size).toBe(0);
  });
  it("merges chunked answers by file row", () => {
    const merged = M.mergePreviewRows([{ rows: [r(3, "ship"), r(4, "ship")] }, { rows: [r(0, "ship")] }, undefined]);
    expect(merged.map((x: { index: number }) => x.index)).toEqual([0, 3, 4]);
  });
});

describe("apply items", () => {
  const r = (index: number, action: string, orderId: string | null, tracking = `T${index}`, carrier = "DHL") => ({ index, in: { index, orderRef: "x", tracking, carrier }, action, orderId });
  const rows = [r(0, "ship", "o1"), r(1, "update_tracking", "o2"), r(2, "skip_same", "o3"), r(3, "ship", "o1", "OTHER"), r(4, "ship", null), r(5, "ship", "o5", "T5", "")];
  it("builds one item per order from the ticked rows only", () => {
    const all = new Set([0, 1, 2, 3, 4, 5]);
    const { items, repeated } = M.buildApplyItems(rows, all);
    expect(items).toEqual([
      { orderId: "o1", tracking: "T0", carrier: "DHL" },
      { orderId: "o2", tracking: "T1", carrier: "DHL" },
      { orderId: "o5", tracking: "T5", carrier: "" },
    ]);
    expect(repeated).toBe(1);
    expect(M.buildApplyItems(rows, new Set([1])).items).toHaveLength(1);
    expect(M.buildApplyItems(rows, new Set()).items).toEqual([]);
  });
  it("counts and labels what the button will do", () => {
    const c = M.applyCounts(rows, new Set([0, 1, 3, 5]));
    expect(c).toEqual({ ship: 2, update: 1, total: 3 });
    expect(M.applyLabel(c)).toBe("Mark 2 shipped and update 1");
    expect(M.applyLabel({ ship: 1, update: 0, total: 1 })).toBe("Mark 1 order shipped");
    expect(M.applyLabel({ ship: 4, update: 0, total: 4 })).toBe("Mark 4 orders shipped");
    expect(M.applyLabel({ ship: 0, update: 2, total: 2 })).toBe("Update tracking on 2 orders");
    expect(M.applyLabel({ ship: 0, update: 0, total: 0 })).toBe("Mark orders shipped");
  });
  it("adds up the chunked answers and words the result", () => {
    const t = M.mergeApplyResponses([{ shipped: 40, updated: 0, skipped: 1, errors: [] }, { shipped: 12, updated: 3, skipped: 0, errors: [{ orderId: "o9", message: "bad" }] }, undefined]);
    expect(t).toEqual({ shipped: 52, updated: 3, skipped: 1, errors: [{ orderId: "o9", message: "bad" }] });
    expect(M.applySummary(t)).toBe("52 orders marked shipped, tracking updated on 3 orders, 1 order skipped.");
    expect(M.applySummary({ shipped: 1, updated: 0, skipped: 0, errors: [] })).toBe("1 order marked shipped.");
    expect(M.applySummary({ shipped: 0, updated: 0, skipped: 0, errors: [] })).toBe("No orders were changed.");
  });
});
