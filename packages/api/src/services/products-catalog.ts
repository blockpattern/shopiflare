import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import type { DsersCounts } from "../dsers/types.ts";
import { ATTENTION_PRODUCT_IDS_SQL, dsersCountsByProduct, emptyDsersCounts } from "../dsers/products.ts";
import { type PricingRule, type VariantView, getPricingRule, loadCurrencies, loadTax, loadVariantViews, toCurrencyColumns } from "./pricing-admin.ts";
import { MISSING_FILE_SQL, filesToDrop } from "./product-files.ts";
import { publishProblems, setProductStatus } from "./products-admin.ts";
import {
  type Actor,
  SLUG_RE,
  auditStatement,
  bumpVersion,
  decodeCursor,
  encodeCursor,
  hasMarker,
  isUniqueViolation,
  mediaUrlFor,
  newId,
  notFound,
  parseJson,
  placeholders,
  requireOwner,
  runBatch,
  slugify,
  unconfirmedClaims,
} from "./products-common.ts";
import { sanitizeHtml } from "./products-html.ts";
import { loadProductContent, loadProductMedia } from "./products-media.ts";
import { MAX_VARIANTS_PER_PRODUCT } from "./variants-admin.ts";

// Products for the admin: list/search/filter, the editor payload, create, update, duplicate, archive/restore, delete (drafts only).
// Activation stays in `setProductStatus` (products-admin.ts), the only way a product goes live.

export type ProductFlag = "unconfirmed_claims" | "no_variants" | "missing_source" | "missing_price" | "below_margin_floor" | "missing_file";

const TEXT_COLUMNS = ["title", "subtitle", "description_html", "specs_json", "highlights_json", "delivery_note", "seo_title", "seo_description", "tags"] as const;

// SQL fragments evaluated per product row (all brand-scoped and index-backed).
const UNCONFIRMED_SQL = `(${TEXT_COLUMNS.map((c) => `instr(COALESCE(p.${c}, ''), '[CONFIRM') > 0 OR instr(COALESCE(p.${c}, ''), '[TODO') > 0`).join(" OR ")})`;
const NO_VARIANTS_SQL = "NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.brand_id = p.brand_id AND v.product_id = p.id)";
const MISSING_SOURCE_SQL = "(p.requires_shipping = 1 AND EXISTS (SELECT 1 FROM product_variants v WHERE v.brand_id = p.brand_id AND v.product_id = p.id AND NOT EXISTS (SELECT 1 FROM variant_sources s WHERE s.brand_id = v.brand_id AND s.variant_id = v.id)))";
const MISSING_PRICE_SQL =
  "EXISTS (SELECT 1 FROM product_variants v JOIN brand_currencies c ON c.brand_id = v.brand_id AND c.enabled = 1 WHERE v.brand_id = p.brand_id AND v.product_id = p.id " +
  "AND NOT EXISTS (SELECT 1 FROM variant_prices pr WHERE pr.variant_id = v.id AND pr.currency = c.currency))";
const ATTENTION_SQL = `(${UNCONFIRMED_SQL} OR ${NO_VARIANTS_SQL} OR ${MISSING_SOURCE_SQL} OR ${MISSING_PRICE_SQL} OR ${MISSING_FILE_SQL})`;

interface ListRow {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  status: string;
  featured: number;
  sort_order: number;
  updated_at: string;
  collection_id: string | null;
  collection_title: string | null;
  variant_count: number;
  in_stock_count: number;
  block_count: number;
  f_unconfirmed: number;
  f_no_variants: number;
  f_missing_source: number;
  f_missing_price: number;
  f_missing_file: number;
  requires_shipping: number;
}

const ListQuery = z.object({
  status: z.enum(["draft", "active", "archived"]).optional(),
  collection: z.string().min(1).max(120).optional(),
  q: z.string().trim().min(2).max(80).optional(),
  attention: z.boolean().default(false),
  /** `attention`: products with a variant that is not finished in DSers (docs/notes/dsers-surfacing-plan.md). */
  dsers: z.enum(["attention"]).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  limit: z.number().int().min(1).max(50).default(25),
  cursor: z.string().max(300).optional(),
});

export interface ProductListItem {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  status: string;
  featured: boolean;
  sortOrder: number;
  /** False for a digital product. */
  requiresShipping: boolean;
  collection: { id: string; title: string } | null;
  thumbnail: { r2Key: string | null; externalUrl: string | null; url: string | null; altText: string | null } | null;
  variantCount: number;
  price: { currency: string; minMinor: number; maxMinor: number } | null;
  marginBp: number | null;
  stock: "in_stock" | "partial" | "out_of_stock" | "none";
  /** How many are left in all, when every variant is counted. */
  stockLeft: number | null;
  source: string | null;
  flags: ProductFlag[];
  dsers: DsersCounts;
  updatedAt: string;
}

export async function listProducts(env: Env, raw: unknown): Promise<{ items: ProductListItem[]; nextCursor: string | null; counts?: { all: number; active: number; draft: number; archived: number; attention: number; dsersAttention: number } }> {
  const input = ListQuery.parse(raw);
  const brandId = getBrandId(env);
  const [currencies, tax, rule] = await Promise.all([loadCurrencies(env, brandId, true), loadTax(env, brandId), getPricingRule(env)]);
  const currency = input.currency ?? tax.defaultCurrency;
  if (!currencies.some((c) => c.currency === currency)) throw new ServiceError("currency_not_enabled", `${currency} is not an enabled currency`, 400);

  const where = ["p.brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.status) {
    where.push("p.status = ?");
    params.push(input.status);
  }
  if (input.collection) {
    where.push("p.collection_id = ?");
    params.push(input.collection);
  }
  if (input.q) {
    const q = input.q.toLowerCase();
    where.push(
      "(instr(lower(p.title), ?) > 0 OR instr(p.slug, ?) > 0 OR instr(lower(COALESCE(p.tags, '')), ?) > 0 OR " +
        "EXISTS (SELECT 1 FROM product_variants sv WHERE sv.brand_id = p.brand_id AND sv.product_id = p.id AND instr(lower(sv.sku), ?) > 0))",
    );
    params.push(q, q, q, q);
  }
  if (input.attention) where.push(ATTENTION_SQL);
  if (input.dsers === "attention") {
    where.push(`p.id IN (${ATTENTION_PRODUCT_IDS_SQL})`);
    params.push(brandId);
  }
  const cur = decodeCursor(input.cursor);
  if (cur) {
    where.push("p.slug > ?");
    params.push(String(cur[0]));
  }

  const rows = (
    await env.DB.prepare(
      "SELECT p.id, p.slug, p.title, p.subtitle, p.status, p.featured, p.sort_order, p.requires_shipping, p.updated_at, p.collection_id, c.title AS collection_title, " +
        "(SELECT COUNT(*) FROM product_variants v WHERE v.brand_id = p.brand_id AND v.product_id = p.id) AS variant_count, " +
        "(SELECT COUNT(*) FROM product_variants v WHERE v.brand_id = p.brand_id AND v.product_id = p.id AND v.in_stock = 1) AS in_stock_count, " +
        `CASE WHEN ${UNCONFIRMED_SQL} THEN 1 ELSE 0 END AS f_unconfirmed, CASE WHEN ${NO_VARIANTS_SQL} THEN 1 ELSE 0 END AS f_no_variants, ` +
        `CASE WHEN ${MISSING_SOURCE_SQL} THEN 1 ELSE 0 END AS f_missing_source, CASE WHEN ${MISSING_PRICE_SQL} THEN 1 ELSE 0 END AS f_missing_price, CASE WHEN ${MISSING_FILE_SQL} THEN 1 ELSE 0 END AS f_missing_file ` +
        "FROM products p LEFT JOIN collections c ON c.id = p.collection_id AND c.brand_id = p.brand_id " +
        `WHERE ${where.join(" AND ")} ORDER BY p.slug LIMIT ?`,
    )
      .bind(...params, input.limit + 1)
      .all<ListRow>()
  ).results;
  const page = rows.slice(0, input.limit);
  const ids = page.map((r) => r.id);

  const thumbs = new Map<string, { r2Key: string | null; externalUrl: string | null; url: string | null; altText: string | null }>();
  const variantViews = new Map<string, VariantView[]>();
  const dsersByProduct = await dsersCountsByProduct(env, brandId, ids);
  if (ids.length > 0) {
    const media = (
      await env.DB.prepare(`SELECT product_id, r2_key, external_url, alt_text FROM product_media WHERE brand_id = ? AND kind = 'image' AND product_id IN (${placeholders(ids.length)}) ORDER BY sort_order, id LIMIT 400`)
        .bind(brandId, ...ids)
        .all<{ product_id: string; r2_key: string | null; external_url: string | null; alt_text: string | null }>()
    ).results;
    for (const m of media) if (!thumbs.has(m.product_id)) thumbs.set(m.product_id, { r2Key: m.r2_key, externalUrl: m.external_url, url: m.external_url ?? mediaUrlFor(env, m.r2_key), altText: m.alt_text });
    for (const [pid, list] of await loadVariantViews(env, brandId, ids, currencies, tax, rule)) variantViews.set(pid, list);
  }

  const items = page.map((r): ProductListItem => {
    const variants = variantViews.get(r.id) ?? [];
    const cells = variants.map((v) => v.prices[currency] ?? null);
    const priced = cells.filter((c): c is NonNullable<typeof c> => c !== null);
    const margins = priced.map((c) => c.marginBp);
    const marginBp = variants.length > 0 && priced.length === variants.length && margins.every((m) => m !== null) ? Math.min(...(margins as number[])) : null;
    const names = new Set<string>();
    for (const v of variants) {
      const primary = [...v.sources].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))[0];
      if (primary) names.add(primary.supplierName);
    }
    const flags: ProductFlag[] = [];
    if (r.f_unconfirmed) flags.push("unconfirmed_claims");
    if (r.f_no_variants) flags.push("no_variants");
    if (r.f_missing_source) flags.push("missing_source");
    if (r.f_missing_price) flags.push("missing_price");
    if (r.f_missing_file) flags.push("missing_file");
    if (marginBp !== null && marginBp < rule.marginFloorBp) flags.push("below_margin_floor");
    return {
      id: r.id, slug: r.slug, title: r.title, subtitle: r.subtitle, status: r.status, featured: r.featured === 1, sortOrder: r.sort_order, requiresShipping: r.requires_shipping === 1,
      collection: r.collection_id ? { id: r.collection_id, title: r.collection_title ?? "" } : null,
      thumbnail: thumbs.get(r.id) ?? null, variantCount: r.variant_count,
      price: priced.length > 0 ? { currency, minMinor: Math.min(...priced.map((c) => c.amountMinor)), maxMinor: Math.max(...priced.map((c) => c.amountMinor)) } : null,
      marginBp,
      stock: r.variant_count === 0 ? "none" : r.in_stock_count === r.variant_count ? "in_stock" : r.in_stock_count === 0 ? "out_of_stock" : "partial",
      stockLeft: variants.length > 0 && variants.every((v) => v.stockCount !== null) ? variants.reduce((n, v) => n + Math.max(0, v.stockCount!), 0) : null,
      source: names.size === 0 ? null : names.size === 1 ? [...names][0]! : "Mixed",
      flags, dsers: dsersByProduct.get(r.id) ?? emptyDsersCounts(), updatedAt: r.updated_at,
    };
  });

  const last = page[page.length - 1];
  const result: Awaited<ReturnType<typeof listProducts>> = { items, nextCursor: rows.length > input.limit && last ? encodeCursor([last.slug]) : null };
  if (!cur) {
    const c = await env.DB.prepare(
      "SELECT COUNT(*) AS n_all, COALESCE(SUM(p.status = 'active'), 0) AS n_active, COALESCE(SUM(p.status = 'draft'), 0) AS n_draft, COALESCE(SUM(p.status = 'archived'), 0) AS n_archived, " +
        `COALESCE(SUM(${ATTENTION_SQL}), 0) AS n_attention, COALESCE(SUM(p.id IN (${ATTENTION_PRODUCT_IDS_SQL})), 0) AS n_dsers_attention FROM products p WHERE p.brand_id = ?`,
    )
      .bind(brandId, brandId)
      .first<{ n_all: number; n_active: number; n_draft: number; n_archived: number; n_attention: number; n_dsers_attention: number }>();
    result.counts = { all: c?.n_all ?? 0, active: c?.n_active ?? 0, draft: c?.n_draft ?? 0, archived: c?.n_archived ?? 0, attention: c?.n_attention ?? 0, dsersAttention: c?.n_dsers_attention ?? 0 };
  }
  return result;
}

// ------------------------------------------------------------------ editor payload

interface ProductRow {
  id: string;
  collection_id: string | null;
  slug: string;
  title: string;
  subtitle: string | null;
  description_html: string;
  specs_json: string | null;
  highlights_json: string | null;
  delivery_note: string | null;
  seo_title: string | null;
  seo_description: string | null;
  tags: string | null;
  related_json: string | null;
  status: string;
  featured: number;
  sort_order: number;
  requires_shipping: number;
  gift_card: number;
  created_at: string;
  updated_at: string;
}

const PRODUCT_COLS =
  "id, collection_id, slug, title, subtitle, description_html, specs_json, highlights_json, delivery_note, seo_title, seo_description, tags, related_json, status, featured, sort_order, requires_shipping, gift_card, created_at, updated_at";

async function loadProductRow(env: Env, brandId: number, id: string): Promise<ProductRow> {
  const row = await env.DB.prepare(`SELECT ${PRODUCT_COLS} FROM products WHERE brand_id = ? AND id = ?`).bind(brandId, id).first<ProductRow>();
  if (!row) throw notFound("product");
  return row;
}

function parseStringList(text: string | null): string[] {
  if (!text) return [];
  const t = text.trim();
  if (t.startsWith("[")) return parseJson<unknown[]>(t, []).filter((x): x is string => typeof x === "string");
  return t.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
}

export interface ProductEditor {
  product: {
    id: string; slug: string; title: string; subtitle: string | null; descriptionHtml: string; specs: { label: string; value: string }[]; highlights: string[];
    deliveryNote: string | null; seoTitle: string | null; seoDescription: string | null; tags: string[]; related: { id: string; slug: string; title: string }[];
    status: string; featured: boolean; sortOrder: number; /** False: a digital product, nothing is posted. */ requiresShipping: boolean; /** Each variant is an amount, and each unit sold becomes a gift card. */ giftCard: boolean; collectionId: string | null; createdAt: string; updatedAt: string;
  };
  collection: { id: string; title: string; slug: string } | null;
  currencies: ReturnType<typeof toCurrencyColumns>;
  variants: VariantView[];
  media: Awaited<ReturnType<typeof loadProductMedia>>;
  content: Awaited<ReturnType<typeof loadProductContent>>;
  publish: { ready: boolean; problems: string[] };
  flags: ProductFlag[];
  /** DSers state counts over this product's variants (same rule as the DSers screen). */
  dsers: DsersCounts;
}

export async function getProductEditor(env: Env, productId: string): Promise<ProductEditor> {
  const brandId = getBrandId(env);
  const p = await loadProductRow(env, brandId, productId);
  const [currencies, tax, rule] = await Promise.all([loadCurrencies(env, brandId, true), loadTax(env, brandId), getPricingRule(env)]);
  const [variantMap, media, content, problems, collection, dsersMap] = await Promise.all([
    loadVariantViews(env, brandId, [productId], currencies, tax, rule),
    loadProductMedia(env, brandId, productId),
    loadProductContent(env, brandId, productId),
    publishProblems(env, brandId, productId),
    p.collection_id ? env.DB.prepare("SELECT id, title, slug FROM collections WHERE brand_id = ? AND id = ?").bind(brandId, p.collection_id).first<{ id: string; title: string; slug: string }>() : Promise.resolve(null),
    dsersCountsByProduct(env, brandId, [productId]),
  ]);
  const variants = variantMap.get(productId) ?? [];
  const relatedIds = parseJson<unknown[]>(p.related_json, []).filter((x): x is string => typeof x === "string").slice(0, 8);
  const related = relatedIds.length > 0
    ? (await env.DB.prepare(`SELECT id, slug, title FROM products WHERE brand_id = ? AND id IN (${placeholders(relatedIds.length)})`).bind(brandId, ...relatedIds).all<{ id: string; slug: string; title: string }>()).results
    : [];
  const flags = productFlags(p, variants, currencies.map((c) => c.currency), rule);
  if (problems.some((x) => x.includes("no file to download"))) flags.push("missing_file");
  return {
    product: {
      id: p.id, slug: p.slug, title: p.title, subtitle: p.subtitle, descriptionHtml: p.description_html,
      specs: parseJson<{ label: string; value: string }[]>(p.specs_json, []), highlights: parseJson<string[]>(p.highlights_json, []),
      deliveryNote: p.delivery_note, seoTitle: p.seo_title, seoDescription: p.seo_description, tags: parseStringList(p.tags),
      related: relatedIds.map((id) => related.find((r) => r.id === id)).filter((r): r is NonNullable<typeof r> => !!r),
      status: p.status, featured: p.featured === 1, sortOrder: p.sort_order, requiresShipping: p.requires_shipping === 1, giftCard: p.gift_card === 1, collectionId: p.collection_id, createdAt: p.created_at, updatedAt: p.updated_at,
    },
    collection: collection ?? null,
    currencies: toCurrencyColumns(currencies),
    variants, media, content,
    publish: { ready: problems.length === 0, problems },
    flags,
    dsers: dsersMap.get(productId) ?? emptyDsersCounts(),
  };
}

function productFlags(p: ProductRow, variants: VariantView[], enabled: string[], rule: PricingRule): ProductFlag[] {
  const flags: ProductFlag[] = [];
  if (hasMarker(...TEXT_COLUMNS.map((c) => p[c]))) flags.push("unconfirmed_claims");
  if (variants.length === 0) flags.push("no_variants");
  if (p.requires_shipping === 1 && variants.some((v) => v.sources.length === 0)) flags.push("missing_source");
  if (variants.some((v) => enabled.some((c) => v.prices[c] == null))) flags.push("missing_price");
  const margins = variants.flatMap((v) => Object.values(v.prices)).map((c) => c?.marginBp ?? null).filter((m): m is number => m !== null);
  if (margins.some((m) => m < rule.marginFloorBp)) flags.push("below_margin_floor");
  return flags;
}

// ------------------------------------------------------------------ create and update

const Title = z.string().trim().min(1).max(160);
const Slug = z.string().trim().toLowerCase().regex(SLUG_RE, "slug: lower-case letters, digits and hyphens, up to 100 characters");
const Spec = z.strictObject({ label: z.string().trim().min(1).max(80), value: z.string().trim().min(1).max(400) });
const Fields = {
  slug: Slug.optional(),
  subtitle: z.string().trim().max(200).nullable().optional(),
  descriptionHtml: z.string().max(30_000).optional(),
  specs: z.array(Spec).max(40).optional(),
  highlights: z.array(z.string().trim().min(1).max(200)).max(12).optional(),
  deliveryNote: z.string().trim().max(500).nullable().optional(),
  seoTitle: z.string().trim().max(120).nullable().optional(),
  seoDescription: z.string().trim().max(320).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  related: z.array(z.string().min(1).max(120)).max(8).optional(),
  collectionId: z.string().min(1).max(120).nullable().optional(),
  featured: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(1_000_000).optional(),
  requiresShipping: z.boolean().optional(),
  /** A gift card is never posted: true also sets `requiresShipping` to false. */
  giftCard: z.boolean().optional(),
};
const CreateSchema = z.strictObject({ title: Title, ...Fields });
const UpdateSchema = z.strictObject({ title: Title.optional(), ...Fields });

const nullIfEmpty = (s: string | null | undefined): string | null => (s === undefined || s === null || s.trim() === "" ? null : s.trim());

async function checkCollection(env: Env, brandId: number, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const hit = await env.DB.prepare("SELECT 1 AS ok FROM collections WHERE brand_id = ? AND id = ?").bind(brandId, id).first();
  if (!hit) throw new ServiceError("collection_not_found", "that collection does not exist", 400);
}

async function checkRelated(env: Env, brandId: number, ids: string[], selfId: string | null): Promise<string[]> {
  const unique = [...new Set(ids)];
  if (selfId && unique.includes(selfId)) throw new ServiceError("invalid_input", "a product cannot be related to itself", 400);
  if (unique.length === 0) return [];
  const found = (await env.DB.prepare(`SELECT id FROM products WHERE brand_id = ? AND id IN (${placeholders(unique.length)})`).bind(brandId, ...unique).all<{ id: string }>()).results;
  if (found.length !== unique.length) throw new ServiceError("invalid_input", "a related product does not exist", 400);
  return unique;
}

async function freeSlug(env: Env, brandId: number, base: string): Promise<string> {
  const taken = new Set(
    (await env.DB.prepare("SELECT slug FROM products WHERE brand_id = ? AND (slug = ? OR slug LIKE ? ESCAPE '\\') LIMIT 60").bind(brandId, base, `${base.replace(/[\\%_]/g, "\\$&")}-%`).all<{ slug: string }>()).results.map((r) => r.slug),
  );
  if (!taken.has(base)) return base;
  for (let n = 2; n < 60; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
  throw new ServiceError("slug_taken", "could not find a free slug", 409);
}

export async function createProduct(env: Env, actor: Actor, raw: unknown): Promise<ProductEditor> {
  const input = CreateSchema.parse(raw);
  const brandId = getBrandId(env);
  await checkCollection(env, brandId, input.collectionId);
  const related = await checkRelated(env, brandId, input.related ?? [], null);
  let slug: string;
  if (input.slug) {
    const hit = await env.DB.prepare("SELECT 1 AS hit FROM products WHERE brand_id = ? AND slug = ?").bind(brandId, input.slug).first();
    if (hit) throw new ServiceError("slug_taken", `the slug "${input.slug}" is already used`, 409);
    slug = input.slug;
  } else {
    slug = await freeSlug(env, brandId, slugify(input.title).slice(0, 90));
  }
  const id = newId("prd");
  try {
    await runBatch(env, [
      env.DB.prepare(
        "INSERT INTO products (id, brand_id, collection_id, slug, title, subtitle, description_html, specs_json, highlights_json, delivery_note, seo_title, seo_description, tags, related_json, status, featured, sort_order, requires_shipping, gift_card) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)",
      ).bind(
        id, brandId, input.collectionId ?? null, slug, input.title, nullIfEmpty(input.subtitle), sanitizeHtml(input.descriptionHtml ?? ""),
        input.specs ? JSON.stringify(input.specs) : null, input.highlights ? JSON.stringify(input.highlights) : null, nullIfEmpty(input.deliveryNote),
        nullIfEmpty(input.seoTitle), nullIfEmpty(input.seoDescription), input.tags && input.tags.length > 0 ? JSON.stringify(input.tags) : null,
        related.length > 0 ? JSON.stringify(related) : null, input.featured ? 1 : 0, input.sortOrder ?? 0, input.requiresShipping === false || input.giftCard ? 0 : 1, input.giftCard ? 1 : 0,
      ),
      bumpVersion(env, brandId),
      auditStatement(env, brandId, actor.email, "product.create", "products", id, { slug, title: input.title }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("slug_taken", `the slug "${slug}" is already used`, 409);
    throw err;
  }
  return getProductEditor(env, id);
}

export async function updateProduct(env: Env, actor: Actor, productId: string, raw: unknown): Promise<ProductEditor> {
  const input = UpdateSchema.parse(raw);
  const brandId = getBrandId(env);
  const prior = await loadProductRow(env, brandId, productId);
  if (input.slug !== undefined && input.slug !== prior.slug && prior.status !== "draft") requireOwner(actor, "change the URL of a published product");
  // It decides whether checkout asks for an address and whether anything is sent.
  if (input.requiresShipping !== undefined && input.requiresShipping !== (prior.requires_shipping === 1) && prior.status !== "draft") requireOwner(actor, "change whether a published product is posted");
  if (input.giftCard !== undefined && input.giftCard !== (prior.gift_card === 1) && prior.status !== "draft") requireOwner(actor, "change whether a published product is a gift card");
  if (input.collectionId !== undefined) await checkCollection(env, brandId, input.collectionId);
  const relatedJson = input.related === undefined ? prior.related_json : (await checkRelated(env, brandId, input.related, productId)).length > 0 ? JSON.stringify([...new Set(input.related)]) : null;

  const next = {
    slug: input.slug ?? prior.slug,
    title: input.title ?? prior.title,
    subtitle: input.subtitle === undefined ? prior.subtitle : nullIfEmpty(input.subtitle),
    description: input.descriptionHtml === undefined ? prior.description_html : sanitizeHtml(input.descriptionHtml),
    specs: input.specs === undefined ? prior.specs_json : input.specs.length > 0 ? JSON.stringify(input.specs) : null,
    highlights: input.highlights === undefined ? prior.highlights_json : input.highlights.length > 0 ? JSON.stringify(input.highlights) : null,
    delivery: input.deliveryNote === undefined ? prior.delivery_note : nullIfEmpty(input.deliveryNote),
    seoTitle: input.seoTitle === undefined ? prior.seo_title : nullIfEmpty(input.seoTitle),
    seoDescription: input.seoDescription === undefined ? prior.seo_description : nullIfEmpty(input.seoDescription),
    tags: input.tags === undefined ? prior.tags : input.tags.length > 0 ? JSON.stringify(input.tags) : null,
    collection: input.collectionId === undefined ? prior.collection_id : input.collectionId,
    featured: input.featured === undefined ? prior.featured : input.featured ? 1 : 0,
    sortOrder: input.sortOrder ?? prior.sort_order,
    requiresShipping: input.giftCard ?? prior.gift_card === 1 ? 0 : input.requiresShipping === undefined ? prior.requires_shipping : input.requiresShipping ? 1 : 0,
    giftCard: input.giftCard === undefined ? prior.gift_card : input.giftCard ? 1 : 0,
  };
  if (prior.status === "active" && hasMarker(next.title, next.subtitle, next.description, next.specs, next.highlights, next.delivery, next.seoTitle, next.seoDescription, next.tags)) throw unconfirmedClaims("this live product");
  if (next.slug !== prior.slug) {
    const hit = await env.DB.prepare("SELECT 1 AS hit FROM products WHERE brand_id = ? AND slug = ? AND id <> ?").bind(brandId, next.slug, productId).first();
    if (hit) throw new ServiceError("slug_taken", `the slug "${next.slug}" is already used`, 409);
  }
  const changed = (a: unknown, b: unknown): boolean => a !== b;
  try {
    await runBatch(env, [
      env.DB.prepare(
        "UPDATE products SET collection_id = ?, slug = ?, title = ?, subtitle = ?, description_html = ?, specs_json = ?, highlights_json = ?, delivery_note = ?, seo_title = ?, seo_description = ?, tags = ?, related_json = ?, featured = ?, sort_order = ?, requires_shipping = ?, gift_card = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?",
      ).bind(next.collection, next.slug, next.title, next.subtitle, next.description, next.specs, next.highlights, next.delivery, next.seoTitle, next.seoDescription, next.tags, relatedJson, next.featured, next.sortOrder, next.requiresShipping, next.giftCard, brandId, productId),
      ...(next.requiresShipping === 0 && prior.requires_shipping === 1 ? [env.DB.prepare("UPDATE product_variants SET in_stock = CASE WHEN stock_count IS NULL THEN in_stock ELSE 1 END, stock_count = NULL WHERE brand_id = ? AND product_id = ?").bind(brandId, productId)] : []), // files are never counted
      bumpVersion(env, brandId),
      auditStatement(env, brandId, actor.email, "product.update", "products", productId, {
        fields: Object.entries({
          slug: changed(next.slug, prior.slug), title: changed(next.title, prior.title), subtitle: changed(next.subtitle, prior.subtitle), description: changed(next.description, prior.description_html),
          specs: changed(next.specs, prior.specs_json), highlights: changed(next.highlights, prior.highlights_json), deliveryNote: changed(next.delivery, prior.delivery_note),
          seoTitle: changed(next.seoTitle, prior.seo_title), seoDescription: changed(next.seoDescription, prior.seo_description), tags: changed(next.tags, prior.tags),
          related: changed(relatedJson, prior.related_json), collection: changed(next.collection, prior.collection_id), featured: changed(next.featured, prior.featured), sortOrder: changed(next.sortOrder, prior.sort_order), requiresShipping: changed(next.requiresShipping, prior.requires_shipping), giftCard: changed(next.giftCard, prior.gift_card),
        }).filter(([, v]) => v).map(([k]) => k),
        slug: next.slug !== prior.slug ? { from: prior.slug, to: next.slug } : undefined,
        title: next.title !== prior.title ? { from: prior.title, to: next.title } : undefined,
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("slug_taken", `the slug "${next.slug}" is already used`, 409);
    throw err;
  }
  return getProductEditor(env, productId);
}

// ------------------------------------------------------------------ duplicate, archive, restore, delete

export async function duplicateProduct(env: Env, actor: Actor, productId: string): Promise<ProductEditor> {
  requireOwner(actor, "duplicate a product (it copies prices)");
  const brandId = getBrandId(env);
  const src = await loadProductRow(env, brandId, productId);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE brand_id = ? AND product_id = ?").bind(brandId, productId).first<{ n: number }>();
  if ((n?.n ?? 0) > MAX_VARIANTS_PER_PRODUCT) throw new ServiceError("too_large", "this product has too many variants to copy", 409);
  const slug = await freeSlug(env, brandId, `${src.slug}-copy`.slice(0, 95));
  const id = newId("prd");
  // The files of a digital product are not copied: the copy asks for its own.
  // Children get ids derived from the original id plus a random tag, so every copy is one INSERT ... SELECT (a handful of statements for any size).
  const tag = crypto.randomUUID().replace(/-/g, "").slice(0, 8);
  const sku = tag.slice(0, 4).toUpperCase();
  const pre = `${tag}_`;
  try {
    await runBatch(env, [
      env.DB.prepare(
        "INSERT INTO products (id, brand_id, collection_id, slug, title, subtitle, description_html, specs_json, highlights_json, delivery_note, seo_title, seo_description, tags, related_json, status, featured, sort_order, requires_shipping, gift_card) " +
          "SELECT ?, brand_id, collection_id, ?, substr(title, 1, 150) || ' (copy)', subtitle, description_html, specs_json, highlights_json, delivery_note, seo_title, seo_description, tags, related_json, 'draft', 0, sort_order, requires_shipping, gift_card FROM products WHERE brand_id = ? AND id = ?",
      ).bind(id, slug, brandId, productId),
      env.DB.prepare(
        "INSERT INTO product_variants (id, brand_id, product_id, sku, title, option1_name, option1_value, option2_name, option2_value, base_price_usd_minor, in_stock, sort_order) " +
          "SELECT ? || id, brand_id, ?, substr(sku, 1, 55) || '-COPY-' || ?, title, option1_name, option1_value, option2_name, option2_value, base_price_usd_minor, in_stock, sort_order FROM product_variants WHERE brand_id = ? AND product_id = ?",
      ).bind(pre, id, sku, brandId, productId),
      env.DB.prepare(
        "INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode, computed_at) SELECT ? || pr.variant_id, pr.brand_id, pr.currency, pr.amount_minor, pr.mode, datetime('now') " +
          "FROM variant_prices pr JOIN product_variants v ON v.id = pr.variant_id AND v.brand_id = pr.brand_id WHERE v.brand_id = ? AND v.product_id = ?",
      ).bind(pre, brandId, productId),
      env.DB.prepare(
        "INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, ship_cost_usd_minor, priority, notes) " +
          "SELECT ? || s.id, s.brand_id, ? || s.variant_id, s.supplier_id, s.supplier_url, s.supplier_sku, s.unit_cost_usd_minor, s.ship_cost_usd_minor, s.priority, s.notes " +
          "FROM variant_sources s JOIN product_variants v ON v.id = s.variant_id AND v.brand_id = s.brand_id WHERE v.brand_id = ? AND v.product_id = ?",
      ).bind(pre, pre, brandId, productId),
      env.DB.prepare(
        "INSERT INTO product_media (id, brand_id, product_id, kind, r2_key, external_url, alt_text, sort_order, variant_id) " +
          "SELECT ? || id, brand_id, ?, kind, r2_key, external_url, alt_text, sort_order, CASE WHEN variant_id IS NULL THEN NULL ELSE ? || variant_id END FROM product_media WHERE brand_id = ? AND product_id = ?",
      ).bind(pre, id, pre, brandId, productId),
      env.DB.prepare(
        "INSERT INTO product_content (id, brand_id, product_id, kind, title, body_html, sort_order) SELECT ? || id, brand_id, ?, kind, title, body_html, sort_order FROM product_content WHERE brand_id = ? AND product_id = ?",
      ).bind(pre, id, brandId, productId),
      bumpVersion(env, brandId),
      auditStatement(env, brandId, actor.email, "product.duplicate", "products", id, { from: productId, slug }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("conflict", "could not create the copy (a SKU or slug clashed): try again", 409);
    throw err;
  }
  return getProductEditor(env, id);
}

export async function archiveProduct(env: Env, actor: Actor, productId: string): Promise<{ from: string; to: string }> {
  requireOwner(actor, "archive a product");
  return setProductStatus(env, { actor: actor.email, productId, status: "archived" });
}

export async function restoreProduct(env: Env, actor: Actor, productId: string): Promise<{ from: string; to: string }> {
  requireOwner(actor, "restore a product");
  const row = await loadProductRow(env, getBrandId(env), productId);
  if (row.status !== "archived") throw new ServiceError("not_archived", "only an archived product can be restored", 409);
  return setProductStatus(env, { actor: actor.email, productId, status: "draft" });
}

export async function deleteProduct(env: Env, actor: Actor, productId: string): Promise<{ ok: true }> {
  const brandId = getBrandId(env);
  const row = await loadProductRow(env, brandId, productId);
  if (row.status !== "draft") throw new ServiceError("not_draft", "only a draft product can be deleted: archive it instead", 409);
  const used = await env.DB.prepare("SELECT 1 AS hit FROM order_items WHERE brand_id = ? AND product_id = ? LIMIT 1").bind(brandId, productId).first();
  if (used) throw new ServiceError("has_orders", "an order contains this product: archive it instead of deleting it", 409);
  const files = await filesToDrop(env, { productId });
  const ofProduct = "(SELECT id FROM product_variants WHERE brand_id = ? AND product_id = ?)";
  await runBatch(env, [
    ...files.statements,
    env.DB.prepare(`DELETE FROM stock_changes WHERE brand_id = ? AND variant_id IN ${ofProduct}`).bind(brandId, brandId, productId),
    env.DB.prepare(`DELETE FROM price_history WHERE brand_id = ? AND variant_id IN ${ofProduct}`).bind(brandId, brandId, productId),
    env.DB.prepare(`DELETE FROM variant_prices WHERE brand_id = ? AND variant_id IN ${ofProduct}`).bind(brandId, brandId, productId),
    env.DB.prepare(`DELETE FROM variant_sources WHERE brand_id = ? AND variant_id IN ${ofProduct}`).bind(brandId, brandId, productId),
    // Highlight cards were removed; their tables stay until a later migration drops them, so clear any leftover rows (foreign keys).
    env.DB.prepare("DELETE FROM feature_block_items WHERE brand_id = ? AND block_id IN (SELECT id FROM feature_blocks WHERE brand_id = ? AND product_id = ?)").bind(brandId, brandId, productId),
    env.DB.prepare("DELETE FROM feature_blocks WHERE brand_id = ? AND product_id = ?").bind(brandId, productId),
    env.DB.prepare("DELETE FROM product_content WHERE brand_id = ? AND product_id = ?").bind(brandId, productId),
    env.DB.prepare("DELETE FROM product_media WHERE brand_id = ? AND product_id = ?").bind(brandId, productId),
    env.DB.prepare("DELETE FROM product_variants WHERE brand_id = ? AND product_id = ?").bind(brandId, productId),
    env.DB.prepare("DELETE FROM products WHERE brand_id = ? AND id = ?").bind(brandId, productId),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product.delete", "products", productId, { slug: row.slug, title: row.title }),
  ]);
  await files.drop();
  return { ok: true };
}
