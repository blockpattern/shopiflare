import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { forgetAnalyticsConfig } from "../analytics/salt.ts";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, auditStatement, bumpVersionStatement, loadBrand, safeJson } from "./audit.ts";
import { type Column, type Manifest, ManifestSchema, SCHEMA_VERSION, columnsOf, sha256, storedManifest, storedPartText } from "./backup-store.ts";
import { type Notes, cleanRow, typeProblem } from "./restore-clean.ts";
import { COUNT_AGAIN, type Plan, type TableChange, bindNames, duplicateQueries, extraQueries, previewQueries, restoreStatements, snapshotColumns, snapshotTables } from "./restore-sql.ts";
import { BRAND_SETTINGS, DESIGN_BLOCKS, PRODUCT_BLOCKS, RESTORE_GROUPS, type RestoreGroup, SECRET_COLUMNS, SETTINGS_BLOCKS, restoreRules } from "./restore-tables.ts";

// Bringing a backup back, in steps the browser drives:
//
//   start     reads the manifest and says which parts are needed          (status loading)
//   parts     one call per part: checked, cleaned, kept in restore_chunks
//   pictures  looks in the bucket for the pictures the backup uses
//   check     nothing twice, nothing missing; counts what would change    (status ready)
//   apply     the chosen groups, all in one transaction                   (status done)
//   undo      the same with the copy that apply made in that transaction  (status undone)
//
// Until `apply` nothing in the store changes, so a closed tab or a failure before it costs nothing: go on, or throw it away. `apply` and `undo` either
// happen as a whole or not at all, so there is no half-restored store, no price in between, and no reason to stop the checkout. A payment that was
// started before keeps the price it was started with, as after any price change.

type Status = "loading" | "ready" | "done" | "undone" | "closed";
interface JobRow { id: string; status: Status; source: string; header: string; info_json: string; created_by: string; created_at: string; updated_at: string; applied_at: string | null }

interface Info {
  /** Made by this store and unchanged since: see restore-clean.ts. */
  trusted: boolean;
  preview?: Preview;
  groups?: RestoreGroup[];
  /** Columns of the copy to go back to, by table. */
  undo?: Record<string, string[]>;
  /** The backup in the bucket that was made just before. */
  before?: string | null;
}

export interface Preview {
  /** `writes`: about how many rows D1 will count as written, on the high side (a new row counts once more for each index). */
  groups: { id: RestoreGroup; tables: TableChange[]; changes: number; writes: number }[];
  /** Fields of the store's settings that would change. */
  settings: { field: string; from: string | number | null; to: string | number | null }[];
  /** Products that can be bought again, and variants that go from sold out to in stock. */
  backOnSale: number;
  backInStock: number;
  /** Gift cards that come back, with what is on them. */
  giftCards: { currency: string; count: number; totalMinor: number }[];
  /** Orders the store has, of which the backup knows more (a refund, a parcel). They are not changed. */
  differentOrders: { count: number; numbers: number[] };
  /** Counted variants on orders that come back: the counts stay, so they need a look. */
  stockSold: number;
  cleaned: number;
  dropped: number;
  /** Tables, columns and settings in the backup that this version does not know. */
  unknown: string[];
  pictures: { missing: number; keys: string[] } | null;
}

/** What the free plan allows in a day (developers.cloudflare.com/d1/platform/pricing, read 2026-12-24: 100,000 rows written, back to zero at 00:00 UTC). */
export const FREE_WRITES_A_DAY = 100_000;
export const MAX_PART_CHARS = 1_900_000;
const UNDO_DAYS = 30;
const JOB = /^rs_[0-9a-f]{32}$/;

const loadJob = async (env: Env, id: string): Promise<JobRow> => {
  const row = JOB.test(id) ? await env.DB.prepare("SELECT * FROM restore_jobs WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id).first<JobRow>() : null;
  if (!row) throw new ServiceError("not_found", "restore not found", 404);
  return row;
};
const infoOf = (row: JobRow): Info => safeJson(row.info_json) as Info;
const manifestOf = (row: JobRow): Manifest => JSON.parse(row.header) as Manifest;
const expect = (row: JobRow, ...status: Status[]): void => {
  if (!status.includes(row.status)) throw new ServiceError("restore_state", "This restore has moved on. Reload the page.", 409, { status: row.status });
};

const wantedParts = (m: Manifest, addonTables: readonly string[]): number[] => {
  const tables = new Set(restoreRules(addonTables).map((r) => r.table));
  return m.parts.flatMap((p, i) => (tables.has(p.table) ? [i] : []));
};

export interface RestoreView {
  id: string;
  status: Status;
  source: "stored" | "file";
  createdBy: string;
  createdAt: string;
  appliedAt: string | null;
  /** The name to type before anything is written. */
  storeName: string;
  backup: { id: string; createdAt: string; store: { name: string; domain: string }; otherStore: boolean; older: boolean; made: boolean };
  /** Parts still to be sent (or read), by their place in the manifest. */
  missing: number[];
  total: number;
  preview: Preview | null;
  groups: RestoreGroup[];
  before: string | null;
}

async function view(env: Env, row: JobRow, addonTables: readonly string[]): Promise<RestoreView> {
  const m = manifestOf(row);
  const info = infoOf(row);
  const wanted = wantedParts(m, addonTables);
  const [brand, have] = await Promise.all([
    loadBrand(env),
    row.status === "loading" ? env.DB.prepare("SELECT n FROM restore_chunks WHERE job_id = ? AND kind = 'in' ORDER BY n LIMIT 20000").bind(row.id).all<{ n: number }>() : null,
  ]);
  const got = new Set(have?.results.map((r) => r.n));
  return {
    id: row.id, status: row.status, source: row.source === "stored" ? "stored" : "file", createdBy: row.created_by, createdAt: row.created_at, appliedAt: row.applied_at, storeName: brand.name,
    backup: { id: m.id, createdAt: m.createdAt, store: m.store, otherStore: m.store.domain !== brand.domain, older: m.schema < SCHEMA_VERSION, made: info.trusted },
    missing: row.status === "loading" ? wanted.filter((n) => !got.has(n)) : [], total: wanted.length, preview: info.preview ?? null, groups: info.groups ?? [], before: info.before ?? null,
  };
}

/** The restore that is being prepared, or else the last one when it can still be undone. */
export async function currentRestore(env: Env, addonTables: readonly string[]): Promise<RestoreView | null> {
  const row = await env.DB.prepare("SELECT * FROM restore_jobs WHERE brand_id = ? AND status IN ('loading', 'ready', 'done') ORDER BY (status = 'done'), updated_at DESC LIMIT 1").bind(getBrandId(env)).first<JobRow>();
  return row ? view(env, row, addonTables) : null;
}

export async function lastRestore(env: Env, addonTables: readonly string[]): Promise<RestoreView | null> {
  const row = await env.DB.prepare("SELECT * FROM restore_jobs WHERE brand_id = ? AND status = 'done' ORDER BY updated_at DESC LIMIT 1").bind(getBrandId(env)).first<JobRow>();
  return row ? view(env, row, addonTables) : null;
}

/** Drops what nobody needs any more: a restore that was left alone for two days (its rows hold customers' details), and old copies to go back to. */
export function pruneStatements(env: Env): D1PreparedStatement[] {
  const brandId = getBrandId(env);
  const old = `SELECT id FROM restore_jobs WHERE brand_id = ? AND ((status IN ('loading', 'ready') AND updated_at < datetime('now', '-2 days')) OR (status = 'done' AND updated_at < datetime('now', '-${UNDO_DAYS} days')))`;
  return [
    env.DB.prepare(`DELETE FROM restore_chunks WHERE job_id IN (${old})`).bind(brandId),
    env.DB.prepare(`UPDATE restore_jobs SET status = 'closed', updated_at = datetime('now') WHERE id IN (${old})`).bind(brandId),
  ];
}
export async function pruneRestores(env: Env): Promise<void> {
  try {
    await env.DB.batch(pruneStatements(env));
  } catch (err) {
    console.error("could not clear old restores", err);
  }
}

// ------------------------------------------------------------------ start and cancel

const StartInput = z.object({ actor: Actor, backup: z.string().max(40).optional(), header: z.string().max(900_000).optional() }).strict();

export async function startRestore(env: Env, raw: unknown, addonTables: readonly string[]): Promise<RestoreView> {
  const input = StartInput.parse(raw);
  if ((input.backup === undefined) === (input.header === undefined)) throw new ServiceError("invalid_input", "send a stored backup's id or a file's first line", 400);
  await env.DB.batch(pruneStatements(env));
  const text = input.header ?? (await storedManifest(env, input.backup!));
  if (text === null) throw new ServiceError("not_found", "This backup is not there any more, or it was never finished.", 404);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ServiceError("not_a_backup", "This file is not a backup of a Shopiflare store, or its beginning is damaged.", 422);
  }
  // Said first: a later version may have another manifest as well.
  const schema = (json as { schema?: unknown } | null)?.schema;
  if (typeof schema === "number" && schema > SCHEMA_VERSION) throw new ServiceError("backup_newer", "This backup was made by a newer version of Shopiflare. Update your store first, then restore it.", 409);
  const parsed = ManifestSchema.safeParse(json);
  if (!parsed.success) throw new ServiceError("not_a_backup", "This file is not a backup of a Shopiflare store, or its beginning is damaged.", 422);
  const m = parsed.data;
  if (wantedParts(m, addonTables).length === 0) throw new ServiceError("backup_empty", "There is nothing in this backup that can be brought back.", 422);

  // The same file again after the tab was closed: go on where it stopped.
  const open = await env.DB.prepare("SELECT * FROM restore_jobs WHERE brand_id = ? AND status IN ('loading', 'ready') LIMIT 1").bind(getBrandId(env)).first<JobRow>();
  if (open) {
    if (open.header === JSON.stringify(m)) return view(env, open, addonTables);
    throw openError(open);
  }
  const trusted = input.backup !== undefined || (await storedManifest(env, m.id)) === text;
  const id = `rs_${crypto.randomUUID().replace(/-/g, "")}`;
  const info: Info = { trusted };
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO restore_jobs (id, brand_id, status, source, header, info_json, created_by) VALUES (?, ?, 'loading', ?, ?, ?, ?)").bind(id, getBrandId(env), input.backup !== undefined ? "stored" : "file", JSON.stringify(m), JSON.stringify(info), input.actor),
      auditStatement(env, input.actor, "restore.start", "backup", m.id, { restore: id, store: m.store, createdAt: m.createdAt, source: input.backup !== undefined ? "stored" : "file" }),
    ]);
  } catch (err) {
    if (err instanceof Error && /UNIQUE constraint failed/i.test(err.message)) throw openError(null);
    throw err;
  }
  return view(env, await loadJob(env, id), addonTables);
}

const openError = (row: JobRow | null): ServiceError =>
  new ServiceError("restore_open", `Another restore is being prepared${row ? ` by ${row.created_by}` : ""}. Go on with that one or cancel it first.`, 409, row ? { restore: row.id } : {});

/** Throws away a restore that was not done, or the copy to go back to of one that was ("keep it as it is now"). */
export async function closeRestore(env: Env, rawActor: unknown, id: string): Promise<{ ok: true }> {
  const actor = Actor.parse(rawActor);
  const row = await loadJob(env, id);
  expect(row, "loading", "ready", "done");
  await env.DB.batch([
    env.DB.prepare("UPDATE restore_jobs SET status = 'closed', updated_at = datetime('now') WHERE brand_id = ? AND id = ? AND status = ?").bind(getBrandId(env), id, row.status),
    env.DB.prepare("DELETE FROM restore_chunks WHERE job_id = ? AND EXISTS (SELECT 1 FROM restore_jobs WHERE id = ? AND status = 'closed')").bind(id, id),
    auditStatement(env, actor, row.status === "done" ? "restore.keep" : "restore.cancel", "backup", manifestOf(row).id, { restore: id }),
  ]);
  return { ok: true };
}

// ------------------------------------------------------------------ parts

const damaged = (why: string): ServiceError => new ServiceError("backup_damaged", `This backup is damaged and cannot be used: ${why}.`, 422);

/** Pictures by their key, in JSON values and in the text of pages (`/media/media/...`). */
const PICTURES = /(?:"|\/media\/)(media\/[A-Za-z0-9._\/-]{1,280})/g;

export async function addPart(env: Env, id: string, n: number, body: string | null, addonTables: readonly string[]): Promise<{ ok: true; rows: number }> {
  const row = await loadJob(env, id);
  expect(row, "loading");
  const m = manifestOf(row);
  const p = m.parts[n];
  const trusted = infoOf(row).trusted;
  if (!p || !restoreRules(addonTables).some((r) => r.table === p.table)) throw new ServiceError("invalid_input", "that part is not needed", 400);
  const text = row.source === "stored" ? await storedPartText(env, m.id, n) : (body ?? "");
  if (text.length > MAX_PART_CHARS) throw new ServiceError("body_too_large", "This part of the backup is too large.", 413);
  if ((await sha256(text)) !== p.sha256) throw damaged("a part of it was changed or cut off");

  let part: { table?: unknown; columns?: unknown; rows?: unknown };
  try {
    part = JSON.parse(text) as typeof part;
  } catch {
    throw damaged("a part of it cannot be read");
  }
  const { table, columns, rows } = part ?? {};
  if (table !== p.table || !Array.isArray(columns) || !Array.isArray(rows) || rows.length !== p.rows || !columns.every((c): c is string => typeof c === "string") || new Set(columns).size !== columns.length || columns.length > 200) {
    throw damaged("a part of it does not match its list of contents");
  }

  const live = (await columnsOf(env, [p.table])).get(p.table)!;
  const secret = SECRET_COLUMNS[p.table] ?? [];
  const usable = live.filter((c) => c.name !== "brand_id" && !secret.includes(c.name));
  const kept = usable.filter((c) => columns.includes(c.name));
  // A column the backup does not know gets its default on rows that come back, and stays as it is on rows that exist. One without a default is not a backup of ours.
  const lacking = usable.find((c) => !kept.includes(c) && (c.pk > 0 || (c.notnull && c.dflt === null)));
  if (lacking) throw damaged(`"${p.table}" has no "${lacking.name}"`);
  const from = kept.map((c) => columns.indexOf(c.name));
  const notes: Notes = { cleaned: 0, dropped: 0 };
  const out: unknown[] = [];
  for (const r of rows as unknown[]) {
    if (!Array.isArray(r) || r.length !== columns.length) throw damaged("a row does not have the right number of values");
    const values = from.map((i) => (r as unknown[])[i]);
    if (!trusted) {
      const problem = typeProblem(values, kept);
      if (problem) throw damaged(`in "${p.table}", ${problem}`);
      if (!cleanRow(p.table, values, kept, notes)) continue;
    }
    out.push(values);
  }
  const json = JSON.stringify(out);
  if (new TextEncoder().encode(json).length > MAX_PART_CHARS) throw new ServiceError("body_too_large", "This part of the backup is too large.", 413);

  const known = live.map((c) => c.name);
  const unknown = columns.filter((c) => !known.includes(c));
  const pictures = restoreRules().some((r) => r.table === p.table && r.rule.group !== "orders") ? [...new Set([...json.matchAll(PICTURES)].map((x) => x[1]!))] : [];
  const put = (kind: string, tbl: string, value: string, count: number, cols: string | null = null): D1PreparedStatement =>
    env.DB.prepare("INSERT OR REPLACE INTO restore_chunks (job_id, brand_id, kind, tbl, n, cols, rows, count) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM restore_jobs WHERE id = ? AND status = 'loading')").bind(id, getBrandId(env), kind, tbl, n, cols, value, count, id);
  await env.DB.batch([
    put("in", p.table, json, out.length, JSON.stringify(kept.map((c) => c.name))),
    ...(pictures.length ? [put("pics", "", JSON.stringify(pictures), pictures.length)] : []),
    ...(notes.cleaned || notes.dropped || unknown.length ? [put("note", p.table, JSON.stringify({ ...notes, unknown }), 0)] : []),
    env.DB.prepare("UPDATE restore_jobs SET updated_at = datetime('now') WHERE id = ? AND status = 'loading'").bind(id),
  ]);
  return { ok: true, rows: out.length };
}

const PICTURES_PER_CALL = 100;

/** Looks for the next pictures in the bucket. They are not in a backup, so the owner should hear which ones are gone. */
export async function checkPictures(env: Env, id: string, after: string): Promise<{ done: boolean; after: string }> {
  const row = await loadJob(env, id);
  expect(row, "loading");
  const bucket = env.MEDIA;
  if (!bucket) return { done: true, after };
  const keys = (await env.DB.prepare("SELECT DISTINCT e.value AS k FROM restore_chunks c, json_each(c.rows) e WHERE c.job_id = ? AND c.kind = 'pics' AND e.value > ? ORDER BY e.value LIMIT ?").bind(id, after.slice(0, 400), PICTURES_PER_CALL).all<{ k: string }>()).results.map((r) => r.k);
  const there = await Promise.all(keys.map(async (k) => (await bucket.head(k)) !== null));
  const missing = keys.filter((_, i) => !there[i]);
  if (missing.length) {
    await env.DB.prepare("INSERT INTO restore_chunks (job_id, brand_id, kind, tbl, n, rows, count) SELECT ?, ?, 'missing', '', COALESCE(MAX(n), -1) + 1, ?, ? FROM restore_chunks WHERE job_id = ? AND kind = 'missing'").bind(id, getBrandId(env), JSON.stringify(missing), missing.length, id).run();
  }
  return { done: keys.length < PICTURES_PER_CALL, after: keys[keys.length - 1] ?? after };
}

// ------------------------------------------------------------------ check

/** The waiting tables and their columns. A table that was empty in the backup has no part, and that is a fact too: everything in it now is newer. */
async function waiting(env: Env, row: JobRow, live: ReadonlyMap<string, readonly Column[]>, addonTables: readonly string[]): Promise<Map<string, string[]>> {
  const m = manifestOf(row);
  const parts = (await env.DB.prepare("SELECT tbl, MIN(cols) AS a, MAX(cols) AS b FROM restore_chunks WHERE job_id = ? AND kind = 'in' GROUP BY tbl").bind(row.id).all<{ tbl: string; a: string; b: string }>()).results;
  const out = new Map<string, string[]>();
  for (const { table } of restoreRules(addonTables)) if (m.tables[table] === 0 && live.has(table)) out.set(table, live.get(table)!.map((c) => c.name));
  for (const p of parts) {
    if (p.a !== p.b) throw damaged(`the parts of "${p.tbl}" do not have the same columns`);
    out.set(p.tbl, JSON.parse(p.a) as string[]);
  }
  return out;
}

const liveColumns = (env: Env, addonTables: readonly string[]): Promise<Map<string, Column[]>> => columnsOf(env, [...new Set(restoreRules(addonTables).map((r) => r.table))]);

export async function checkRestore(env: Env, id: string, addonTables: readonly string[]): Promise<RestoreView> {
  const row = await loadJob(env, id);
  expect(row, "loading", "ready");
  const m = manifestOf(row);
  const live = await liveColumns(env, addonTables);
  if (row.status === "loading") {
    const v = await view(env, row, addonTables);
    if (v.missing.length) throw new ServiceError("parts_missing", "Not all of the backup has been read yet.", 409, { missing: v.missing });
  }
  for (const [t, n] of Object.entries(m.tables)) if (m.parts.reduce((sum, p) => sum + (p.table === t ? p.rows : 0), 0) !== n) throw damaged(`"${t}" is not complete`);
  const tables = await waiting(env, row, live, addonTables);
  const plan: Plan = { jobId: id, kind: "in", groups: RESTORE_GROUPS, tables, live, addonTables };
  const twice = (await env.DB.batch<{ tbl: string; twice: number }>(duplicateQueries(env, plan))).flatMap((r) => r.results).find((r) => r.twice > 0);
  if (twice) throw damaged(`something in "${twice.tbl}" is there twice`);

  const queries = previewQueries(env, plan);
  const answers = queries.length ? await env.DB.batch<Record<string, number | string>>(queries.flatMap((q) => q.statements)) : [];
  const indexes = new Map((await env.DB.prepare("SELECT tbl_name AS t, COUNT(*) AS n FROM sqlite_master WHERE type = 'index' GROUP BY tbl_name").all<{ t: string; n: number }>()).results.map((r) => [r.t, r.n]));
  const byGroup = new Map<RestoreGroup, TableChange[]>();
  let at = 0;
  for (const { side, statements } of queries) {
    const rs = statements.map(() => answers[at++]!.results);
    const first = rs[0]![0] as { total: number; added: number; changed: number };
    const change: TableChange = { ...side, total: first.total, added: first.added, changed: first.changed, later: Number(rs[1]?.[0]?.["later"] ?? 0), names: (rs[2] ?? []).map((r) => String(r["title"])) };
    const same = byGroup.get(side.group) ?? [];
    same.push(change);
    byGroup.set(side.group, same);
  }
  const more = extraQueries(env, plan);
  const extra = await env.DB.batch<Record<string, number | string | null>>([
    bindNames(backOnSaleSql(tables), env, plan),
    env.DB.prepare("SELECT rows FROM restore_chunks WHERE job_id = ? AND kind = 'note'").bind(id),
    env.DB.prepare("SELECT COUNT(DISTINCT e.value) AS n FROM restore_chunks c, json_each(c.rows) e WHERE c.job_id = ? AND c.kind = 'missing'").bind(id),
    env.DB.prepare("SELECT DISTINCT e.value AS k FROM restore_chunks c, json_each(c.rows) e WHERE c.job_id = ? AND c.kind = 'missing' ORDER BY 1 LIMIT 50").bind(id),
    env.DB.prepare(`SELECT json_extract(e.value, '$[${Math.max(0, tables.get("content_blocks")?.indexOf("key") ?? 0)}]') AS k FROM restore_chunks c, json_each(c.rows) e WHERE c.job_id = ? AND c.kind = 'in' AND c.tbl = 'content_blocks' LIMIT 500`).bind(id),
    env.DB.prepare("SELECT rows FROM restore_chunks WHERE job_id = ? AND kind = 'in' AND tbl = 'brands' LIMIT 1").bind(id),
    env.DB.prepare(`SELECT ${BRAND_SETTINGS.join(", ")} FROM brands WHERE id = ?`).bind(getBrandId(env)),
    more.cards, more.different, more.backInStock, more.sold,
  ]);
  const [cards, different, backInStock, sold] = extra.slice(7).map((r) => r.results as Record<string, number | string>[]) as [Record<string, number | string>[], Record<string, number | string>[], Record<string, number | string>[], Record<string, number | string>[]];
  const notes = extra[1]!.results.map((r) => JSON.parse(String(r["rows"])) as Notes & { unknown: string[] });
  const knownTables = new Set(Object.keys(m.tables).filter((t) => live.has(t)));
  const blocks: readonly string[] = [...DESIGN_BLOCKS, ...SETTINGS_BLOCKS, ...PRODUCT_BLOCKS, "settings.backups"];
  const unknown = new Set([...notes.flatMap((n) => n.unknown), ...extra[4]!.results.map((r) => String(r["k"])).filter((k) => !blocks.includes(k))]);
  for (const t of Object.keys(m.tables)) if (/^addon_/.test(t) && !knownTables.has(t) && t !== "addon_migrations" && t !== "addon_state" && m.tables[t]! > 0) unknown.add(t);

  const brandCols = tables.get("brands") ?? [];
  const then = (safeJson(extra[5]!.results[0]?.["rows"] as string | undefined) as (string | number | null)[][] | null)?.[0];
  const now = extra[6]!.results[0]!;
  const settings = then ? BRAND_SETTINGS.filter((c) => brandCols.includes(c) && then[brandCols.indexOf(c)] !== now[c]).map((c) => ({ field: c, from: now[c]!, to: then[brandCols.indexOf(c)]! })) : [];

  const preview: Preview = {
    groups: RESTORE_GROUPS.flatMap((g) => {
      const list = byGroup.get(g);
      if (!list) return [];
      const changes = list.reduce((n, t) => n + t.added + t.changed + t.later, 0);
      const children = g === "orders" && list.some((t) => t.table === "orders" && t.added > 0) ? list.filter((t) => t.added === 0).reduce((n, t) => n + t.total, 0) : 0;
      return [{ id: g, tables: list, changes, writes: list.reduce((n, t) => n + (t.added + t.later) * (1 + (indexes.get(t.table) ?? 0)) + t.changed * 2, 0) + children * 3 }];
    }),
    settings,
    backOnSale: Number(extra[0]!.results[0]?.["n"] ?? 0),
    backInStock: Number(backInStock[0]?.["n"] ?? 0),
    giftCards: cards.map((c) => ({ currency: String(c["currency"]), count: Number(c["n"]), totalMinor: Number(c["total"]) })),
    differentOrders: { count: Number(different[0]?.["n"] ?? 0), numbers: different.map((o) => Number(o["number"])) },
    stockSold: Number(sold[0]?.["n"] ?? 0),
    cleaned: notes.reduce((n, x) => n + x.cleaned, 0),
    dropped: notes.reduce((n, x) => n + x.dropped, 0),
    unknown: [...unknown].slice(0, 20),
    pictures: env.MEDIA ? { missing: Number(extra[2]!.results[0]?.["n"] ?? 0), keys: extra[3]!.results.map((r) => String(r["k"])) } : null,
  };
  await env.DB.prepare("UPDATE restore_jobs SET status = 'ready', info_json = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ? AND status IN ('loading', 'ready')").bind(JSON.stringify({ ...infoOf(row), preview } satisfies Info), getBrandId(env), id).run();
  return view(env, await loadJob(env, id), addonTables);
}

function backOnSaleSql(tables: ReadonlyMap<string, readonly string[]>): string {
  const cols = tables.get("products");
  if (!cols?.includes("status")) return "SELECT 0 AS n";
  const at = (c: string): string => `json_extract(e.value, '$[${cols.indexOf(c)}]')`;
  return `SELECT COUNT(*) AS n FROM restore_chunks c, json_each(c.rows) e LEFT JOIN products p ON p.id = ${at("id")} AND p.brand_id = :b WHERE c.job_id = :j AND c.kind = :k AND c.tbl = 'products' AND ${at("status")} = 'active' AND (p.id IS NULL OR p.status <> 'active')`;
}

// ------------------------------------------------------------------ apply and undo

const ApplyInput = z
  .object({ actor: Actor, groups: z.array(z.enum(RESTORE_GROUPS)).min(1).max(RESTORE_GROUPS.length), confirm: z.string().max(200), before: z.string().max(40).nullable().optional() })
  .strict();

export interface RestoreResult extends RestoreView {
  after: { /** Variants on sale without a price in a currency the store sells in. */ noPrice: number; /** Digital products that came back as a draft: their files are gone. */ noFiles: number; /** Counted variants on orders that came back, and how many were sold. */ countAgain: { name: string; sold: number }[] };
}

const squash = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
async function confirmName(env: Env, typed: string): Promise<void> {
  const { name } = await loadBrand(env);
  if (squash(typed) !== squash(name)) throw new ServiceError("confirm_mismatch", "That is not the name of your store. Type it as it is shown.", 400);
}

/** Moves the job on inside the batch. When it is not in the state it should be in, `status` becomes NULL, which the table refuses, and the whole batch is undone. */
const claim = (env: Env, id: string, from: Status, to: Status, info: Info): D1PreparedStatement =>
  env.DB.prepare(`UPDATE restore_jobs SET status = CASE WHEN status = ? THEN ? ELSE NULL END, info_json = ?, updated_at = datetime('now')${to === "done" ? ", applied_at = datetime('now')" : ""} WHERE brand_id = ? AND id = ?`).bind(from, to, JSON.stringify(info), getBrandId(env), id);

async function runAll(env: Env, id: string, statements: D1PreparedStatement[], to: Status): Promise<void> {
  try {
    await env.DB.batch(statements);
  } catch (err) {
    // The answer can get lost after the work was done. The job says which it was.
    const now = await env.DB.prepare("SELECT status FROM restore_jobs WHERE id = ?").bind(id).first<{ status: Status }>().catch(() => null);
    if (now?.status === to) return;
    // Not reached at all: it may have been done.
    if (!now) throw new ServiceError("restore_unknown", "We could not check whether it was done. Reload this page to see.", 503);
    console.error("restore: nothing was changed", err);
    const message = err instanceof Error ? err.message : "";
    if (/NOT NULL constraint failed: restore_jobs\.status/i.test(message)) throw new ServiceError("restore_state", "This restore has moved on. Reload the page.", 409);
    if (/daily.*limit|exceeded.*limit/i.test(message)) throw new ServiceError("daily_limit", "Nothing was changed: your Cloudflare plan's writes for today are used up. They start again at midnight UTC. You can go on then.", 503);
    throw new ServiceError("restore_failed", "Nothing was changed: the restore stopped and your store is as it was. Try again, or bring back one group at a time.", 500);
  }
}

export async function applyRestore(env: Env, id: string, raw: unknown, addonTables: readonly string[]): Promise<RestoreResult> {
  const input = ApplyInput.parse(raw);
  const row = await loadJob(env, id);
  // Sent twice, or the answer was lost: it is done already.
  if (row.status === "done") return result(env, id, addonTables);
  expect(row, "ready");
  await confirmName(env, input.confirm);
  const live = await liveColumns(env, addonTables);
  const tables = await waiting(env, row, live, addonTables);
  const groups = RESTORE_GROUPS.filter((g) => input.groups.includes(g));
  const plan: Plan = { jobId: id, kind: "in", groups, tables, live, addonTables };
  const m = manifestOf(row);
  const info: Info = { ...infoOf(row), groups, undo: Object.fromEntries(snapshotTables(plan).map((t) => [t, snapshotColumns(plan, t)])), before: input.before ?? null };
  const brandId = getBrandId(env);
  await runAll(env, id, [
    env.DB.prepare("PRAGMA defer_foreign_keys = on"),
    claim(env, id, "ready", "done", info),
    // One way back at a time: the copy of an earlier restore goes.
    env.DB.prepare("DELETE FROM restore_chunks WHERE brand_id = ? AND job_id <> ?").bind(brandId, id),
    env.DB.prepare("UPDATE restore_jobs SET status = 'closed' WHERE brand_id = ? AND id <> ? AND status IN ('done', 'undone')").bind(brandId, id),
    ...restoreStatements(env, plan),
    env.DB.prepare("DELETE FROM restore_chunks WHERE job_id = ? AND kind IN ('in', 'pics', 'missing', 'note')").bind(id),
    ...groups.map((g) => auditStatement(env, input.actor, "restore.group", "backup", m.id, { restore: id, group: g, changes: infoOf(row).preview?.groups.find((x) => x.id === g)?.tables.map(({ table, added, changed, later }) => ({ table, added, changed, later })) })),
    auditStatement(env, input.actor, "restore.done", "backup", m.id, { restore: id, groups, before: input.before ?? null }),
    bumpVersionStatement(env),
  ], "done");
  forgetAnalyticsConfig(env);
  return result(env, id, addonTables);
}

async function result(env: Env, id: string, addonTables: readonly string[]): Promise<RestoreResult> {
  const v = await view(env, await loadJob(env, id), addonTables);
  const brandId = getBrandId(env);
  const [price, files, again] = await env.DB.batch<{ n: number; name: string; sold: number }>([
    env.DB.prepare(
      "SELECT COUNT(DISTINCT v.id) AS n FROM product_variants v JOIN products p ON p.id = v.product_id AND p.status = 'active' JOIN brand_currencies c ON c.brand_id = v.brand_id AND c.enabled = 1 " +
        "LEFT JOIN variant_prices pr ON pr.variant_id = v.id AND pr.currency = c.currency WHERE v.brand_id = ? AND pr.variant_id IS NULL",
    ).bind(brandId),
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM products p WHERE p.brand_id = ? AND p.requires_shipping = 0 AND p.status = 'draft' AND p.id IN (SELECT e.value FROM restore_chunks c, json_each(c.rows) e WHERE c.job_id = ? AND c.kind = 'added' AND c.tbl = 'products')",
    ).bind(brandId, id),
    env.DB.prepare(COUNT_AGAIN).bind(id),
  ]);
  return { ...v, after: { noPrice: price!.results[0]!.n, noFiles: files!.results[0]!.n, countAgain: again!.results.map((r) => ({ name: r.name, sold: r.sold })) } };
}

export async function undoRestore(env: Env, rawActor: unknown, id: string, addonTables: readonly string[]): Promise<{ ok: true }> {
  const actor = Actor.parse(rawActor);
  const row = await loadJob(env, id);
  if (row.status === "undone") return { ok: true };
  expect(row, "done");
  const info = infoOf(row);
  const live = await liveColumns(env, addonTables);
  // A table or column that went away with an update since is left out; one that is new keeps what it has.
  const plan: Plan = { jobId: id, kind: "undo", groups: info.groups ?? [], tables: new Map(Object.entries(info.undo ?? {}).filter(([t]) => live.has(t))), live, addonTables, appliedAt: row.applied_at };
  await runAll(env, id, [
    env.DB.prepare("PRAGMA defer_foreign_keys = on"),
    claim(env, id, "done", "undone", info),
    ...restoreStatements(env, plan),
    env.DB.prepare("DELETE FROM restore_chunks WHERE job_id = ?").bind(id),
    auditStatement(env, actor, "restore.undo", "backup", manifestOf(row).id, { restore: id, groups: info.groups }),
    bumpVersionStatement(env),
  ], "undone");
  forgetAnalyticsConfig(env);
  return { ok: true };
}
