import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { requireAsset } from "./media-admin.ts";
import { type Actor, assertSameSet, auditStatement, bumpVersion, hasMarker, mediaUrlFor, newId, notFound, parseYouTubeId, reorderStatement, requireProduct, runBatch, unconfirmedClaims, youtubeUrl } from "./products-common.ts";
import { sanitizeHtml } from "./products-html.ts";

// Product media (links from a product to library assets, an https image, or a YouTube video) and product content (FAQ, in the box, accordion).

export const MAX_MEDIA_PER_PRODUCT = 30;
export const MAX_CONTENT_PER_KIND = 20;
export const CONTENT_KINDS = ["faq", "in_box", "accordion"] as const;

export interface ProductMediaView {
  id: string;
  kind: "image" | "video_r2" | "video_youtube";
  r2Key: string | null;
  externalUrl: string | null;
  url: string | null;
  /** Thumbnail of a video_r2 item (a library image), or null. */
  posterR2Key: string | null;
  posterUrl: string | null;
  youtubeId: string | null;
  altText: string | null;
  sortOrder: number;
  variantId: string | null;
}

interface MediaRow {
  id: string;
  kind: string;
  r2_key: string | null;
  external_url: string | null;
  alt_text: string | null;
  sort_order: number;
  variant_id: string | null;
  poster_r2_key: string | null;
}

export function toMediaView(env: Env, r: MediaRow): ProductMediaView {
  const kind = r.kind === "video_r2" || r.kind === "video_youtube" ? r.kind : "image";
  return {
    id: r.id, kind, r2Key: r.r2_key, externalUrl: r.external_url,
    url: kind === "video_youtube" ? null : (r.external_url ?? mediaUrlFor(env, r.r2_key)),
    posterR2Key: kind === "video_r2" ? r.poster_r2_key : null,
    posterUrl: kind === "video_r2" ? mediaUrlFor(env, r.poster_r2_key) : null,
    youtubeId: kind === "video_youtube" && r.external_url ? parseYouTubeId(r.external_url) : null,
    altText: r.alt_text, sortOrder: r.sort_order, variantId: r.variant_id,
  };
}

const MEDIA_COLS = "id, kind, r2_key, external_url, alt_text, sort_order, variant_id, poster_r2_key";

export async function loadProductMedia(env: Env, brandId: number, productId: string): Promise<ProductMediaView[]> {
  const rows = (await env.DB.prepare(`SELECT ${MEDIA_COLS} FROM product_media WHERE brand_id = ? AND product_id = ? ORDER BY sort_order, id LIMIT ${MAX_MEDIA_PER_PRODUCT + 20}`).bind(brandId, productId).all<MediaRow>()).results;
  return rows.map((r) => toMediaView(env, r));
}

const AddMedia = z.strictObject({
  r2Key: z.string().min(1).max(300).optional(),
  externalUrl: z.string().trim().max(500).optional(),
  youtube: z.string().trim().min(1).max(300).optional(),
  kind: z.enum(["image", "video_r2", "video_youtube"]).optional(),
  altText: z.string().trim().min(1, "alt text is required").max(300),
  variantId: z.string().min(1).max(120).nullable().optional(),
  /** Thumbnail for a video_r2 item: a library image. The admin makes one from a video frame; it can be replaced by an upload. */
  posterR2Key: z.string().min(1).max(300).nullable().optional(),
});

async function checkVariant(env: Env, brandId: number, productId: string, variantId: string | null | undefined): Promise<void> {
  if (!variantId) return;
  const hit = await env.DB.prepare("SELECT 1 AS ok FROM product_variants WHERE brand_id = ? AND product_id = ? AND id = ?").bind(brandId, productId, variantId).first();
  if (!hit) throw new ServiceError("variant_not_in_product", "that variant does not belong to this product", 400);
}

export async function addProductMedia(env: Env, actor: Actor, productId: string, raw: unknown): Promise<ProductMediaView> {
  const input = AddMedia.parse(raw);
  const brandId = getBrandId(env);
  const product = await requireProduct(env, productId);
  const sources = [input.r2Key, input.externalUrl, input.youtube].filter((v) => v !== undefined).length;
  if (sources !== 1) throw new ServiceError("invalid_input", "send exactly one of r2Key, externalUrl or youtube", 400);
  const count = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(MAX(sort_order), -1) AS m FROM product_media WHERE brand_id = ? AND product_id = ?").bind(brandId, productId).first<{ n: number; m: number }>();
  if ((count?.n ?? 0) >= MAX_MEDIA_PER_PRODUCT) throw new ServiceError("too_many_media", `a product can have at most ${MAX_MEDIA_PER_PRODUCT} media items`, 409);
  await checkVariant(env, brandId, productId, input.variantId);
  if (product.status === "active" && hasMarker(input.altText)) throw unconfirmedClaims("alt text");

  let kind: "image" | "video_r2" | "video_youtube";
  let r2Key: string | null = null;
  let externalUrl: string | null = null;
  if (input.youtube !== undefined) {
    const id = parseYouTubeId(input.youtube);
    if (!id) throw new ServiceError("invalid_youtube", "could not find a YouTube video id in that link", 400);
    kind = "video_youtube";
    externalUrl = youtubeUrl(id);
  } else if (input.r2Key !== undefined) {
    const asset = await requireAsset(env, brandId, input.r2Key, input.kind === "video_r2" ? "video" : input.kind === "image" ? "image" : (await libraryKind(env, brandId, input.r2Key)));
    kind = asset.kind === "video" ? "video_r2" : "image";
    r2Key = asset.r2Key;
  } else {
    if (!/^https:\/\//i.test(input.externalUrl ?? "")) throw new ServiceError("invalid_input", "externalUrl must be an https:// image link", 400);
    kind = "image";
    externalUrl = input.externalUrl!;
  }
  if (input.kind && input.kind !== kind) throw new ServiceError("invalid_input", `kind ${input.kind} does not match the media (${kind})`, 400);
  const posterR2Key = await resolvePoster(env, brandId, kind, input.posterR2Key);

  const id = newId("pmd");
  await runBatch(env, [
    env.DB.prepare("INSERT INTO product_media (id, brand_id, product_id, kind, r2_key, external_url, alt_text, sort_order, variant_id, poster_r2_key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(
      id, brandId, productId, kind, r2Key, externalUrl, input.altText, (count?.m ?? -1) + 1, input.variantId ?? null, posterR2Key,
    ),
    env.DB.prepare("UPDATE products SET updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, productId),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_media.add", "product_media", id, { productId, kind, r2Key, externalUrl }),
  ]);
  const row = await env.DB.prepare(`SELECT ${MEDIA_COLS} FROM product_media WHERE brand_id = ? AND id = ?`).bind(brandId, id).first<MediaRow>();
  return toMediaView(env, row!);
}

/** A poster is only valid on an uploaded video, and must be an image in the library. Returns the key to store (or null). */
async function resolvePoster(env: Env, brandId: number, kind: string, key: string | null | undefined): Promise<string | null> {
  if (key === undefined || key === null) return null;
  if (kind !== "video_r2") throw new ServiceError("invalid_input", "a thumbnail (posterR2Key) only applies to an uploaded video", 400);
  return (await requireAsset(env, brandId, key, "image")).r2Key;
}

async function libraryKind(env: Env, brandId: number, key: string): Promise<"image" | "video"> {
  const row = await env.DB.prepare("SELECT kind FROM media_assets WHERE brand_id = ? AND r2_key = ?").bind(brandId, key).first<{ kind: string }>();
  if (!row) throw new ServiceError("asset_not_found", `"${key}" is not in the media library (upload it first)`, 400);
  return row.kind === "video" ? "video" : "image";
}

export async function updateProductMedia(env: Env, actor: Actor, productId: string, mediaId: string, raw: unknown): Promise<ProductMediaView> {
  const input = z.strictObject({ altText: z.string().trim().min(1, "alt text is required").max(300).optional(), variantId: z.string().min(1).max(120).nullable().optional(), posterR2Key: z.string().min(1).max(300).nullable().optional() }).parse(raw);
  const brandId = getBrandId(env);
  const product = await requireProduct(env, productId);
  const prior = await env.DB.prepare(`SELECT ${MEDIA_COLS} FROM product_media WHERE brand_id = ? AND product_id = ? AND id = ?`).bind(brandId, productId, mediaId).first<MediaRow>();
  if (!prior) throw notFound("media item");
  await checkVariant(env, brandId, productId, input.variantId);
  const alt = input.altText ?? prior.alt_text;
  if (product.status === "active" && hasMarker(alt)) throw unconfirmedClaims("alt text");
  const variantId = input.variantId === undefined ? prior.variant_id : input.variantId;
  const posterR2Key = input.posterR2Key === undefined ? prior.poster_r2_key : await resolvePoster(env, brandId, prior.kind, input.posterR2Key);
  await runBatch(env, [
    env.DB.prepare("UPDATE product_media SET alt_text = ?, variant_id = ?, poster_r2_key = ? WHERE brand_id = ? AND product_id = ? AND id = ?").bind(alt, variantId, posterR2Key, brandId, productId, mediaId),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_media.update", "product_media", mediaId, { productId, alt: alt !== prior.alt_text ? { from: prior.alt_text, to: alt } : undefined, variantId: variantId !== prior.variant_id ? { from: prior.variant_id, to: variantId } : undefined }),
  ]);
  return toMediaView(env, { ...prior, alt_text: alt, variant_id: variantId, poster_r2_key: posterR2Key });
}

export async function deleteProductMedia(env: Env, actor: Actor, productId: string, mediaId: string): Promise<{ ok: true }> {
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const prior = await env.DB.prepare("SELECT id, r2_key FROM product_media WHERE brand_id = ? AND product_id = ? AND id = ?").bind(brandId, productId, mediaId).first<{ id: string; r2_key: string | null }>();
  if (!prior) throw notFound("media item");
  await runBatch(env, [
    env.DB.prepare("DELETE FROM product_media WHERE brand_id = ? AND product_id = ? AND id = ?").bind(brandId, productId, mediaId),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_media.delete", "product_media", mediaId, { productId, r2Key: prior.r2_key }),
  ]);
  return { ok: true };
}

export async function reorderProductMedia(env: Env, actor: Actor, productId: string, raw: unknown): Promise<{ ok: true }> {
  const { ids } = z.strictObject({ ids: z.array(z.string().min(1).max(120)).min(1).max(MAX_MEDIA_PER_PRODUCT) }).parse(raw);
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const existing = (await env.DB.prepare("SELECT id FROM product_media WHERE brand_id = ? AND product_id = ? LIMIT 60").bind(brandId, productId).all<{ id: string }>()).results.map((r) => r.id);
  assertSameSet(ids, existing, "media");
  await runBatch(env, [
    reorderStatement(env, "product_media", brandId, ids, { sql: "product_id = ?", params: [productId] }),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_media.reorder", "products", productId, { ids }),
  ]);
  return { ok: true };
}

// ------------------------------------------------------------------ content (FAQ, in the box, accordion)

export interface ContentView {
  id: string;
  kind: string;
  title: string;
  bodyHtml: string;
  sortOrder: number;
}

interface ContentRow {
  id: string;
  kind: string;
  title: string;
  body_html: string;
  sort_order: number;
}

const toContent = (r: ContentRow): ContentView => ({ id: r.id, kind: r.kind, title: r.title, bodyHtml: r.body_html, sortOrder: r.sort_order });

export async function loadProductContent(env: Env, brandId: number, productId: string): Promise<{ faq: ContentView[]; inBox: ContentView[]; accordion: ContentView[] }> {
  const rows = (
    await env.DB.prepare("SELECT id, kind, title, body_html, sort_order FROM product_content WHERE brand_id = ? AND product_id = ? AND kind IN ('faq','in_box','accordion') ORDER BY kind, sort_order, id LIMIT 100")
      .bind(brandId, productId)
      .all<ContentRow>()
  ).results;
  return { faq: rows.filter((r) => r.kind === "faq").map(toContent), inBox: rows.filter((r) => r.kind === "in_box").map(toContent), accordion: rows.filter((r) => r.kind === "accordion").map(toContent) };
}

const ContentCreate = z.strictObject({ kind: z.enum(CONTENT_KINDS), title: z.string().trim().min(1).max(200), bodyHtml: z.string().max(8000) });
const ContentUpdate = z.strictObject({ title: z.string().trim().min(1).max(200).optional(), bodyHtml: z.string().max(8000).optional() });

export async function addContent(env: Env, actor: Actor, productId: string, raw: unknown): Promise<ContentView> {
  const input = ContentCreate.parse(raw);
  const brandId = getBrandId(env);
  const product = await requireProduct(env, productId);
  const body = sanitizeHtml(input.bodyHtml);
  if (product.status === "active" && hasMarker(input.title, body)) throw unconfirmedClaims("product content");
  const count = await env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(MAX(sort_order), -1) AS m FROM product_content WHERE brand_id = ? AND product_id = ? AND kind = ?").bind(brandId, productId, input.kind).first<{ n: number; m: number }>();
  if ((count?.n ?? 0) >= MAX_CONTENT_PER_KIND) throw new ServiceError("too_many_items", `at most ${MAX_CONTENT_PER_KIND} items per kind`, 409);
  const id = newId("pct");
  await runBatch(env, [
    env.DB.prepare("INSERT INTO product_content (id, brand_id, product_id, kind, title, body_html, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, brandId, productId, input.kind, input.title, body, (count?.m ?? -1) + 1),
    env.DB.prepare("UPDATE products SET updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, productId),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_content.add", "product_content", id, { productId, kind: input.kind, title: input.title }),
  ]);
  return { id, kind: input.kind, title: input.title, bodyHtml: body, sortOrder: (count?.m ?? -1) + 1 };
}

export async function updateContent(env: Env, actor: Actor, productId: string, contentId: string, raw: unknown): Promise<ContentView> {
  const input = ContentUpdate.parse(raw);
  const brandId = getBrandId(env);
  const product = await requireProduct(env, productId);
  const prior = await env.DB.prepare("SELECT id, kind, title, body_html, sort_order FROM product_content WHERE brand_id = ? AND product_id = ? AND id = ?").bind(brandId, productId, contentId).first<ContentRow>();
  if (!prior) throw notFound("content item");
  const title = input.title ?? prior.title;
  const body = input.bodyHtml === undefined ? prior.body_html : sanitizeHtml(input.bodyHtml);
  if (product.status === "active" && hasMarker(title, body)) throw unconfirmedClaims("product content");
  await runBatch(env, [
    env.DB.prepare("UPDATE product_content SET title = ?, body_html = ? WHERE brand_id = ? AND product_id = ? AND id = ?").bind(title, body, brandId, productId, contentId),
    env.DB.prepare("UPDATE products SET updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, productId),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_content.update", "product_content", contentId, { productId, title: title !== prior.title ? { from: prior.title, to: title } : undefined, body: body !== prior.body_html ? "changed" : undefined }),
  ]);
  return toContent({ ...prior, title, body_html: body });
}

export async function deleteContent(env: Env, actor: Actor, productId: string, contentId: string): Promise<{ ok: true }> {
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const prior = await env.DB.prepare("SELECT id, kind FROM product_content WHERE brand_id = ? AND product_id = ? AND id = ?").bind(brandId, productId, contentId).first<{ id: string; kind: string }>();
  if (!prior) throw notFound("content item");
  await runBatch(env, [
    env.DB.prepare("DELETE FROM product_content WHERE brand_id = ? AND product_id = ? AND id = ?").bind(brandId, productId, contentId),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_content.delete", "product_content", contentId, { productId, kind: prior.kind }),
  ]);
  return { ok: true };
}

export async function reorderContent(env: Env, actor: Actor, productId: string, raw: unknown): Promise<{ ok: true }> {
  const { kind, ids } = z.strictObject({ kind: z.enum(CONTENT_KINDS), ids: z.array(z.string().min(1).max(120)).min(1).max(MAX_CONTENT_PER_KIND) }).parse(raw);
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const existing = (await env.DB.prepare("SELECT id FROM product_content WHERE brand_id = ? AND product_id = ? AND kind = ? LIMIT 50").bind(brandId, productId, kind).all<{ id: string }>()).results.map((r) => r.id);
  assertSameSet(ids, existing, "content items");
  await runBatch(env, [
    reorderStatement(env, "product_content", brandId, ids, { sql: "product_id = ? AND kind = ?", params: [productId, kind] }),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "product_content.reorder", "products", productId, { kind, ids }),
  ]);
  return { ok: true };
}
