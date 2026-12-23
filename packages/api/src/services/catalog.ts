import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";

// Public, read-only catalogue for the storefront. Only `active` products are ever returned, prices come from
// `variant_prices` in an ENABLED currency, and nothing internal (costs, suppliers, notes) is selected.
// Every query is brand-scoped and indexed: products by (brand_id, slug), variants by product_id,
// variant_prices by its primary key (variant_id, currency).

export class CatalogError extends Error {
  constructor(
    readonly code: "not_found" | "invalid_input" | "currency_not_available",
    message: string,
  ) {
    super(message);
  }
}

const CurrencySchema = z.string().regex(/^[A-Z]{3}$/);

export interface StoreConfig {
  name: string;
  domain: string;
  supportEmail: string;
  defaultCurrency: string;
  suggestedCurrency: string;
  currencies: { currency: string; symbol: string }[];
  allowedCountries: string[];
  contentVersion: number;
}

function parseJsonArray(json: string | null): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function getStoreConfig(env: Env, visitorCountry?: string | null): Promise<StoreConfig> {
  const brandId = getBrandId(env);
  const brand = await env.DB.prepare("SELECT name, domain, support_email, default_currency, allowed_countries, content_version FROM brands WHERE id = ? AND active = 1")
    .bind(brandId)
    .first<{ name: string; domain: string; support_email: string; default_currency: string; allowed_countries: string; content_version: number }>();
  if (!brand) throw new CatalogError("not_found", "store not found");
  const rows = (
    await env.DB.prepare("SELECT currency, symbol, countries_json FROM brand_currencies WHERE brand_id = ? AND enabled = 1 ORDER BY currency")
      .bind(brandId)
      .all<{ currency: string; symbol: string; countries_json: string | null }>()
  ).results;
  const country = visitorCountry && /^[A-Za-z]{2}$/.test(visitorCountry) ? visitorCountry.toUpperCase() : null;
  const match = country ? rows.find((r) => parseJsonArray(r.countries_json).includes(country)) : undefined;
  const enabled = new Set(rows.map((r) => r.currency));
  const suggested = match?.currency ?? (enabled.has(brand.default_currency) ? brand.default_currency : (rows[0]?.currency ?? brand.default_currency));
  return {
    name: brand.name,
    domain: brand.domain,
    supportEmail: brand.support_email,
    defaultCurrency: brand.default_currency,
    suggestedCurrency: suggested,
    currencies: rows.map((r) => ({ currency: r.currency, symbol: r.symbol })),
    allowedCountries: parseJsonArray(brand.allowed_countries),
    contentVersion: brand.content_version,
  };
}

async function requireEnabledCurrency(env: Env, brandId: number, currency: string): Promise<{ symbol: string }> {
  const parsed = CurrencySchema.safeParse(currency);
  if (!parsed.success) throw new CatalogError("invalid_input", "invalid currency");
  const row = await env.DB.prepare("SELECT symbol FROM brand_currencies WHERE brand_id = ? AND currency = ? AND enabled = 1").bind(brandId, currency).first<{ symbol: string }>();
  if (!row) throw new CatalogError("currency_not_available", "currency not available");
  return row;
}

const ListSchema = z.object({
  currency: CurrencySchema,
  collection: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional(),
  /** Keyset cursor: the last slug of the previous page. */
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(48).default(24),
});

export interface ProductCard {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  currency: string;
  fromAmountMinor: number;
  inStock: boolean;
  image: { r2Key: string | null; externalUrl: string | null; alt: string | null } | null;
}

export async function listProducts(env: Env, rawInput: unknown): Promise<{ products: ProductCard[]; nextCursor: string | null }> {
  const parsed = ListSchema.safeParse(rawInput);
  if (!parsed.success) throw new CatalogError("invalid_input", parsed.error.issues.map((i) => i.message).join("; "));
  const input = parsed.data;
  const brandId = getBrandId(env);
  await requireEnabledCurrency(env, brandId, input.currency);

  const where = ["p.brand_id = ?", "p.status = 'active'"];
  const params: (string | number)[] = [input.currency, brandId];
  if (input.collection) {
    where.push("p.collection_id = ?");
    params.push(input.collection);
  }
  if (input.cursor) {
    where.push("p.slug > ?");
    params.push(input.cursor);
  }
  const rows = (
    await env.DB.prepare(
      "SELECT p.id, p.slug, p.title, p.subtitle, MIN(pr.amount_minor) AS from_amount, MAX(v.in_stock) AS in_stock " +
        "FROM products p " +
        "JOIN product_variants v ON v.product_id = p.id AND v.brand_id = p.brand_id " +
        "JOIN variant_prices pr ON pr.variant_id = v.id AND pr.brand_id = v.brand_id AND pr.currency = ? " +
        `WHERE ${where.join(" AND ")} GROUP BY p.id ORDER BY p.slug LIMIT ?`,
    )
      .bind(...params, input.limit + 1)
      .all<{ id: string; slug: string; title: string; subtitle: string | null; from_amount: number; in_stock: number }>()
  ).results;
  const page = rows.slice(0, input.limit);

  // First image per product in one query (at most 48 ids; bound parameters stay under D1's believed limit of 100).
  const images = new Map<string, ProductCard["image"]>();
  if (page.length > 0) {
    const media = (
      await env.DB.prepare(
        "SELECT product_id, r2_key, external_url, alt_text FROM product_media " +
          `WHERE brand_id = ? AND kind = 'image' AND product_id IN (${page.map(() => "?").join(",")}) ORDER BY sort_order`,
      )
        .bind(brandId, ...page.map((r) => r.id))
        .all<{ product_id: string; r2_key: string | null; external_url: string | null; alt_text: string | null }>()
    ).results;
    for (const m of media) if (!images.has(m.product_id)) images.set(m.product_id, { r2Key: m.r2_key, externalUrl: m.external_url, alt: m.alt_text });
  }

  return {
    products: page.map((r) => ({
      id: r.id,
      slug: r.slug,
      title: r.title,
      subtitle: r.subtitle,
      currency: input.currency,
      fromAmountMinor: r.from_amount,
      inStock: r.in_stock === 1,
      image: images.get(r.id) ?? null,
    })),
    nextCursor: rows.length > input.limit ? page[page.length - 1]!.slug : null,
  };
}

export interface ProductDetail {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  descriptionHtml: string;
  specs: unknown;
  highlights: unknown;
  deliveryNote: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  currency: string;
  symbol: string;
  variants: { id: string; sku: string; title: string; options: { name: string; value: string }[]; inStock: boolean; amountMinor: number }[];
  media: { kind: string; r2Key: string | null; externalUrl: string | null; alt: string | null; variantId: string | null }[];
  content: { kind: string; title: string; bodyHtml: string }[];
}

function parseJson(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function getProduct(env: Env, slug: string, currency: string): Promise<ProductDetail> {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) throw new CatalogError("not_found", "product not found");
  const brandId = getBrandId(env);
  const { symbol } = await requireEnabledCurrency(env, brandId, currency);
  const p = await env.DB.prepare(
    "SELECT id, slug, title, subtitle, description_html, specs_json, highlights_json, delivery_note, seo_title, seo_description " +
      "FROM products WHERE brand_id = ? AND slug = ? AND status = 'active'",
  )
    .bind(brandId, slug)
    .first<{ id: string; slug: string; title: string; subtitle: string | null; description_html: string; specs_json: string | null; highlights_json: string | null; delivery_note: string | null; seo_title: string | null; seo_description: string | null }>();
  if (!p) throw new CatalogError("not_found", "product not found");

  const variants = (
    await env.DB.prepare(
      "SELECT v.id, v.sku, v.title, v.option1_name, v.option1_value, v.option2_name, v.option2_value, v.in_stock, pr.amount_minor " +
        "FROM product_variants v JOIN variant_prices pr ON pr.variant_id = v.id AND pr.brand_id = v.brand_id AND pr.currency = ? " +
        "WHERE v.brand_id = ? AND v.product_id = ? ORDER BY v.sort_order, v.sku",
    )
      .bind(currency, brandId, p.id)
      .all<{ id: string; sku: string; title: string; option1_name: string | null; option1_value: string | null; option2_name: string | null; option2_value: string | null; in_stock: number; amount_minor: number }>()
  ).results;
  // A product with no price in this currency cannot be sold in it, so it does not exist there.
  if (variants.length === 0) throw new CatalogError("not_found", "product not found");

  const media = (
    await env.DB.prepare("SELECT kind, r2_key, external_url, alt_text, variant_id FROM product_media WHERE brand_id = ? AND product_id = ? ORDER BY sort_order LIMIT 50")
      .bind(brandId, p.id)
      .all<{ kind: string; r2_key: string | null; external_url: string | null; alt_text: string | null; variant_id: string | null }>()
  ).results;
  const content = (
    await env.DB.prepare("SELECT kind, title, body_html FROM product_content WHERE brand_id = ? AND product_id = ? ORDER BY kind, sort_order LIMIT 100")
      .bind(brandId, p.id)
      .all<{ kind: string; title: string; body_html: string }>()
  ).results;

  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    subtitle: p.subtitle,
    descriptionHtml: p.description_html,
    specs: parseJson(p.specs_json),
    highlights: parseJson(p.highlights_json),
    deliveryNote: p.delivery_note,
    seoTitle: p.seo_title,
    seoDescription: p.seo_description,
    currency,
    symbol,
    variants: variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      title: v.title,
      options: [
        ...(v.option1_name && v.option1_value ? [{ name: v.option1_name, value: v.option1_value }] : []),
        ...(v.option2_name && v.option2_value ? [{ name: v.option2_name, value: v.option2_value }] : []),
      ],
      inStock: v.in_stock === 1,
      amountMinor: v.amount_minor,
    })),
    media: media.map((m) => ({ kind: m.kind, r2Key: m.r2_key, externalUrl: m.external_url, alt: m.alt_text, variantId: m.variant_id })),
    content: content.map((c) => ({ kind: c.kind, title: c.title, bodyHtml: c.body_html })),
  };
}
