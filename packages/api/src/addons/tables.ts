import { getBrandId } from "@shopiflare/shared";
import type { Addon } from "../addon.ts";
import type { Env } from "../env.ts";
import { startPlaces } from "./events.ts";

// An add-on's own tables. The add-on carries the statements; the engine runs the ones this database has not had yet, once, the first time any
// part of an add-on is used after an update. There is nothing for an install to run or configure, and removing an add-on leaves its data alone.
// Only new tables, new indexes and new columns are possible, and only under the add-on's own name, so an older version of the add-on (or the
// store without it) keeps working against the same database.

export const tablePrefix = (id: string): string => `addon_${id.replaceAll("-", "_")}_`;

/** Why these tables may not be used, or null. Checked when the store starts. */
export function tableProblem(addon: Addon): string | null {
  const t = addon.tables;
  if (!t) return null;
  const prefix = tablePrefix(addon.id);
  const seen = new Set<string>();
  const made = new Set<string>();
  const own = `(?:${prefix}[a-z0-9_]+)`;
  const create = new RegExp(`^CREATE TABLE IF NOT EXISTS (${own}) ?\\(`);
  const allowed = [create, new RegExp(`^CREATE (?:UNIQUE )?INDEX IF NOT EXISTS (?:idx_)?${own} ON ${own} ?\\(`), new RegExp(`^ALTER TABLE ${own} ADD COLUMN `)];
  for (const m of t.migrations) {
    if (!m.id.startsWith(prefix) || seen.has(m.id)) return `the migration ${m.id} must start with ${prefix} and be used once`;
    seen.add(m.id);
    for (const s of m.statements) {
      if (s.includes(";") || !allowed.some((re) => re.test(s))) return `the migration ${m.id} may only add tables, indexes and columns named ${prefix}*: ${s.slice(0, 80)}`;
      const table = create.exec(s)?.[1];
      if (table) made.add(table);
      // The backup reads every table by brand_id and rowid. A reference to the store's own tables would stop the owner deleting a product.
      if (table && !/\bbrand_id INTEGER NOT NULL\b/.test(s)) return `the table ${table} needs "brand_id INTEGER NOT NULL DEFAULT 1"`;
      if (/WITHOUT\s+ROWID/i.test(s)) return `the migration ${m.id} may not use WITHOUT ROWID`;
      for (const r of s.matchAll(/\bREFERENCES\s+([^\s(]+)/gi)) if (r[1] !== "brands" && !r[1]!.startsWith(prefix)) return `the migration ${m.id} may not reference ${r[1]}: keep the id and look it up`;
    }
  }
  if (new Set(t.names).size !== made.size || t.names.some((n) => !made.has(n))) return `tables.names must list exactly the tables it makes: ${[...made].join(", ")}`;
  if (t.restore?.some((n) => !t.names.includes(n))) return "tables.restore may only list tables in tables.names";
  return null;
}

const ready = new WeakMap<object, Map<string, { p: Promise<readonly Addon[]>; until: number }>>();
const RETRY_MS = 60_000;

/**
 * Makes sure what these add-ons need in the database is there, and gives back the ones that can be used. One that fails is left out (and tried again
 * a minute later); the others go on. One small read for each new Worker instance, nothing after that.
 */
export async function ensureTables(env: Env, addons: readonly Addon[]): Promise<readonly Addon[]> {
  if (!addons.some((a) => a.tables?.migrations.length || a.events)) return addons;
  let known = ready.get(env.DB);
  if (!known) ready.set(env.DB, (known = new Map()));
  const key = addons.map((a) => `${a.id}@${a.version}`).join(",");
  const hit = known.get(key);
  if (hit && hit.until > Date.now()) return hit.p;
  const entry = { p: apply(env, addons), until: Infinity };
  known.set(key, entry);
  entry.p.then((ok) => { if (ok.length < addons.length) entry.until = Date.now() + RETRY_MS; }, () => known.delete(key));
  return entry.p;
}

async function apply(env: Env, addons: readonly Addon[]): Promise<readonly Addon[]> {
  const read = async () => new Set((await env.DB.prepare("SELECT id FROM addon_migrations ORDER BY id LIMIT 500").all<{ id: string }>()).results.map((r) => r.id));
  let have = await read();
  const ok: Addon[] = [];
  for (const a of addons) {
    try {
      for (const m of a.tables?.migrations ?? []) {
        if (have.has(m.id)) continue;
        try {
          await env.DB.batch([...m.statements.map((s) => env.DB.prepare(s)), env.DB.prepare("INSERT INTO addon_migrations (id, brand_id, addon_id) VALUES (?, ?, ?)").bind(m.id, getBrandId(env), a.id)]);
        } catch (err) {
          // Two Worker instances can start at the same moment. The second one's batch is undone as a whole; that is fine when the first one finished.
          have = await read();
          if (!have.has(m.id)) throw err;
        }
      }
      ok.push(a);
    } catch (err) {
      console.error(`add-on ${a.id}: its tables could not be made`, err);
    }
  }
  await startPlaces(env, ok);
  return ok;
}
