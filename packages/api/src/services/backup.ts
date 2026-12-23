import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, auditStatement } from "./audit.ts";
import { filesBucket } from "./product-files.ts";

// Owner-only "export all data": every brand table as JSON, paged by rowid. Nothing is secret-free here (customer names, emails and
// addresses are included), so it is owner-only, audited, and the R2 copy lives under `backups/`, a prefix the public `/media/*`
// route must never serve. A bucket with a public address of its own never gets one: the copy goes where files for sale go (FILES, else a private MEDIA).

export const BACKUP_TABLES = [
  "brands", "brand_currencies", "collections", "products", "product_media", "product_content", "feature_blocks", "feature_block_items",
  "product_variants", "variant_prices", "price_history", "suppliers", "variant_sources", "orders", "order_items", "order_events",
  "export_batches", "export_profiles", "pages", "nav_items", "content_blocks", "staff", "audit_log", "daily_stats", "refunds",
  "contact_messages", "email_signups", "media_assets", "merchant_center", "merchant_offers", "addon_migrations", "addon_state", "email_optouts", "store_events",
  "product_files", "order_files", "stock_changes", "discount_codes", "discount_uses", "gift_cards", "gift_card_entries", "gift_card_holds",
  "customer_accounts", "customer_former_emails", // not customer_sessions and customer_codes: keys to accounts, and short-lived
] as const;
export type BackupTable = (typeof BACKUP_TABLES)[number];

export const BACKUP_PAGE_SIZE = 500;
const MAX_PAGE_SIZE = 1000;
/** A page is cut short when its JSON passes this many characters (audit rows can hold whole page bodies). */
const MAX_PAGE_CHARS = 2_000_000;

const scope = (table: string): string => (table === "brands" ? "id = ?" : "brand_id = ?");

/** `extra`: tables of installed add-ons (their names are checked when the store starts, see addons/tables.ts). */
export async function backupOverview(env: Env, extra: readonly string[] = []) {
  const tables = [...BACKUP_TABLES, ...extra];
  const brandId = getBrandId(env);
  // One COUNT per table in a single batch. A UNION ALL over every table fails on D1, which allows at most 5 SELECT terms in a compound
  // statement (developers.cloudflare.com/d1/platform/limits, read 2026-12-10); Node's SQLite has no such limit, which hid it in tests.
  const results = await env.DB.batch(tables.map((t) => env.DB.prepare(`SELECT COUNT(*) AS rows FROM ${t} WHERE ${scope(t)}`).bind(brandId)));
  const by = new Map(tables.map((t, i) => [t, (results[i]?.results?.[0] as { rows: number } | undefined)?.rows ?? 0]));
  return { tables: tables.map((name) => ({ name, rows: by.get(name) ?? 0 })), pageSize: BACKUP_PAGE_SIZE, r2: filesBucket(env).bucket !== null };
}

const ExportInput = z.object({
  actor: Actor,
  table: z.string().max(80),
  cursor: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE).default(BACKUP_PAGE_SIZE),
  r2: z.boolean().default(false),
  stamp: z.string().regex(/^\d{8}T\d{6}Z$/).optional(),
});

export async function exportBackupPage(env: Env, rawInput: unknown, extra: readonly string[] = []): Promise<{ body: string; table: string; rows: number; nextCursor: number | null; r2Key: string | null }> {
  const input = ExportInput.parse(rawInput);
  // The name goes into the SQL text, so it must be one of ours.
  if (![...BACKUP_TABLES, ...extra].includes(input.table)) throw new ServiceError("invalid_input", "there is no such table to back up", 400);
  const { bucket, problem } = filesBucket(env);
  if (input.r2 && !bucket) {
    if (problem === "public_bucket") throw new ServiceError("files_bucket_public", "your media bucket has a public web address, so backups cannot go there: bind a second, private R2 bucket as FILES", 503);
    throw new ServiceError("media_not_configured", "the MEDIA bucket is not bound, so backups cannot be written to R2", 503);
  }
  const brandId = getBrandId(env);
  const rows = (
    await env.DB.prepare(`SELECT rowid AS _rowid, * FROM ${input.table} WHERE rowid > ? AND ${scope(input.table)} ORDER BY rowid LIMIT ?`)
      .bind(input.cursor, brandId, input.limit + 1)
      .all<Record<string, unknown> & { _rowid: number }>()
  ).results;
  const more = rows.length > input.limit;
  const parts: string[] = [];
  let chars = 0;
  let lastRowid = input.cursor;
  let cut = false;
  for (const row of rows.slice(0, input.limit)) {
    const text = JSON.stringify(row);
    if (parts.length > 0 && chars + text.length > MAX_PAGE_CHARS) {
      cut = true;
      break;
    }
    parts.push(text);
    chars += text.length;
    lastRowid = row._rowid;
  }
  const nextCursor = more || cut ? lastRowid : null;
  const stamp = input.stamp ?? new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const r2Key = input.r2 ? `backups/${stamp}/${input.table}-${input.cursor}.json` : null;
  const body = `{"table":${JSON.stringify(input.table)},"exportedAt":${JSON.stringify(new Date().toISOString())},"cursor":${input.cursor},"rows":[${parts.join(",")}],"nextCursor":${nextCursor === null ? "null" : nextCursor},"r2Key":${r2Key ? JSON.stringify(r2Key) : "null"}}`;
  if (r2Key) await bucket!.put(r2Key, body, { httpMetadata: { contentType: "application/json" } });
  await auditStatement(env, input.actor, "backup.export", "backup", input.table, { cursor: input.cursor, rows: parts.length, r2Key }).run();
  return { body, table: input.table, rows: parts.length, nextCursor, r2Key };
}
