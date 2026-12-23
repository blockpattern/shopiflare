import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as S from "../public/js/screens/product-supplier.js";

const src = (o = {}) => ({ id: "src_1", supplierId: "sup_dsers", supplierUrl: "https://www.aliexpress.com/item/1.html", supplierSku: "14:200", unitCostUsdMinor: 5000, shipCostUsdMinor: 0, dsersProductId: null, dsersMapped: false, dsersSentAt: null, dsersMappedAt: null, dsersState: null, ...o });
const variant = (o = {}) => ({ id: "var_1", key: "k1", sku: "RM-1", title: "Default", source: src(o) });
const suppliers = [{ id: "sup_dsers", name: "DSers", kind: "dsers", active: true }, { id: "sup_other", name: "Other", kind: "manual", active: true }];

describe("source bodies", () => {
  it("sourceBody carries dsersProductId (nullable) and dsersMapped (boolean)", () => {
    expect(S.sourceBody(variant())).toEqual({ supplierId: "sup_dsers", unitCostUsdMinor: 5000, shipCostUsdMinor: 0, supplierUrl: "https://www.aliexpress.com/item/1.html", supplierSku: "14:200", dsersProductId: null, dsersMapped: false });
    expect(S.sourceBody(variant({ dsersProductId: "  go-max ", dsersMapped: true, supplierSku: " " }))).toMatchObject({ dsersProductId: "go-max", dsersMapped: true, supplierSku: null });
  });
  it("the strict POST body has no DSers fields; a typed product id follows in a PATCH, Mapped never", () => {
    const v = variant({ id: null, dsersProductId: "custom", dsersMapped: true });
    expect(S.sourceCreateBody(v)).not.toHaveProperty("dsersProductId");
    expect(S.sourceCreateBody(v)).not.toHaveProperty("dsersMapped");
    expect(S.sourceAfterCreate(v)).toEqual({ dsersProductId: "custom" });
    expect(S.sourceAfterCreate(variant({ id: null }))).toBeNull();
  });
  it("the PATCH body leaves out DSers fields the owner did not touch", () => {
    const base = variant({ dsersProductId: "a", dsersMapped: true });
    const same = S.sourcePatchBody(variant({ dsersProductId: "a", dsersMapped: true, supplierSku: "new" }), base);
    expect(same).not.toHaveProperty("dsersProductId");
    expect(same).not.toHaveProperty("dsersMapped");
    expect(same.supplierSku).toBe("new");
    const changed = S.sourcePatchBody(variant({ dsersProductId: "b", dsersMapped: false }), base);
    expect(changed).toMatchObject({ dsersProductId: "b", dsersMapped: false });
  });
  it("hasSource and sourceChanged see link, SKU and DSers fields", () => {
    const empty = { source: S.emptySource() };
    expect(S.hasSource(empty)).toBe(false);
    expect(S.hasSource({ source: { ...S.emptySource(), supplierUrl: "https://x.test" } })).toBe(true);
    expect(S.sourceChanged(variant(), variant())).toBe(false);
    expect(S.sourceChanged(variant({ dsersMapped: true }), variant())).toBe(true);
    expect(S.sourceChanged(variant({ dsersProductId: "x" }), variant())).toBe(true);
  });
});

describe("validation and messages", () => {
  it("accepts blank and http(s) links, rejects the rest", () => {
    expect(S.urlProblem("")).toBeNull();
    expect(S.urlProblem("https://www.aliexpress.com/item/1.html")).toBeNull();
    expect(S.urlProblem("http://a.test")).toBeNull();
    expect(S.urlProblem("notalink")).toMatch(/https/);
    expect(S.urlProblem("javascript:alert(1)")).toMatch(/https/);
    expect(S.urlProblem("ftp://x.test")).toMatch(/https/);
  });
  it("supplierProblems keys the bad variants by index", () => {
    expect(S.supplierProblems([variant(), variant({ supplierUrl: "nope" })])).toEqual({ "supplier.1.supplierUrl": S.URL_MESSAGE });
  });
  it("names what is missing and the consequence", () => {
    expect(S.missingNote(src({ supplierSku: "" }))).toBe("No supplier SKU: DSers can't match this variant by itself, you will map it by hand.");
    expect(S.missingNote(src({ supplierUrl: "", supplierSku: "" }))).toMatch(/^No supplier link or supplier SKU: /);
    expect(S.missingNote(src())).toBeNull();
  });
  it("maps server issues to the section's field paths", () => {
    expect(S.sourceIssues({ issues: ["supplierUrl: bad url", { path: ["supplierSku"], message: "too long" }, "weird"] }, 2)).toEqual(["supplier.2.supplierUrl: bad url", "supplier.2.supplierSku: too long", "weird"]);
  });
  it("planned product id is the frozen id, else the handle", () => {
    expect(S.plannedProductId({ dsersProductId: "frozen" }, "go-max")).toBe("frozen");
    expect(S.plannedProductId({ dsersProductId: null }, "go-max")).toBe("go-max");
  });
});

describe("state and summary", () => {
  it("not linked without a supplier; derives mapped when the draft flips the switch", () => {
    expect(S.sourceState(S.emptySource())).toBe("no_source");
    expect(S.sourceState(src({ dsersState: "unsent" }))).toBe("unsent");
    expect(S.sourceState(src({ dsersSentAt: "2026-12-01", dsersState: "sent" }))).toBe("sent");
    expect(S.sourceState(src({ dsersSentAt: "2026-12-01", dsersState: "sent", dsersMapped: true }))).toBe("mapped");
    expect(S.sourceState(src({ dsersSentAt: "2026-12-01", dsersMappedAt: "2026-12-02", dsersMapped: false, dsersState: "mapped" }))).toBe("sent");
  });
  it("a non-DSers supplier is not a DSers source", () => {
    expect(S.isDsersSource(src({ supplierId: "sup_other" }), suppliers)).toBe(false);
    expect(S.isDsersSource(src(), suppliers)).toBe(true);
    expect(S.isDsersSource(S.emptySource(), suppliers)).toBe(true);
  });
  const c = (o = {}) => ({ total: 3, linked: 3, unsent: 0, changed: 0, sent: 0, mapped: 3, incomplete: 0, ...o });
  it("dsersSummary picks one label, always text", () => {
    expect(S.dsersSummary(undefined)).toBeNull();
    expect(S.dsersSummary({})).toBeNull();
    expect(S.dsersSummary(c({ total: 0, linked: 0, mapped: 0 }))).toMatchObject({ label: "No variants" });
    expect(S.dsersSummary(c({ linked: 0, mapped: 0 }))).toMatchObject({ label: "Not linked", tone: "" });
    expect(S.dsersSummary(c({ unsent: 2, mapped: 1 }))).toMatchObject({ label: "To send 2", tone: "y", attention: true });
    expect(S.dsersSummary(c({ changed: 1, unsent: 1, mapped: 1 }))).toMatchObject({ label: "Changed 1" });
    expect(S.dsersSummary(c({ sent: 2, mapped: 1 }))).toMatchObject({ label: "Sent, not mapped 2", tone: "bl" });
    expect(S.dsersSummary(c())).toMatchObject({ label: "Mapped", tone: "g", attention: false, notes: [] });
  });
  it("dsersSummary notes unlinked and incomplete variants", () => {
    expect(S.dsersSummary(c({ linked: 2, mapped: 2 }))).toMatchObject({ label: "Mapped", attention: true, notes: ["1 not linked"] });
    expect(S.dsersSummary(c({ incomplete: 1 })).notes).toEqual(["1 missing a link or SKU"]);
  });
  it("countsFromVariants mirrors the API counts", () => {
    const vs = [variant({ dsersState: "unsent" }), variant({ dsersSentAt: "x", dsersState: "sent", supplierSku: "" }), { id: "v3", source: S.emptySource() }];
    expect(S.countsFromVariants(vs, suppliers)).toEqual({ total: 3, linked: 2, unsent: 1, changed: 0, sent: 1, mapped: 0, incomplete: 1 });
  });
  it("links to the DSers Products tab search (q)", () => {
    expect(S.dsersProductsHref("go-max")).toBe("#/products/suppliers/links?part=products&q=go-max");
  });
});
