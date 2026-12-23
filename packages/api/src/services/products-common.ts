import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";

// Helpers shared by the admin catalogue services (products, variants, pricing, collections, feature blocks, media, suppliers).

/** The signed-in staff member. Routes build this from the Access identity; a client can never choose it. */
export interface Actor {
  email: string;
  isOwner: boolean;
}

export const MARKERS = ["[CONFIRM", "[TODO"] as const;

export function hasMarker(...texts: (string | null | undefined)[]): boolean {
  return texts.some((t) => typeof t === "string" && MARKERS.some((m) => t.includes(m)));
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export function slugify(text: string): string {
  const s = text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return s || "item";
}

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,99}$/;

export function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Bumps the cache version (every public-data write does this in the same batch as the change). */
export function bumpVersion(env: Env, brandId: number): D1PreparedStatement {
  return env.DB.prepare("UPDATE brands SET content_version = content_version + 1 WHERE id = ?").bind(brandId);
}

export function auditStatement(env: Env, brandId: number, actor: string, action: string, entity: string, entityId: string | null, diff: unknown): D1PreparedStatement {
  return env.DB.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
    `aud_${crypto.randomUUID()}`, brandId, actor, action, entity, entityId, JSON.stringify(diff ?? null),
  );
}

export function requireOwner(actor: Actor, what: string): void {
  if (!actor.isOwner) throw new ServiceError("owner_required", `only an owner can ${what}`, 403);
}

export function notFound(what: string): ServiceError {
  return new ServiceError("not_found", `${what} not found`, 404);
}

export function unconfirmedClaims(where: string): ServiceError {
  return new ServiceError("contains_unconfirmed_claims", `${where} contains a [CONFIRM or [TODO marker and is live`, 422, { problems: [`${where} still contains a [CONFIRM or [TODO marker`] });
}

export interface ProductRow {
  id: string;
  slug: string;
  title: string;
  status: string;
}

export async function requireProduct(env: Env, productId: string): Promise<ProductRow> {
  const row = await env.DB.prepare("SELECT id, slug, title, status FROM products WHERE brand_id = ? AND id = ?").bind(getBrandId(env), productId).first<ProductRow>();
  if (!row) throw notFound("product");
  return row;
}

/**
 * Re-numbers rows of one table in the given order with ONE statement and three bound parameters however many rows there are
 * (D1 limits bound parameters per statement, so a CASE per id would not scale). `scope` limits the rows (for example `product_id = ?`);
 * `ids` must already have been checked to be exactly the scoped set. `offset` is added to the 0-based position.
 */
export function reorderStatement(env: Env, table: string, brandId: number, ids: string[], scope: { sql: string; params: (string | number)[] } = { sql: "1 = 1", params: [] }, offset = 0): D1PreparedStatement {
  const json = JSON.stringify(ids);
  return env.DB.prepare(
    `UPDATE ${table} SET sort_order = (SELECT j.key + ? FROM json_each(?) j WHERE j.value = ${table}.id) WHERE brand_id = ? AND ${scope.sql} AND id IN (SELECT value FROM json_each(?))`,
  ).bind(offset, json, brandId, ...scope.params, json);
}

/** Checks that `ids` is exactly the set `existing` (no duplicates, no extras, none missing). */
export function assertSameSet(ids: string[], existing: string[], what: string): void {
  const a = new Set(ids);
  if (a.size !== ids.length) throw new ServiceError("invalid_input", `${what}: duplicate ids`, 400);
  if (ids.length !== existing.length || existing.some((id) => !a.has(id))) {
    throw new ServiceError("invalid_input", `${what}: ids must list every item exactly once`, 400);
  }
}

/** D1 reports a UNIQUE violation as an Error whose message contains "UNIQUE constraint failed". */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Error && /UNIQUE constraint failed/i.test(err.message);
}

export const MAX_BATCH_STATEMENTS = 45;

/** Runs a batch and refuses to exceed the per-invocation query budget (a bug guard: these limits are documented in CLAUDE.md). */
export async function runBatch(env: Env, statements: D1PreparedStatement[]): Promise<void> {
  if (statements.length === 0) return;
  if (statements.length > MAX_BATCH_STATEMENTS) throw new ServiceError("too_many_changes", "this change is too large for one request; split it", 413);
  await env.DB.batch(statements);
}

/** Public URL of an R2 key: the optional custom domain, else the Worker's `/media` route. */
export function mediaUrlFor(env: Pick<Env, "MEDIA_BASE_URL">, key: string | null | undefined): string | null {
  if (!key) return null;
  const base = (env.MEDIA_BASE_URL ?? "").replace(/\/+$/, "") || "/media";
  return `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;
}

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/** Extracts a YouTube video id from a watch / short / embed / youtu.be URL or a bare 11-character id. Null when it is none of these. */
export function parseYouTubeId(input: string): string | null {
  const text = input.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = url.pathname.split("/")[1] ?? null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") id = url.searchParams.get("v");
    else if (parts[0] === "embed" || parts[0] === "shorts" || parts[0] === "live" || parts[0] === "v") id = parts[1] ?? null;
  }
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

export const youtubeUrl = (id: string): string => `https://www.youtube.com/watch?v=${id}`;

/** Opaque keyset cursor: base64url of a JSON array. `decodeCursor` returns null for anything that is not one (the caller answers 400). */
export function encodeCursor(values: (string | number | null)[]): string {
  return btoa(JSON.stringify(values)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(cursor: string | undefined): (string | number | null)[] | null {
  if (cursor === undefined || cursor === "") return null;
  try {
    const padded = cursor.replace(/-/g, "+").replace(/_/g, "/");
    const value: unknown = JSON.parse(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)));
    if (Array.isArray(value) && value.every((v) => v === null || typeof v === "string" || typeof v === "number")) return value as (string | number | null)[];
  } catch {
    // fall through
  }
  throw new ServiceError("invalid_cursor", "invalid cursor", 400);
}
