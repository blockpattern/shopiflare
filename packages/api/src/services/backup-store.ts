import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, auditStatement, loadBrand, safeJson } from "./audit.ts";
import { BACKUP_TABLES } from "./backup.ts";
import { filesBucket } from "./product-files.ts";
import { SECRET_COLUMNS } from "./restore-tables.ts";

// Backups in one piece: every table in parts of about 120 KB, and a manifest with the count and the SHA-256 of each part. They are kept in the
// private bucket under `backups/<id>/` (see filesBucket: never a bucket with a public address), or put together by the browser when there is none.
//
//   backups/20261224T052903Z-1f0c/p00000.json   {"table":"products","columns":[...],"rows":[[...],...]}
//   backups/20261224T052903Z-1f0c/manifest.json {"format":"shopiflare-backup","v":2,...}   written last: without it the backup is not finished
//
// As a file: the manifest on the first line, then one part on each line (JSON has no line breaks of its own).
//
// The database builds the JSON (json_group_array), so the Worker only passes text on: that is what keeps a big store inside the free plan's 10 ms
// of CPU. Read 2026-12-24 at developers.cloudflare.com: D1 allows 50 queries in a run on Free, a batch counts as one, and a value or row is at most
// 2,000,000 bytes (d1/platform/limits); a run may make 1,000 calls to R2 and other Cloudflare services on Free (workers/platform/limits).

export const BACKUP_FORMAT = "shopiflare-backup";
/** The number of the newest migration. A backup with a higher one is refused. test/restore.test.ts keeps it equal to the files. */
export const SCHEMA_VERSION = 29;
/** package.json's version, for the reader of a backup. Kept equal by the same test. */
export const ENGINE_VERSION = "0.1.0";

export const PART_BYTES = 120_000;
const PART_ROWS = 500;
/** Tables read together in one batch, their first part each. Most stores are done after four of these. */
const TABLES_PER_BATCH = 12;
const PREFIX = "backups/";
export const BACKUP_ID = /^\d{8}T\d{6}Z(?:-[0-9a-f]{4})?$/;
const PART_NAME = /^p\d{5}\.json$/;
/** A page of the earlier format: `<table>-<cursor>.json`. */
const OLD_PAGE = /^([a-z][a-z0-9_]*)-(\d+)\.json$/;

export type BackupKind = "manual" | "auto" | "before";

export const ManifestSchema = z.object({
  format: z.literal(BACKUP_FORMAT),
  v: z.literal(2),
  id: z.string().regex(BACKUP_ID),
  kind: z.enum(["manual", "auto", "before", "download", "older"]).default("manual"),
  createdAt: z.string().max(40),
  schema: z.number().int().min(0).max(100_000),
  engine: z.string().max(40).default(""),
  store: z.object({ name: z.string().max(200), domain: z.string().max(300) }),
  tables: z.record(z.string().regex(/^[a-z][a-z0-9_]{0,79}$/), z.number().int().min(0).max(100_000_000)).refine((t) => Object.keys(t).length <= 300, "too many tables"),
  parts: z.array(z.object({ table: z.string().max(80), rows: z.number().int().min(0).max(1_000_000), sha256: z.string().regex(/^[0-9a-f]{64}$/) })).max(20_000),
});
export type Manifest = z.infer<typeof ManifestSchema>;

export async function sha256(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** SQL names come from the database's own schema and from our lists, never from a request. This is the belt to those braces. */
export function ident(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(name)) throw new ServiceError("invalid_input", `"${name}" is not a usable name`, 400);
  return `"${name}"`;
}

export interface Column { name: string; type: string; notnull: boolean; dflt: string | null; pk: number }

export async function columnsOf(env: Env, tables: readonly string[]): Promise<Map<string, Column[]>> {
  if (tables.length === 0) return new Map();
  const res = await env.DB.batch<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(tables.map((t) => env.DB.prepare(`PRAGMA table_info(${ident(t)})`)));
  return new Map(tables.map((t, i) => [t, res[i]!.results.map((c) => ({ name: c.name, type: c.type.toUpperCase(), notnull: c.notnull === 1, dflt: c.dflt_value, pk: c.pk }))]));
}

// ------------------------------------------------------------------ reading a part out of the database

interface PartRow { rows: string | null; n: number; last: number | null; seen: number }

function partStatement(env: Env, table: string, columns: readonly string[], cursor: number): D1PreparedStatement {
  // A BLOB cannot be put in JSON; the engine has none, an add-on might.
  const values = columns.map((c) => `CASE typeof(${ident(c)}) WHEN 'blob' THEN NULL ELSE ${ident(c)} END`).join(", ");
  return env.DB.prepare(
    `SELECT json_group_array(json(j)) FILTER (WHERE fits) AS rows, COUNT(*) FILTER (WHERE fits) AS n, MAX(rid) FILTER (WHERE fits) AS last, COUNT(*) AS seen FROM (` +
      `SELECT rid, j, (SUM(octet_length(j)) OVER (ORDER BY rid ROWS UNBOUNDED PRECEDING) <= ${PART_BYTES} OR ROW_NUMBER() OVER (ORDER BY rid) = 1) AS fits FROM (` +
      `SELECT rowid AS rid, json_array(${values}) AS j FROM ${ident(table)} WHERE rowid > ? AND ${table === "brands" ? "id" : "brand_id"} = ? ORDER BY rowid LIMIT ${PART_ROWS}))`,
  ).bind(cursor, getBrandId(env));
}

export interface Position { t: number; c: number; n: number }
/** `next`: where the table goes on, or null when this was the last of it. */
export interface Part { table: string; rows: number; text: string; next: number | null }

const exported = (table: string, cols: Column[]): string[] => cols.map((c) => c.name).filter((c) => !(SECRET_COLUMNS[table] ?? []).includes(c));

function toPart(table: string, columns: string[], row: PartRow | undefined): Part {
  const n = row?.n ?? 0;
  return { table, rows: n, text: `{"table":${JSON.stringify(table)},"columns":${JSON.stringify(columns)},"rows":${n ? row!.rows : "[]"}}`, next: n > 0 && (row!.seen > n || n === PART_ROWS) ? row!.last : null };
}

/** One part, for a download when there is no private bucket to keep backups in. */
export async function readPart(env: Env, table: string, cursor: number, extra: readonly string[]): Promise<Part> {
  if (![...BACKUP_TABLES, ...extra].includes(table)) throw new ServiceError("invalid_input", "there is no such table to back up", 400);
  if (!Number.isSafeInteger(cursor) || cursor < 0) throw new ServiceError("invalid_input", "invalid cursor", 400);
  const columns = exported(table, (await columnsOf(env, [table])).get(table)!);
  return toPart(table, columns, (await partStatement(env, table, columns, cursor).all<PartRow>()).results[0]);
}

export async function newManifest(env: Env, kind: Manifest["kind"], id: string): Promise<Manifest> {
  const brand = await loadBrand(env);
  return { format: BACKUP_FORMAT, v: 2, id, kind, createdAt: new Date().toISOString(), schema: SCHEMA_VERSION, engine: ENGINE_VERSION, store: { name: brand.name, domain: brand.domain }, tables: {}, parts: [] };
}

// ------------------------------------------------------------------ making one in the bucket

export function backupBucket(env: Env): R2Bucket {
  const { bucket, problem } = filesBucket(env);
  if (bucket) return bucket;
  if (problem === "public_bucket") throw new ServiceError("files_bucket_public", "Your media bucket has a public web address, so backups cannot go there. Bind a second, private R2 bucket as FILES.", 503);
  throw new ServiceError("media_not_configured", "There is no private storage for backups yet. Download the backup instead.", 503);
}

export function newBackupId(now = new Date()): string {
  const tail = Array.from(crypto.getRandomValues(new Uint8Array(2)), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${tail}`;
}

const need = (id: string): string => {
  if (!BACKUP_ID.test(id)) throw new ServiceError("not_found", "backup not found", 404);
  return id;
};
const partKey = (id: string, n: number): string => `${PREFIX}${id}/p${String(n).padStart(5, "0")}.json`;
const PositionSchema = z.object({ t: z.number().int().min(0).max(1000), c: z.number().int().min(0), n: z.number().int().min(0).max(19_999) }).strict();

export interface StepResult { done: boolean; next: Position; table: string | null; progress: number }

/**
 * Writes the next parts, using at most `calls` database queries, and says where it stopped. Running a step twice writes the same objects again, so a
 * lost answer does no harm. The last step writes the manifest from what is really in the bucket.
 */
export async function backupStep(env: Env, id: string, kind: BackupKind, rawAt: unknown, extra: readonly string[], calls = 4): Promise<StepResult> {
  need(id);
  const bucket = backupBucket(env);
  const at = { ...PositionSchema.parse(rawAt ?? { t: 0, c: 0, n: 0 }) };
  const tables = [...BACKUP_TABLES, ...extra];
  const columns = await columnsOf(env, tables);
  const cols = (t: string): string[] => exported(t, columns.get(t)!);
  const put = async (p: Part): Promise<void> => {
    if (p.rows === 0) return;
    await bucket.put(partKey(id, at.n), p.text, { httpMetadata: { contentType: "application/json" }, customMetadata: { table: p.table, rows: String(p.rows), sha256: await sha256(p.text) } });
    at.n += 1;
  };
  for (let left = Math.max(1, calls - 1); left > 0 && at.t < tables.length; left--) {
    const group = at.c > 0 ? [tables[at.t]!] : tables.slice(at.t, at.t + TABLES_PER_BATCH);
    const res = await env.DB.batch<PartRow>(group.map((t) => partStatement(env, t, cols(t), at.c)));
    for (const [i, table] of group.entries()) {
      const p = toPart(table, cols(table), res[i]!.results[0]);
      await put(p);
      // There is more, so this table goes on alone in the next round.
      if (p.next !== null) {
        at.c = p.next;
        break;
      }
      at.t += 1;
      at.c = 0;
    }
  }
  if (at.t < tables.length) return { done: false, next: at, table: tables[at.t]!, progress: at.t / tables.length };

  const m = await newManifest(env, kind, id);
  for (const t of tables) m.tables[t] = 0;
  let bytes = 0;
  for (const o of await listAll(bucket, `${PREFIX}${id}/`)) {
    const n = /\/p(\d{5})\.json$/.exec(o.key)?.[1];
    // Left over from a run that was longer (it was started again and there is less now).
    if (n === undefined || Number(n) >= at.n) continue;
    const meta = o.customMetadata ?? {};
    m.parts[Number(n)] = { table: meta["table"]!, rows: Number(meta["rows"]), sha256: meta["sha256"]! };
    m.tables[meta["table"]!] = (m.tables[meta["table"]!] ?? 0) + Number(meta["rows"]);
    bytes += o.size;
  }
  ManifestSchema.parse(m); // a hole in the list of parts stops here, before the backup can look finished
  const rows = m.parts.reduce((n, p) => n + p.rows, 0);
  const text = JSON.stringify(m);
  await bucket.put(`${PREFIX}${id}/manifest.json`, text, {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { kind, createdAt: m.createdAt, rows: String(rows), bytes: String(bytes + text.length), products: String(m.tables["products"] ?? 0), orders: String(m.tables["orders"] ?? 0) },
  });
  if (kind === "before") await prune(env, "before", DEFAULT_KEEP).catch((err) => console.error("could not delete old backups", err));
  return { done: true, next: at, table: null, progress: 1 };
}

async function listAll(bucket: R2Bucket, prefix: string): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let cursor: string | undefined;
  do {
    // `include`: metadata comes only when it is asked for, and then a page may hold fewer objects (developers.cloudflare.com/r2/api/workers/workers-api-reference, read 2026-12-24).
    const page: R2Objects = await bucket.list({ prefix, include: ["customMetadata"], ...(cursor ? { cursor } : {}) } as R2ListOptions);
    out.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

export async function startBackup(env: Env, rawActor: unknown, kind: "manual" | "before", nowMs = Date.now()): Promise<{ id: string; next: Position }> {
  const actor = Actor.parse(rawActor);
  backupBucket(env);
  const id = newBackupId(new Date(nowMs));
  await auditStatement(env, actor, "backup.create", "backup", id, { kind }).run();
  return { id, next: { t: 0, c: 0, n: 0 } };
}

// ------------------------------------------------------------------ the list, a download, deleting

export interface StoredBackup {
  id: string;
  createdAt: string;
  kind: BackupKind | "older";
  /** False: it was stopped halfway and cannot be restored. */
  complete: boolean;
  /** The weekly one that is being made: a part each hour. */
  running?: true;
  bytes: number | null;
  rows: number | null;
  products: number | null;
  orders: number | null;
}

const MAX_LISTED = 40;
const idTime = (id: string): string => id.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z.*$/, "$1-$2-$3T$4:$5:$6Z");

export async function listStored(env: Env, most = MAX_LISTED): Promise<{ items: StoredBackup[]; more: number }> {
  const { bucket } = filesBucket(env);
  if (!bucket) return { items: [], more: 0 };
  const found = new Set<string>(); // a prefix whose objects fall on two pages may come twice
  let cursor: string | undefined;
  do {
    const page: R2Objects = await bucket.list({ prefix: PREFIX, delimiter: "/", ...(cursor ? { cursor } : {}) });
    for (const p of page.delimitedPrefixes) if (BACKUP_ID.test(p.slice(PREFIX.length, -1))) found.add(p.slice(PREFIX.length, -1));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const ids = [...found].sort().reverse();
  const items = await Promise.all(ids.slice(0, most).map(async (id): Promise<StoredBackup> => {
    const head = await bucket.head(`${PREFIX}${id}/manifest.json`);
    const m = head?.customMetadata;
    const num = (k: string): number | null => (m?.[k] === undefined ? null : Number(m[k]));
    // Without a manifest: a copy from before there were manifests (pages named after their table), or one that was never finished.
    const older = !head && !id.includes("-");
    return { id, createdAt: m?.["createdAt"] ?? idTime(id), kind: older ? "older" : ((m?.["kind"] as BackupKind | undefined) ?? "manual"), complete: !!head || older, bytes: num("bytes"), rows: num("rows"), products: num("products"), orders: num("orders") };
  }));
  return { items, more: Math.max(0, ids.length - most) };
}

/** The manifest as it is stored, or null. */
export async function storedManifest(env: Env, id: string): Promise<string | null> {
  const { bucket } = filesBucket(env);
  if (!bucket || !BACKUP_ID.test(id)) return null;
  const o = await bucket.get(`${PREFIX}${id}/manifest.json`);
  return o ? o.text() : null;
}

/** What a browser needs to fetch a backup: the manifest's text, or the page names of an earlier copy. */
export async function openStored(env: Env, rawActor: unknown, id: string): Promise<{ manifest: string } | { pages: string[] }> {
  need(id);
  const bucket = backupBucket(env);
  const manifest = await storedManifest(env, id);
  const names = manifest ? [] : (await listAll(bucket, `${PREFIX}${id}/`)).map((o) => o.key.slice(PREFIX.length + id.length + 1)).filter((n) => OLD_PAGE.test(n));
  if (!manifest && names.length === 0) throw new ServiceError("not_found", "backup not found", 404);
  await auditStatement(env, Actor.parse(rawActor), "backup.open", "backup", id, {}).run();
  return manifest ? { manifest } : { pages: names };
}

export async function storedPart(env: Env, id: string, name: string): Promise<R2ObjectBody> {
  need(id);
  if (!PART_NAME.test(name) && !OLD_PAGE.test(name)) throw new ServiceError("not_found", "backup part not found", 404);
  const o = await backupBucket(env).get(`${PREFIX}${id}/${name}`);
  if (!o) throw new ServiceError("not_found", "A part of this backup is missing.", 404);
  return o;
}

export const storedPartText = async (env: Env, id: string, n: number): Promise<string> => (await storedPart(env, id, `p${String(n).padStart(5, "0")}.json`)).text();

async function dropObjects(bucket: R2Bucket, id: string): Promise<void> {
  // The manifest first: if this is cut off, what is left does not look like a backup.
  await bucket.delete(`${PREFIX}${id}/manifest.json`);
  const keys = (await listAll(bucket, `${PREFIX}${id}/`)).map((o) => o.key);
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete(keys.slice(i, i + 1000));
}

export async function deleteStored(env: Env, rawActor: unknown, id: string): Promise<{ ok: true }> {
  need(id);
  const actor = Actor.parse(rawActor);
  await dropObjects(backupBucket(env), id);
  const s = await loadState(env);
  // The weekly one that was being made: the next hour starts a new one, not in the middle of this.
  await env.DB.batch([...(s.job?.id === id ? [saveState(env, { ...s, job: null, error: null }, actor)] : []), auditStatement(env, actor, "backup.delete", "backup", id, {})]);
  return { ok: true };
}

// ------------------------------------------------------------------ every week, by the hourly cron

const SETTINGS_KEY = "settings.backups";
const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
const MAX_FAILS = 3;
export const DEFAULT_KEEP = 4;
const StateSchema = z.object({
  weekly: z.boolean().default(false),
  keep: z.number().int().min(1).max(26).default(DEFAULT_KEEP),
  lastAt: z.number().nullable().default(null),
  error: z.string().nullable().default(null),
  /** `at`: when it last got further. `fails`: how often it stopped since. */
  job: z.object({ id: z.string().regex(BACKUP_ID), next: PositionSchema, at: z.number().default(0), fails: z.number().default(0) }).nullable().default(null),
});
type State = z.infer<typeof StateSchema>;

async function loadState(env: Env): Promise<State> {
  const row = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?").bind(getBrandId(env), SETTINGS_KEY).first<{ value_json: string }>();
  const p = StateSchema.safeParse(safeJson(row?.value_json) ?? {});
  return p.success ? p.data : StateSchema.parse({});
}
const saveState = (env: Env, s: State, by: string | null): D1PreparedStatement =>
  env.DB.prepare(
    "INSERT INTO content_blocks (brand_id, key, value_json, updated_at, updated_by) VALUES (?, ?, ?, datetime('now'), ?) " +
      "ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
  ).bind(getBrandId(env), SETTINGS_KEY, JSON.stringify(s), by);

export interface BackupSettings { weekly: boolean; keep: number; lastAt: string | null; error: string | null }
const settingsView = (s: State): BackupSettings => ({ weekly: s.weekly, keep: s.keep, lastAt: s.lastAt === null ? null : new Date(s.lastAt).toISOString(), error: s.error });
/** The Backups page: the list and the weekly settings, with the one that is being made marked. */
export async function backupPage(env: Env): Promise<{ items: StoredBackup[]; more: number; settings: BackupSettings }> {
  const [stored, s] = await Promise.all([listStored(env), loadState(env)]);
  return { ...stored, items: stored.items.map((b) => (b.id === s.job?.id && !b.complete ? { ...b, kind: "auto", running: true } : b)), settings: settingsView(s) };
}

export async function saveBackupSettings(env: Env, raw: unknown): Promise<BackupSettings> {
  const input = z.object({ actor: Actor, weekly: z.boolean(), keep: z.number().int().min(1).max(26) }).strict().parse(raw);
  if (input.weekly) backupBucket(env);
  const before = await loadState(env);
  const after: State = { ...before, weekly: input.weekly, keep: input.keep, error: null, job: input.weekly ? before.job : null };
  // What there was of an unfinished one goes too. If that does not work it is in the list, to delete by hand.
  if (before.job && !after.job) await dropObjects(backupBucket(env), before.job.id).catch((err) => console.error("could not delete an unfinished backup", err));
  await env.DB.batch([saveState(env, after, input.actor), auditStatement(env, input.actor, "backup.settings", "settings", "backups", { before: { weekly: before.weekly, keep: before.keep }, after: { weekly: after.weekly, keep: after.keep } })]);
  return settingsView(after);
}

/** The oldest backups of this kind beyond `keep`. The ones an owner made are never deleted for them. */
async function prune(env: Env, kind: "auto" | "before", keep: number): Promise<void> {
  const { items } = await listStored(env, 300); // also behind a long row of the owner's own
  for (const b of items.filter((x) => x.kind === kind && x.complete).slice(keep, keep + 3)) await dropObjects(backupBucket(env), b.id);
}

/**
 * One turn of the cron. One small read when there is nothing to do; otherwise at most 6 more queries, and the rest in the next hour. A shop whose
 * products change while it runs gets a backup with both: a restore leaves out rows whose product is not in it.
 */
export async function backupHour(env: Env, tables: () => Promise<readonly string[]>, nowMs = Date.now()): Promise<void> {
  try {
    const s = await loadState(env);
    if (!s.weekly) return;
    if (!s.job && s.lastAt !== null && nowMs - s.lastAt < WEEK_MS) return;
    if (!filesBucket(env).bucket) return;
    // One that keeps failing at the same place, or got no further for a day, starts again from the beginning.
    const stuck = s.job && (s.job.fails >= MAX_FAILS || (s.job.at > 0 && nowMs - s.job.at > DAY_MS));
    if (s.job && stuck) await dropObjects(backupBucket(env), s.job.id).catch((err) => console.error("could not delete an unfinished backup", err));
    const job = s.job && !stuck ? s.job : { id: newBackupId(new Date(nowMs)), next: { t: 0, c: 0, n: 0 }, at: nowMs, fails: 0 };
    try {
      const r = await backupStep(env, job.id, "auto", job.next, await tables(), 5);
      const next: State = r.done ? { ...s, job: null, lastAt: nowMs, error: null } : { ...s, job: { id: job.id, next: r.next, at: nowMs, fails: 0 }, error: null };
      await env.DB.batch([saveState(env, next, null), ...(r.done ? [auditStatement(env, "system", "backup.create", "backup", job.id, { kind: "auto" })] : [])]);
      if (r.done) await prune(env, "auto", s.keep);
    } catch (err) {
      console.error("the weekly backup failed", err);
      await saveState(env, { ...s, job: { ...job, fails: job.fails + 1 }, error: `It stopped at ${new Date(nowMs).toISOString()} and tries again every hour.` }, null).run();
    }
  } catch (err) {
    console.error("the weekly backup failed", err);
  }
}
