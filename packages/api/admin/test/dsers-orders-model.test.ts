import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import * as M from "../public/js/screens/dsers-orders-model.js";

type Issue = { code: string; severity: "block" | "warn" | "info"; field?: string; message: string; willSend?: string };
const issue = (o: Partial<Issue> & { code: string; severity: Issue["severity"] }): Issue => ({ message: `msg ${o.code}`, ...o });

describe("chunking", () => {
  it("splits into runs of at most n and keeps order", () => {
    expect(M.chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(M.chunk([], 90)).toEqual([]);
    expect(M.chunk([1, 2, 3], 0)).toEqual([[1], [2], [3]]);
  });
  it("uses the documented request limits", () => {
    expect(M.CHECK_CHUNK).toBe(90);
    expect(M.MARK_CHUNK).toBe(40);
    expect(M.TRACKING_PREVIEW_CHUNK).toBe(500);
    expect(M.TRACKING_APPLY_CHUNK).toBe(40);
    const ids = Array.from({ length: 200 }, (_, i) => `o${i}`);
    expect(M.chunk(ids, M.CHECK_CHUNK).map((c: string[]) => c.length)).toEqual([90, 90, 20]);
  });
});

describe("header names shown in the preview", () => {
  it("are the first 15 ORDER_HEADERS of packages/api/src/dsers/templates.ts", () => {
    const text = readFileSync(new URL("../../src/dsers/templates.ts", import.meta.url), "utf8");
    const block = text.slice(text.indexOf("export const ORDER_HEADERS"), text.indexOf("] as const", text.indexOf("export const ORDER_HEADERS")));
    const names = [...block.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(M.ORDER_HEADER_NAMES).toEqual(names.slice(0, 15));
    expect(M.ORDER_HEADER_NAMES).toHaveLength(15);
  });
  it("pairs preview cells with those names and marks empty cells", () => {
    const rows = M.previewRows({ preview: ["PFX-1", "2026-12-10", "Australia", "slug", "SKU1", "2", "", "Ann", "+61400", "a@b.c", "1 High St", "-", "New South Wales", "Sydney", "2000"] });
    expect(rows[0]).toEqual({ header: "Order_number", value: "PFX-1", empty: false });
    expect(rows[6]).toEqual({ header: "Order_memo", value: "", empty: true });
    expect(rows[14]).toEqual({ header: "ZIP", value: "2000", empty: false });
    expect(M.previewRows({ preview: null })).toEqual([]);
    expect(M.previewRows({ preview: ["only one"] })[3].empty).toBe(true);
  });
});

describe("which orders wait to be sent", () => {
  const o = (x: object) => ({ id: "1", fulfillmentStatus: "unfulfilled", needsReview: false, paymentStatus: "paid", ...x });
  it("needs unfulfilled, no review and money not returned", () => {
    expect(M.isSendable(o({}))).toBe(true);
    expect(M.isSendable(o({ needsReview: true }))).toBe(false);
    expect(M.isSendable(o({ fulfillmentStatus: "exported" }))).toBe(false);
    expect(M.isSendable(o({ paymentStatus: "refunded" }))).toBe(false);
    expect(M.isSendable(o({ paymentStatus: "disputed" }))).toBe(false);
    expect(M.isSendable(o({ paymentStatus: "partially_refunded" }))).toBe(true);
  });
  it("counts what it holds back", () => {
    expect(M.heldBack([o({ id: "a", needsReview: true }), o({ id: "b", paymentStatus: "refunded" }), o({ id: "c" }), o({ id: "d", fulfillmentStatus: "shipped", needsReview: true })])).toEqual({ review: 1, refunded: 1 });
  });
  it("merges pages without duplicates", () => {
    expect(M.mergeOrders([{ id: "a" }, { id: "b" }], [{ id: "b" }, { id: "c" }]).map((x: { id: string }) => x.id)).toEqual(["a", "b", "c"]);
  });
});

describe("selection reducer", () => {
  it("toggles, selects a page, clears and prunes without mutating", () => {
    const s0 = new Set<string>();
    const s1 = M.selectionReducer(s0, { type: "toggle", id: "a" });
    expect([...s1]).toEqual(["a"]);
    expect(s0.size).toBe(0);
    expect([...M.selectionReducer(s1, { type: "toggle", id: "a" })]).toEqual([]);
    expect([...M.selectionReducer(s1, { type: "toggle", id: "b", on: true })].sort()).toEqual(["a", "b"]);
    expect([...M.selectionReducer(s1, { type: "toggle", id: "a", on: true })]).toEqual(["a"]);
    const all = M.selectionReducer(s1, { type: "all", ids: ["b", "c"] });
    expect([...all].sort()).toEqual(["a", "b", "c"]);
    expect([...M.selectionReducer(all, { type: "prune", ids: ["a", "c", "z"] })].sort()).toEqual(["a", "c"]);
    expect(M.selectionReducer(all, { type: "none" }).size).toBe(0);
    expect([...M.selectionReducer(all, { type: "only", ids: ["q"] })]).toEqual(["q"]);
  });
  it("describes the select-all checkbox", () => {
    expect(M.selectAllState(["a", "b"], new Set())).toEqual({ checked: false, indeterminate: false, count: 0 });
    expect(M.selectAllState(["a", "b"], new Set(["a"]))).toEqual({ checked: false, indeterminate: true, count: 1 });
    expect(M.selectAllState(["a", "b"], new Set(["a", "b", "x"]))).toEqual({ checked: true, indeterminate: false, count: 2 });
    expect(M.selectAllState([], new Set(["x"])).checked).toBe(false);
  });
});

describe("issue grouping and sorting", () => {
  const issues = [
    issue({ code: "no_phone", severity: "block", field: "phone" }),
    issue({ code: "text_cleaned", severity: "warn", field: "city", willSend: "Sao Paulo" }),
    issue({ code: "no_country", severity: "block", field: "country" }),
    issue({ code: "item_not_in_dsers", severity: "warn" }),
    issue({ code: "no_address", severity: "block", field: "line1" }),
    issue({ code: "address2_placeholder", severity: "info", field: "line2" }),
    issue({ code: "province_expanded", severity: "warn", field: "state", willSend: "New South Wales" }),
  ];
  it("separates by severity and orders address fields top to bottom, then phone, then item problems", () => {
    const g = M.groupIssues(issues);
    expect(g.blocks.map((i: Issue) => i.code)).toEqual(["no_address", "no_country", "no_phone"]);
    expect(g.warns.map((i: Issue) => i.code)).toEqual(["text_cleaned", "province_expanded", "item_not_in_dsers"]);
    expect(g.infos.map((i: Issue) => i.code)).toEqual(["address2_placeholder"]);
  });
  it("keeps input order for issues of the same rank and handles missing input", () => {
    const g = M.groupIssues([issue({ code: "item_not_mapped", severity: "block" }), issue({ code: "variant_missing", severity: "block" })]);
    expect(g.blocks.map((i: Issue) => i.code)).toEqual(["item_not_mapped", "variant_missing"]);
    expect(M.groupIssues(undefined)).toEqual({ blocks: [], warns: [], infos: [] });
  });
  it("writes a plain headline per status", () => {
    expect(M.checkHeadline({ status: "ok", issues: [] })).toBe("Ready to send.");
    expect(M.checkHeadline({ status: "warning", issues: [issue({ code: "text_cleaned", severity: "warn" })] })).toBe("1 thing worth a look. The order will still be sent.");
    expect(M.checkHeadline({ status: "blocked", issues: issues })).toContain("3 problems to fix");
    expect(M.checkHeadline({ status: "blocked", issues: [] })).toContain("cannot be sent");
  });
  it("labels statuses with text and an icon, never colour alone", () => {
    expect(M.statusMeta("ok")).toEqual({ label: "OK", tone: "g", icon: "check" });
    expect(M.statusMeta("warning").label).toBe("Needs a look");
    expect(M.statusMeta("blocked")).toMatchObject({ label: "Blocked", icon: "close" });
    expect(M.statusMeta(undefined).label).toBe("Not checked");
  });
});

describe("summaries and the send plan", () => {
  const checks = new Map([
    ["a", { status: "ok" }], ["b", { status: "warning" }], ["c", { status: "blocked" }],
  ]);
  it("counts statuses", () => {
    expect(M.summarizeChecks([...checks.values()])).toEqual({ total: 3, ok: 1, warning: 1, blocked: 1, sendable: 2 });
    expect(M.summaryLine({ ok: 1, warning: 1, blocked: 1 }, 2)).toBe("1 OK · 1 to look at · 1 blocked · 2 not checked yet");
    expect(M.summaryLine({ ok: 0, warning: 0, blocked: 0 }, 0)).toBe("");
  });
  it("splits a selection into send, blocked and unchecked", () => {
    expect(M.splitSelection(["a", "b", "c", "d"], checks)).toEqual({ send: ["a", "b"], blocked: ["c"], unchecked: ["d"] });
  });
  it("caps one file at 90 orders and says what is left for the next file", () => {
    const ids = Array.from({ length: 100 }, (_, i) => `o${i}`);
    const p = M.planSend(ids);
    expect(p.now).toHaveLength(90);
    expect(p.later).toEqual(ids.slice(90));
    expect(M.planSend(["x"]).later).toEqual([]);
  });
  it("words the primary button", () => {
    expect(M.sendLabel(1)).toBe("Send 1 order to DSers");
    expect(M.sendLabel(12)).toBe("Send 12 orders to DSers");
  });
});

describe("fix form mapping", () => {
  it("offers a fix for blocked address fields and phone, links the rest to the right place", () => {
    expect(M.issueAction(issue({ code: "no_phone", severity: "block", field: "phone" }))).toEqual({ kind: "fix", field: "phone" });
    expect(M.issueAction(issue({ code: "no_province", severity: "block", field: "state" }))).toEqual({ kind: "fix", field: "state" });
    expect(M.issueAction(issue({ code: "no_postcode", severity: "block", field: "postalCode" }))).toEqual({ kind: "fix", field: "postalCode" });
    expect(M.issueAction(issue({ code: "item_not_in_dsers", severity: "warn" }))).toEqual({ kind: "products" });
    expect(M.issueAction(issue({ code: "item_not_mapped", severity: "block" }))).toEqual({ kind: "products" });
    expect(M.issueAction(issue({ code: "needs_review", severity: "block" }))).toEqual({ kind: "order" });
    expect(M.issueAction(issue({ code: "text_cleaned", severity: "warn", field: "line1" }))).toEqual({ kind: "none" });
    expect(M.issueAction(issue({ code: "no_items", severity: "block" }))).toEqual({ kind: "order" });
  });
  it("prefills from the normalised order", () => {
    const order = { customerPhone: "0400", shipLine1: "1 High St", shipLine2: "", shipCity: "Sydney", shipState: "NSW", shipPostalCode: "2000", shipCountry: "NZ" };
    expect(M.prefillValue(order, "phone")).toBe("0400");
    expect(M.prefillValue(order, "state")).toBe("NSW");
    expect(M.prefillValue(order, "postalCode")).toBe("2000");
    expect(M.prefillValue(order, "line2")).toBe("");
    expect(M.prefillValue(order, "nope")).toBe("");
    expect(M.prefillValue(null, "city")).toBe("");
  });
  it("maps each field to the ShippingEdit key the API takes", () => {
    for (const f of ["phone", "line1", "line2", "city", "state", "postalCode", "country"]) expect(M.FIX_FIELDS[f].key).toBe(f);
    expect(M.buildShippingEdit("postalCode", " 2000 ")).toEqual({ ok: true, body: { postalCode: "2000" } });
    expect(M.buildShippingEdit("line1", "1   High   St")).toEqual({ ok: true, body: { line1: "1 High St" } });
    expect(M.buildShippingEdit("country", "us")).toEqual({ ok: true, body: { country: "US" } });
  });
  it("rejects empty values and bad countries or phones with a sentence", () => {
    expect(M.buildShippingEdit("city", "  ").ok).toBe(false);
    expect(M.buildShippingEdit("city", "").error).toBe("Enter the city or suburb.");
    expect(M.buildShippingEdit("country", "Narnia").ok).toBe(false);
    expect(M.buildShippingEdit("phone", "abc").ok).toBe(false);
    expect(M.buildShippingEdit("phone", "+61 400 000 000").ok).toBe(true);
    expect(M.buildShippingEdit("zzz", "x").ok).toBe(false);
  });
  it("shows what will be sent only when there is something", () => {
    expect(M.willSendText({ willSend: "New South Wales" })).toBe("New South Wales");
    expect(M.willSendText({})).toBe("");
  });
});

describe("export outcomes", () => {
  it("reads nothing_to_export details: one line per blocked order, blocking issues first", () => {
    const details = [
      { orderId: "o1", ref: "PFX-1", issues: [{ code: "text_cleaned", severity: "warn", message: "Cleaned." }, { code: "no_phone", severity: "block", message: "No phone." }, { code: "no_country", severity: "block", message: "No country." }] },
      { orderId: "o2", ref: "PFX-2", issues: [{ code: "text_cleaned", severity: "warn", message: "Only a warning." }] },
    ];
    const f = M.exportFailure({ code: "nothing_to_export", status: 400, message: "None of the selected orders can be exported.", body: { error: "nothing_to_export", details } });
    expect(f).toMatchObject({ nothing: true, raced: false, title: "Nothing was sent", reasons: ["PFX-1: No phone. No country.", "PFX-2: Only a warning."] });
    const r = M.exportFailure({ code: "nothing_to_export", status: 409, message: "changed", body: { details: [{ orderId: "o3", ref: "PFX-3", issues: [] }] } });
    expect(r.raced).toBe(true);
    expect(r.reasons).toEqual([]);
  });
  it("still tolerates reasons or issues arrays and plain errors", () => {
    const a = M.exportFailure({ code: "nothing_to_export", message: "No orders could be exported", body: { reasons: ["PFX-1: no phone", { message: "PFX-2: blocked" }, 5] } });
    expect(a.reasons).toEqual(["PFX-1: no phone", "PFX-2: blocked"]);
    expect(M.exportFailure({ code: "nothing_to_export", message: "m", body: { issues: [{ message: "x" }] } }).reasons).toEqual(["x"]);
    expect(M.exportFailure(new Error("Network down"))).toMatchObject({ nothing: false, unsure: true, message: expect.stringMatching(/^Network down\. ?.*before you send again/), reasons: [] });
  });
  it("reads { changed, skipped } from release and mark-ordered and lists the reasons", () => {
    expect(M.bulkOutcome({ changed: 3, skipped: [{ orderId: "o4", ref: "PFX-4", reason: "It is shipped, not exported, so it was not marked." }] }, 4))
      .toEqual({ done: 3, errors: ["PFX-4: It is shipped, not exported, so it was not marked."] });
    expect(M.bulkOutcome({ changed: 0, skipped: [] }, 2)).toEqual({ done: 0, errors: [] });
    expect(M.bulkOutcome({ changed: 2, skipped: [{ orderId: "o9", reason: "Order not found." }] }, 3).errors).toEqual(["Order not found."]);
  });
  it("falls back to older shapes", () => {
    expect(M.bulkOutcome({ updated: 3 }, 5)).toEqual({ done: 3, errors: [] });
    expect(M.bulkOutcome({ errors: [{ message: "x" }] }, 5)).toEqual({ done: 4, errors: ["x"] });
    expect(M.bulkOutcome({ ok: true }, 5)).toEqual({ done: 5, errors: [] });
    expect(M.bulkOutcome(null, 2)).toEqual({ done: 2, errors: [] });
  });
  it("lists the next steps once, in order", () => {
    expect(M.sentToDsersSteps()).toHaveLength(3);
  });
});

describe("files", () => {
  const payload = { batchId: "b1", kind: "dsers_orders", fileBase: "dsers-orders-2026-12-10-1432", headers: ["a", "b"], rows: [["1", "2"]], count: 1, warnings: [] };
  const lib = {
    calls: [] as unknown[],
    writeXlsx(a: unknown) { this.calls.push(["xlsx", a]); return Promise.resolve("XLSX"); },
    writeCsv(a: unknown) { this.calls.push(["csv", a]); return "CSV"; },
    saveBlob() {},
  };
  it("builds xlsx or csv with the right extension and a BOM for csv", async () => {
    const x = await M.makeFile(payload, "xlsx", lib);
    expect(x).toEqual({ blob: "XLSX", fileName: "dsers-orders-2026-12-10-1432.xlsx" });
    expect(lib.calls[0]).toEqual(["xlsx", { sheetName: "import_orders", headers: ["a", "b"], rows: [["1", "2"]] }]);
    const c = await M.makeFile(payload, "csv", lib);
    expect(c.fileName.endsWith(".csv")).toBe(true);
    expect(lib.calls[1]).toEqual(["csv", { headers: ["a", "b"], rows: [["1", "2"]], bom: true }]);
    expect((await M.makeFile(payload, "weird", lib)).fileName.endsWith(".xlsx")).toBe(true);
  });
  it("remembers the format and survives a throwing storage", () => {
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(M.readFormat(storage)).toBe("xlsx");
    M.writeFormat("csv", storage);
    expect(M.readFormat(storage)).toBe("csv");
    M.writeFormat("nonsense", storage);
    expect(M.readFormat(storage)).toBe("csv");
    const bad = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
    expect(M.readFormat(bad)).toBe("xlsx");
    expect(() => M.writeFormat("csv", bad)).not.toThrow();
  });
  it("says plainly when the spreadsheet tools are missing", async () => {
    await expect(M.loadSheetLib(() => Promise.reject(new Error("404")))).rejects.toThrow(/spreadsheet tools/);
    await expect(M.loadSheetLib(() => Promise.resolve({ writeXlsx() {} }))).rejects.toThrow(/spreadsheet tools/);
    const ok = { writeXlsx() {}, writeCsv() {}, saveBlob() {} };
    expect(await M.loadSheetLib(() => Promise.resolve(ok))).toBe(ok);
  });
});
