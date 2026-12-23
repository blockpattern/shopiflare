import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { HomeSectionsSchema, FooterSchema, PolicyCopySchema, TrustStripSchema } from "../src/content/schemas.ts";

// Migration 0020 on a store that existed before it, and on one created after it.
const dir = new URL("../migrations/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const run = (db: DatabaseSync, from: number, to: number) => { for (const f of files.slice(from, to)) db.exec(readFileSync(new URL(f, dir), "utf8")); };
const at = files.findIndex((f) => f.startsWith("0020"));
const brand = (db: DatabaseSync) => db.exec(`INSERT INTO brands (id, name, domain, default_currency, allowed_countries, support_email, order_prefix) VALUES (1, 'Old', 'old.example', 'USD', '["US"]', 'a@b.co', 'O-')`);
const blocks = (db: DatabaseSync) => Object.fromEntries((db.prepare("SELECT key, value_json, updated_by FROM content_blocks ORDER BY key").all() as any[]).map((r) => [r.key, { v: JSON.parse(r.value_json), by: r.updated_by }]));

describe("migration 0020: neutral built-in wording", () => {
  it("saves the words an existing store shows today, valid and unsigned", () => {
    const db = new DatabaseSync(":memory:"); run(db, 0, at); brand(db); run(db, at, at + 1);
    const b = blocks(db);
    expect(Object.keys(b)).toEqual(["footer", "home_sections", "marquee", "policy_copy", "trust_strip"]);
    expect(b.policy_copy!.v.warranty).toBe("12-month warranty covering manufacturing faults and defects.");
    expect(b.footer!.v.disclaimer).toContain("Shipping is included in the price.");
    expect(b.home_sections!.v.sections[0].data.body).toBe("{shipping}. {warranty}");
    for (const [k, schema] of [["policy_copy", PolicyCopySchema], ["footer", FooterSchema], ["trust_strip", TrustStripSchema], ["home_sections", HomeSectionsSchema]] as const) expect(schema.safeParse(b[k]!.v).success, k).toBe(true);
    expect(Object.values(b).every((x) => x.by === null)).toBe(true); // the checklist still asks the owner to read and save it
  });
  it("never touches words the owner saved, except an empty footer disclaimer, which showed the old one", () => {
    const db = new DatabaseSync(":memory:"); run(db, 0, at); brand(db);
    db.exec(`INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'policy_copy', '{"dispatch":"mine","warranty":"w","returns":"r","shipping":"s"}', 'me'), (1, 'footer', '{"tagline":"Hi","disclaimer":""}', 'me')`);
    run(db, at, at + 1);
    const b = blocks(db);
    expect(b.policy_copy).toEqual({ v: { dispatch: "mine", warranty: "w", returns: "r", shipping: "s" }, by: "me" });
    expect(b.footer!.v.tagline).toBe("Hi");
    expect(b.footer!.v.disclaimer).toContain("{storeName} is not affiliated with them.");
  });
  it("treats a block the store could not use as not saved, and keeps the original in the activity log", () => {
    const db = new DatabaseSync(":memory:"); run(db, 0, at); brand(db);
    db.exec(`INSERT INTO content_blocks (brand_id, key, value_json) VALUES (1, 'policy_copy', '{"dispatch":"mine"}'), (1, 'marquee', '{oops'), (1, 'footer', '{"disclaimer":"\\n"}')`);
    run(db, at, at + 1);
    const b = blocks(db);
    expect(b.policy_copy!.v.shipping).toBe("Shipping included");
    expect(b.marquee!.v.items).toHaveLength(3);
    expect(b.footer!.v.disclaimer).toContain("Shipping is included in the price.");
    expect((db.prepare("SELECT entity_id, diff_json FROM audit_log ORDER BY entity_id").all() as any[]).map((r) => [r.entity_id, JSON.parse(r.diff_json).before])).toEqual([["marquee", "{oops"], ["policy_copy", '{"dispatch":"mine"}']]);
  });
  it("leaves a store created afterwards with the neutral words", () => {
    const db = new DatabaseSync(":memory:"); run(db, 0, files.length); brand(db);
    expect(blocks(db)).toEqual({});
  });
});
