import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import {
  CollectionLayoutSchema,
  COLLECTION_SECTION_TYPES,
  PRODUCT_SECTION_TYPES,
  ProductLayoutSchema,
  STATIC_PAGE_SECTION_TYPES,
  StaticPageLayoutSchema,
  defaultCollectionLayout,
  defaultProductLayout,
  defaultStaticPageLayout,
  parseStoredLayout,
} from "../content/page-layouts.ts";
import { assertNoMarkers, safeJson } from "./audit.ts";
import { type Actor, auditStatement, bumpVersion, notFound, requireProduct, runBatch } from "./products-common.ts";

// Admin side of the product and category page layouts (see content/page-layouts.ts). Reads return the stored layout (or null),
// the layout the storefront actually uses today (`effective`), and what the editor needs to build the list. Saves are validated
// with zod, refuse unconfirmed text, bump the content version and write an audit row.

export type LayoutKind = "product" | "collection" | "page";

async function loadTarget(env: Env, kind: LayoutKind, id: string): Promise<{ id: string; slug: string; title: string; json: string | null }> {
  const brandId = getBrandId(env);
  if (kind === "product") {
    await requireProduct(env, id);
    const row = await env.DB.prepare("SELECT id, slug, title, page_layout_json AS json FROM products WHERE brand_id = ? AND id = ?").bind(brandId, id).first<{ id: string; slug: string; title: string; json: string | null }>();
    if (!row) throw notFound("product");
    return row;
  }
  if (kind === "page") {
    const row = await env.DB.prepare("SELECT id, slug, title, page_layout_json AS json FROM pages WHERE brand_id = ? AND id = ? AND kind = 'page'").bind(brandId, id).first<{ id: string; slug: string; title: string; json: string | null }>();
    if (!row) throw notFound("page");
    return row;
  }
  const row = await env.DB.prepare("SELECT id, slug, title, page_layout_json AS json FROM collections WHERE brand_id = ? AND id = ?").bind(brandId, id).first<{ id: string; slug: string; title: string; json: string | null }>();
  if (!row) throw notFound("category");
  return row;
}

export async function getPageLayout(env: Env, kind: LayoutKind, id: string) {
  const t = await loadTarget(env, kind, id);
  if (kind === "product") {
    const stored = parseStoredLayout(ProductLayoutSchema, t.json);
    return { kind, id: t.id, slug: t.slug, title: t.title, layout: stored, effective: stored ?? defaultProductLayout(), builtIn: defaultProductLayout(), usingDefault: stored === null, types: PRODUCT_SECTION_TYPES };
  }
  if (kind === "page") {
    const stored = parseStoredLayout(StaticPageLayoutSchema, t.json);
    return { kind, id: t.id, slug: t.slug, title: t.title, layout: stored, effective: stored ?? defaultStaticPageLayout(), builtIn: defaultStaticPageLayout(), usingDefault: stored === null, types: STATIC_PAGE_SECTION_TYPES };
  }
  const stored = parseStoredLayout(CollectionLayoutSchema, t.json);
  return { kind, id: t.id, slug: t.slug, title: t.title, layout: stored, effective: stored ?? defaultCollectionLayout(), builtIn: defaultCollectionLayout(), usingDefault: stored === null, types: COLLECTION_SECTION_TYPES };
}

export async function savePageLayout(env: Env, actor: Actor, kind: LayoutKind, id: string, raw: unknown) {
  const brandId = getBrandId(env);
  const t = await loadTarget(env, kind, id);
  const parsed = kind === "product" ? ProductLayoutSchema.parse(raw) : kind === "page" ? StaticPageLayoutSchema.parse(raw) : CollectionLayoutSchema.parse(raw);
  assertNoMarkers(parsed, "layout");
  const table = kind === "product" ? "products" : kind === "page" ? "pages" : "collections";
  const touched = kind === "collection" ? "" : ", updated_at = datetime('now')";
  await runBatch(env, [
    env.DB.prepare(`UPDATE ${table} SET page_layout_json = ?${touched} WHERE brand_id = ? AND id = ?`).bind(JSON.stringify(parsed), brandId, id),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, `${kind}.page_layout`, table, id, { sections: parsed.sections.map((s) => s.type), previous: t.json ? "custom" : "default", before: safeJson(t.json), layout: parsed }),
  ]);
  return getPageLayout(env, kind, id);
}

/** Back to the built-in layout. */
export async function resetPageLayout(env: Env, actor: Actor, kind: LayoutKind, id: string) {
  const brandId = getBrandId(env);
  const t = await loadTarget(env, kind, id);
  const table = kind === "product" ? "products" : kind === "page" ? "pages" : "collections";
  const touched = kind === "collection" ? "" : ", updated_at = datetime('now')";
  await runBatch(env, [
    env.DB.prepare(`UPDATE ${table} SET page_layout_json = NULL${touched} WHERE brand_id = ? AND id = ?`).bind(brandId, id),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, `${kind}.page_layout_reset`, table, id, { before: safeJson(t.json) }),
  ]);
  return getPageLayout(env, kind, id);
}
