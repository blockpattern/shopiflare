import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { CONTENT_DEFAULTS, CONTENT_KEYS, CONTENT_SCHEMAS, type ContentKey } from "../content/schemas.ts";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, assertNoMarkers, auditStatement, bumpVersionStatement, currentVersion, notFound, placeholders, safeJson } from "./audit.ts";

// Content blocks (`content_blocks`): marquee, announcement, home_sections, footer, trust_strip, policy_copy (schemas and defaults in
// content/schemas.ts, written by the storefront package) plus `theme`, a flat bag of short settings the theme may read.
// Guards on every save: schema validation (the marquee schema itself requires `genuineSale: true` for SALE / % OFF items) and the
// `[CONFIRM` / `[TODO` check on every string. There is no draft store: the storefront reads the live row and `?preview=draft`
// renders the same data, so saving publishes.

export const ADMIN_CONTENT_KEYS = [...CONTENT_KEYS, "theme"] as const;
export type AdminContentKey = (typeof ADMIN_CONTENT_KEYS)[number];

const ThemeSchema = z
  .record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/), z.union([z.string().trim().max(200), z.number().finite(), z.boolean()]))
  .refine((o) => Object.keys(o).length <= 20, "at most 20 theme settings");
const THEME_DEFAULT: Record<string, string | number | boolean> = {};

function isKey(key: string): key is AdminContentKey {
  return (ADMIN_CONTENT_KEYS as readonly string[]).includes(key);
}

function requireKey(key: string): AdminContentKey {
  if (!isKey(key)) throw notFound("content block");
  return key;
}

function schemaFor(key: AdminContentKey): z.ZodType {
  return key === "theme" ? ThemeSchema : CONTENT_SCHEMAS[key as ContentKey];
}
function defaultFor(key: AdminContentKey): unknown {
  return key === "theme" ? THEME_DEFAULT : CONTENT_DEFAULTS[key as ContentKey];
}

interface BlockRow {
  key: string;
  value_json: string;
  updated_at: string;
  updated_by: string | null;
}

export async function listContentBlocks(env: Env) {
  const rows = (await env.DB.prepare(`SELECT key, value_json, updated_at, updated_by FROM content_blocks WHERE brand_id = ? AND key IN (${placeholders(ADMIN_CONTENT_KEYS.length)})`).bind(getBrandId(env), ...ADMIN_CONTENT_KEYS).all<BlockRow>()).results;
  const by = new Map(rows.map((r) => [r.key, r]));
  return { blocks: ADMIN_CONTENT_KEYS.map((key) => ({ key, isDefault: !by.has(key), updatedAt: by.get(key)?.updated_at ?? null, updatedBy: by.get(key)?.updated_by ?? null })) };
}

export async function getContentBlock(env: Env, rawKey: string) {
  const key = requireKey(rawKey);
  const row = await env.DB.prepare("SELECT key, value_json, updated_at, updated_by FROM content_blocks WHERE brand_id = ? AND key = ?").bind(getBrandId(env), key).first<BlockRow>();
  const fallback = defaultFor(key);
  let value = fallback;
  let invalidStored = false;
  if (row) {
    const parsed = schemaFor(key).safeParse(safeJson(row.value_json));
    if (parsed.success) value = parsed.data;
    else invalidStored = true;
  }
  return { key, value, isDefault: !row, invalidStored, updatedAt: row?.updated_at ?? null, updatedBy: row?.updated_by ?? null, defaultValue: fallback };
}

/** Non-blocking checks on the home sections: product / collection slugs that would render nothing. */
async function homeWarnings(env: Env, value: { sections: { enabled: boolean; type: string; data: Record<string, unknown> }[] }): Promise<string[]> {
  const products = new Set<string>();
  const collections = new Set<string>();
  const addAll = (set: Set<string>, v: unknown) => {
    if (typeof v === "string") set.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string") set.add(x);
  };
  for (const s of value.sections) {
    if (!s.enabled) continue;
    if (s.type === "hero") addAll(products, s.data["featuredProductSlug"]);
    if (s.type === "product_row") {
      addAll(products, s.data["productSlugs"]);
      addAll(collections, s.data["collectionSlug"]);
    }
    if (s.type === "collections") addAll(collections, s.data["slugs"]);
  }
  const brandId = getBrandId(env);
  const warnings: string[] = [];
  const pList = [...products].slice(0, 90);
  const cList = [...collections].slice(0, 90);
  if (pList.length > 0) {
    const rows = (await env.DB.prepare(`SELECT slug, status FROM products WHERE brand_id = ? AND slug IN (${placeholders(pList.length)})`).bind(brandId, ...pList).all<{ slug: string; status: string }>()).results;
    const st = new Map(rows.map((r) => [r.slug, r.status]));
    for (const slug of pList) {
      const status = st.get(slug);
      if (!status) warnings.push(`home_sections: product "${slug}" does not exist`);
      else if (status !== "active") warnings.push(`home_sections: product "${slug}" is ${status}, so it will not show`);
    }
  }
  if (cList.length > 0) {
    const rows = (await env.DB.prepare(`SELECT slug, active FROM collections WHERE brand_id = ? AND slug IN (${placeholders(cList.length)})`).bind(brandId, ...cList).all<{ slug: string; active: number }>()).results;
    const st = new Map(rows.map((r) => [r.slug, r.active]));
    for (const slug of cList) {
      const active = st.get(slug);
      if (active === undefined) warnings.push(`home_sections: collection "${slug}" does not exist`);
      else if (active !== 1) warnings.push(`home_sections: collection "${slug}" is inactive, so it will not show`);
    }
  }
  return warnings;
}

const SaveInput = z.object({ actor: Actor, value: z.unknown() }).strict();

export async function saveContentBlock(env: Env, rawKey: string, rawInput: unknown) {
  const key = requireKey(rawKey);
  const input = SaveInput.parse(rawInput);
  if (input.value === undefined) throw new ServiceError("invalid_input", "value is required", 400, { issues: ["value: required"] });
  const value = schemaFor(key).parse(input.value);
  assertNoMarkers(value, "value");
  const brandId = getBrandId(env);
  const beforeRow = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?").bind(brandId, key).first<{ value_json: string }>();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO content_blocks (brand_id, key, value_json, updated_at, updated_by) VALUES (?, ?, ?, datetime('now'), ?) " +
        "ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    ).bind(brandId, key, JSON.stringify(value), input.actor),
    auditStatement(env, input.actor, "content.save", "content_blocks", key, { before: safeJson(beforeRow?.value_json), after: value }),
    bumpVersionStatement(env),
  ]);
  const warnings = key === "home_sections" ? await homeWarnings(env, value as { sections: { enabled: boolean; type: string; data: Record<string, unknown> }[] }) : [];
  return { key, value, warnings, contentVersion: await currentVersion(env) };
}

export async function resetContentBlock(env: Env, rawKey: string, actor: string) {
  const key = requireKey(rawKey);
  const a = Actor.parse(actor);
  const brandId = getBrandId(env);
  const beforeRow = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?").bind(brandId, key).first<{ value_json: string }>();
  if (!beforeRow) return { ok: true, contentVersion: await currentVersion(env) };
  await env.DB.batch([
    env.DB.prepare("DELETE FROM content_blocks WHERE brand_id = ? AND key = ?").bind(brandId, key),
    auditStatement(env, a, "content.reset", "content_blocks", key, { before: safeJson(beforeRow.value_json) }),
    bumpVersionStatement(env),
  ]);
  return { ok: true, contentVersion: await currentVersion(env) };
}
