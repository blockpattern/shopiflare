import type { ProductPageData, Theme, VariantView } from "@shopiflare/shared";
import { conformanceContext } from "@shopiflare/shared";
import { describe, expect, it } from "vitest";
import { bundledThemes } from "../src/index.ts";

const page = (theme: Theme, over: Partial<VariantView>): string => {
  const variants: VariantView[] = [{ id: "v1", sku: "S", title: "Default", options: [], inStock: true, amountMinor: 1000, ...over }];
  const data: ProductPageData = {
    meta: { title: "T", description: "D", canonicalUrl: "https://shop.example/products/x" }, product: { id: "1", slug: "x", title: "X", subtitle: null, descriptionHtml: "", specs: [], highlights: [], deliveryNote: null, collection: null },
    variants, optionGroups: [], media: [], content: { faq: [], inBox: [], accordion: [] }, related: [], layout: null,
  };
  return theme.product(conformanceContext(theme), data);
};
const words = (html: string): string => /data-sf-availability[^>]*>([^<]*)</.exec(html)![1]!;
const json = (html: string): any => JSON.parse(/data-sf-product-data>([\s\S]*?)<\/script>/.exec(html)![1]!).variants[0];

describe.each(bundledThemes.map((t) => [t.id, t] as const))("%s and stock counts", (_id, theme) => {
  it("says nothing new for a store that does not count", () => {
    const html = page(theme, {});
    expect(words(html)).toBe("In stock");
    expect(html).toContain('max="10"');
    expect(Object.keys(json(html)).sort()).toEqual(["id", "inStock", "media", "options", "price", "sku"]);
    expect(words(page(theme, { inStock: false }))).toBe("Sold out");
  });
  it("shows few left, caps the quantity, and names a back order", () => {
    const html = page(theme, { maxQuantity: 3, onlyLeft: 3 });
    expect(words(html)).toBe("Only 3 left");
    expect(html).toContain('max="3"');
    expect(json(html)).toMatchObject({ max: 3, left: 3 });
    expect(words(page(theme, { maxQuantity: 3 }))).toBe("In stock"); // the owner did not ask to show it
    expect(words(page(theme, { backorder: true }))).toBe("On back order");
  });
});
