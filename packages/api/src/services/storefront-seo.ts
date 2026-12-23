import { getBrandId, mediaUrl } from "@shopiflare/shared";
import type { SiteContext } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { type StoreBase, absolutize, absoluteUrl } from "./storefront-context.ts";

// schema.org JSON-LD, sitemap.xml and robots.txt. Deliberately conservative (the previous store was rejected by Google
// Merchant Center for misrepresentation): no AggregateRating, no Review, no compare-at / "was" prices, no
// priceValidUntil, no brand/gtin/mpn we do not hold, no return-policy markup (our policy, "faulty or incorrectly supplied
// items only", has no honest schema.org equivalent). Shipping details are emitted only when the policy copy says shipping
// is included, and then only as a zero shipping rate to the countries we ship to.

type Json = Record<string, unknown>;

const CONTEXT = "https://schema.org";

/** 14999 -> "149.99". Integer maths only (two-decimal currencies, like `formatMoney`). */
export function minorToDecimal(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minor));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

export function organizationLd(ctx: SiteContext, base: StoreBase): Json {
  const logoKey = base.brand.logoR2Key;
  return {
    "@context": CONTEXT,
    "@type": "Organization",
    name: ctx.store.name,
    ...(ctx.store.legalName ? { legalName: ctx.store.legalName } : {}),
    url: absoluteUrl(ctx, "/"),
    ...(logoKey ? { logo: absolutize(ctx, mediaUrl(ctx, { r2Key: logoKey, externalUrl: null })) } : {}),
    contactPoint: { "@type": "ContactPoint", contactType: "customer support", email: ctx.store.supportEmail, ...(ctx.store.phone ? { telephone: ctx.store.phone } : {}) },
  };
}

export function websiteLd(ctx: SiteContext): Json {
  return { "@context": CONTEXT, "@type": "WebSite", name: ctx.store.name, url: absoluteUrl(ctx, "/") };
}

export function breadcrumbLd(ctx: SiteContext, trail: { name: string; path: string }[]): Json {
  return {
    "@context": CONTEXT,
    "@type": "BreadcrumbList",
    itemListElement: trail.map((t, i) => ({ "@type": "ListItem", position: i + 1, name: t.name, item: absoluteUrl(ctx, t.path) })),
  };
}

export interface ProductLdInput {
  slug: string;
  title: string;
  description: string;
  images: string[];
  variants: { sku: string; title: string; amountMinor: number; inStock: boolean; backorder?: true }[];
  /** A digital product: no shipping details, because nothing is shipped. */
  digital?: boolean;
}

export function productLd(ctx: SiteContext, input: ProductLdInput): Json | null {
  const priced = input.variants.filter((v) => Number.isSafeInteger(v.amountMinor) && v.amountMinor > 0);
  if (priced.length === 0) return null;
  const url = absoluteUrl(ctx, `/products/${input.slug}`);
  const availability = (v: { inStock: boolean; backorder?: true }): string => `${CONTEXT}/${!v.inStock ? "OutOfStock" : v.backorder ? "BackOrder" : "InStock"}`;
  const shippingIncluded = /\b(included|free)\b/i.test(ctx.policy.shipping);
  const shippingDetails =
    shippingIncluded && !input.digital && ctx.store.allowedCountries.length > 0
      ? {
          shippingDetails: {
            "@type": "OfferShippingDetails",
            shippingRate: { "@type": "MonetaryAmount", value: "0.00", currency: ctx.currency },
            shippingDestination: ctx.store.allowedCountries.map((c) => ({ "@type": "DefinedRegion", addressCountry: c })),
          },
        }
      : {};
  const offer = (v: (typeof priced)[number]): Json => ({
    "@type": "Offer",
    url,
    ...(priced.length > 1 ? { sku: v.sku, name: v.title } : {}),
    price: minorToDecimal(v.amountMinor),
    priceCurrency: ctx.currency,
    availability: availability(v),
    ...shippingDetails,
  });
  const prices = priced.map((v) => v.amountMinor);
  const offers: Json =
    priced.length === 1
      ? offer(priced[0]!)
      : {
          "@type": "AggregateOffer",
          priceCurrency: ctx.currency,
          lowPrice: minorToDecimal(Math.min(...prices)),
          highPrice: minorToDecimal(Math.max(...prices)),
          offerCount: priced.length,
          offers: priced.map(offer),
        };
  return {
    "@context": CONTEXT,
    "@type": "Product",
    name: input.title,
    ...(input.description ? { description: input.description } : {}),
    ...(input.images.length > 0 ? { image: input.images } : {}),
    ...(priced.length === 1 ? { sku: priced[0]!.sku } : {}),
    url,
    offers,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// robots.txt and sitemap.xml

export function robotsTxt(ctx: SiteContext): string {
  return [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "Disallow: /checkout",
    "Disallow: /cart",
    "Disallow: /order/",
    "Disallow: /track",
    "",
    `Sitemap: ${absoluteUrl(ctx, "/sitemap.xml")}`,
    "",
  ].join("\n");
}

const xmlEsc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

function lastmod(ts: string | null | undefined): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(ts ?? "");
  return m ? m[1]! : "";
}

export const SITEMAP_MAX_URLS = 5000;

/** Home, the catalogue, non-empty collections, active products that have a price, published pages and the contact page. */
export async function buildSitemap(env: Env, ctx: SiteContext, base: StoreBase): Promise<string> {
  const brandId = getBrandId(env);
  const [products, pages] = await env.DB.batch([
    env.DB.prepare(
      "SELECT p.slug AS slug, p.updated_at AS updated_at FROM products p WHERE p.brand_id = ? AND p.status = 'active' " +
        "AND EXISTS (SELECT 1 FROM product_variants v JOIN variant_prices pr ON pr.variant_id = v.id WHERE v.brand_id = p.brand_id AND v.product_id = p.id) ORDER BY p.slug LIMIT ?",
    ).bind(brandId, SITEMAP_MAX_URLS),
    env.DB.prepare("SELECT slug, kind, updated_at FROM pages WHERE brand_id = ? AND published = 1 ORDER BY kind, slug LIMIT ?").bind(brandId, SITEMAP_MAX_URLS),
  ]);
  const entries: { loc: string; lastmod?: string }[] = [{ loc: "/" }, { loc: "/collections/all" }];
  for (const c of base.collections) if (c.hasProducts) entries.push({ loc: `/collections/${c.slug}` });
  for (const p of (products as D1Result<{ slug: string; updated_at: string }>).results) entries.push({ loc: `/products/${p.slug}`, lastmod: lastmod(p.updated_at) });
  for (const p of (pages as D1Result<{ slug: string; kind: string; updated_at: string }>).results) entries.push({ loc: `/${p.kind === "policy" ? "policies" : "pages"}/${p.slug}`, lastmod: lastmod(p.updated_at) });
  entries.push({ loc: "/contact" });
  const urls = entries
    .slice(0, SITEMAP_MAX_URLS)
    .map((e) => `<url><loc>${xmlEsc(absoluteUrl(ctx, e.loc))}</loc>${e.lastmod ? `<lastmod>${e.lastmod}</lastmod>` : ""}</url>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>\n`;
}
