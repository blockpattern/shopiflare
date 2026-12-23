import { hasMarker } from "../services/products-common.ts";

// Pure mapping from our catalogue to a Merchant API v1 `ProductInput`. No I/O, so it is unit-tested directly.
// Field names are those of the products_v1 discovery document (read 2026-12-15): offerId, contentLanguage, feedLabel and
// productAttributes { title, description, link, imageLink, additionalImageLinks, availability, condition, price { amountMicros, currencyCode },
// brand, identifierExists, itemGroupId }. `amountMicros` is an int64 sent as a string.
//
// Honest-claims rule (CLAUDE.md): this only forwards what the product page itself says. It never invents a price, a condition,
// a brand, a rating or a discount, and it refuses to send text that still carries a `[CONFIRM` or `[TODO` marker.

export const CONDITIONS = ["NEW", "USED", "REFURBISHED"] as const;
export type Condition = (typeof CONDITIONS)[number];

export interface Market {
  /** ISO 3166-1 alpha-2. Used as the Merchant Center feed label. */
  country: string;
  currency: string;
}

export interface OfferSource {
  productId: string;
  slug: string;
  productTitle: string;
  descriptionHtml: string;
  variantId: string;
  sku: string;
  variantTitle: string;
  inStock: boolean;
  /** How many variants the product has: 2 or more means they share an `itemGroupId`. */
  siblings: number;
  /** Absolute https image URLs, best first. */
  images: string[];
  /** Currency -> price in minor units, from `variant_prices` (what checkout charges). */
  prices: ReadonlyMap<string, number>;
}

export interface BuildSettings {
  /** https://<store domain>, no trailing slash. */
  origin: string;
  contentLanguage: string;
  condition: Condition;
  feedBrand: string | null;
  /** Part of the hash, so changing the data source re-sends everything. */
  dataSource: string;
}

export interface ProductInputBody {
  offerId: string;
  contentLanguage: string;
  feedLabel: string;
  productAttributes: Record<string, unknown>;
}

export type BuiltOffer = { ok: true; offerId: string; hash: string; input: ProductInputBody } | { ok: false; offerId: string; reason: string };

// Google's documented limits are 150 characters for a title and 5,000 for a description (product data specification: VERIFY before relying on them).
const MAX_TITLE = 150;
const MAX_DESCRIPTION = 4900;
const MAX_EXTRA_IMAGES = 10;

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&apos;": "'", "&nbsp;": " " };

/** Product descriptions are stored as HTML; Merchant Center wants plain text. */
export function plainText(html: string): string {
  return html
    .replace(/<\s*(br|\/p|\/li|\/h[1-6]|\/div|\/tr)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Variant label added to the product title, unless it is a placeholder or the title already says it. */
export function offerTitle(productTitle: string, variantTitle: string): string {
  const v = variantTitle.trim();
  if (!v || /^default( title)?$/i.test(v) || productTitle.toLowerCase().includes(v.toLowerCase())) return clip(productTitle.trim(), MAX_TITLE);
  return clip(`${productTitle.trim()} - ${v}`, MAX_TITLE);
}

/** Minor units to micros (millionths of the currency unit), as the decimal string the API wants. Null when the currency is unknown. */
export function minorToMicros(minor: number, currency: string): string | null {
  let digits: number;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return null;
  }
  if (!Number.isInteger(minor) || minor <= 0 || digits > 6) return null;
  return (BigInt(minor) * 10n ** BigInt(6 - digits)).toString();
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Characters that Google's product identifier (`language~feedLabel~offerId`) cannot carry safely. */
const BAD_OFFER_ID = /[\/%~\s]/;

export async function buildOffer(src: OfferSource, market: Market, s: BuildSettings): Promise<BuiltOffer> {
  const offerId = src.sku.trim();
  const block = (reason: string): BuiltOffer => ({ ok: false, offerId, reason });

  if (!offerId) return block("the variant has no SKU");
  if (BAD_OFFER_ID.test(offerId)) return block("the SKU contains a space, slash, % or ~, which Google product IDs cannot carry");
  if (hasMarker(src.productTitle, src.variantTitle, src.descriptionHtml)) return block("the product text still contains a [CONFIRM or [TODO marker");
  const description = plainText(src.descriptionHtml);
  if (!description) return block("the product has no description");
  const minor = src.prices.get(market.currency);
  if (minor === undefined) return block(`no ${market.currency} price is set`);
  const micros = minorToMicros(minor, market.currency);
  if (!micros) return block(`the ${market.currency} price is not usable`);
  const [mainImage, ...moreImages] = src.images;
  if (!mainImage) return block("the product has no image");

  const attributes: Record<string, unknown> = {
    title: offerTitle(src.productTitle, src.variantTitle),
    description: clip(description, MAX_DESCRIPTION),
    // The landing page is pinned to this variant and this currency, so the price Google crawls is the price in the feed.
    link: `${s.origin}/products/${src.slug}?variant=${encodeURIComponent(src.variantId)}&currency=${encodeURIComponent(market.currency)}`,
    imageLink: mainImage,
    ...(moreImages.length ? { additionalImageLinks: moreImages.slice(0, MAX_EXTRA_IMAGES) } : {}),
    availability: src.inStock ? "IN_STOCK" : "OUT_OF_STOCK",
    condition: s.condition,
    price: { amountMicros: micros, currencyCode: market.currency },
    // We carry no GTIN or MPN, so say so instead of leaving Google to guess.
    identifierExists: false,
    ...(s.feedBrand ? { brand: s.feedBrand } : {}),
    ...(src.siblings > 1 ? { itemGroupId: src.productId } : {}),
  };
  const input: ProductInputBody = { offerId, contentLanguage: s.contentLanguage, feedLabel: market.country, productAttributes: attributes };
  const hash = await sha256Hex(JSON.stringify({ dataSource: s.dataSource, input }));
  return { ok: true, offerId, hash, input };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading Google's verdict back

export type Approval = "unknown" | "pending" | "approved" | "disapproved";

export interface TrimmedIssue {
  code: string;
  severity: string;
  attribute: string;
  description: string;
  detail: string;
  resolution: string;
  documentation: string;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * Approval for one country from a Product's `productStatus` (products_v1: destinationStatuses[] with approvedCountries, pendingCountries and
 * disapprovedCountries). The worst verdict across destinations wins, so a problem is never hidden behind an approval elsewhere.
 * VERIFY on the first real run that these country lists hold ISO country codes.
 */
export function approvalFor(country: string, productStatus: any): Approval {
  const destinations: any[] = Array.isArray(productStatus?.destinationStatuses) ? productStatus.destinationStatuses : [];
  // Read from production on 2026-12-15: while Google is still reviewing, the status holds only creationDate, lastUpdateDate and googleExpirationDate.
  // No destination statuses means no verdict yet, which is "pending", not "unknown".
  if (destinations.length === 0) return "pending";
  let approved = false;
  let pending = false;
  for (const d of destinations) {
    if (list(d?.disapprovedCountries).includes(country)) return "disapproved";
    if (list(d?.pendingCountries).includes(country)) pending = true;
    if (list(d?.approvedCountries).includes(country)) approved = true;
  }
  return pending ? "pending" : approved ? "approved" : "unknown";
}

/** Issues that apply to this country, trimmed so they fit a table cell and the database. */
export function issuesFor(country: string, productStatus: any): TrimmedIssue[] {
  const raw: any[] = Array.isArray(productStatus?.itemLevelIssues) ? productStatus.itemLevelIssues : [];
  return raw
    .filter((i) => {
      const where = list(i?.applicableCountries);
      return where.length === 0 || where.includes(country);
    })
    .slice(0, 5)
    .map((i) => ({
      code: str(i?.code, 80),
      severity: str(i?.severity, 30),
      attribute: str(i?.attribute, 60),
      description: str(i?.description, 200),
      detail: str(i?.detail, 300),
      resolution: str(i?.resolution, 40),
      documentation: str(i?.documentation, 300),
    }));
}
