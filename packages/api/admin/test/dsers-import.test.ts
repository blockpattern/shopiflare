import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as M from "../public/js/screens/dsers-model.js";

const cand = (variantId: string, sku: string, score = 1, reasons: string[] = []) => ({ variantId, sku, productTitle: `Product ${sku}`, variantTitle: "Black", score, reasons });
const inRow = (index: number, sku: string, extra: Record<string, string> = {}) => ({ index, productId: "", sku, supplierUrl: "", supplierSku: "", ...extra });
const exact = (index: number, sku: string, changes: unknown[], conflicts = false) => ({ index, in: inRow(index, sku, { supplierUrl: "https://a.example/1" }), match: "exact", candidates: [cand(`v-${sku}`, sku)], changes, conflicts, note: null });
const chg = (field: string, current: string | null, incoming: string) => ({ field, current, incoming });

describe("buildImportRows", () => {
  const mapping = { productId: 0, sku: 1, supplierUrl: 2, supplierSku: 3 };
  it("reads rows by mapping and trims", () => {
    const r = M.buildImportRows([[" p1 ", " SKU-1 ", " https://x.example/1 ", " 99 "]], mapping);
    expect(r.send).toEqual([{ index: 0, productId: "p1", sku: "SKU-1", supplierUrl: "https://x.example/1", supplierSku: "99" }]);
    expect(r.local).toEqual([]);
  });
  it("ignores blank rows, flags rows without a SKU, and keeps only the first of a repeated SKU", () => {
    const rows = [["", "", "", ""], ["p", "", "https://x", ""], ["p", "A", "", ""], ["p", "B", "", ""], ["q", "A", "https://y", ""]];
    const r = M.buildImportRows(rows, mapping);
    expect(r.blank).toBe(1);
    expect(r.send.map((x: { sku: string }) => x.sku)).toEqual(["A", "B"]);
    const noSku = r.local.find((x: { index: number }) => x.index === 1);
    expect(noSku).toMatchObject({ match: "none", local: true });
    const dup = r.local.find((x: { index: number }) => x.index === 4);
    expect(dup).toMatchObject({ match: "duplicate" });
    expect(dup.note).toMatch(/row 4/); // the first "A" is file row 4 (index 2 + 2)
  });
  it("tolerates short rows and an unmapped optional column", () => {
    const r = M.buildImportRows([["only-sku"]], { productId: -1, sku: 0, supplierUrl: -1, supplierSku: -1 });
    expect(r.send).toEqual([{ index: 0, productId: "", sku: "only-sku", supplierUrl: "", supplierSku: "" }]);
  });
  it("previews the first rows as they will be read", () => {
    const rows = Array.from({ length: 9 }, (_, i) => ["", `S${i}`, "", ""]);
    expect(M.previewMapped(rows, mapping, 5)).toHaveLength(5);
    expect(M.previewMapped(rows, mapping)[2].sku).toBe("S2");
  });
});

describe("mergePreview", () => {
  it("merges local rows and chunk answers in file order", () => {
    const local = [{ index: 1, match: "duplicate" }];
    const responses = [{ rows: [{ index: 0, match: "exact" }, { index: 3, match: "none" }], notInFile: 4 }, { rows: [{ index: 2, match: "suggested" }], notInFile: 5 }];
    const m = M.mergePreview(local, responses);
    expect(m.rows.map((r: { index: number }) => r.index)).toEqual([0, 1, 2, 3]);
    expect(m.notInFile).toBeNull(); // only trustworthy when the server saw the whole file at once
    expect(M.mergePreview([], [{ rows: [], notInFile: 4 }]).notInFile).toBe(4);
  });
});

describe("groupPreview", () => {
  it("splits exact matches into ready, conflicting and already up to date", () => {
    const rows = [
      exact(0, "A", [chg("supplierUrl", null, "https://a.example/1")]),
      exact(1, "B", [chg("supplierUrl", "https://old", "https://a.example/1")], true),
      exact(2, "C", []),
      { index: 3, in: inRow(3, "D"), match: "suggested", candidates: [cand("v-d", "d", 0.8)], changes: [], conflicts: false, note: null },
      { index: 4, in: inRow(4, "E"), match: "none", candidates: [], changes: [], conflicts: false, note: null },
      { index: 5, in: inRow(5, "A"), match: "duplicate", candidates: [], changes: [], conflicts: false, note: null },
    ];
    const g = M.groupPreview(rows);
    expect(Object.fromEntries(Object.entries(g).map(([k, v]) => [k, (v as unknown[]).length]))).toEqual({ exact: 1, suggested: 1, conflicts: 1, none: 1, duplicate: 1, unchanged: 1 });
  });
});

describe("selections and decisions", () => {
  const rows = [
    exact(0, "A", [chg("supplierUrl", null, "https://a.example/1")]),
    exact(1, "B", [chg("supplierUrl", "https://old", "https://a.example/1"), chg("supplierSku", null, "77")], true),
    { index: 2, in: inRow(2, "c"), match: "suggested", candidates: [cand("v-C", "C", 0.9, ["Same SKU apart from capitals"]), cand("v-CC", "CC", 0.6)], changes: [chg("supplierUrl", null, "https://a.example/1")], conflicts: false, note: null },
    { index: 3, in: inRow(3, "d"), match: "suggested", candidates: [cand("v-D", "D", 0.9)], changes: [chg("supplierUrl", "https://old", "https://a.example/1")], conflicts: true, note: null },
    exact(4, "E", []),
    { index: 5, in: inRow(5, "Z"), match: "none", candidates: [], changes: [], conflicts: false, note: null },
  ];

  it("pre-ticks exact matches only; conflicts, suggestions start off", () => {
    const sel = M.initialSelections(rows);
    expect(sel[0]).toMatchObject({ on: true, variantId: "v-A" });
    expect(sel[1]).toMatchObject({ on: false, overwrite: false });
    expect(sel[2]).toMatchObject({ on: false, variantId: "" });
    expect(sel[4].on).toBe(false); // nothing to change
    expect(sel[5]).toBeUndefined();
  });
  it("applies the pre-ticked exact rows and nothing else by default", () => {
    const d = M.buildDecisions(rows, M.initialSelections(rows));
    expect(d).toEqual([{ index: 0, variantId: "v-A", sku: "A", productId: "", supplierUrl: "https://a.example/1", supplierSku: "", overwrite: false }]);
  });
  it("always sends the file row's SKU, for exact and suggested rows", () => {
    let st = { ...M.initialImportState(), rows, selections: M.initialSelections(rows) };
    st = M.importReducer(st, { type: "choose_candidate", index: 2, variantId: "v-CC" });
    const d = M.buildDecisions(st.rows, st.selections);
    expect(d.map((x: { index: number; sku: string }) => [x.index, x.sku])).toEqual([[0, "A"], [2, "c"]]);
  });
  it("sends a conflicting row only when Overwrite is ticked, then with overwrite = true", () => {
    let st = M.initialImportState();
    st = { ...st, rows, selections: M.initialSelections(rows) };
    expect(M.buildDecisions(st.rows, st.selections).some((d: { index: number }) => d.index === 1)).toBe(false);
    st = M.importReducer(st, { type: "set_overwrite", index: 1, on: true });
    const d = M.buildDecisions(st.rows, st.selections).find((x: { index: number }) => x.index === 1);
    expect(d).toMatchObject({ variantId: "v-B", overwrite: true });
  });
  it("a suggested row needs a chosen candidate, and the choice must be one of the candidates", () => {
    let st = { ...M.initialImportState(), rows, selections: M.initialSelections(rows) };
    st = M.importReducer(st, { type: "choose_candidate", index: 2, variantId: "v-CC" });
    expect(M.buildDecisions(st.rows, st.selections).find((x: { index: number }) => x.index === 2)).toMatchObject({ variantId: "v-CC", overwrite: false });
    st = M.importReducer(st, { type: "choose_candidate", index: 2, variantId: "someone-else" });
    expect(M.buildDecisions(st.rows, st.selections).some((x: { index: number }) => x.index === 2)).toBe(false);
    st = M.importReducer(st, { type: "choose_candidate", index: 2, variantId: "" });
    expect(M.buildDecisions(st.rows, st.selections).some((x: { index: number }) => x.index === 2)).toBe(false);
  });
  it("a suggested best match that conflicts is skipped unless Overwrite is ticked", () => {
    let st = { ...M.initialImportState(), rows, selections: M.initialSelections(rows) };
    st = M.importReducer(st, { type: "choose_candidate", index: 3, variantId: "v-D" });
    expect(M.buildDecisions(st.rows, st.selections).some((x: { index: number }) => x.index === 3)).toBe(false);
    st = M.importReducer(st, { type: "set_overwrite", index: 3, on: true });
    expect(M.buildDecisions(st.rows, st.selections).find((x: { index: number }) => x.index === 3)).toMatchObject({ variantId: "v-D", overwrite: true });
  });
  it("unticking an exact row removes it; select none / all follow the group", () => {
    let st = { ...M.initialImportState(), rows, selections: M.initialSelections(rows) };
    st = M.importReducer(st, { type: "toggle_row", index: 0, on: false });
    expect(M.buildDecisions(st.rows, st.selections)).toEqual([]);
    st = M.importReducer(st, { type: "set_group", group: "exact", on: true });
    expect(M.buildDecisions(st.rows, st.selections).map((d: { index: number }) => d.index)).toEqual([0]);
    st = M.importReducer(st, { type: "set_group", group: "exact", on: false });
    expect(M.buildDecisions(st.rows, st.selections)).toEqual([]);
  });
  it("summarises for the sticky bar", () => {
    const st = { ...M.initialImportState(), rows, selections: M.initialSelections(rows) };
    expect(M.summariseSelection(st.rows, st.selections)).toEqual({ apply: 1, exact: 1, exactOn: 1, suggested: 2, suggestedChosen: 0, suggestedWaiting: 2, conflicts: 1, conflictsOverwrite: 0, none: 1, duplicate: 0, unchanged: 1 });
  });
});

describe("mergeApplyResults", () => {
  it("sums chunks and turns failed chunks into per-row errors", () => {
    const r = M.mergeApplyResults(
      [{ applied: 90, createdSources: 1, updatedSources: 89, unchanged: 0, errors: [] }, { applied: 8, createdSources: 0, updatedSources: 8, unchanged: 1, errors: [{ index: 120, message: "SKU not found" }] }],
      [{ indexes: [300, 301], message: "Not sent: an earlier batch failed." }]);
    expect(r).toMatchObject({ applied: 98, createdSources: 1, updatedSources: 97, unchanged: 1 });
    expect(r.errors.map((e: { index: number }) => e.index)).toEqual([120, 300, 301]);
    expect(M.mergeApplyResults([], [])).toEqual({ applied: 0, createdSources: 0, updatedSources: 0, unchanged: 0, errors: [] });
  });
});

describe("import stepper reducer", () => {
  const file = { name: "import_products.xlsx", format: "xlsx", sheetName: "Sheet1", headers: ["product_id", "SKU（your product SKU）", "Supplier_url（Optional）", "SKU（Supplier SKU）（Optional）"], rows: [["p", "A", "https://x", "1"]] };

  it("starts on the file step", () => {
    const s = M.initialImportState();
    expect(s.step).toBe("file");
    expect(M.stepIndex("file")).toBe(0);
    expect(M.stepIndex("review")).toBe(2);
    expect(M.stepIndex("applying")).toBe(2);
    expect(M.stepIndex("done")).toBe(2);
    expect(M.canContinue(s)).toBe(false);
  });
  it("loading a file moves to Columns with the columns detected", () => {
    const s = M.importReducer(M.initialImportState(), { type: "file_loaded", file });
    expect(s.step).toBe("columns");
    expect(s.mapping).toEqual({ productId: 0, sku: 1, supplierUrl: 2, supplierSku: 3 });
    expect(M.canContinue(s)).toBe(true);
  });
  it("cannot continue without a SKU column, and the owner can fix the mapping", () => {
    let s = M.importReducer(M.initialImportState(), { type: "file_loaded", file });
    s = M.importReducer(s, { type: "set_mapping", field: "sku", col: -1 });
    expect(M.canContinue(s)).toBe(false);
    s = M.importReducer(s, { type: "set_mapping", field: "sku", col: 1 });
    expect(M.canContinue(s)).toBe(true);
  });
  it("review: progress, loaded rows get initial selections, failure returns to Columns with the message", () => {
    let s = M.importReducer(M.initialImportState(), { type: "file_loaded", file });
    s = M.importReducer(s, { type: "review_started", total: 600 });
    expect(s).toMatchObject({ step: "review", rows: null, progress: { done: 0, total: 600 } });
    s = M.importReducer(s, { type: "review_progress", done: 500 });
    expect(s.progress).toEqual({ done: 500, total: 600 });
    const rows = [exact(0, "A", [chg("supplierUrl", null, "https://a.example/1")])];
    const loaded = M.importReducer(s, { type: "review_loaded", rows, notInFile: 2, blank: 1 });
    expect(loaded).toMatchObject({ step: "review", notInFile: 2, blank: 1, progress: null });
    expect(loaded.selections[0].on).toBe(true);
    const failed = M.importReducer(s, { type: "review_failed", message: "Could not check the file" });
    expect(failed).toMatchObject({ step: "columns", error: "Could not check the file", progress: null });
  });
  it("back goes review > columns > file, and stops there", () => {
    let s: any = { ...M.initialImportState(), step: "review" };
    s = M.importReducer(s, { type: "back" }); expect(s.step).toBe("columns");
    s = M.importReducer(s, { type: "back" }); expect(s.step).toBe("file");
    expect(M.importReducer(s, { type: "back" }).step).toBe("file");
  });
  it("apply: progress then a result", () => {
    let s: any = { ...M.initialImportState(), step: "review", rows: [] };
    s = M.importReducer(s, { type: "apply_started", total: 180 });
    expect(s).toMatchObject({ step: "applying", progress: { done: 0, total: 180 } });
    s = M.importReducer(s, { type: "apply_progress", done: 90 });
    expect(s.progress.done).toBe(90);
    s = M.importReducer(s, { type: "apply_done", result: { applied: 180, errors: [] } });
    expect(s).toMatchObject({ step: "done", progress: null, result: { applied: 180 } });
    expect(M.importReducer(s, { type: "reset" })).toEqual(M.initialImportState());
  });
  it("file errors keep the step and ignore unknown actions", () => {
    const s = M.importReducer(M.initialImportState(), { type: "file_error", message: "Old Excel files (.xls) are not supported" });
    expect(s).toMatchObject({ step: "file", error: "Old Excel files (.xls) are not supported" });
    expect(M.importReducer(s, { type: "nope" })).toBe(s);
  });
});
