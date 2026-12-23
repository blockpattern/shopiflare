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
    return cols.length ? `(${cols.map((c) => `t.${ident(c)} IS NOT ${this.merged(c, other)}`).join(" OR ")})` : "0";
  }
  /** What a live row `t` gets in this column. */
  merged(col: string, other: (col: string) => string): string {
    const rule = this.rule.mode === "exact" ? this.rule.merge?.[col] : undefined;
    return rule ? `(${rule.replace(/:then(?:\.(\w+))?/g, (_, c?: string) => (c === undefined ? other(col) : this.src.includes(c) ? other(c) : "NULL"))})` : other(col);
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

const TITLED: Record<string, string> = { products: "title", pages: "title", collections: "title", discount_codes: "code" };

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
  const set = s.values.map((c) => `${ident(c)} = ${s.merged(c, (x) => `excluded.${ident(x)}`)}`).join(", ");
  const differs = s.differs((c) => `excluded.${ident(c)}`);
  return (
    `INSERT INTO ${ident(s.table)} AS t (brand_id, ${s.cols.map(ident).join(", ")}) SELECT :b, ${s.cols.map((c) => s.from(c)).join(", ")} FROM ${rowsOf(s.table)} s WHERE 1${s.onlyFrom} ` +
    `ON CONFLICT (${pk}) DO ${set && differs !== "0" ? `UPDATE SET ${set} WHERE t.brand_id = excluded.brand_id AND ${differs}` : "NOTHING"}`
  );
}

function insertMissing(s: Side): string {
  const value = (c: string): string => {
    // The count did not see this sale (or it was counted again since), so these items can never go "back" on it. A variant that this restore brings
    // back has its count from the backup, which did.
    if (s.table === "order_items" && (c === "stock_taken" || c === "stock_returned")) return `CASE WHEN ${s.from("variant_id")} IN ${addedOf("product_variants")} THEN ${s.from(c)} ELSE 0 END`;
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

// ------------------------------------------------------------------ what hangs on an order that comes back

const ENTRIES = "~order_entries";
const USES = "~uses";
const STOCK = "~stock";
/** Entries that this restore took from (or gave to) a card that was there. */
const entryOf = (x: string): string => `${x}.brand_id = :b AND ${x}.id IN ${addedOf(ENTRIES)}`;

/** Which entries belong to orders that come back, for cards the store has. Runs while the store is still as it was. */
function rememberEntries(sides: Side[]): string[] {
  const e = sides.find((s) => s.table === "gift_card_entries");
  if (!e) return [];
  return [
    `INSERT INTO restore_chunks (job_id, brand_id, kind, tbl, n, rows, count) SELECT :j, :b, 'added', '${ENTRIES}', g, json_group_array(x), COUNT(*) FROM (SELECT ${e.keyFrom()} AS x, ROW_NUMBER() OVER () / 10000 AS g FROM ${rowsOf(e.table)} s ` +
      `WHERE ${missingSql(e)} AND ${e.from("order_id")} IN ${addedOf("orders")} AND ${e.from("kind")} IN ('used', 'refund') AND ${e.from("card_id")} IN (SELECT id FROM gift_cards WHERE brand_id = :b)) GROUP BY g`,
  ];
}

/**
 * An order that comes back was paid for with something: what it took from a gift card comes off that card again, with the entry that says so, and
 * its discount code counts as used. When less is left on the card, the entry says what could be taken and the order is held for review.
 */
function ordersMoney(sides: Side[]): string[] {
  const out: string[] = [];
  const e = sides.find((s) => s.table === "gift_card_entries");
  if (e) {
    const cols = e.cols;
    const value: Record<string, string> = { amount_minor: "bal - COALESCE(LAG(bal) OVER w, b0)", balance_minor: "bal", reason: `CASE WHEN bal - COALESCE(LAG(bal) OVER w, b0) <> amt THEN 'Less was left on the card than this order used' ELSE ${e.from("reason", "d")} END` };
    out.push(
      // What was given back goes first, so that a card is only short when it is short in the end.
      // s: the balance if it could go below zero. bal: the same, never below zero.
      `INSERT INTO gift_card_entries (brand_id, ${cols.map(ident).join(", ")}) SELECT :b, ${cols.map((c) => value[c] ?? e.from(c, "d")).join(", ")} FROM (` +
        `SELECT r, card, at, pos, amt, b0, s - MIN(0, MIN(s) OVER (PARTITION BY card ORDER BY amt < 0, at, pos)) AS bal FROM (` +
        `SELECT q.r, q.card, q.at, q.pos, q.amt, g.balance_minor AS b0, g.balance_minor + SUM(q.amt) OVER (PARTITION BY q.card ORDER BY q.amt < 0, q.at, q.pos) AS s FROM (` +
        `SELECT s.r, s.pos, ${e.from("card_id")} AS card, ${e.from("created_at")} AS at, ${e.from("amount_minor")} AS amt FROM (SELECT e.value AS r, c.n * 1000000 + e.key AS pos FROM ${chunks(":k", e.table)}) s WHERE ${e.keyFrom()} IN ${addedOf(ENTRIES)}` +
        `) q JOIN gift_cards g ON g.id = q.card AND g.brand_id = :b)) d WHERE 1 WINDOW w AS (PARTITION BY card ORDER BY amt < 0, at, pos) ORDER BY amt < 0, at, pos`,
      `UPDATE gift_cards SET balance_minor = balance_minor + (SELECT SUM(x.amount_minor) FROM gift_card_entries x WHERE x.card_id = gift_cards.id AND ${entryOf("x")}) ` +
        `WHERE brand_id = :b AND id IN (SELECT x.card_id FROM gift_card_entries x WHERE ${entryOf("x")})`,
      `UPDATE orders SET needs_review = 1, note = CASE WHEN note IS NULL OR note = '' THEN 'Needs review: ' ELSE note || '; ' END || 'after a restore the gift card had less left than this order used. Look at the card before you refund' ` +
        `WHERE brand_id = :b AND id IN (SELECT x.order_id FROM gift_card_entries x JOIN ${rowsOf(e.table)} s ON ${e.keyFrom()} = x.id WHERE ${entryOf("x")} AND x.amount_minor <> ${e.from("amount_minor")})`,
    );
  }
  if (sides.some((s) => s.table === "discount_uses")) {
    // From the rows, not by adding: a code that came back with the products group already has these in its number.
    const used = "(SELECT COUNT(*) FROM discount_uses u WHERE u.brand_id = c.brand_id AND u.code_id = c.id AND u.state = 'used')";
    out.push(
      `INSERT INTO restore_chunks (job_id, brand_id, kind, tbl, n, rows, count) SELECT :j, :b, 'added', '${USES}', 0, json_group_array(json_array(id, more)), COUNT(*) FROM (SELECT c.id, ${used} - c.uses AS more FROM discount_codes c ` +
        `WHERE c.brand_id = :b AND c.id IN (SELECT u.code_id FROM discount_uses u WHERE u.brand_id = :b AND u.id IN ${addedOf("discount_uses")})) WHERE more > 0 HAVING COUNT(*) > 0`,
      `UPDATE discount_codes SET uses = uses + json_extract(e.value, '$[1]') FROM ${chunks("'added'", USES)} AND discount_codes.brand_id = :b AND discount_codes.id = json_extract(e.value, '$[0]')`,
    );
  }
  const i = sides.find((s) => s.table === "order_items");
  if (i?.src.includes("stock_taken")) {
    out.push(
      `INSERT INTO restore_chunks (job_id, brand_id, kind, tbl, n, rows, count) SELECT :j, :b, 'added', '${STOCK}', 0, json_group_array(json_array(v, q)), COUNT(*) FROM (${stockSold(i, `${i.keyFrom()} IN ${addedOf("order_items")} AND ${i.from("variant_id")} NOT IN ${addedOf("product_variants")}`)}) HAVING COUNT(*) > 0`,
    );
  }
  return out;
}

/** Counted variants and how many of each the waiting items took. */
const stockSold = (i: Side, where: string): string =>
  `SELECT ${i.from("variant_id")} AS v, SUM(${i.from("stock_taken")} - ${i.from("stock_returned")}) AS q FROM ${rowsOf(i.table)} s WHERE ${where} AND ${i.from("stock_taken")} > ${i.from("stock_returned")} ` +
  `AND ${i.from("variant_id")} IN (SELECT id FROM product_variants WHERE brand_id = :b AND stock_count IS NOT NULL) GROUP BY 1`;

/** For the result: what to count again. */
export const COUNT_AGAIN =
  `SELECT p.title || CASE WHEN v.title IN ('', 'Default') THEN '' ELSE ' (' || v.title || ')' END AS name, json_extract(e.value, '$[1]') AS sold FROM restore_chunks c, json_each(c.rows) e ` +
  `JOIN product_variants v ON v.id = json_extract(e.value, '$[0]') JOIN products p ON p.id = v.product_id WHERE c.job_id = ? AND c.kind = 'added' AND c.tbl = '${STOCK}' ORDER BY 1 LIMIT 50`;

/** The other way round, once the orders that go are gone. Entries of an order that stays, stay. */
function ordersMoneyBack(): string[] {
  const gone = (x: string): string => `${entryOf(x)} AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = ${x}.order_id)`;
  const useGone = `u.brand_id = :b AND u.id IN ${addedOf("discount_uses")} AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = u.order_id)`;
  return [
    // The balance that later entries show.
    `UPDATE gift_card_entries AS x SET balance_minor = MAX(0, x.balance_minor - (SELECT SUM(y.amount_minor) FROM gift_card_entries y WHERE y.card_id = x.card_id AND y.rowid < x.rowid AND ${gone("y")})) ` +
      `WHERE x.brand_id = :b AND x.card_id IN (SELECT y.card_id FROM gift_card_entries y WHERE ${gone("y")}) AND EXISTS (SELECT 1 FROM gift_card_entries y WHERE y.card_id = x.card_id AND y.rowid < x.rowid AND ${gone("y")})`,
    `UPDATE gift_cards SET balance_minor = MAX(0, balance_minor - (SELECT SUM(y.amount_minor) FROM gift_card_entries y WHERE y.card_id = gift_cards.id AND ${gone("y")})) WHERE brand_id = :b AND id IN (SELECT y.card_id FROM gift_card_entries y WHERE ${gone("y")})`,
    `DELETE FROM gift_card_entries AS y WHERE ${gone("y")}`,
    `UPDATE discount_codes SET uses = MAX(0, uses - MIN(json_extract(e.value, '$[1]'), (SELECT COUNT(*) FROM discount_uses u WHERE u.code_id = discount_codes.id AND ${useGone}))) ` +
      `FROM ${chunks("'added'", USES)} AND discount_codes.brand_id = :b AND discount_codes.id = json_extract(e.value, '$[0]')`,
  ];
}

// ------------------------------------------------------------------ more about what will change

const LATER_KNOWN = ["payment_status", "fulfillment_status", "refunded_minor", "gift_card_refunded_minor", "total_minor", "tracking_number"];

/** Answers for the preview that are not a count of rows. Each is null when the backup does not have the table. */
export function extraQueries(env: Env, plan: Plan): Record<"cards" | "different" | "backInStock" | "sold", D1PreparedStatement> {
  const sides = sidesOf(plan);
  const side = (t: string): Side | undefined => sides.find((s) => s.table === t && plan.tables.has(t));
  const q = (sql: string | undefined): D1PreparedStatement => bindNames(sql ?? "SELECT 0 AS n WHERE 0", env, plan);
  const cards = side("gift_cards");
  const orders = side("orders");
  const items = side("order_items");
  const v = side("product_variants");
  let different: string | undefined;
  if (orders) {
    const cols = LATER_KNOWN.filter((c) => orders.src.includes(c));
    // An order that only went on since the backup is no news. One where the backup knows more is: the database was taken back in time.
    const more = ["refunded_minor", "gift_card_refunded_minor"].filter((c) => cols.includes(c)).map((c) => ` OR ${orders.from(c)} > t.${c}`).join("");
    different =
      `SELECT COUNT(*) OVER () AS n, t.number AS number FROM ${rowsOf("orders")} s JOIN orders t ON t.brand_id = :b AND t.stripe_session_id = ${orders.from("stripe_session_id")} ` +
      `WHERE (${cols.map((c) => `t.${c} IS NOT ${orders.from(c)}`).join(" OR ")}) AND (datetime(${orders.from("updated_at")}) >= datetime(t.updated_at)${more}) ORDER BY t.number LIMIT 10`;
  }
  return {
    cards: q(cards && `SELECT ${cards.from("currency")} AS currency, COUNT(*) AS n, SUM(${cards.from("balance_minor")}) AS total FROM ${rowsOf("gift_cards")} s WHERE ${missingSql(cards)} GROUP BY 1 ORDER BY 1 LIMIT 20`),
    different: q(different),
    backInStock: q(v && `SELECT COUNT(*) AS n FROM ${rowsOf(v.table)} s JOIN product_variants t ON t.id = ${v.from("id")} AND t.brand_id = :b WHERE t.in_stock = 0 AND ${v.merged("in_stock", (c) => v.from(c))} = 1`),
    sold: q(items?.src.includes("stock_taken") && orders
      ? `SELECT COUNT(*) AS n FROM (${stockSold(items, `${items.from("order_id")} IN (SELECT ${orders.keyFrom()} FROM ${rowsOf("orders")} s WHERE ${missingSql(orders)})`)})`
      : undefined),
  };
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
      ...ordersMoneyBack(),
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

/** A product that is a file now has no count and never runs out. The stock history keeps what the count was. */
const digitalUncounted = (kind: "in" | "undo"): string[] => {
  const which = "t.brand_id = :b AND t.stock_count IS NOT NULL AND EXISTS (SELECT 1 FROM products p WHERE p.id = t.product_id AND p.requires_shipping = 0)";
  return [
    `INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, actor) SELECT t.brand_id, t.id, '${kind === "in" ? "restore:" : "undone-digital:"}' || :j, -t.stock_count, NULL, 'correction', 'system' FROM product_variants t WHERE ${which} ON CONFLICT DO NOTHING`,
    `UPDATE product_variants AS t SET stock_count = NULL, in_stock = 1 WHERE ${which}`,
  ];
};

/** Undo: the counts that the restore set, with what came or went since. A count that somebody made since stays. */
const countsBack = (): string[] => [
  "INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, actor) SELECT brand_id, id, 'undone:' || :j, after - COALESCE(now, 0), after, 'correction', 'system' FROM (SELECT v.brand_id, v.id, v.stock_count AS now, " +
    "CASE WHEN v.stock_count IS NULL THEN COALESCE(c.count_after, 0) - c.delta WHEN c.count_after IS NULL THEN v.stock_count ELSE v.stock_count - c.delta END AS after " +
    "FROM stock_changes c JOIN product_variants v ON v.id = c.variant_id AND v.brand_id = c.brand_id WHERE c.brand_id = :b AND c.op = 'restore:' || :j) WHERE after IS NOT now",
  "UPDATE product_variants SET stock_count = c.count_after FROM stock_changes c WHERE c.op = 'undone:' || :j AND c.variant_id = product_variants.id AND product_variants.brand_id = :b",
];

/** Everything a restore (or its undo) changes in the store's own tables, in order. */
export function restoreStatements(env: Env, plan: Plan): D1PreparedStatement[] {
  const all = sidesOf(plan);
  const present = all.filter((s) => plan.tables.has(s.table));
  const exact = present.filter((s) => s.rule.mode === "exact");
  const sql: string[] = [];

  if (plan.kind === "in") {
    for (const t of snapshotTables(plan)) sql.push(snapshot(plan, t, snapshotColumns(plan, t)));
    present.forEach((s, i) => { if (s.table !== "brands") sql.push(rememberAdded(s, i)); });
    if (present.some((s) => s.table === "orders")) sql.push(...rememberEntries(present));
  } else {
    sql.push(...removeAdded(all));
    if (plan.groups.includes("products")) sql.push(...countsBack());
  }

  for (const s of [...exact].reverse()) {
    const later = laterSql(s);
    const rule = s.rule as ExactRule;
    if (!later || rule.later === "keep") continue;
    const t = ident(s.table);
    if (rule.later === "delete") {
      if (rule.unless && rule.laterKept) {
        if (rule.laterKept.first && plan.kind === "in") sql.push(rule.laterKept.first.replace(":later", () => `${later} AND ${rule.unless}`));
        sql.push(`UPDATE ${t} AS t SET ${rule.laterKept.set} WHERE ${later} AND ${rule.unless} AND NOT (${rule.laterKept.done})`);
      }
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

  for (const s of exact) if ((s.rule as ExactRule).after) sql.push((s.rule as ExactRule).after!.replace(/:rows\b/g, () => `(SELECT ${s.keyFrom()} FROM ${rowsOf(s.table)} s)`));

  if (plan.groups.includes("products")) sql.push(...digitalUncounted(plan.kind));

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
      ...ordersMoney(present),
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
