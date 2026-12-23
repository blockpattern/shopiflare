import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { type Column, ident } from "./backup-store.ts";
import { MISSING_FILE_SQL } from "./product-files.ts";
import { type AddRule, type ExactRule, type RestoreGroup, type RuleOf, SECRET_COLUMNS, STAMPS, restoreRules } from "./restore-tables.ts";

// The statements of a restore. All of them go in ONE D1 batch, which is one transaction: a visitor sees the store as it was or as it is after, never
// something in between, so nothing has to be closed while it runs and a failure leaves the store as it was
// (developers.cloudflare.com/d1/worker-api/d1-database, "batch()", read 2026-12-24: "If a statement fails or D1 cannot commit the transaction, none
// of the changes in the batch take effect").
//
// The rows wait in `restore_chunks` as JSON arrays and SQLite unpacks them (json_each), so the Worker does nothing per row. Foreign keys are
// checked at the end of the batch (PRAGMA defer_foreign_keys, developers.cloudflare.com/d1/sql-api/foreign-keys, same date): rows can come and go in
// any order as long as it all fits at the end.
//
// Table and column names come from restore-tables.ts and the database's own schema. Values are bound. Nothing from a backup is ever part of the SQL.

export interface Plan {
  jobId: string;
  /** in: from the backup. undo: from the copy that the restore made of the store. */
  kind: "in" | "undo";
  groups: readonly RestoreGroup[];
  /** Columns of the waiting rows, by table. A table that is not here is not in the backup and stays as it is. */
  tables: ReadonlyMap<string, readonly string[]>;
  live: ReadonlyMap<string, readonly Column[]>;
  addonTables: readonly string[];
  /** undo: when the restore was done. */
  appliedAt?: string | null;
}

const lit = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const pkOf = (cols: readonly Column[]): string[] => cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name).filter((c) => c !== "brand_id");
const joined = (parts: string[]): string => parts.join(" || char(31) || ");
const chunks = (kind: string, table: string): string => `restore_chunks c, json_each(c.rows) e WHERE c.job_id = :j AND c.kind = ${kind} AND c.tbl = ${lit(table)}`;
const rowsOf = (table: string): string => `(SELECT e.value AS r FROM ${chunks(":k", table)})`;
const addedOf = (table: string): string => `(SELECT e.value FROM ${chunks("'added'", table)})`;

/** Names for one table of a plan. */
class Side {
  readonly key: string[];
  constructor(readonly plan: Plan, readonly table: string, readonly rule: RuleOf["rule"]) {
    this.key = pkOf(plan.live.get(table)!);
  }
  get src(): readonly string[] { return this.plan.tables.get(this.table) ?? []; }
  /** A column of the waiting row `s`. */
  from(col: string, s = "s"): string { return `json_extract(${s}.r, '$[${this.src.indexOf(col)}]')`; }
  keyFrom(s = "s"): string { return joined(this.key.map((c) => this.from(c, s))); }
  keyOf(t = "t"): string { return joined(this.key.map((c) => `${t}.${ident(c)}`)); }
  /** `only`, about the live row or about the waiting row. */
  only(expr: (col: string) => string): string { return this.rule.only ? ` AND ${expr(this.rule.only.col)} IN (${this.rule.only.values.map(lit).join(", ")})` : ""; }
  get onlyLive(): string { return this.only((c) => `t.${ident(c)}`); }
  get onlyFrom(): string { return this.only((c) => this.from(c)); }
  /** The columns this rule may write: in the waiting rows AND in the database. */
  get cols(): string[] {
    const secret = SECRET_COLUMNS[this.table] ?? [];
    const allowed = this.rule.mode === "exact" ? this.rule.columns : undefined;
    return this.plan.live.get(this.table)!.map((c) => c.name).filter((c) => c !== "brand_id" && this.src.includes(c) && !secret.includes(c) && (!allowed || allowed.includes(c)));
  }
  get values(): string[] { return this.cols.filter((c) => !this.key.includes(c) && !(this.rule.mode === "exact" && this.rule.keep?.includes(c))); }
  /** True when a live row `t` is not the same as `other(col)`. Dates of the last change do not count. */
  differs(other: (col: string) => string): string {
    const cols = this.values.filter((c) => !STAMPS.has(c));
    return cols.length ? `(${cols.map((c) => `t.${ident(c)} IS NOT ${other(c)}`).join(" OR ")})` : "0";
  }
}

/** Live rows `t` that are not in the backup. Null: the rule leaves such rows alone, or there is nothing to compare with. */
function laterSql(side: Side): string | null {
  const rule = side.rule as ExactRule;
  if (rule.later === "keep" || !side.plan.tables.has(side.table)) return null;
  let sql = `t.brand_id = :b${side.onlyLive} AND ${side.keyOf()} NOT IN (SELECT ${side.keyFrom()} FROM ${rowsOf(side.table)} s)`;
  if (rule.within) {
    if (!side.plan.tables.has(rule.within.table)) return null;
    const parent = new Side(side.plan, rule.within.table, rule);
    sql += ` AND t.${ident(rule.within.col)} IN (SELECT ${parent.keyFrom("p")} FROM ${rowsOf(rule.within.table)} p)`;
  }
  return sql;
}

/** Waiting rows `s` of an `add` table that the store does not have. */
function missingSql(side: Side): string {
  const rule = side.rule as AddRule;
  const live = side.key.map((c) => `t.${ident(c)} = ${side.from(c)}`).join(" AND ");
  // The key of most tables is unique for the whole database, not per brand: a row of another brand with the same key also counts as taken.
  const scope = side.plan.live.get(side.table)!.some((c) => c.name === "brand_id" && c.pk > 0) ? " AND t.brand_id = :b" : "";
  let sql = `NOT EXISTS (SELECT 1 FROM ${ident(side.table)} t WHERE ${live}${scope})`;
  for (const c of rule.same ?? []) if (side.src.includes(c)) sql += ` AND NOT EXISTS (SELECT 1 FROM ${ident(side.table)} t WHERE t.brand_id = :b AND t.${ident(c)} = ${side.from(c)})`;
  if (side.table === "media_assets") sql += ` AND ${side.from("r2_key")} NOT IN (SELECT e.value FROM ${chunks("'missing'", "")})`;
  return sql;
}

export interface Bound { sql: string; params: (string | number)[] }

/** `:b` brand, `:j` job, `:k` kind, `:at` the time of the restore. */
export function bindNames(sql: string, env: Env, plan: Pick<Plan, "jobId" | "kind" | "appliedAt">): D1PreparedStatement {
  const values: Record<string, string | number> = { b: getBrandId(env), j: plan.jobId, k: plan.kind, at: plan.appliedAt ?? "" };
  const params: (string | number)[] = [];
  const text = sql.replace(/:(b|j|k|at)\b/g, (_, n: string) => (params.push(values[n]!), "?"));
  return env.DB.prepare(text).bind(...params);
}

const sidesOf = (plan: Plan): Side[] =>
  restoreRules(plan.addonTables).filter(({ table, rule }) => plan.groups.includes(rule.group) && plan.live.has(table)).map(({ table, rule }) => new Side(plan, table, rule));

/** Tables whose present state must be kept to be able to go back. */
export const snapshotTables = (plan: Plan): string[] => [...new Set(sidesOf(plan).filter((s) => s.rule.mode === "exact").map((s) => s.table))];

// ------------------------------------------------------------------ what will change (reads only)

export interface TableChange { table: string; group: RestoreGroup; total: number; added: number; changed: number; later: number; names: string[] }

const TITLED: Record<string, string> = { products: "title", pages: "title", collections: "title" };

export function previewQueries(env: Env, plan: Plan): { side: { table: string; group: RestoreGroup }; statements: D1PreparedStatement[] }[] {
  const q = (sql: string): D1PreparedStatement => bindNames(sql, env, plan);
  return sidesOf(plan).filter((s) => plan.tables.has(s.table)).map((s) => {
    const statements: D1PreparedStatement[] = [];
    if (s.table === "brands") {
      statements.push(q(`SELECT COUNT(*) AS total, 0 AS added, COALESCE(SUM(${s.differs((c) => s.from(c))}), 0) AS changed FROM ${rowsOf("brands")} s JOIN brands t ON t.id = :b`));
    } else if (s.rule.mode === "exact") {
      const on = s.key.map((c) => `t.${ident(c)} = ${s.from(c)}`).join(" AND ");
      statements.push(q(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE t.brand_id IS NULL) AS added, COUNT(*) FILTER (WHERE t.brand_id IS NOT NULL AND ${s.differs((c) => s.from(c))}) AS changed ` +
        `FROM ${rowsOf(s.table)} s LEFT JOIN ${ident(s.table)} t ON t.brand_id = :b AND ${on} WHERE 1${s.onlyFrom}`));
      const later = laterSql(s);
      const set = s.rule.later === "delete" || s.rule.later === "keep" ? "" : ` AND NOT (${s.rule.later.set})`;
      if (later) {
        statements.push(q(`SELECT COUNT(*) AS later FROM ${ident(s.table)} t WHERE ${later}${set}`));
        const title = TITLED[s.table];
        if (title) statements.push(q(`SELECT t.${ident(title)} AS title FROM ${ident(s.table)} t WHERE ${later}${set} ORDER BY t.rowid DESC LIMIT 5`));
      }
    } else {
      // A child is only added with its parent; counting it here would promise more than happens.
      const parent = s.rule.parent && plan.tables.has(s.rule.parent.table) ? s.rule.parent : null;
      statements.push(q(`SELECT COUNT(*) AS total, ${parent ? "0" : `COUNT(*) FILTER (WHERE ${missingSql(s)})`} AS added, 0 AS changed FROM ${rowsOf(s.table)} s`));
    }
    return { side: { table: s.table, group: s.rule.group }, statements };
  });
}

/** Rows that appear twice, by their key or by something that must be unique. A backup never has them; they would make the restore fail. */
export function duplicateQueries(env: Env, plan: Plan): D1PreparedStatement[] {
  const seen = new Set<string>();
  const out: D1PreparedStatement[] = [];
  for (const s of sidesOf(plan)) {
    if (seen.has(s.table) || !plan.tables.has(s.table) || s.table === "brands") continue;
    seen.add(s.table);
    const uniques = [...(s.rule.mode === "exact" ? (s.rule.unique ?? []) : (s.rule.same ?? [])), ...(s.table === "orders" ? ["number"] : [])].filter((c) => s.src.includes(c));
    const twice = [`COUNT(*) - COUNT(DISTINCT ${s.keyFrom()})`, ...uniques.map((c) => `COUNT(${s.from(c)}) - COUNT(DISTINCT ${s.from(c)})`)].join(" + ");
    out.push(bindNames(`SELECT ${lit(s.table)} AS tbl, ${twice} AS twice FROM ${rowsOf(s.table)} s`, env, plan));
  }
  return out;
}

// ------------------------------------------------------------------ doing it

/** A copy of a whole table in the same transaction, so it is exactly what the restore replaced. */
function snapshot(plan: Plan, table: string, cols: readonly string[]): string {
  const values = cols.map((c) => `t.${ident(c)}`).join(", ");
  return (
    `INSERT INTO restore_chunks (job_id, brand_id, kind, tbl, n, rows, count) SELECT :j, :b, 'undo', ${lit(table)}, g, json_group_array(json(j)), COUNT(*) FROM (` +
    `SELECT j, SUM(octet_length(j)) OVER (ORDER BY rid ROWS UNBOUNDED PRECEDING) / 300000 AS g FROM (SELECT t.rowid AS rid, json_array(${values}) AS j FROM ${ident(table)} t WHERE t.${table === "brands" ? "id" : "brand_id"} = :b)) GROUP BY g`
  );
}

export function snapshotColumns(plan: Plan, table: string): string[] {
  return plan.live.get(table)!.map((c) => c.name).filter((c) => c !== "brand_id" && !(SECRET_COLUMNS[table] ?? []).includes(c));
}

/** Remembers which rows this restore adds. */
function rememberAdded(s: Side, index: number): string {
  let where: string;
  if (s.rule.mode === "add") {
    where = missingSql(s);
    if (s.rule.parent) where += ` AND ${s.from(s.rule.parent.col)} IN ${addedOf(s.rule.parent.table)}`;
  } else {
    const on = s.key.map((c) => `t.${ident(c)} = ${s.from(c)}`).join(" AND ");
    where = `NOT EXISTS (SELECT 1 FROM ${ident(s.table)} t WHERE t.brand_id = :b AND ${on})${s.onlyFrom}`;
  }
  return (
    `INSERT INTO restore_chunks (job_id, brand_id, kind, tbl, n, rows, count) SELECT :j, :b, 'added', ${lit(s.table)}, ${index * 1000} + g, json_group_array(x), COUNT(*) FROM (` +
    `SELECT ${s.keyFrom()} AS x, ROW_NUMBER() OVER () / 10000 AS g FROM ${rowsOf(s.table)} s WHERE ${where}) GROUP BY g`
  );
}

function upsert(s: Side): string {
  if (s.table === "brands") {
    if (s.cols.length === 0) return "SELECT 1";
    return `UPDATE brands AS t SET (${s.cols.map(ident).join(", ")}) = (SELECT ${s.cols.map((c) => s.from(c)).join(", ")} FROM ${rowsOf("brands")} s LIMIT 1) WHERE t.id = :b AND EXISTS (SELECT 1 FROM ${rowsOf("brands")} s)`;
  }
  const pk = s.plan.live.get(s.table)!.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => ident(c.name)).join(", ");
  const set = s.values.map((c) => `${ident(c)} = excluded.${ident(c)}`).join(", ");
  const differs = s.differs((c) => `excluded.${ident(c)}`);
  return (
    `INSERT INTO ${ident(s.table)} AS t (brand_id, ${s.cols.map(ident).join(", ")}) SELECT :b, ${s.cols.map((c) => s.from(c)).join(", ")} FROM ${rowsOf(s.table)} s WHERE 1${s.onlyFrom} ` +
    `ON CONFLICT (${pk}) DO ${set && differs !== "0" ? `UPDATE SET ${set} WHERE t.brand_id = excluded.brand_id AND ${differs}` : "NOTHING"}`
  );
}

function insertMissing(s: Side): string {
  const value = (c: string): string => {
    if (s.table !== "orders" || c !== "number") return s.from(c);
    // A number that another order has by now (the database was taken back in time, and new orders came): the next free one.
    return (
      `CASE WHEN EXISTS (SELECT 1 FROM orders o WHERE o.brand_id = :b AND o.number = ${s.from(c)}) ` +
      `THEN (SELECT MAX(m) FROM (SELECT MAX(number) AS m FROM orders WHERE brand_id = :b UNION ALL SELECT MAX(${s.from(c, "z")}) FROM ${rowsOf("orders")} z)) + ROW_NUMBER() OVER (ORDER BY ${s.from(c)}) ELSE ${s.from(c)} END`
    );
  };
  return (
    `INSERT INTO ${ident(s.table)} (brand_id, ${s.cols.map(ident).join(", ")}) SELECT :b, ${s.cols.map(value).join(", ")} FROM ${rowsOf(s.table)} s ` +
    `WHERE ${s.keyFrom()} IN ${addedOf(s.table)} ON CONFLICT DO NOTHING`
  );
}

/** Web addresses and SKUs that moved: first everybody lets go of theirs, then rows that stay (newer products) give way with a suffix. */
function freeUniques(s: Side): string[] {
  const rule = s.rule as ExactRule;
  return (rule.unique ?? []).filter((u) => s.cols.includes(u)).flatMap((u) => {
    const id = ident(u);
    return [
      `UPDATE ${ident(s.table)} AS t SET ${id} = '~' || ${s.keyOf()} WHERE t.brand_id = :b AND ${s.keyOf()} IN (SELECT ${s.keyFrom()} FROM ${rowsOf(s.table)} s) ` +
        `AND ${s.keyOf()} || char(31) || t.${id} NOT IN (SELECT ${s.keyFrom()} || char(31) || ${s.from(u)} FROM ${rowsOf(s.table)} s)`,
      `UPDATE ${ident(s.table)} AS t SET ${id} = t.${id} || '-' || lower(hex(randomblob(2))) WHERE t.brand_id = :b AND ${s.keyOf()} NOT IN (SELECT ${s.keyFrom()} FROM ${rowsOf(s.table)} s) ` +
        `AND lower(t.${id}) IN (SELECT lower(${s.from(u)}) FROM ${rowsOf(s.table)} s)`,
    ];
  });
}

/** Takes back what the restore added. An order that changed since (shipped, refunded, a note) stays, with everything that belongs to it. */
function removeAdded(sides: Side[]): string[] {
  const out: string[] = [];
  const orders = sides.find((s) => s.table === "orders");
  if (orders) {
    const gone =
      `o.brand_id = :b AND o.id IN ${addedOf("orders")} AND datetime(o.updated_at) <= datetime(:at) ` +
      `AND NOT EXISTS (SELECT 1 FROM refunds x WHERE x.order_id = o.id AND x.id NOT IN ${addedOf("refunds")}) ` +
      `AND NOT EXISTS (SELECT 1 FROM order_events x WHERE x.order_id = o.id AND datetime(x.created_at) > datetime(:at) AND x.id NOT IN ${addedOf("order_events")})`;
    out.push(
      `UPDATE daily_stats AS d SET orders = MAX(0, d.orders - g.n), revenue_minor = d.revenue_minor - g.total FROM (SELECT date(o.created_at) AS day, o.currency AS currency, COUNT(*) AS n, SUM(o.total_minor) AS total ` +
        `FROM orders o WHERE ${gone} GROUP BY 1, 2) AS g WHERE d.brand_id = :b AND d.day = g.day AND d.currency = g.currency`,
      `DELETE FROM orders AS o WHERE ${gone}`,
    );
  }
  for (const s of sides) {
    if (s.table === "orders") continue;
    if (s.rule.mode === "add") {
      if (s.rule.stays) continue;
      const parent = s.rule.parent;
      // With a parent: whatever hangs on a parent that is gone now.
      out.push(
        parent
          ? `DELETE FROM ${ident(s.table)} AS t WHERE t.brand_id = :b AND t.${ident(parent.col)} IN ${addedOf(parent.table)} AND NOT EXISTS (SELECT 1 FROM ${ident(parent.table)} p WHERE p.id = t.${ident(parent.col)})`
          : `DELETE FROM ${ident(s.table)} AS t WHERE t.brand_id = :b AND ${s.keyOf()} IN ${addedOf(s.table)}${s.rule.staysIf ? ` AND NOT (${s.rule.staysIf})` : ""}`,
      );
    } else if (s.table !== "brands") {
      // Something was ordered, or has a file for sale: it stays, and the steps below archive it or mark it sold out.
      const used = s.table === "products"
        ? " AND NOT EXISTS (SELECT 1 FROM order_items x WHERE x.brand_id = :b AND x.product_id = t.id) AND NOT EXISTS (SELECT 1 FROM product_files x WHERE x.brand_id = :b AND x.product_id = t.id)"
        : s.rule.unless ? ` AND NOT ${s.rule.unless}` : "";
      out.push(`DELETE FROM ${ident(s.table)} AS t WHERE t.brand_id = :b AND ${s.keyOf()} IN ${addedOf(s.table)}${used}`);
    }
  }
  return out;
}

/** Everything a restore (or its undo) changes in the store's own tables, in order. */
export function restoreStatements(env: Env, plan: Plan): D1PreparedStatement[] {
  const all = sidesOf(plan);
  const present = all.filter((s) => plan.tables.has(s.table));
  const exact = present.filter((s) => s.rule.mode === "exact");
  const sql: string[] = [];

  if (plan.kind === "in") {
    for (const t of snapshotTables(plan)) sql.push(snapshot(plan, t, snapshotColumns(plan, t)));
    present.forEach((s, i) => { if (s.table !== "brands") sql.push(rememberAdded(s, i)); });
  } else sql.push(...removeAdded(all));

  for (const s of [...exact].reverse()) {
    const later = laterSql(s);
    const rule = s.rule as ExactRule;
    if (!later || rule.later === "keep") continue;
    const t = ident(s.table);
    if (rule.later === "delete") {
      if (rule.unless && rule.laterKept) sql.push(`UPDATE ${t} AS t SET ${rule.laterKept.set} WHERE ${later} AND ${rule.unless} AND NOT (${rule.laterKept.set})`);
      sql.push(`DELETE FROM ${t} AS t WHERE ${later}${rule.unless ? ` AND NOT ${rule.unless}` : ""}`);
    } else sql.push(`UPDATE ${t} AS t SET ${rule.later.set} WHERE ${later} AND NOT (${rule.later.set})`);
  }
  for (const s of exact) sql.push(...freeUniques(s));
  for (const s of present) {
    if (s.rule.mode === "exact") sql.push(upsert(s));
    else if (plan.kind === "in") sql.push(insertMissing(s));
  }
  // Also for tables the backup does not have: a price of a variant that is gone now cannot stay.
  for (const s of all) {
    if (s.rule.mode !== "exact") continue;
    const t = ident(s.table);
    for (const p of s.rule.parents ?? []) sql.push(`DELETE FROM ${t} AS t WHERE t.brand_id = :b AND NOT EXISTS (SELECT 1 FROM ${ident(p.table)} p WHERE p.id = t.${ident(p.col)} AND p.brand_id = :b)`);
    for (const p of s.rule.refs ?? []) sql.push(`UPDATE ${t} AS t SET ${ident(p.col)} = NULL WHERE t.brand_id = :b AND t.${ident(p.col)} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${ident(p.table)} p WHERE p.id = t.${ident(p.col)} AND p.brand_id = :b)`);
  }

  for (const s of exact) if ((s.rule as ExactRule).after) sql.push((s.rule as ExactRule).after!.replace(/:rows\b/g, `(SELECT ${s.keyFrom()} FROM ${rowsOf(s.table)} s)`));

  if (plan.kind === "in" && plan.groups.includes("settings")) {
    // Checkout refuses every order when the store's own currency is missing or switched off.
    sql.push(
      "UPDATE brand_currencies SET enabled = 1 WHERE brand_id = :b AND enabled = 0 AND currency = (SELECT default_currency FROM brands WHERE id = :b)",
      "UPDATE brands SET default_currency = COALESCE((SELECT currency FROM brand_currencies WHERE brand_id = :b AND enabled = 1 ORDER BY currency LIMIT 1), default_currency) " +
        "WHERE id = :b AND NOT EXISTS (SELECT 1 FROM brand_currencies c WHERE c.brand_id = :b AND c.currency = brands.default_currency)",
    );
  }
  if (plan.kind === "in" && plan.tables.has("products") && plan.groups.includes("products")) {
    const s = all.find((x) => x.table === "products")!;
    // A digital product that was deleted since comes back without its files. Nobody should be able to pay for it.
    sql.push(`UPDATE products AS p SET status = 'draft' WHERE p.brand_id = :b AND p.status = 'active' AND p.id IN (SELECT ${s.keyFrom()} FROM ${rowsOf("products")} s) AND ${MISSING_FILE_SQL}`);
  }
  const orders = plan.kind === "in" ? present.find((s) => s.table === "orders") : undefined;
  if (orders) {
    sql.push(
      "INSERT INTO daily_stats (brand_id, day, currency, orders, revenue_minor) SELECT :b, date(o.created_at), o.currency, COUNT(*), SUM(o.total_minor) FROM orders o " +
        `WHERE o.brand_id = :b AND o.id IN ${addedOf("orders")} AND date(o.created_at) IS NOT NULL GROUP BY 2, 3 ` +
        "ON CONFLICT (brand_id, day, currency) DO UPDATE SET orders = orders + excluded.orders, revenue_minor = revenue_minor + excluded.revenue_minor",
      "INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT 'oev_' || lower(hex(randomblob(8))), o.id, :b, 'note', " +
        `'This order came back from a backup. Its number was ' || ${orders.from("number")} || ', which another order has now.', 'system' FROM ${rowsOf("orders")} s ` +
        `JOIN orders o ON o.id = ${orders.from("id")} AND o.brand_id = :b WHERE o.id IN ${addedOf("orders")} AND o.number <> ${orders.from("number")}`,
    );
  }
  return sql.map((x) => bindNames(x, env, plan));
}
