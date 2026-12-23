// Test-only D1 stand-in backed by Node's built-in SQLite, loaded with the real migration so tests run
// against the true schema. Covers only what the code under test uses: prepare/bind/first/run/all and batch.
// `batch` runs inside one transaction and rolls back on error, which is how D1 documents batch behaviour
// (VERIFY against current D1 docs in Phase 3; `pnpm db:check` uses real local D1 for schema only).
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

type SqlValue = string | number | null;

const D1_MAX_COMPOUND_TERMS = 5;
const D1_MAX_SQL_BYTES = 100_000;
const D1_MAX_BOUND_PARAMS = 100;

/**
 * The most SELECT terms any one compound SELECT in `sql` has. SQLite (and so D1) applies the limit to each compound separately, so a
 * UNION inside a sub-select or CTE body is counted on its own, by parenthesis depth. String literals are removed first.
 */
export function maxCompoundTerms(sql: string): number {
  const text = sql.replace(/'(?:[^']|'')*'/g, "''");
  const stack = [0];
  let max = 1;
  for (const m of text.matchAll(/\(|\)|\b(?:UNION|INTERSECT|EXCEPT)\b/gi)) {
    if (m[0] === "(") stack.push(0);
    else if (m[0] === ")") {
      if (stack.length > 1) max = Math.max(max, stack.pop()! + 1);
    } else stack[stack.length - 1]! += 1;
  }
  return Math.max(max, ...stack.map((n) => n + 1));
}

export class ShimStatement {
  private params: SqlValue[] = [];
  constructor(
    readonly db: DatabaseSync,
    readonly sql: string,
  ) {
    // Real D1 is stricter than Node's SQLite. Enforce its documented limits (developers.cloudflare.com/d1/platform/limits, read
    // 2026-12-10) so a query that D1 would reject fails here too. The 29-table UNION ALL in the backup overview passed every test
    // and then returned "too many terms in compound SELECT" on D1.
    const terms = maxCompoundTerms(sql);
    if (terms > D1_MAX_COMPOUND_TERMS) throw new Error(`D1 limit: too many terms in compound SELECT (${terms} > ${D1_MAX_COMPOUND_TERMS})`);
    if (Buffer.byteLength(sql) > D1_MAX_SQL_BYTES) throw new Error(`D1 limit: SQL statement longer than ${D1_MAX_SQL_BYTES} bytes`);
  }
  bind(...values: SqlValue[]): this {
    if (values.length > D1_MAX_BOUND_PARAMS) throw new Error(`D1 limit: ${values.length} bound parameters (max ${D1_MAX_BOUND_PARAMS})`);
    this.params = values;
    return this;
  }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    return (this.db.prepare(this.sql).get(...this.params) as T | undefined) ?? null;
  }
  async all<T = Record<string, unknown>>(): Promise<{ results: T[] }> {
    return { results: this.db.prepare(this.sql).all(...this.params) as T[] };
  }
  async run(): Promise<{ success: true }> {
    this.db.prepare(this.sql).run(...this.params);
    return { success: true };
  }
}

export class ShimD1 {
  readonly raw: DatabaseSync;
  /** `seedDir` defaults to core's own frozen fixture (test/fixtures/seed). Pass `null` for schema only. */
  constructor(seedDir: URL | null = new URL("./fixtures/seed/", import.meta.url)) {
    this.raw = new DatabaseSync(":memory:");
    this.raw.exec("PRAGMA foreign_keys = ON");
    const migrationDir = new URL("../migrations/", import.meta.url);
    for (const file of readdirSync(migrationDir).filter((f) => f.endsWith(".sql")).sort()) {
      this.raw.exec(readFileSync(new URL(file, migrationDir), "utf8"));
    }
    if (seedDir) {
      for (const file of readdirSync(seedDir).filter((f) => f.endsWith(".sql")).sort()) {
        this.raw.exec(readFileSync(new URL(file, seedDir), "utf8"));
      }
    }
  }
  prepare(sql: string): ShimStatement {
    return new ShimStatement(this.raw, sql);
  }
  async batch(statements: ShimStatement[]): Promise<{ success: true; results: unknown[] }[]> {
    this.raw.exec("BEGIN");
    const out: { success: true; results: unknown[] }[] = [];
    try {
      for (const s of statements) {
        // Like D1, a SELECT (or a statement with RETURNING) in a batch yields its rows in `results`.
        if (/^\s*(select|with|pragma table_info)\b/i.test(s.sql) || /\breturning\b/i.test(s.sql)) out.push({ success: true, results: (await s.all()).results });
        else {
          await s.run();
          out.push({ success: true, results: [] });
        }
      }
      this.raw.exec("COMMIT");
    } catch (err) {
      this.raw.exec("ROLLBACK");
      throw err;
    }
    return out;
  }
  count(table: string): number {
    return (this.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  }
}
