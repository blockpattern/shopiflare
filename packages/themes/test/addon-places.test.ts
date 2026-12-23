import { type PageName, type SiteContext, type Theme, renderFixture } from "@shopiflare/shared";
import { describe, expect, it } from "vitest";
import { bundledThemes } from "../src/index.ts";

/** The context and data the fixtures give a page, so a test can add to them. */
function given(theme: Theme, name: PageName): { ctx: SiteContext; data: any } {
  let got: { ctx: SiteContext; data: any } | null = null;
  renderFixture({ ...theme, [name]: (ctx: SiteContext, data: unknown) => { got = { ctx, data }; return ""; } } as Theme, name);
  return got!;
}

describe.each(bundledThemes.map((t) => [t.id, t] as const))("%s: places for add-ons", (_id, theme) => {
  it("shows every part an add-on gives, once, and nothing without one", () => {
    const p = given(theme, "product");
    expect(theme.product(p.ctx, p.data)).not.toContain("undefined");
    const html = theme.product({ ...p.ctx, addonHead: "<!--HEAD-->" }, { ...p.data, addons: { underTitle: "<!--TITLE-->", underBuy: "<!--BUY-->", sections: "<!--SECTIONS-->" }, related: p.data.related.map((c: object) => ({ ...c, addonHtml: "<!--CARD-->" })) });
    for (const mark of ["HEAD", "TITLE", "BUY", "SECTIONS", "CARD"]) expect(html.split(`<!--${mark}-->`), mark).toHaveLength(2);
    const at = ["HEAD", "TITLE", "BUY", "SECTIONS"].map((m) => html.indexOf(`<!--${m}-->`));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    for (const page of ["checkout", "confirmation"] as const) {
      const g = given(theme, page);
      expect(theme[page](g.ctx, { ...g.data, addonHtml: "<!--HERE-->" }).split("<!--HERE-->"), page).toHaveLength(2);
    }
  });
});

describe.each(bundledThemes.map((t) => [t.id, t] as const))("%s: products that are files", (_id, theme) => {
  const POLICY = { dispatch: "DISPATCH", shipping: "SHIPPING", deliveryFootnote: "FOOTNOTE", warranty: "WARRANTY", returns: "RETURNS" };
  it("says what the file is and nothing about posting it", () => {
    const g = given(theme, "product");
    const ctx = { ...g.ctx, policy: POLICY, footer: { ...g.ctx.footer } };
    const product = { ...g.data.product, deliveryNote: "NOTE" };
    const posted = theme.product(ctx, { ...g.data, product });
    // The cart drawer keeps the store's shipping line for its script, which shows it only when something in the cart is posted.
    const file = theme.product(ctx, { ...g.data, product, digital: { files: [{ type: "PDF", sizeBytes: 2_516_582, variantId: null }] } }).replace(/<div[^>]*data-sf-cart-root[^>]*>/, "");
    for (const t of ["DISPATCH", "SHIPPING", "FOOTNOTE", "NOTE"]) { expect(posted, t).toContain(t); expect(file, t).not.toContain(t); }
    expect(file).toContain("Digital download");
    expect(file).toContain("PDF, 2.4 MB");
    expect(file).toContain("WARRANTY");
    expect(posted).not.toContain("Digital download");
  });
  it("marks the delivery lines at checkout only in a store that sells files", () => {
    const g = given(theme, "checkout");
    const ctx = { ...g.ctx, policy: POLICY };
    expect(theme.checkout(ctx, g.data)).not.toContain("data-sf-posted");
    expect(theme.checkout(ctx, { ...g.data, digital: true }).split("data-sf-posted").length).toBeGreaterThanOrEqual(5);
  });
});
