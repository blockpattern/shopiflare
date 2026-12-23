import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import { normProduct } from "../public/js/screens/products.js";

const base = { id: "prd_1", slug: "go-max", title: "Go Max", status: "draft", variantCount: 2, source: "DSers (AliExpress)", price: { minMinor: 1000, maxMinor: 2000, currency: "USD" }, flags: ["unconfirmed_claims", "below_margin_floor"] };

describe("normProduct", () => {
  it("keeps the existing view model", () => {
    const p = normProduct(base);
    expect(p).toMatchObject({ id: "prd_1", slug: "go-max", supplier: "DSers (AliExpress)", variantCount: 2, prices: [1000, 2000], currency: "USD" });
    expect(p.blockers).toEqual(["Unconfirmed claims ([CONFIRM / [TODO)"]);
  });
  it("copes with servers that send no dsers counts", () => {
    const p = normProduct(base);
    expect(p.dsers).toBeNull();
    expect(p.dsersSummary).toBeNull();
  });
  it("carries the DSers counts and a text summary", () => {
    const p = normProduct({ ...base, dsers: { total: 2, linked: 2, unsent: 1, changed: 0, sent: 1, mapped: 0, incomplete: 1 } });
    expect(p.dsers).toEqual({ total: 2, linked: 2, unsent: 1, changed: 0, sent: 1, mapped: 0, incomplete: 1 });
    expect(p.dsersSummary).toMatchObject({ label: "To send 1", tone: "y", notes: ["1 missing a link or SKU"] });
  });
  it("shows Not linked and Mapped", () => {
    expect(normProduct({ ...base, dsers: { total: 1, linked: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 } }).dsersSummary.label).toBe("Not linked");
    expect(normProduct({ ...base, dsers: { total: 1, linked: 1, unsent: 0, changed: 0, sent: 0, mapped: 1, incomplete: 0 } }).dsersSummary.label).toBe("Mapped");
  });
});
