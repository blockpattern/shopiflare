import { getBrandId, mediaUrl, renderMarkdown } from "@shopiflare/shared";
import type {
  CollectionData,
  CollectionSummary,
  HomeData,
  HomeSection,
  PageSectionView,
  MediaRef,
  ProductCardView,
  ProductPageData,
  SiteContext,
  VariantView,
} from "@shopiflare/shared";
import { DEFAULT_HERO_EFFECTS, DEFAULT_HERO_OVERLAY, type HeroEffect, type HomeSectionConfig } from "../content/schemas.ts";
import type { Env } from "../env.ts";
import { MAX_QUANTITY_PER_LINE } from "./checkout.ts";
import { STOCK_COLUMNS, type StockRow, shopperStock } from "./stock.ts";
import { fileType } from "./product-files.ts";
import { sanitizeHtml } from "./products-html.ts";
import { parseYouTubeId } from "./products-common.ts";
import { type StoreBase, absolutize, absoluteUrl, placeholderVars } from "./storefront-context.ts";
import { breadcrumbLd, organizationLd, productLd, websiteLd } from "./storefront-seo.ts";
import { viewThemeSection } from "../content/theme-sections.ts";
import { CollectionLayoutSchema, ProductLayoutSchema, StaticPageLayoutSchema, parseStoredLayout } from "../content/page-layouts.ts";
import { decodeCursor, encodeCursor, fillPlaceholders, htmlToText, mediaRef, placeholders } from "./storefront-util.ts";

// Data for the catalogue pages: home, collection, product. Every query is brand-scoped and uses an index
// (products: brand_id+status+collection_id; product_variants: product_id; variant_prices: primary key; product_media and
// product_content: product_id+sort_order). Each page runs ONE D1 batch (plus the memoised store context).
// A product with no price in the page currency does not exist in that currency (same rule as /api/products).

export const PAGE_SIZE = 24;
export const SORTS = ["featured", "price_asc", "price_desc", "title"] as const;
export type Sort = (typeof SORTS)[number];

export function parseSort(raw: string | null | undefined): Sort {
  return (SORTS as readonly string[]).includes(raw ?? "") ? (raw as Sort) : "featured";
}

// ---------------------------------------------------------------------------------------------------------------------
// Product cards

interface CardRow {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  tags: string | null;
  featured: number;
  sort_order: number;
  from_amount: number;
  in_stock: number;
  variant_count: number;
  one_variant_id: string | null;
  img_key: string | null;
  img_url: string | null;
  img_alt: string | null;
}

export interface CardSpec {
  where?: string[];
  params?: (string | number)[];
  having?: string;
  havingParams?: (string | number)[];
  orderBy: string;
  limit: number;
}

/** The first image of each product comes from correlated sub-selects on idx_media_product (product_id, sort_order). */
function cardStatement(env: Env, currency: string, spec: CardSpec): D1PreparedStatement {
  const brandId = getBrandId(env);
  const img = (col: string): string =>
    `(SELECT m.${col} FROM product_media m WHERE m.brand_id = p.brand_id AND m.product_id = p.id AND m.kind = 'image' ORDER BY m.sort_order, m.id LIMIT 1)`;
  const where = ["p.brand_id = ?", "p.status = 'active'", ...(spec.where ?? [])];
  const sql =
    "SELECT p.id, p.slug, p.title, p.subtitle, p.tags, p.featured, p.sort_order, " +
    "COALESCE(MIN(CASE WHEN v.in_stock = 1 THEN pr.amount_minor END), MIN(pr.amount_minor)) AS from_amount, MAX(v.in_stock) AS in_stock, COUNT(DISTINCT v.id) AS variant_count, MIN(v.id) AS one_variant_id, " +
    `${img("r2_key")} AS img_key, ${img("external_url")} AS img_url, ${img("alt_text")} AS img_alt ` +
    "FROM products p " +
    "JOIN product_variants v ON v.product_id = p.id AND v.brand_id = p.brand_id " +
    "JOIN variant_prices pr ON pr.variant_id = v.id AND pr.brand_id = v.brand_id AND pr.currency = ? " +
    `WHERE ${where.join(" AND ")} GROUP BY p.id ${spec.having ? `HAVING ${spec.having} ` : ""}ORDER BY ${spec.orderBy} LIMIT ?`;
  return env.DB.prepare(sql).bind(currency, brandId, ...(spec.params ?? []), ...(spec.havingParams ?? []), spec.limit);
}

/** Tags are free text (a JSON array, or separated by commas or new lines). A tag `<name>:<value>` sets something for the storefront. */
function valueFromTags(tags: string | null, name: "badge" | "colou?r"): string | null {
  if (!tags) return null;
  let list: string[];
  const t = tags.trim();
  if (t.startsWith("[")) {
    try {
      const v: unknown = JSON.parse(t);
      list = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      list = [];
    }
  } else {
    list = t.split(/[,\n]/);
  }
  for (const item of list) {
    const m = new RegExp(`^\\s*${name}\\s*:\\s*(.{1,20}?)\\s*$`, "i").exec(item);
    if (m) return m[1]!;
  }
  return null;
}
/** A tag `badge:P1` becomes the card chip "P1". */
export const badgeFromTags = (tags: string | null): string | null => valueFromTags(tags, "badge");
/** A tag `colour:pink` is the product's colour in themes that have product colours. */
export const colourFromTags = (tags: string | null): string | null => valueFromTags(tags, "colou?r")?.toLowerCase() ?? null;

function toCard(r: CardRow): ProductCardView {
  const colour = colourFromTags(r.tags);
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    subtitle: r.subtitle,
    fromAmountMinor: r.from_amount,
    inStock: r.in_stock === 1,
    image: r.img_key || r.img_url ? mediaRef(r.img_key, r.img_url, r.img_alt, r.title) : null,
    badge: badgeFromTags(r.tags),
    quickAddVariantId: r.variant_count === 1 && r.in_stock === 1 ? r.one_variant_id : null,
    ...(colour ? { colour } : {}),
  };
}

function orderFor(sort: Sort): { orderBy: string; kind: "featured" | "price" | "title" } {
  switch (sort) {
    case "price_asc":
      return { orderBy: "from_amount ASC, p.slug ASC", kind: "price" };
    case "price_desc":
      return { orderBy: "from_amount DESC, p.slug ASC", kind: "price" };
    case "title":
      return { orderBy: "p.title COLLATE NOCASE ASC, p.slug ASC", kind: "title" };
    default:
      return { orderBy: "p.featured DESC, p.sort_order ASC, p.slug ASC", kind: "featured" };
  }
}

/** Keyset conditions for the sort, from an opaque cursor. */
function keyset(sort: Sort, cursor: string | null): Pick<CardSpec, "where" | "params" | "having" | "havingParams"> {
  if (!cursor) return {};
  if (sort === "featured") {
    const c = decodeCursor(cursor, 3);
    if (!c || typeof c[0] !== "number" || typeof c[1] !== "number" || typeof c[2] !== "string") return {};
    return { where: ["(p.featured < ? OR (p.featured = ? AND (p.sort_order > ? OR (p.sort_order = ? AND p.slug > ?))))"], params: [c[0], c[0], c[1], c[1], c[2]] };
  }
  if (sort === "title") {
    const c = decodeCursor(cursor, 2);
    if (!c || typeof c[0] !== "string" || typeof c[1] !== "string") return {};
    return { where: ["(p.title COLLATE NOCASE > ? COLLATE NOCASE OR (p.title COLLATE NOCASE = ? COLLATE NOCASE AND p.slug > ?))"], params: [c[0], c[0], c[1]] };
  }
  const c = decodeCursor(cursor, 2);
  if (!c || typeof c[0] !== "number" || typeof c[1] !== "string") return {};
  const cmp = sort === "price_asc" ? ">" : "<";
  return { having: `(from_amount ${cmp} ? OR (from_amount = ? AND p.slug > ?))`, havingParams: [c[0], c[0], c[1]] };
}

function nextCursorFor(sort: Sort, rows: CardRow[]): string | null {
  const last = rows[rows.length - 1];
  if (!last) return null;
  if (sort === "featured") return encodeCursor([last.featured, last.sort_order, last.slug]);
  if (sort === "title") return encodeCursor([last.title, last.slug]);
  return encodeCursor([last.from_amount, last.slug]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Collections

function collectionCountsStatement(env: Env, currency: string): D1PreparedStatement {
  const brandId = getBrandId(env);
  const img = (col: string): string =>
    `(SELECT m.${col} FROM product_media m JOIN products p2 ON p2.id = m.product_id WHERE p2.brand_id = p.brand_id AND p2.collection_id = p.collection_id AND p2.status = 'active' AND m.kind = 'image' ORDER BY p2.sort_order, m.sort_order, m.id LIMIT 1)`;
  return env.DB.prepare(
    `SELECT p.collection_id AS cid, COUNT(DISTINCT p.id) AS n, ${img("r2_key")} AS img_key, ${img("external_url")} AS img_url ` +
      "FROM products p JOIN product_variants v ON v.product_id = p.id AND v.brand_id = p.brand_id " +
      "JOIN variant_prices pr ON pr.variant_id = v.id AND pr.brand_id = v.brand_id AND pr.currency = ? " +
      "WHERE p.brand_id = ? AND p.status = 'active' GROUP BY p.collection_id",
  ).bind(currency, brandId);
}

type CountRow = { cid: string | null; n: number; img_key: string | null; img_url: string | null };

function collectionSummaries(base: StoreBase, counts: CountRow[]): CollectionSummary[] {
  const byId = new Map(counts.filter((c) => c.cid !== null).map((c) => [c.cid!, c]));
  const out: CollectionSummary[] = [];
  for (const c of base.collections) {
    const row = byId.get(c.id);
    if (!row || row.n < 1) continue;
    const key = c.imageR2Key ?? row.img_key;
    out.push({
      slug: c.slug,
      title: c.title,
      descriptionHtml: c.descriptionHtml ? sanitizeHtml(c.descriptionHtml) : null,
      image: key || row.img_url ? mediaRef(key, key ? null : row.img_url, null, c.title) : null,
      productCount: row.n,
    });
  }
  return out;
}

/** Collections that have at least one product priced in `currency`, in admin order. */
export async function listCollectionSummaries(env: Env, base: StoreBase, currency: string): Promise<CollectionSummary[]> {
  const rows = (await collectionCountsStatement(env, currency).all<CountRow>()).results;
  return collectionSummaries(base, rows);
}

function allSummary(base: StoreBase, counts: CountRow[], title = "All products"): CollectionSummary {
  void base;
  return { slug: "all", title, descriptionHtml: null, image: null, productCount: counts.reduce((a, c) => a + c.n, 0) };
}

/** "A. B." without the parts that are empty: a store may not have written its shipping line yet. */
const sentences = (...parts: string[]): string => parts.filter((p) => p.trim() !== "").map((p) => `${p}.`).join(" ");

export async function getCollectionPage(env: Env, base: StoreBase, ctx: SiteContext, slug: string, opts: { sort: Sort; cursor: string | null }): Promise<CollectionData | null> {
  const col = slug === "all" ? null : base.collections.find((c) => c.slug === slug);
  if (slug !== "all" && !col) return null;
  const { orderBy } = orderFor(opts.sort);
  const keyed = keyset(opts.sort, opts.cursor);
  const where = [...(keyed.where ?? []), ...(col ? ["p.collection_id = ?"] : [])];
  const params = [...(keyed.params ?? []), ...(col ? [col.id] : [])];
  const statement = cardStatement(env, ctx.currency, { where, params, ...(keyed.having ? { having: keyed.having, havingParams: keyed.havingParams ?? [] } : {}), orderBy, limit: PAGE_SIZE + 1 });
  const [cardRes, countRes, layoutRes] = await env.DB.batch([statement, collectionCountsStatement(env, ctx.currency), env.DB.prepare("SELECT page_layout_json FROM collections WHERE brand_id = ? AND slug = ?").bind(getBrandId(env), slug)]);
  const rows = (cardRes as D1Result<CardRow>).results;
  const counts = (countRes as D1Result<CountRow>).results;
  const page = rows.slice(0, PAGE_SIZE);
  const summaries = collectionSummaries(base, counts);
  const current = slug === "all" ? allSummary(base, counts) : (summaries.find((s) => s.slug === slug) ?? { slug, title: col!.title, descriptionHtml: col!.descriptionHtml ? sanitizeHtml(col!.descriptionHtml) : null, image: null, productCount: 0 });
  const title = current.title;
  const path = `/collections/${slug}`;
  return {
    meta: {
      title: `${title} | ${ctx.store.name}`,
      description: current.descriptionHtml ? htmlToText(current.descriptionHtml, 160) : sentences(`Shop ${title} at ${ctx.store.name}`, ctx.policy.shipping),
      canonicalUrl: absoluteUrl(ctx, path),
      ...(page[0]?.img_key || page[0]?.img_url ? { image: absolutize(ctx, mediaUrl(ctx, { r2Key: page[0]!.img_key, externalUrl: page[0]!.img_url })) } : {}),
      jsonLd: [breadcrumbLd(ctx, [{ name: "Home", path: "/" }, { name: title, path }])],
      ogType: "website",
    },
    collection: current,
    collections: [allSummary(base, counts), ...summaries],
    products: page.map(toCard),
    nextCursor: rows.length > PAGE_SIZE ? nextCursorFor(opts.sort, page) : null,
    sort: opts.sort,
    layout: (() => {
      const stored = parseStoredLayout(CollectionLayoutSchema, (layoutRes as D1Result<{ page_layout_json: string | null }>).results[0]?.page_layout_json);
      return stored ? viewLayout(stored, base) : null;
    })(),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Home

function mediaOf(m: { r2Key: string | null; externalUrl: string | null; alt: string } | null, fallbackAlt = ""): MediaRef | null {
  return m && (m.r2Key || m.externalUrl) ? mediaRef(m.r2Key, m.externalUrl, m.alt, fallbackAlt) : null;
}

export async function getHomeData(env: Env, base: StoreBase, ctx: SiteContext): Promise<HomeData> {
  const vars = placeholderVars(base);
  const sections = fillPlaceholders(base.blocks.home_sections, vars).sections.filter((s) => s.enabled && (!s.type.startsWith("x_") || base.sectionDefs?.some((d) => `x_${d.id}` === s.type))) as HomeSectionConfig[];

  type Job = { id: string; spec: CardSpec; fallbackAll: boolean };
  const jobs: Job[] = [];
  for (const s of sections) {
    if (s.type === "hero" && s.data.featuredProductSlug) {
      jobs.push({ id: s.id, spec: { where: ["p.slug = ?"], params: [s.data.featuredProductSlug], orderBy: "p.slug ASC", limit: 1 }, fallbackAll: false });
    } else if (s.type === "product_row") {
      const d = s.data;
      const col = d.source === "collection" && d.collectionSlug ? base.collections.find((c) => c.slug === d.collectionSlug) : undefined;
      if (d.source === "collection" && !col) {
        jobs.push({ id: s.id, spec: { where: ["0 = 1"], orderBy: "p.slug", limit: 1 }, fallbackAll: false });
      } else if (d.source === "slugs" && d.productSlugs.length > 0) {
        jobs.push({ id: s.id, spec: { where: [`p.slug IN (${placeholders(d.productSlugs.length)})`], params: d.productSlugs, orderBy: "p.featured DESC, p.sort_order ASC, p.slug ASC", limit: d.limit }, fallbackAll: false });
      } else if (d.source === "collection" && col) {
        jobs.push({ id: s.id, spec: { where: ["p.collection_id = ?"], params: [col.id], orderBy: "p.featured DESC, p.sort_order ASC, p.slug ASC", limit: d.limit }, fallbackAll: false });
      } else if (d.source === "featured") {
        jobs.push({ id: s.id, spec: { where: ["p.featured = 1"], orderBy: "p.sort_order ASC, p.slug ASC", limit: d.limit }, fallbackAll: true });
      } else {
        jobs.push({ id: s.id, spec: { orderBy: "p.featured DESC, p.sort_order ASC, p.slug ASC", limit: d.limit }, fallbackAll: false });
      }
    }
  }
  const results = await env.DB.batch([...jobs.map((j) => cardStatement(env, ctx.currency, j.spec)), collectionCountsStatement(env, ctx.currency)]);
  const productRows: Record<string, ProductCardView[]> = {};
  const needFallback: Job[] = [];
  jobs.forEach((j, i) => {
    const rows = (results[i] as D1Result<CardRow>).results;
    productRows[j.id] = rows.map(toCard);
    if (rows.length === 0 && j.fallbackAll) needFallback.push(j);
  });
  if (needFallback.length > 0) {
    const fb = await env.DB.batch(needFallback.map((j) => cardStatement(env, ctx.currency, { orderBy: "p.sort_order ASC, p.slug ASC", limit: j.spec.limit })));
    needFallback.forEach((j, i) => {
      productRows[j.id] = (fb[i] as D1Result<CardRow>).results.map(toCard);
    });
  }
  const counts = (results[jobs.length] as D1Result<CountRow>).results;
  const summaries = collectionSummaries(base, counts);
  const colSection = sections.find((s) => s.type === "collections");
  const wanted = colSection && colSection.type === "collections" ? colSection.data.slugs : [];
  const collections = wanted.length > 0 ? wanted.map((w) => summaries.find((s) => s.slug === w)).filter((s): s is CollectionSummary => !!s) : summaries;

  const homeSections: HomeSection[] = sections.map((s) => viewThemeSection(s, base.sectionDefs) ?? viewSection(plainWords(s, base), base, vars));
  const hero = sections.find((s) => s.type === "hero");
  const description = hero && hero.type === "hero" && hero.data.body ? hero.data.body : sentences(ctx.store.name, ctx.policy.shipping);
  return {
    meta: {
      title: ctx.store.name,
      description: htmlToText(description, 200),
      canonicalUrl: absoluteUrl(ctx, "/"),
      jsonLd: [organizationLd(ctx, base), websiteLd(ctx)],
      ogType: "website",
    },
    sections: homeSections,
    productRows,
    collections,
  };
}

/** The theme's own opening picture, for a hero without one. A featured product shows its own photograph instead. */
function themePicture(d: { themePicture: boolean; backgroundImage: { r2Key: string | null; externalUrl: string | null } | null; featuredProductSlug: string | null }, base: StoreBase): MediaRef | null {
  const p = base.themed?.picture;
  if (!p || !d.themePicture || d.featuredProductSlug || d.backgroundImage?.r2Key || d.backgroundImage?.externalUrl) return null;
  return { r2Key: `theme/${base.themed!.id}/${p.file}`, externalUrl: null, alt: p.alt, width: p.width, height: p.height };
}

/** Resolves the hero background settings to what the theme draws: mode, the image (image mode only), overlay percent and the effects that are on. */
function heroBackground(d: { backgroundMode: "arcade" | "image" | null; backgroundImage: { r2Key: string | null; externalUrl: string | null; alt: string } | null; backgroundOverlay: number | null; effects: readonly HeroEffect[] | null }) {
  const image = mediaOf(d.backgroundImage, "");
  const mode = d.backgroundMode ?? (image ? "image" : "arcade");
  return {
    backgroundMode: mode,
    backgroundImage: mode === "image" ? image : null,
    backgroundOverlay: d.backgroundOverlay ?? DEFAULT_HERO_OVERLAY,
    effects: [...(d.effects ?? DEFAULT_HERO_EFFECTS)],
  };
}

/** The saved section list of a designed page (kind "page"), ready for the theme; null when the page has none (it shows its Markdown text). */
export function viewStaticPageLayout(json: string | null | undefined, base: StoreBase): PageSectionView[] | null {
  const stored = parseStoredLayout(StaticPageLayoutSchema, json);
  return stored ? viewLayout(stored, base) : null;
}

const GENERIC_LAYOUT_TYPES = new Set(["header", "text", "feature", "email_signup", "faq", "delivery_steps"]);
/**
 * Turns a saved page layout into what the theme reads: placeholders filled, hidden sections dropped, and the generic sections
 * (text, feature, email signup, FAQ, delivery steps) shaped exactly like the same sections on the homepage.
 */
export function viewLayout(layout: { sections: { id: string; type: string; enabled: boolean; data: unknown }[] }, base: StoreBase): PageSectionView[] {
  const vars = placeholderVars(base);
  return (fillPlaceholders(layout, vars).sections as { id: string; type: string; enabled: boolean; data: Record<string, unknown> }[])
    .filter((s) => s.enabled)
    .flatMap((s): PageSectionView[] => {
      if (!s.type.startsWith("x_")) return [viewBuiltIn(plainWords(s, base))];
      const own = viewThemeSection(s, base.sectionDefs);
      return own ? [own] : [];
    });
  function viewBuiltIn(s: { id: string; type: string; enabled: boolean; data: Record<string, unknown> }): PageSectionView {
    return (GENERIC_LAYOUT_TYPES.has(s.type) ? (viewSection(s as unknown as HomeSectionConfig, base, vars) as PageSectionView) : { id: s.id, type: s.type, data: { ...s.data } });
  }
}

/** Default words of the first store's own design. Its theme (without a manifest) still draws them; every other theme gets the plain ones. */
const PLAIN: Record<string, Record<string, string>> = {
  kicker: { "LEVEL SELECT": "", "QUEST LOG": "", OVERVIEW: "", STATS: "", HELP: "", "NEXT LEVEL": "" },
  title: { "POWER-UPS INCLUDED": "" },
  buttonLabel: { "SIGN ME UP": "Sign up" },
  emptyTitle: { "NO LOOT HERE YET": "Nothing here yet" },
  signupTitle: { "PRESS F FOR EARLY ACCESS": "Get updates" },
};
function plainWords<S extends { data: unknown }>(s: S, base: StoreBase): S {
  if (!base.themed) return s;
  const data = { ...(s.data as Record<string, unknown>) };
  for (const [key, words] of Object.entries(PLAIN)) { const v = data[key]; if (typeof v === "string" && Object.hasOwn(words, v)) data[key] = words[v]; }
  return { ...s, data };
}

/** Normalises one configured section into the `data` the theme reads: defaults filled, markdown rendered, media as `MediaRef`, and the theme's key names added next to the schema's. */
function viewSection(s: HomeSectionConfig, base: StoreBase, vars: Record<string, string>): HomeSection {
  switch (s.type) {
    case "hero": {
      const d = s.data;
      const alt = d.headline.replace(/\n/g, " ");
      return {
        id: s.id,
        type: "hero",
        data: {
          ...d,
          image: mediaOf(d.image, alt) ?? themePicture(d, base),
          ...heroBackground(d),
          sticker: d.sticker ?? d.badgeText ?? undefined,
          ...(d.featuredProductSlug ? { priceTag: { product: d.featuredProductSlug, ...(d.priceLabel ? { label: d.priceLabel } : {}) } } : {}),
        },
      };
    }
    case "trust_strip":
      return { id: s.id, type: "trust_strip", data: { title: s.data.title ?? base.blocks.trust_strip.title, items: fillPlaceholders(base.blocks.trust_strip.items, vars) } };
    case "product_row":
      return { id: s.id, type: "product_row", data: { ...s.data, ...(s.data.cta ? { ctaLabel: s.data.cta.label, ctaUrl: s.data.cta.url } : {}), ...(s.data.layout ? { layout: s.data.layout } : {}) } };
    case "feature": {
      const d = s.data;
      return {
        id: s.id,
        type: "feature",
        data: {
          ...d,
          videoUrl: d.videoUrl ?? (d.youtubeId ? `https://www.youtube.com/watch?v=${d.youtubeId}` : undefined),
          bodyHtml: d.bodyHtml ? sanitizeHtml(d.bodyHtml) : renderMarkdown(d.body),
          image: mediaOf(d.image, d.title),
          poster: mediaOf(d.poster, d.title),
          videoFile: d.videoFile?.r2Key ? mediaOf(d.videoFile, d.title) : null,
        },
      };
    }
    case "header":
      return { id: s.id, type: "header", data: { ...s.data, bodyHtml: s.data.bodyHtml ? sanitizeHtml(s.data.bodyHtml) : "" } };
    case "email_signup":
      return { id: s.id, type: "email_signup", data: { ...s.data, button: s.data.buttonLabel, ...(s.data.successText ? { ok: s.data.successText } : {}), ...(s.data.errorText ? { err: s.data.errorText } : {}) } };
    case "faq":
      return { id: s.id, type: "faq", data: { ...s.data, items: s.data.items.map((i) => ({ question: i.question, answer: i.answer, answerHtml: renderMarkdown(i.answer) })) } };
    case "text":
      return { id: s.id, type: "text", data: { ...s.data, bodyHtml: renderMarkdown(s.data.body) } };
    default:
      return { id: s.id, type: s.type, data: { ...s.data } };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Product page

interface ProductRow {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  description_html: string;
  specs_json: string | null;
  highlights_json: string | null;
  delivery_note: string | null;
  page_layout_json: string | null;
  seo_title: string | null;
  seo_description: string | null;
  col_slug: string | null;
  col_title: string | null;
  tags: string | null;
  requires_shipping: number;
  gift_card: number;
  files_json: string | null;
}

interface VariantRow extends StockRow {
  id: string;
  sku: string;
  title: string;
  option1_name: string | null;
  option1_value: string | null;
  option2_name: string | null;
  option2_value: string | null;
  amount_minor: number;
}

function parseSpecs(json: string | null): { label: string; value: string }[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is { label: unknown; value: unknown } => !!x && typeof x === "object")
      .map((x) => ({ label: String(x.label ?? "").trim(), value: String(x.value ?? "").trim() }))
      .filter((x) => x.label !== "" && x.value !== "");
  } catch {
    return [];
  }
}

function parseHighlights(json: string | null): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : typeof x === "object" && x && "text" in x ? String((x as { text: unknown }).text) : "")).map((s) => s.trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export async function getProductPage(env: Env, base: StoreBase, ctx: SiteContext, slug: string, draft?: { layout?: Parameters<typeof viewLayout>[0]; anyStatus?: boolean }): Promise<ProductPageData | null> {
  if (!/^[a-z0-9][a-z0-9-]{0,99}$/.test(slug)) return null;
  const brandId = getBrandId(env);
  const live = draft?.anyStatus ? "" : " AND status = 'active'"; // the admin's preview may show a draft product; a visitor never can
  const pid = `(SELECT id FROM products WHERE brand_id = ? AND slug = ?${live})`;
  const relatedJson = `(SELECT CASE WHEN json_valid(related_json) THEN related_json ELSE '[]' END FROM products WHERE brand_id = ? AND slug = ?${live})`;
  const [prodRes, varRes, mediaRes, contentRes, relRes, sibRes] = await env.DB.batch([
    env.DB.prepare(
      "SELECT p.id, p.slug, p.title, p.subtitle, p.description_html, p.specs_json, p.highlights_json, p.delivery_note, p.page_layout_json, p.seo_title, p.seo_description, p.tags, c.slug AS col_slug, c.title AS col_title, p.requires_shipping, p.gift_card, " +
        // The files of a digital product, read with the product: no query of their own, and none of this for a product that is posted.
        "CASE WHEN p.requires_shipping = 0 THEN (SELECT json_group_array(json_object('n', f.name, 's', f.size_bytes, 'v', f.variant_id)) FROM product_files f " +
        "WHERE f.brand_id = p.brand_id AND f.product_id = p.id AND f.state = 'ready' AND f.removed_at IS NULL) END AS files_json " +
        "FROM products p LEFT JOIN collections c ON c.id = p.collection_id AND c.brand_id = p.brand_id AND c.active = 1 WHERE p.brand_id = ? AND p.slug = ?" + live.replace("status", "p.status"),
    ).bind(brandId, slug),
    env.DB.prepare(
      `SELECT v.id, v.sku, v.title, v.option1_name, v.option1_value, v.option2_name, v.option2_value, ${STOCK_COLUMNS}, pr.amount_minor ` +
        "FROM product_variants v JOIN variant_prices pr ON pr.variant_id = v.id AND pr.brand_id = v.brand_id AND pr.currency = ? " +
        `WHERE v.brand_id = ? AND v.product_id = ${pid} ORDER BY v.sort_order, v.sku`,
    ).bind(ctx.currency, brandId, brandId, slug),
    env.DB.prepare(`SELECT kind, r2_key, external_url, alt_text, variant_id, poster_r2_key FROM product_media WHERE brand_id = ? AND product_id = ${pid} ORDER BY sort_order, id LIMIT 50`).bind(brandId, brandId, slug),
    env.DB.prepare(`SELECT kind, title, body_html FROM product_content WHERE brand_id = ? AND product_id = ${pid} AND kind IN ('faq','in_box','accordion') ORDER BY kind, sort_order, id LIMIT 100`).bind(brandId, brandId, slug),
    cardStatement(env, ctx.currency, {
      where: ["p.slug <> ?", `(p.slug IN (SELECT value FROM json_each(${relatedJson})) OR p.id IN (SELECT value FROM json_each(${relatedJson})))`],
      params: [slug, brandId, slug, brandId, slug],
      orderBy: "p.featured DESC, p.sort_order ASC, p.slug ASC",
      limit: 4,
    }),
    cardStatement(env, ctx.currency, {
      where: ["p.slug <> ?", `p.collection_id = (SELECT collection_id FROM products WHERE brand_id = ? AND slug = ?${live})`],
      params: [slug, brandId, slug],
      orderBy: "p.featured DESC, p.sort_order ASC, p.slug ASC",
      limit: 4,
    }),
  ]);

  const p = (prodRes as D1Result<ProductRow>).results[0];
  if (!p) return null;
  const variantRows = (varRes as D1Result<VariantRow>).results;
  if (variantRows.length === 0) return null; // not sold in this currency
  const mediaRows = (mediaRes as D1Result<{ kind: string; r2_key: string | null; external_url: string | null; alt_text: string | null; variant_id: string | null; poster_r2_key: string | null }>).results;
  const contentRows = (contentRes as D1Result<{ kind: string; title: string; body_html: string }>).results;
  const related = (relRes as D1Result<CardRow>).results;
  const siblings = (sibRes as D1Result<CardRow>).results;

  const variants: VariantView[] = variantRows.map((v) => ({
    id: v.id,
    sku: v.sku,
    title: v.title,
    options: [
      ...(v.option1_name && v.option1_value ? [{ name: v.option1_name, value: v.option1_value }] : []),
      ...(v.option2_name && v.option2_value ? [{ name: v.option2_name, value: v.option2_value }] : []),
    ],
    ...shopperStock(v, base.stock, MAX_QUANTITY_PER_LINE),
    amountMinor: v.amount_minor,
  }));
  const groups = new Map<string, string[]>();
  for (const v of variants) for (const o of v.options) groups.set(o.name, [...new Set([...(groups.get(o.name) ?? []), o.value])]);

  const media: ProductPageData["media"] = mediaRows.map((m, i) => {
    const kind = m.kind === "video_r2" || m.kind === "video_youtube" ? m.kind : "image";
    const youtubeId = kind === "video_youtube" && m.external_url ? parseYouTubeId(m.external_url) : null;
    const ref = mediaRef(m.r2_key, kind === "video_youtube" ? null : m.external_url, m.alt_text, `${p.title} (${i + 1})`);
    const poster = kind === "video_r2" && m.poster_r2_key ? mediaRef(m.poster_r2_key, null, m.alt_text, `${p.title} (${i + 1})`) : null;
    return { ...ref, kind, variantId: m.variant_id, youtubeId, poster };
  });

  // The product's own page layout (null = the built-in order). Text placeholders are filled like the homepage's.
  const stored = draft?.layout ?? parseStoredLayout(ProductLayoutSchema, p.page_layout_json);
  const digital = p.requires_shipping === 0;
  const colour = colourFromTags(p.tags);
  // "How delivery works" says nothing true about a file.
  const layout = stored ? viewLayout(stored, base).filter((s) => !digital || s.type !== "delivery_steps") : null;
  const relatedBySection: Record<string, ProductCardView[]> = {};
  const picked = (layout ?? []).filter((s) => s.type === "p_related" && s.data["source"] === "slugs") as unknown as { id: string; data: { slugs: string[] } }[];
  if (picked.length > 0) {
    const all = [...new Set(picked.flatMap((s) => s.data.slugs))].slice(0, 12);
    if (all.length > 0) {
      const rows = (await cardStatement(env, ctx.currency, { where: ["p.slug <> ?", `p.slug IN (${placeholders(all.length)})`], params: [slug, ...all], orderBy: "p.slug ASC", limit: 12 }).all<CardRow>()).results;
      const bySlug = new Map(rows.map((r) => [r.slug, toCard(r)]));
      for (const s of picked) relatedBySection[s.id] = s.data.slugs.map((x) => bySlug.get(x)).filter((c): c is ProductCardView => !!c);
    }
  }

  const of = (kind: string) => contentRows.filter((c) => c.kind === kind).map((c) => ({ title: c.title, bodyHtml: sanitizeHtml(c.body_html) }));
  const descriptionHtml = sanitizeHtml(p.description_html);
  const path = `/products/${p.slug}`;
  const images = media.filter((m) => m.kind === "image").map((m) => absolutize(ctx, mediaUrl(ctx, m))).filter(Boolean);
  const description = (p.seo_description ?? "").trim() || htmlToText(descriptionHtml, 160) || `${p.title} at ${ctx.store.name}.`;
  const ld = productLd(ctx, { slug: p.slug, title: p.title, description: htmlToText(descriptionHtml, 5000), images, variants, ...(digital ? { digital } : {}) });
  const trail = [{ name: "Home", path: "/" }, ...(p.col_slug && p.col_title ? [{ name: p.col_title, path: `/collections/${p.col_slug}` }] : []), { name: p.title, path }];

  return {
    meta: {
      title: (p.seo_title ?? "").trim() || `${p.title} | ${ctx.store.name}`,
      description,
      canonicalUrl: absoluteUrl(ctx, path),
      ...(images[0] ? { image: images[0] } : {}),
      jsonLd: [...(ld ? [ld] : []), breadcrumbLd(ctx, trail)],
      ogType: "product",
    },
    product: {
      id: p.id,
      slug: p.slug,
      title: p.title,
      subtitle: p.subtitle,
      descriptionHtml,
      specs: parseSpecs(p.specs_json),
      highlights: parseHighlights(p.highlights_json),
      deliveryNote: p.delivery_note,
      collection: p.col_slug && p.col_title ? { slug: p.col_slug, title: p.col_title } : null,
      ...(colour ? { colour } : {}),
    },
    variants,
    optionGroups: [...groups.entries()].map(([name, values]) => ({ name, values })),
    media,
    content: { faq: of("faq"), inBox: of("in_box"), accordion: of("accordion") },
    related: (related.length > 0 ? related : siblings).map(toCard),
    layout,
    relatedBySection,
    ...(digital ? { digital: { files: digitalFiles(p.files_json), ...(p.gift_card === 1 ? { giftCard: true as const } : {}) } } : {}),
  };
}

function digitalFiles(json: string | null): NonNullable<ProductPageData["digital"]>["files"] {
  const rows = JSON.parse(json ?? "[]") as { n: string; s: number; v: string | null }[];
  return rows.map((f) => ({ type: fileType(f.n), sizeBytes: f.s, variantId: f.v }));
}
