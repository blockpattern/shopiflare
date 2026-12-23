import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Static checks on the migration text. The real engine check (D1/SQLite via wrangler) is `pnpm db:check`.
const sql = readFileSync(new URL("../../api/migrations/0001_init.sql", import.meta.url), "utf8");

function tableBlocks(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g;
  for (const m of text.matchAll(re)) out.set(m[1]!, m[2]!);
  return out;
}

// Tables that intentionally have no brand_id (1.0 doc section 4).
const NO_BRAND_ID = new Set(["brands", "webhook_events"]);

describe("0001_init.sql brand scoping", () => {
  const tables = tableBlocks(sql);

  it("parses every table", () => {
    expect(tables.size).toBeGreaterThanOrEqual(24);
    expect(tables.has("brands")).toBe(true);
    expect(tables.has("orders")).toBe(true);
  });

  it("every table except the documented exceptions has brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id)", () => {
    for (const [name, body] of tables) {
      if (NO_BRAND_ID.has(name)) continue;
      expect(body, `table ${name}`).toMatch(/brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands\(id\)/);
    }
  });

  it("brands has no CHECK (id = 1) so a second brand needs no migration", () => {
    expect(tables.get("brands")).not.toMatch(/CHECK/i);
  });

  it("unique keys that v2 scoped by brand keep brand_id first", () => {
    expect(sql).toMatch(/UNIQUE \(brand_id, slug\)/);
    expect(sql).toMatch(/UNIQUE \(brand_id, sku\)/);
    expect(sql).toMatch(/UNIQUE \(brand_id, number\)/);
    expect(sql).toMatch(/PRIMARY KEY \(brand_id, key\)/);
    expect(sql).toMatch(/PRIMARY KEY \(brand_id, day, currency\)/);
  });

  it("is additive only: no DROP or RENAME statements (comments ignored)", () => {
    const code = sql.replace(/--.*$/gm, "");
    expect(code).not.toMatch(/\bDROP\s+(TABLE|COLUMN|INDEX)\b/i);
    expect(code).not.toMatch(/\bRENAME\b/i);
  });
});
