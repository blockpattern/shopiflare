import { describe, expect, it } from "vitest";
import { conformanceContext, renderFixture } from "@shopiflare/shared";
import type { OrderPublicView } from "@shopiflare/shared";
import { bundledThemes } from "../src/index.ts";

const X = "<x-probe>";
const order = (over: Partial<OrderPublicView> = {}): OrderPublicView => ({
  number: 1, reference: "EX-1", token: "tok", createdAt: "2026-01-01T00:00:00Z", currency: "XTS", subtotalMinor: 10000, totalMinor: 4000, customerFirstName: "Sam", shipTo: { city: "", country: "" },
  items: [{ title: "Gift card", variantTitle: "50", quantity: 1, unitPriceMinor: 10000, image: null }], fulfillment: "delivered", timeline: [], tracking: null, digitalOnly: true, ...over,
});

describe.each(bundledThemes.map((t) => [t.id, t] as const))("%s", (_id, theme) => {
  const ctx = conformanceContext(theme);
  const meta = { title: "T", description: "D", canonicalUrl: "https://shop.example/x" };
  const page = (o: OrderPublicView) => theme.trackResult(ctx, { meta, order: o });
  it("prints the place for the code field only when the store has something to use", () => {
    expect(renderFixture(theme, "checkout")).not.toContain("data-sf-checkout-codes");
    const html = theme.checkout(ctx, { meta, allowedCountries: ["US"], stripePublishableKey: null, codes: true });
    expect(html).toContain("<div data-sf-checkout-codes></div>");
    expect(html.indexOf("data-sf-checkout-codes")).toBeGreaterThan(html.indexOf("data-sf-checkout-totals"));
    expect(html.replace("\n<div data-sf-checkout-codes></div>", "")).toBe(theme.checkout(ctx, { meta, allowedCountries: ["US"], stripePublishableKey: null }));
  });
  it("shows what came off between the subtotal and the total, on both order pages", () => {
    const o = order({ adjustments: [{ label: `Discount (${X})`, amountMinor: -1000 }, { label: "Paid with gift card", amountMinor: -5000 }] });
    for (const html of [page(o), theme.confirmation(ctx, { meta, order: o, state: "paid" })]) {
      expect(html).toContain("-T$10.00");
      expect(html).toContain("-T$50.00");
      expect(html).not.toContain(X);
    }
  });
  it("shows a gift card's code, or why there is none", () => {
    const html = page(order({ giftCards: [{ code: "ABCD-EFGH-JKMN-PQRS", amountMinor: 5000, note: null }, { code: null, amountMinor: 5000, note: X }] }));
    expect(html).toContain("ABCD-EFGH-JKMN-PQRS");
    expect(html).toContain("Your gift cards");
    expect(html).not.toContain(X);
    expect(page(order())).not.toContain("gift card is");
  });
  it("says what a gift card is instead of how it is sent", () => {
    const product = { id: "1", slug: "g", title: "Gift card", subtitle: null, descriptionHtml: "", specs: [], highlights: [], deliveryNote: null, collection: null };
    const html = theme.product(ctx, { meta, product, variants: [{ id: "v", sku: "s", title: "50", options: [], inStock: true, amountMinor: 5000 }], optionGroups: [], media: [], content: { faq: [], inBox: [], accordion: [] }, related: [], digital: { files: [], giftCard: true } });
    expect(html).toContain("The code appears after you pay.");
    expect(html).not.toContain("Digital download");
    expect(html).not.toContain(ctx.policy.dispatch);
  });
});
