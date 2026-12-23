import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const at = (p: string): string => fileURLToPath(new URL(p, import.meta.url));
const script = readFileSync(at("../scripts/go-live.mjs"), "utf8");
const leave = new Set([.../const LEAVE = new Set\(\[(.*?)\]\)/s.exec(script)![1]!.matchAll(/"([a-z0-9_]+)"/g)].map((m) => m[1]!));

describe("what go-live takes from this computer", () => {
  it("leaves out every table that points at one it leaves out: the online database would refuse the rows", () => {
    const db = new DatabaseSync(":memory:");
    for (const f of readdirSync(at("../migrations")).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(at(`../migrations/${f}`), "utf8"));
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name).filter((t) => !/^(sqlite_|an_|addon_)/.test(t));
    for (const t of tables) if (!leave.has(t)) for (const fk of db.prepare(`PRAGMA foreign_key_list(${t})`).all() as { table: string }[]) expect(leave.has(fk.table), `${t} -> ${fk.table}`).toBe(false);
  });
  it("sends the files before the rows, so a run that stops halfway starts again", () => {
    const body = script.slice(script.indexOf("async function bringLocal"), script.indexOf("async function database"));
    expect(body.indexOf('"object", "put"')).toBeGreaterThan(0);
    expect(body.indexOf('"object", "put"')).toBeLessThan(body.indexOf('"d1", "execute", "DB", "--remote"'));
  });
});
