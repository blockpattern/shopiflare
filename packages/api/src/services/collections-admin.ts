import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { requireAsset } from "./media-admin.ts";
import { type Actor, SLUG_RE, assertSameSet, auditStatement, bumpVersion, decodeCursor, encodeCursor, hasMarker, isUniqueViolation, mediaUrlFor, newId, notFound, reorderStatement, runBatch, slugify } from "./products-common.ts";
import { sanitizeHtml } from "./products-html.ts";

// Collections: CRUD and ordering. Public data (the storefront shows them), so every write bumps `content_version`.

export interface CollectionView {
  id: string;
  slug: string;
  title: string;
  descriptionHtml: string | null;
  imageR2Key: string | null;
  imageUrl: string | null;
  sortOrder: number;
  active: boolean;
  productCount: number;
}

interface Row {
  id: string;
  slug: string;
  title: string;
  description_html: string | null;
  image_r2_key: string | null;
  sort_order: number;
  active: number;
  product_count: number;
}

const SELECT =
  "SELECT c.id, c.slug, c.title, c.description_html, c.image_r2_key, c.sort_order, c.active, " +
  "(SELECT COUNT(*) FROM products p WHERE p.brand_id = c.brand_id AND p.collection_id = c.id) AS product_count FROM collections c";

const toView = (env: Env, r: Row): CollectionView => ({
  id: r.id, slug: r.slug, title: r.title, descriptionHtml: r.description_html, imageR2Key: r.image_r2_key, imageUrl: mediaUrlFor(env, r.image_r2_key),
  sortOrder: r.sort_order, active: r.active === 1, productCount: r.product_count,
});

const Title = z.string().trim().min(1).max(120);
const Slug = z.string().trim().toLowerCase().regex(SLUG_RE, "slug: lower-case letters, digits and hyphens");
const Desc = z.string().max(20_000);

const CreateSchema = z.strictObject({
  title: Title,
  slug: Slug.optional(),
  descriptionHtml: Desc.nullable().optional(),
  imageR2Key: z.string().min(1).max(300).nullable().optional(),
  active: z.boolean().default(true),
});
const UpdateSchema = z.strictObject({
  title: Title.optional(),
  slug: Slug.optional(),
  descriptionHtml: Desc.nullable().optional(),
  imageR2Key: z.string().min(1).max(300).nullable().optional(),
  active: z.boolean().optional(),
});

async function load(env: Env, brandId: number, id: string): Promise<Row> {
  const row = await env.DB.prepare(`${SELECT} WHERE c.brand_id = ? AND c.id = ?`).bind(brandId, id).first<Row>();
  if (!row) throw notFound("collection");
  return row;
}

export async function getCollection(env: Env, id: string): Promise<CollectionView> {
  return toView(env, await load(env, getBrandId(env), id));
}

export async function listCollections(env: Env, raw: unknown): Promise<{ items: CollectionView[]; nextCursor: string | null }> {
  const input = z.object({ limit: z.number().int().min(1).max(100).default(50), cursor: z.string().max(300).optional() }).parse(raw);
  const brandId = getBrandId(env);
  const cur = decodeCursor(input.cursor);
  const rows = (
    await env.DB.prepare(`${SELECT} WHERE c.brand_id = ?${cur ? " AND (c.sort_order > ? OR (c.sort_order = ? AND c.id > ?))" : ""} ORDER BY c.sort_order, c.id LIMIT ?`)
      .bind(...[brandId, ...(cur ? [Number(cur[0]), Number(cur[0]), String(cur[1])] : []), input.limit + 1])
      .all<Row>()
  ).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return { items: page.map((r) => toView(env, r)), nextCursor: rows.length > input.limit && last ? encodeCursor([last.sort_order, last.id]) : null };
}

async function uniqueSlug(env: Env, brandId: number, base: string): Promise<string> {
  for (let n = 1; n < 50; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const hit = await env.DB.prepare("SELECT 1 AS hit FROM collections WHERE brand_id = ? AND slug = ?").bind(brandId, candidate).first();
    if (!hit) return candidate;
  }
  throw new ServiceError("slug_taken", "could not find a free slug", 409);
}

async function checkImage(env: Env, brandId: number, key: string | null | undefined): Promise<void> {
  if (key) await requireAsset(env, brandId, key, "image", "collection image");
}

export async function createCollection(env: Env, actor: Actor, raw: unknown): Promise<CollectionView> {
  const input = CreateSchema.parse(raw);
  const brandId = getBrandId(env);
  const slug = input.slug ?? (await uniqueSlug(env, brandId, slugify(input.title)));
  if (input.slug) {
    const hit = await env.DB.prepare("SELECT 1 AS hit FROM collections WHERE brand_id = ? AND slug = ?").bind(brandId, slug).first();
    if (hit) throw new ServiceError("slug_taken", `the slug "${slug}" is already used`, 409);
  }
  if (input.active && hasMarker(input.title, input.descriptionHtml)) throw new ServiceError("contains_unconfirmed_claims", "an active collection cannot contain a [CONFIRM or [TODO marker", 422);
  await checkImage(env, brandId, input.imageR2Key);
  const id = newId("col");
  const max = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM collections WHERE brand_id = ?").bind(brandId).first<{ m: number }>();
  try {
    await runBatch(env, [
      env.DB.prepare("INSERT INTO collections (id, brand_id, slug, title, description_html, image_r2_key, sort_order, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(
        id, brandId, slug, input.title, input.descriptionHtml ? sanitizeHtml(input.descriptionHtml) : null, input.imageR2Key ?? null, (max?.m ?? 0) + 1, input.active ? 1 : 0,
      ),
      bumpVersion(env, brandId),
      auditStatement(env, brandId, actor.email, "collection.create", "collections", id, { slug, title: input.title }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("slug_taken", `the slug "${slug}" is already used`, 409);
    throw err;
  }
  return getCollection(env, id);
}

export async function updateCollection(env: Env, actor: Actor, id: string, raw: unknown): Promise<CollectionView> {
  const input = UpdateSchema.parse(raw);
  const brandId = getBrandId(env);
  const prior = await load(env, brandId, id);
  const next = {
    title: input.title ?? prior.title,
    slug: input.slug ?? prior.slug,
    desc: input.descriptionHtml === undefined ? prior.description_html : input.descriptionHtml === null ? null : sanitizeHtml(input.descriptionHtml),
    image: input.imageR2Key === undefined ? prior.image_r2_key : input.imageR2Key,
    active: input.active === undefined ? prior.active : input.active ? 1 : 0,
  };
  if (next.active === 1 && hasMarker(next.title, next.desc)) throw new ServiceError("contains_unconfirmed_claims", "an active collection cannot contain a [CONFIRM or [TODO marker", 422);
  if (next.slug !== prior.slug) {
    const hit = await env.DB.prepare("SELECT 1 AS hit FROM collections WHERE brand_id = ? AND slug = ? AND id <> ?").bind(brandId, next.slug, id).first();
    if (hit) throw new ServiceError("slug_taken", `the slug "${next.slug}" is already used`, 409);
  }
  if (next.image !== prior.image_r2_key) await checkImage(env, brandId, next.image);
  try {
    await runBatch(env, [
      env.DB.prepare("UPDATE collections SET title = ?, slug = ?, description_html = ?, image_r2_key = ?, active = ? WHERE brand_id = ? AND id = ?").bind(next.title, next.slug, next.desc, next.image, next.active, brandId, id),
      bumpVersion(env, brandId),
      auditStatement(env, brandId, actor.email, "collection.update", "collections", id, {
        title: next.title !== prior.title ? { from: prior.title, to: next.title } : undefined,
        slug: next.slug !== prior.slug ? { from: prior.slug, to: next.slug } : undefined,
        description: next.desc !== prior.description_html ? "changed" : undefined,
        image: next.image !== prior.image_r2_key ? { from: prior.image_r2_key, to: next.image } : undefined,
        active: next.active !== prior.active ? { from: prior.active === 1, to: next.active === 1 } : undefined,
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("slug_taken", `the slug "${next.slug}" is already used`, 409);
    throw err;
  }
  return getCollection(env, id);
}

export async function deleteCollection(env: Env, actor: Actor, id: string): Promise<{ ok: true }> {
  const brandId = getBrandId(env);
  const prior = await load(env, brandId, id);
  if (prior.product_count > 0) throw new ServiceError("in_use", `${prior.product_count} product(s) are in this collection: move them first`, 409);
  await runBatch(env, [
    env.DB.prepare("DELETE FROM collections WHERE brand_id = ? AND id = ?").bind(brandId, id),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "collection.delete", "collections", id, { slug: prior.slug, title: prior.title }),
  ]);
  return { ok: true };
}

export async function reorderCollections(env: Env, actor: Actor, raw: unknown): Promise<{ ok: true }> {
  const { ids } = z.strictObject({ ids: z.array(z.string().min(1).max(120)).min(1).max(100) }).parse(raw);
  const brandId = getBrandId(env);
  const existing = (await env.DB.prepare("SELECT id FROM collections WHERE brand_id = ? LIMIT 101").bind(brandId).all<{ id: string }>()).results.map((r) => r.id);
  assertSameSet(ids, existing, "collections");
  // sort_order starts at 1 for collections (the seed does), so the offset is 1.
  await runBatch(env, [
    reorderStatement(env, "collections", brandId, ids, undefined, 1),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "collection.reorder", "collections", null, { ids }),
  ]);
  return { ok: true };
}
