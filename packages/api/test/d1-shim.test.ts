import { describe, expect, it } from "vitest";
import { ShimD1, maxCompoundTerms } from "./d1-shim.ts";

// The shim enforces D1's documented limits so queries that real D1 rejects fail in tests too.
describe("D1 limits in the test shim", () => {
  it("counts compound SELECT terms per nesting level", () => {
    expect(maxCompoundTerms("SELECT 1")).toBe(1);
    expect(maxCompoundTerms("SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3")).toBe(3);
    // A UNION inside a sub-select is its own compound, so these are 2 and 3, not 5.
    expect(maxCompoundTerms("WITH x AS (SELECT 1 UNION ALL SELECT 2) SELECT * FROM x UNION ALL SELECT * FROM (SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3)")).toBe(3);
    expect(maxCompoundTerms("SELECT 'a UNION b' FROM t")).toBe(1);
  });
  it("rejects what D1 rejects", () => {
    const db = new ShimD1();
    const sixTerms = Array.from({ length: 6 }, (_, i) => `SELECT ${i}`).join(" UNION ALL ");
    expect(() => db.prepare(sixTerms)).toThrow(/compound SELECT/);
    expect(() => db.prepare("SELECT 1").bind(...Array.from({ length: 101 }, () => 1))).toThrow(/bound parameters/);
    expect(() => db.prepare(`SELECT '${"x".repeat(100_001)}'`)).toThrow(/100000 bytes/);
    expect(() => db.prepare(Array.from({ length: 5 }, (_, i) => `SELECT ${i}`).join(" UNION ALL "))).not.toThrow();
  });
});
