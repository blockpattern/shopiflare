import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { type Actor, auditStatement, decodeCursor, encodeCursor, mediaUrlFor, notFound, runBatch } from "./products-common.ts";

// Media library: the admin uploads files to R2 (images are already resized and converted to WebP in the browser; the Worker
// never decodes images), and `media_assets` indexes them so listing never touches the bucket. Product media, feature block items,
// collections, the logo and content blocks reference assets by `r2_key`.
// Request size limit for the Worker plan: VERIFY (docs/verify.md) before raising the 50 MB video cap.

export const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;

interface TypeInfo {
  ext: string;
  kind: "image" | "video";
  max: number;
}
export const ALLOWED_TYPES: Record<string, TypeInfo> = {
  "image/webp": { ext: "webp", kind: "image", max: IMAGE_MAX_BYTES },
  "image/jpeg": { ext: "jpg", kind: "image", max: IMAGE_MAX_BYTES },
  "image/png": { ext: "png", kind: "image", max: IMAGE_MAX_BYTES },
  "image/avif": { ext: "avif", kind: "image", max: IMAGE_MAX_BYTES },
  "video/mp4": { ext: "mp4", kind: "video", max: VIDEO_MAX_BYTES },
};

const ascii = (b: Uint8Array, from: number, to: number): string => String.fromCharCode(...b.slice(from, to));

/** True when the first bytes match the declared type (a renamed .exe must not be stored as image/webp). */
export function magicMatches(contentType: string, b: Uint8Array): boolean {
  switch (contentType) {
    case "image/webp":
      return b.length >= 12 && ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP";
    case "image/jpeg":
      return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/png":
      return b.length >= 8 && b[0] === 0x89 && ascii(b, 1, 4) === "PNG" && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a;
    case "image/avif":
      return b.length >= 12 && ascii(b, 4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(b, 8, 12));
    case "video/mp4":
      return b.length >= 12 && ascii(b, 4, 8) === "ftyp";
    default:
      return false;
  }
}

export interface AssetView {
  id: string;
  r2Key: string;
  key: string;
  url: string;
  kind: "image" | "video";
  contentType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  altText: string | null;
  originalName: string | null;
  uploadedBy: string;
  createdAt: string;
  usedBy: number;
}

interface AssetRow {
  id: string;
  r2_key: string;
  kind: string;
  content_type: string;
  bytes: number;
  width: number | null;
  height: number | null;
  alt_text: string | null;
  original_name: string | null;
  uploaded_by: string;
  created_at: string;
  used_by?: number;
  rid?: number;
}

const toAsset = (env: Env, r: AssetRow): AssetView => ({
  id: r.id, r2Key: r.r2_key, key: r.r2_key, url: mediaUrlFor(env, r.r2_key) ?? "", kind: r.kind === "video" ? "video" : "image",
  contentType: r.content_type, bytes: r.bytes, width: r.width, height: r.height, altText: r.alt_text, originalName: r.original_name,
  uploadedBy: r.uploaded_by, createdAt: r.created_at, usedBy: r.used_by ?? 0,
});

// "used by" counts: every table that stores an R2 key, plus JSON/markdown content that may embed it.
const USED_BY_SQL =
  "((SELECT COUNT(*) FROM product_media x WHERE x.brand_id = m.brand_id AND x.r2_key = m.r2_key) + " +
  "(SELECT COUNT(*) FROM product_media x WHERE x.brand_id = m.brand_id AND x.poster_r2_key = m.r2_key) + " +
  "(SELECT COUNT(*) FROM collections x WHERE x.brand_id = m.brand_id AND x.image_r2_key = m.r2_key) + " +
  "(SELECT COUNT(*) FROM brands x WHERE x.id = m.brand_id AND (x.logo_r2_key = m.r2_key OR x.admin_logo_r2_key = m.r2_key)) + " +
  "(SELECT COUNT(*) FROM content_blocks x WHERE x.brand_id = m.brand_id AND instr(x.value_json, m.r2_key) > 0) + " +
  "(SELECT COUNT(*) FROM pages x WHERE x.brand_id = m.brand_id AND instr(x.body_md, m.r2_key) > 0))";

const ASSET_COLS = "m.id, m.r2_key, m.kind, m.content_type, m.bytes, m.width, m.height, m.alt_text, m.original_name, m.uploaded_by, m.created_at";

export async function getAssetByKey(env: Env, brandId: number, r2Key: string): Promise<AssetView | null> {
  const row = await env.DB.prepare(`SELECT ${ASSET_COLS} FROM media_assets m WHERE m.brand_id = ? AND m.r2_key = ?`).bind(brandId, r2Key).first<AssetRow>();
  return row ? toAsset(env, row) : null;
}

/** An asset that must exist in this store's library with the expected kind (used by product media, collections). */
export async function requireAsset(env: Env, brandId: number, r2Key: string, kind: "image" | "video", label = "media"): Promise<AssetView> {
  const asset = await getAssetByKey(env, brandId, r2Key);
  if (!asset) throw new ServiceError("asset_not_found", `${label}: "${r2Key}" is not in the media library (upload it first)`, 400);
  if (asset.kind !== kind) throw new ServiceError("asset_wrong_kind", `${label}: expected ${kind === "image" ? "an image" : "a video"}, got ${asset.kind}`, 400);
  return asset;
}

// ------------------------------------------------------------------ upload

const UploadQuery = z.object({
  name: z.string().trim().max(300).optional(),
  alt: z.string().trim().max(300).optional(),
  width: z.number().int().min(1).max(20_000).optional(),
  height: z.number().int().min(1).max(20_000).optional(),
  group: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "group must be a uuid").optional(),
});

function intParam(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  return raw === null || raw === "" ? undefined : Number(raw);
}

export async function uploadMedia(env: Env, actor: Actor, request: Request, url: URL, now: Date = new Date()): Promise<AssetView> {
  if (!env.MEDIA) throw new ServiceError("media_not_configured", "media storage is not set up: create the R2 bucket and bind it as MEDIA", 503);
  const query = UploadQuery.parse({
    name: url.searchParams.get("name") ?? undefined,
    alt: url.searchParams.get("alt") ?? undefined,
    width: intParam(url, "width"),
    height: intParam(url, "height"),
    group: url.searchParams.get("group") ?? undefined,
  });
  const contentType = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const info = ALLOWED_TYPES[contentType];
  if (!info) throw new ServiceError("unsupported_media_type", `content type must be one of ${Object.keys(ALLOWED_TYPES).join(", ")}`, 415);
  const declared = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(declared) || declared <= 0) throw new ServiceError("length_required", "Content-Length is required", 411);
  const tooLarge = (): ServiceError => new ServiceError("too_large", `${info.kind}s can be at most ${info.max / (1024 * 1024)} MB`, 413, { maxBytes: info.max });
  if (declared > info.max) throw tooLarge();
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength === 0) throw new ServiceError("empty_body", "the upload is empty", 400);
  if (bytes.byteLength > info.max) throw tooLarge();
  if (!magicMatches(contentType, bytes)) throw new ServiceError("content_mismatch", `the file is not a valid ${contentType}`, 400);

  const brandId = getBrandId(env);
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const stem = (query.group ?? crypto.randomUUID()).toLowerCase();
  const key = `media/${yyyy}/${mm}/${stem}${query.group && query.width ? `-${query.width}` : ""}.${info.ext}`;
  const clash = await env.DB.prepare("SELECT 1 AS hit FROM media_assets WHERE brand_id = ? AND r2_key = ?").bind(brandId, key).first();
  if (clash) throw new ServiceError("duplicate_key", "an asset with this group and width already exists", 409);

  const id = `ast_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const originalName = query.name ? (query.name.split(/[\\/]/).pop() ?? null) : null;
  await env.MEDIA.put(key, bytes, { httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" } });
  try {
    await runBatch(env, [
      env.DB.prepare(
        "INSERT INTO media_assets (id, brand_id, r2_key, kind, content_type, bytes, width, height, alt_text, original_name, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, brandId, key, info.kind, contentType, bytes.byteLength, query.width ?? null, query.height ?? null, query.alt ? query.alt : null, originalName, actor.email),
      auditStatement(env, brandId, actor.email, "media.upload", "media_assets", id, { key, bytes: bytes.byteLength, contentType }),
    ]);
  } catch (err) {
    await env.MEDIA.delete(key).catch(() => {});
    throw err;
  }
  const row = await env.DB.prepare(`SELECT ${ASSET_COLS} FROM media_assets m WHERE m.brand_id = ? AND m.id = ?`).bind(brandId, id).first<AssetRow>();
  return toAsset(env, row!);
}

// ------------------------------------------------------------------ list, usage, alt text, delete

export async function listMedia(env: Env, raw: unknown): Promise<{ items: AssetView[]; nextCursor: string | null }> {
  const input = z
    .object({
      kind: z.enum(["image", "video"]).optional(),
      q: z.string().trim().min(1).max(80).optional(),
      limit: z.number().int().min(1).max(100).default(40),
      cursor: z.string().max(200).optional(),
    })
    .parse(raw);
  const brandId = getBrandId(env);
  const where = ["m.brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.kind) {
    where.push("m.kind = ?");
    params.push(input.kind);
  }
  if (input.q) {
    const q = input.q.toLowerCase();
    where.push("(instr(lower(coalesce(m.original_name, '')), ?) > 0 OR instr(lower(coalesce(m.alt_text, '')), ?) > 0)");
    params.push(q, q);
  }
  const cur = decodeCursor(input.cursor);
  if (cur) {
    where.push("(m.created_at < ? OR (m.created_at = ? AND m.rowid < ?))");
    params.push(String(cur[0]), String(cur[0]), Number(cur[1]));
  }
  const rows = (
    await env.DB.prepare(`SELECT ${ASSET_COLS}, ${USED_BY_SQL} AS used_by, m.rowid AS rid FROM media_assets m WHERE ${where.join(" AND ")} ORDER BY m.created_at DESC, m.rowid DESC LIMIT ?`)
      .bind(...params, input.limit + 1)
      .all<AssetRow>()
  ).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return { items: page.map((r) => toAsset(env, r)), nextCursor: rows.length > input.limit && last ? encodeCursor([last.created_at, last.rid ?? 0]) : null };
}

export interface UsageItem {
  type: "product" | "collection" | "brand" | "content" | "page";
  id: string;
  title: string;
}

async function loadAssetRow(env: Env, brandId: number, id: string): Promise<AssetRow> {
  const row = await env.DB.prepare(`SELECT ${ASSET_COLS} FROM media_assets m WHERE m.brand_id = ? AND m.id = ?`).bind(brandId, id).first<AssetRow>();
  if (!row) throw notFound("media asset");
  return row;
}

async function usageOf(env: Env, brandId: number, key: string): Promise<UsageItem[]> {
  const out: UsageItem[] = [];
  const products = (
    await env.DB.prepare("SELECT DISTINCT p.id, p.title FROM product_media pm JOIN products p ON p.id = pm.product_id AND p.brand_id = pm.brand_id WHERE pm.brand_id = ? AND (pm.r2_key = ? OR pm.poster_r2_key = ?) LIMIT 50")
      .bind(brandId, key, key)
      .all<{ id: string; title: string }>()
  ).results;
  for (const p of products) out.push({ type: "product", id: p.id, title: p.title });
  const collections = (await env.DB.prepare("SELECT id, title FROM collections WHERE brand_id = ? AND image_r2_key = ? LIMIT 50").bind(brandId, key).all<{ id: string; title: string }>()).results;
  for (const c of collections) out.push({ type: "collection", id: c.id, title: c.title });
  const logo = await env.DB.prepare("SELECT id, name, logo_r2_key FROM brands WHERE id = ? AND (logo_r2_key = ? OR admin_logo_r2_key = ?)").bind(brandId, key, key).first<{ id: number; name: string; logo_r2_key: string | null }>();
  if (logo) out.push({ type: "brand", id: String(logo.id), title: logo.logo_r2_key === key ? "Store logo" : "Admin logo" });
  const blocksJson = (await env.DB.prepare("SELECT key FROM content_blocks WHERE brand_id = ? AND instr(value_json, ?) > 0 LIMIT 20").bind(brandId, key).all<{ key: string }>()).results;
  for (const c of blocksJson) out.push({ type: "content", id: c.key, title: `Content: ${c.key}` });
  // Product and category page layouts (Content > Product pages / Category pages) keep their sections as JSON on the row.
  const productLayouts = (await env.DB.prepare("SELECT id, title FROM products WHERE brand_id = ? AND page_layout_json IS NOT NULL AND instr(page_layout_json, ?) > 0 LIMIT 20").bind(brandId, key).all<{ id: string; title: string }>()).results;
  for (const p of productLayouts) out.push({ type: "product", id: p.id, title: `${p.title}: page layout` });
  const collectionLayouts = (await env.DB.prepare("SELECT id, title FROM collections WHERE brand_id = ? AND page_layout_json IS NOT NULL AND instr(page_layout_json, ?) > 0 LIMIT 20").bind(brandId, key).all<{ id: string; title: string }>()).results;
  for (const c of collectionLayouts) out.push({ type: "collection", id: c.id, title: `${c.title}: page layout` });
  const pageLayouts = (await env.DB.prepare("SELECT id, title FROM pages WHERE brand_id = ? AND page_layout_json IS NOT NULL AND instr(page_layout_json, ?) > 0 LIMIT 20").bind(brandId, key).all<{ id: string; title: string }>()).results;
  for (const p of pageLayouts) out.push({ type: "page", id: p.id, title: `${p.title}: page layout` });
  const pages = (await env.DB.prepare("SELECT id, title FROM pages WHERE brand_id = ? AND instr(body_md, ?) > 0 LIMIT 20").bind(brandId, key).all<{ id: string; title: string }>()).results;
  for (const p of pages) out.push({ type: "page", id: p.id, title: p.title });
  return out;
}

export async function mediaUsage(env: Env, id: string): Promise<{ items: UsageItem[] }> {
  const brandId = getBrandId(env);
  const row = await loadAssetRow(env, brandId, id);
  return { items: await usageOf(env, brandId, row.r2_key) };
}

export async function updateMediaAlt(env: Env, actor: Actor, id: string, raw: unknown): Promise<AssetView> {
  const input = z.strictObject({ alt: z.string().trim().max(300).optional(), altText: z.string().trim().max(300).optional() }).parse(raw);
  const next = input.alt ?? input.altText;
  if (next === undefined) throw new ServiceError("invalid_input", "send alt (or altText)", 400);
  const brandId = getBrandId(env);
  const prior = await loadAssetRow(env, brandId, id);
  await runBatch(env, [
    env.DB.prepare("UPDATE media_assets SET alt_text = ? WHERE brand_id = ? AND id = ?").bind(next === "" ? null : next, brandId, id),
    auditStatement(env, brandId, actor.email, "media.alt", "media_assets", id, { from: prior.alt_text, to: next }),
  ]);
  return toAsset(env, await loadAssetRow(env, brandId, id));
}

export async function deleteMedia(env: Env, actor: Actor, id: string): Promise<{ ok: true; r2Deleted: boolean }> {
  const brandId = getBrandId(env);
  const row = await loadAssetRow(env, brandId, id);
  const usage = await usageOf(env, brandId, row.r2_key);
  if (usage.length > 0) throw new ServiceError("in_use", `this file is used by ${usage.length} item(s): remove it from them first`, 409, { usage });
  await runBatch(env, [
    env.DB.prepare("DELETE FROM media_assets WHERE brand_id = ? AND id = ?").bind(brandId, id),
    auditStatement(env, brandId, actor.email, "media.delete", "media_assets", id, { key: row.r2_key }),
  ]);
  // The row is the source of truth; a failed R2 delete only leaves an unreferenced object behind.
  let r2Deleted = false;
  if (env.MEDIA) {
    try {
      await env.MEDIA.delete(row.r2_key);
      r2Deleted = true;
    } catch (err) {
      console.error("R2 delete failed for", row.r2_key, err);
    }
  }
  return { ok: true, r2Deleted };
}
