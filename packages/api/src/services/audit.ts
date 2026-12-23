import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";

// Shared helpers for the operations services (audit rows, content version bumps, the `[CONFIRM` guard, keyset
// helpers) plus the audit log viewer. Every operations write goes through `auditStatement` so no write can forget
// its audit row, and runs inside one `env.DB.batch` together with the data change.

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

/** An `audit_log` insert. `diff` is stored as JSON (keep it small: the viewer truncates large diffs). */
export function auditStatement(env: Env, actor: string, action: string, entity: string, entityId: string | null, diff: unknown): D1PreparedStatement {
  return env.DB.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
    newId("aud"),
    getBrandId(env),
    actor,
    action,
    entity,
    entityId,
    diff === undefined ? null : JSON.stringify(diff),
  );
}

/** Invalidates cached storefront HTML (the cache key includes `content_version`). */
export function bumpVersionStatement(env: Env): D1PreparedStatement {
  return env.DB.prepare("UPDATE brands SET content_version = content_version + 1 WHERE id = ?").bind(getBrandId(env));
}

export async function currentVersion(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT content_version FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ content_version: number }>();
  return row?.content_version ?? 0;
}

export interface BrandRow {
  name: string;
  domain: string;
  order_prefix: string;
  default_currency: string;
  allowed_countries: string;
  support_email: string;
  legal_name: string | null;
  abn: string | null;
  /** Public contact details (migration 0015). */
  business_address: string | null;
  phone: string | null;
  tax_mode: string;
  tax_rate_bp: number;
  logo_r2_key: string | null;
  admin_logo_r2_key: string | null;
  /** IANA zone the analytics days and hours are bucketed in (migration 0013). */
  timezone: string;
  content_version: number;
}

export async function loadBrand(env: Env): Promise<BrandRow> {
  const row = await env.DB.prepare(
    "SELECT name, domain, order_prefix, default_currency, allowed_countries, support_email, legal_name, abn, business_address, phone, tax_mode, tax_rate_bp, logo_r2_key, admin_logo_r2_key, timezone, content_version FROM brands WHERE id = ?",
  )
    .bind(getBrandId(env))
    .first<BrandRow>();
  if (!row) throw new ServiceError("brand_not_found", "brand not found", 500);
  return row;
}

export function parseCountries(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((c): c is string => typeof c === "string") : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// The compliance guard: `[CONFIRM` and `[TODO` mark text that has not been verified (Merchant Center "misrepresentation" history).

const MARKER = /\[(CONFIRM|TODO)/i;

export function hasMarker(text: string): boolean {
  return MARKER.test(text);
}

/** JSON-ish paths (`value.items.0`) of every string inside `value` that contains an unverified-text marker. */
export function findMarkers(value: unknown, path = "value"): string[] {
  if (typeof value === "string") return hasMarker(value) ? [path] : [];
  if (Array.isArray(value)) return value.flatMap((v, i) => findMarkers(v, `${path}.${i}`));
  if (value !== null && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => findMarkers(v, `${path}.${k}`));
  return [];
}

export function assertNoMarkers(value: unknown, path = "value"): void {
  const problems = findMarkers(value, path);
  if (problems.length > 0) {
    throw new ServiceError("unconfirmed_claims", "text still contains a [CONFIRM or [TODO marker: confirm the claim and remove the marker first", 422, { problems });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Small shared validators

export function clampLimit(raw: unknown, fallback = 50, max = 100): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), max);
}

export const Actor = z.string().trim().min(1).max(200);
export const DayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD");

/** `YYYY-MM-DD` plus `days`, in UTC. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function notFound(what: string): ServiceError {
  return new ServiceError("not_found", `${what} not found`, 404);
}

/** Escapes `%`, `_` and `\` for `LIKE ? ESCAPE '\'`. */
export function likeEscape(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

export function safeJson(text: string | null | undefined): unknown {
  if (text === null || text === undefined || text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Audit log viewer

export interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  entity: string;
  entityId: string | null;
  createdAt: string;
  diff: unknown;
  diffBytes: number;
}

interface AuditRow {
  id: string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  diff_json: string | null;
  created_at: string;
}

const INLINE_DIFF_LIMIT = 4000;

function toEntry(row: AuditRow, inline: boolean): AuditEntry {
  const bytes = row.diff_json?.length ?? 0;
  return {
    id: row.id,
    actor: row.actor,
    action: row.action,
    entity: row.entity,
    entityId: row.entity_id,
    createdAt: row.created_at,
    diff: !inline && bytes > INLINE_DIFF_LIMIT ? null : safeJson(row.diff_json),
    diffBytes: bytes,
  };
}

const AuditListSchema = z.object({
  entity: z.string().trim().min(1).max(60).optional(),
  entityId: z.string().trim().min(1).max(120).optional(),
  actor: z.string().trim().min(1).max(200).optional(),
  action: z.string().trim().min(1).max(80).optional(),
  from: DayString.optional(),
  to: DayString.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export function parseKeysetCursor(cursor: string | undefined): { at: string; id: string } | null {
  if (!cursor) return null;
  const i = cursor.lastIndexOf("|");
  if (i < 1) throw new ServiceError("invalid_cursor", "invalid cursor", 400);
  return { at: cursor.slice(0, i), id: cursor.slice(i + 1) };
}

export async function listAudit(env: Env, rawInput: unknown): Promise<{ entries: AuditEntry[]; nextCursor: string | null }> {
  const input = AuditListSchema.parse(rawInput ?? {});
  const brandId = getBrandId(env);
  const where = ["brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.entity) (where.push("entity = ?"), params.push(input.entity));
  if (input.entityId) (where.push("entity_id = ?"), params.push(input.entityId));
  if (input.actor) (where.push("actor = ?"), params.push(input.actor));
  if (input.action) (where.push("action = ?"), params.push(input.action));
  if (input.from) (where.push("created_at >= ?"), params.push(`${input.from} 00:00:00`));
  if (input.to) (where.push("created_at < ?"), params.push(`${addDays(input.to, 1)} 00:00:00`));
  const cur = parseKeysetCursor(input.cursor);
  if (cur) {
    where.push("(created_at < ? OR (created_at = ? AND rowid < (SELECT rowid FROM audit_log WHERE id = ?)))");
    params.push(cur.at, cur.at, cur.id);
  }
  // Times are kept to the second, so rows of the same second go by the order they were written (ids are random).
  const rows = (
    await env.DB.prepare(`SELECT id, actor, action, entity, entity_id, diff_json, created_at FROM audit_log WHERE ${where.join(" AND ")} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .bind(...params, input.limit + 1)
      .all<AuditRow>()
  ).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return { entries: page.map((r) => toEntry(r, false)), nextCursor: rows.length > input.limit && last ? `${last.created_at}|${last.id}` : null };
}

export async function getAuditEntry(env: Env, id: string): Promise<{ entry: AuditEntry }> {
  const row = await env.DB.prepare("SELECT id, actor, action, entity, entity_id, diff_json, created_at FROM audit_log WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id).first<AuditRow>();
  if (!row) throw notFound("audit entry");
  return { entry: toEntry(row, true) };
}

/** Values for the filter drop-downs, from the latest 1000 rows (cheap and good enough). */
export async function auditFilters(env: Env): Promise<{ entities: string[]; actors: string[]; actions: string[] }> {
  const rows = (
    await env.DB.prepare("SELECT entity, actor, action FROM audit_log WHERE brand_id = ? ORDER BY created_at DESC LIMIT 1000").bind(getBrandId(env)).all<{ entity: string; actor: string; action: string }>()
  ).results;
  const uniq = (xs: string[]) => [...new Set(xs)].sort();
  return { entities: uniq(rows.map((r) => r.entity)), actors: uniq(rows.map((r) => r.actor)), actions: uniq(rows.map((r) => r.action)) };
}
