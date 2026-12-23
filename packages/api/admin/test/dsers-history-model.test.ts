import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import * as M from "../public/js/screens/dsers-orders-model.js";

describe("history filters", () => {
  it("maps chips to the batch kind the API filters on", () => {
    expect(M.historyKind("all")).toBeUndefined();
    expect(M.historyKind("orders")).toBe("dsers_orders");
    expect(M.historyKind("products")).toBe("dsers_products");
    expect(M.historyKind("unknown")).toBeUndefined();
    expect(M.HISTORY_FILTERS.map((f: { label: string }) => f.label)).toEqual(["All", "Orders", "Products"]);
  });
});

describe("history rows", () => {
  const b = (x: object) => ({ id: "b1", kind: "dsers_orders", count: 12, createdAt: "2026-12-10 04:32:00", createdBy: "a@b.c", fileName: "f.xlsx", stillExported: 3, ...x });
  it("labels the kind and the count", () => {
    expect(M.batchKindLabel("dsers_orders")).toBe("Orders");
    expect(M.batchKindLabel("dsers_products")).toBe("Products");
    expect(M.batchKindLabel("other")).toBe("File");
    expect(M.batchCountLabel(b({}))).toBe("12 orders");
    expect(M.batchCountLabel(b({ count: 1 }))).toBe("1 order");
    expect(M.batchCountLabel(b({ kind: "dsers_products", count: 8 }))).toBe("8 variants");
  });
  it("shows 'still waiting' only for order batches with orders left in Sent to DSers", () => {
    expect(M.stillWaitingLabel(b({}))).toBe("3 still waiting");
    expect(M.stillWaitingLabel(b({ stillExported: 0 }))).toBe("");
    expect(M.stillWaitingLabel(b({ stillExported: null }))).toBe("");
    expect(M.stillWaitingLabel(b({ kind: "dsers_products", stillExported: 5 }))).toBe("");
  });
  it("merges pages without repeating a batch", () => {
    expect(M.mergeBatches([b({ id: "1" }), b({ id: "2" })], [b({ id: "2" }), b({ id: "3" })]).map((x: { id: string }) => x.id)).toEqual(["1", "2", "3"]);
  });
});
