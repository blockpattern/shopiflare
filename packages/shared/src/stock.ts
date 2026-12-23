import type { VariantView } from "./theme.ts";

// What a theme says about the stock of a variant. For a store that does not count its stock these give the same words and data as before.

/** "In stock", "Sold out", "Only 3 left" (only when the owner switched that on and it is true) or "On back order". */
export function stockText(v: VariantView | undefined): string {
  if (!v?.inStock) return "Sold out";
  if (v.backorder) return "On back order";
  return v.onlyLeft ? `Only ${v.onlyLeft} left` : "In stock";
}

/** The most of this variant that can go in the cart: the number that is left, or `max`. */
export const maxQuantity = (v: VariantView | undefined, max = 10): number => Math.max(1, Math.min(max, v?.maxQuantity ?? max));

/** Extra fields for this variant in the `data-sf-product-data` JSON. Empty when there is nothing to say. */
export const stockData = (v: VariantView): { max?: number; left?: number; backorder?: true } => ({
  ...(v.maxQuantity ? { max: v.maxQuantity } : {}),
  ...(v.onlyLeft ? { left: v.onlyLeft } : {}),
  ...(v.backorder ? { backorder: true as const } : {}),
});
