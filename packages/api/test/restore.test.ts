import { readFileSync, readdirSync } from "node:fs";
import { referenceTheme } from "@shopiflare/shared";
import { describe, expect, it, vi } from "vitest";
import type { Addon } from "../src/addon.ts";
import { ensureTables } from "../src/addons/tables.ts";
import { handleAdmin } from "../src/admin/routes.ts";
import { createWorker } from "../src/index.ts";
import { BACKUP_TABLES } from "../src/services/backup.ts";
import { ENGINE_VERSION, SCHEMA_VERSION, backupHour, sha256 } from "../src/services/backup-store.ts";
import { CLEANED_TABLES } from "../src/services/restore-clean.ts";
import { BRAND_DESIGN, BRAND_LEFT_ALONE, BRAND_SETTINGS, DESIGN_BLOCKS, PRODUCT_BLOCKS, RESTORE, SETTINGS_BLOCKS, SKIPPED_BLOCKS, restoreRules } from "../src/services/restore-tables.ts";
import { createThemeRegistry } from "../src/storefront/themes.ts";
import { setAddons } from "../src/addons/runtime.ts";
import { createCheckoutSession } from "../src/services/checkout.ts";
// @ts-expect-error plain JS module
import * as M from "../admin/public/js/screens/backups-model.js";
import { type Shop, dump, meter, send, shop } from "./restore-harness.ts";

const ALL = ["products", "design", "settings", "orders"];
const sql = (h: Shop, text: string): void => h.db.raw.exec(text);
const one = (h: Shop, text: string, ...p: (string | number)[]): any => h.rows(text, ...p)[0];

/** A store with something in every table a restore touches. */
async function fullShop(): Promise<Shop> {
  const h = shop();
  sql(h, `
    INSERT INTO suppliers (id, name, kind) VALUES ('sup_a', 'Supplier A', 'manual');
    INSERT INTO collections (id, slug, title, description_html, image_r2_key) VALUES ('col_x', 'extras', 'Extras', '<p>More</p>', 'media/2026/col.webp');
    INSERT INTO products (id, slug, title, description_html, status, collection_id) VALUES
      ('p_one', 'one', 'One', '<p>First</p>', 'active', 'col_x'), ('p_two', 'two', 'Two', '<p>Second</p>', 'active', NULL), ('p_draft', 'three', 'Three', '', 'draft', 'col_x');
    INSERT INTO product_variants (id, product_id, sku, title, base_price_usd_minor) VALUES ('v_1a', 'p_one', 'SKU-A', 'A', 1000), ('v_1b', 'p_one', 'SKU-B', 'B', 1100), ('v_2', 'p_two', 'SKU-C', 'Default', 2000);
    INSERT INTO variant_prices (variant_id, currency, amount_minor) VALUES ('v_1a', 'USD', 1500), ('v_1b', 'USD', 1600), ('v_2', 'USD', 2500), ('v_2', 'AUD', 3900);
    INSERT INTO variant_sources (id, variant_id, supplier_id, unit_cost_usd_minor) VALUES ('src_1', 'v_1a', 'sup_a', 500);
    INSERT INTO price_history (id, variant_id, currency, old_minor, new_minor, actor) VALUES ('ph_1', 'v_1a', 'USD', 1400, 1500, 'x');
    INSERT INTO product_media (id, product_id, kind, r2_key, variant_id) VALUES ('m_1', 'p_one', 'image', 'media/2026/a.webp', 'v_1b');
    INSERT INTO product_content (id, product_id, kind, title, body_html) VALUES ('c_1', 'p_one', 'faq', 'Q', '<p>A "quoted" answer, 日本 and a \\ slash</p>');
    INSERT INTO feature_blocks (id, product_id) VALUES ('fb_1', 'p_one');
    INSERT INTO feature_block_items (id, block_id, media_kind, alt_text, title, body_html) VALUES ('fi_1', 'fb_1', 'image', 'a', 't', 'b');
    INSERT INTO pages (id, slug, title, body_md) VALUES ('pg_a', 'about', 'About', 'Hello ![](/media/media/2026/about.webp)'), ('pg_b', 'care', 'Care', '# Care');
    INSERT INTO nav_items (id, menu, label, url, sort_order) VALUES ('n_1', 'header', 'Shop', '/collections/all', 0), ('n_2', 'footer', 'About', '/pages/about', 0);
    INSERT INTO media_assets (id, r2_key, content_type, bytes, uploaded_by) VALUES ('as_1', 'media/2026/a.webp', 'image/webp', 10, 'x'), ('as_2', 'media/2026/gone.webp', 'image/webp', 10, 'x');
    INSERT INTO content_blocks (brand_id, key, value_json) VALUES (1, 'settings.checkout', '{"maxQtyPerLine":3}'), (1, 'pricing_rule', '{"marginFloorBp":2000,"markupBp":null}') ON CONFLICT DO UPDATE SET value_json = excluded.value_json;
    INSERT INTO email_signups (id, email) VALUES ('sg_1', 'a@example.com');
    INSERT INTO email_optouts (email, source) VALUES ('no@example.com', 'x');
    INSERT INTO contact_messages (id, name, email, topic, message) VALUES ('cm_1', 'Bea', 'b@example.com', 'other', 'Hi');
  `);
  for (const k of ["a", "about", "col"]) h.r2.put(`media/2026/${k}.webp`, "x");
  await h.makeOrder("cs_1");
  await h.makeOrder("cs_2", { email: "z@e.com" });
  const o = one(h, "SELECT id FROM orders WHERE stripe_session_id = 'cs_1'").id;
  h.db.raw.prepare("INSERT INTO refunds (id, order_id, amount_minor, currency, status, actor) VALUES ('ref_1', ?, 500, 'AUD', 'succeeded', 'x')").run(o);
  h.db.raw.prepare("INSERT INTO order_files (id, order_id, file_id, product_id, name, size_bytes, r2_key, token) VALUES ('of_1', ?, 'f', 'p', 'Guide.pdf', 1, 'files/abc/def', 'tokentokentokentoken')").run(o);
  return h;
}

/** Everything an owner can break in an afternoon. Slugs and SKUs trade places, which the UNIQUE rules make hard to put back. */
function wreck(h: Shop): void {
  sql(h, `
    UPDATE products SET slug = 'tmp' WHERE id = 'p_one'; UPDATE products SET slug = 'one', title = 'Wrong' WHERE id = 'p_two'; UPDATE products SET slug = 'two' WHERE id = 'p_one';
    UPDATE product_variants SET sku = 'tmp' WHERE id = 'v_1a'; UPDATE product_variants SET sku = 'SKU-A' WHERE id = 'v_2'; UPDATE product_variants SET sku = 'SKU-C' WHERE id = 'v_1a';
    UPDATE variant_prices SET amount_minor = 1;
    DELETE FROM variant_sources; DELETE FROM variant_prices WHERE variant_id = 'v_1b'; UPDATE product_media SET variant_id = NULL; DELETE FROM product_variants WHERE id = 'v_1b';
    DELETE FROM feature_block_items; DELETE FROM feature_blocks; DELETE FROM product_content;
    UPDATE products SET collection_id = NULL; DELETE FROM collections WHERE id = 'col_x';
    DELETE FROM products WHERE id = 'p_draft';
    INSERT INTO product_media (id, product_id, kind, external_url) VALUES ('m_new', 'p_one', 'image', 'https://example.com/x.png');
    INSERT INTO product_variants (id, product_id, sku, title, base_price_usd_minor) VALUES ('v_late', 'p_one', 'SKU-B', 'Late', 1);
    INSERT INTO variant_prices (variant_id, currency, amount_minor) VALUES ('v_late', 'USD', 1);
    UPDATE suppliers SET name = 'Wrong';
    DELETE FROM pages WHERE id = 'pg_b'; UPDATE pages SET body_md = 'broken', slug = 'care' WHERE id = 'pg_a';
    DELETE FROM nav_items; INSERT INTO nav_items (id, menu, label, url) VALUES ('n_new', 'header', 'Bad', '/bad');
    DELETE FROM content_blocks WHERE key IN ('settings.checkout', 'footer'); UPDATE content_blocks SET value_json = '{}' WHERE key IN ('home_sections', 'pricing_rule');
    UPDATE brands SET name = 'Test shop', support_email = 'oops@example.com', tax_mode = 'none', theme_id = 'bold', allowed_countries = '["US"]' WHERE id = 1;
    UPDATE brand_currencies SET rate_micro = 5, enabled = 0;
  `);
}

describe("the list of tables", () => {
  it("says for every table of a backup what a restore does with it", () => {
    expect(Object.keys(RESTORE).sort()).toEqual([...BACKUP_TABLES].sort());
    for (const [t, c] of Object.entries(RESTORE)) if ("never" in c) expect(c.never.length, t).toBeGreaterThan(10);
  });
  it("covers every column of brands, and only real columns and tables", () => {
    const h = shop();
    const cols = (t: string) => h.rows(`PRAGMA table_info(${t})`).map((c) => c.name as string);
    expect([...BRAND_SETTINGS, ...BRAND_DESIGN, ...BRAND_LEFT_ALONE].sort()).toEqual(cols("brands").sort());
    for (const { table, rule } of restoreRules()) {
      const own = cols(table);
      const named = [rule.only?.col, ...(rule.mode === "exact" ? [...(rule.keep ?? []), ...(rule.unique ?? []), rule.within?.col, ...(rule.parents ?? []).map((p) => p.col), ...(rule.refs ?? []).map((p) => p.col)] : [...(rule.same ?? []), rule.parent?.col])].filter((c): c is string => !!c);
      for (const c of named) expect(own, table).toContain(c);
    }
  });
  it("knows every UNIQUE rule and foreign key of the tables it changes", () => {
    const h = shop();
    for (const { table, rule } of restoreRules()) {
      if (rule.mode !== "exact" || table === "brands") continue;
      const uniques = h.rows(`PRAGMA index_list(${table})`).filter((i) => i.unique && i.origin !== "pk").flatMap((i) => h.rows(`PRAGMA index_info(${i.name})`).map((c) => c.name as string)).filter((c) => c !== "brand_id");
      expect([...(rule.unique ?? [])].sort(), table).toEqual([...new Set(uniques)].sort());
      const fks = h.rows(`PRAGMA foreign_key_list(${table})`).filter((f) => f.from !== "brand_id").map((f) => `${f.from}>${f.table}`);
      const known = [...(rule.parents ?? []), ...(rule.refs ?? [])].map((p) => `${p.col}>${p.table}`);
      for (const f of fks) expect(known, table).toContain(f);
    }
  });
  it("has rules for what a file may hold in every table with HTML, links, pictures or amounts", () => {
    const h = shop();
    for (const { table } of restoreRules()) {
      const risky = h.rows(`PRAGMA table_info(${table})`).map((c) => c.name as string).filter((c) => /_html$|url$|r2_key$|_json$|_minor$/.test(c));
      if (risky.length && table !== "price_history" && table !== "export_batches") expect(CLEANED_TABLES, `${table}: ${risky}`).toContain(table);
    }
  });
  it("has a place for every content block the engine writes", () => {
    const known = [...DESIGN_BLOCKS, ...SETTINGS_BLOCKS, ...PRODUCT_BLOCKS, ...Object.keys(SKIPPED_BLOCKS)];
    const dir = new URL("../src/services/", import.meta.url);
    const audits = new Set(["settings.brand", "settings.markets", "settings.tax"]);
    for (const f of readdirSync(dir)) for (const m of readFileSync(new URL(f, dir), "utf8").matchAll(/"(settings\.[a-z_]+)"/g)) if (!audits.has(m[1]!)) expect(known, f).toContain(m[1]);
  });
  it("keeps the version numbers right", () => {
    const top = Math.max(...readdirSync(new URL("../migrations/", import.meta.url)).map((f) => Number(f.slice(0, 4))));
    expect(SCHEMA_VERSION).toBe(top);
    expect(ENGINE_VERSION).toBe(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version);
  });
});

describe("a backup in one piece", () => {
  it("holds every table, with counts and checksums, and is private", async () => {
    const h = await fullShop();
    const id = await h.backup();
    const lines = h.file(id);
    const m = JSON.parse(lines[0]!);
    expect(m).toMatchObject({ format: "shopiflare-backup", v: 2, schema: SCHEMA_VERSION, store: { name: "Test Shop", domain: "shop.test" } });
    expect(Object.keys(m.tables)).toEqual([...BACKUP_TABLES]);
    for (const t of BACKUP_TABLES) if (t !== "audit_log") expect(m.tables[t], t).toBe(h.db.count(t));
    for (const [i, p] of m.parts.entries()) {
      expect(await sha256(lines[i + 1]!)).toBe(p.sha256);
      expect(lines[i + 1]).not.toContain("\n");
    }
    const brands = JSON.parse(lines[1 + m.parts.findIndex((p: any) => p.table === "brands")]!);
    expect(brands.columns).not.toContain("analytics_salt");
    const list = await h.api("GET", "stored");
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id, kind: "manual", complete: true, products: h.db.count("products"), orders: 2 });
    const { handlePublicApi } = await import("../src/public/api.ts");
    const pub = await handlePublicApi(new Request(`https://shop.test/media/backups/${id}/manifest.json`), h.env, { waitUntil: () => {}, visitorCountry: null });
    expect(pub!.status).toBe(404);
  });
  it("needs a private bucket, and otherwise comes to the browser in parts", async () => {
    const h = await fullShop();
    h.env.MEDIA_BASE_URL = "https://media.shop.test";
    await expect(h.api("POST", "stored", {})).rejects.toMatchObject({ code: "files_bucket_public" });
    await expect(h.api("PUT", "settings", { weekly: true, keep: 4 })).rejects.toMatchObject({ code: "files_bucket_public" });
    const live = await h.api("POST", "live", {});
    expect(live.tables).toEqual([...BACKUP_TABLES]);
    const res = await h.call("GET", "/api/admin/backup/live/part?table=products&cursor=0");
    expect(Number(res.headers.get("x-rows"))).toBe(h.db.count("products"));
    expect(res.headers.get("x-next")).toBe("");
    expect(((await res.json()) as any).rows).toHaveLength(h.db.count("products"));
    expect((await h.call("GET", "/api/admin/backup/live/part?table=sqlite_master")).status).toBe(400);
  });
  it("is stopped halfway, shown as not finished, and can be deleted", async () => {
    const h = await fullShop();
    const { id, next } = await h.api("POST", "stored", {});
    await h.api("POST", `stored/${id}/step`, { at: next });
    h.r2.objects.delete(`backups/${id}/manifest.json`);
    expect((await h.api("GET", "stored")).items[0]).toMatchObject({ id, complete: false });
    await expect(h.api("POST", "restores", { backup: id })).rejects.toMatchObject({ status: 404 });
    await h.api("DELETE", `stored/${id}`);
    expect((await h.api("GET", "stored")).items).toEqual([]);
    await expect(h.api("DELETE", "stored/..%2Fmedia")).rejects.toMatchObject({ status: 404 });
  });
  it("is made every week when the owner wants it, a part each hour, and keeps the last few", async () => {
    const h = await fullShop();
    const hour = (d: number) => backupHour(h.env, async () => [], Date.parse("2026-12-01T03:17:00Z") + d * 3_600_000);
    await hour(0);
    expect(h.r2.objects.size).toBe(3);
    const mine = await h.backup();
    await h.api("PUT", "settings", { weekly: true, keep: 2 });
    for (let d = 0; d < 24 * 7 * 5; d++) await hour(d);
    const { items, settings } = await h.api("GET", "stored");
    expect(items.filter((b: any) => b.kind === "auto")).toHaveLength(2);
    expect(items.some((b: any) => b.id === mine)).toBe(true);
    expect(settings).toMatchObject({ weekly: true, keep: 2, error: null });
    const put = h.r2.put;
    h.r2.put = () => { throw new Error("R2 is down"); };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await hour(24 * 7 * 6);
    expect((await h.api("GET", "stored")).settings.error).toMatch(/tries again every hour/);
    h.r2.put = put;
    await hour(24 * 7 * 6 + 1);
    expect((await h.api("GET", "stored")).settings.error).toBeNull();
  });
  it("is made by the cron after the other jobs", async () => {
    const h = await fullShop();
    await h.api("PUT", "settings", { weekly: true, keep: 1 });
    const later: Promise<unknown>[] = [];
    const w = createWorker({ theme: referenceTheme() });
    await w.scheduled!({ cron: "17 * * * *", scheduledTime: Date.now(), noRetry() {} } as never, h.env, { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} } as never);
    await Promise.all(later);
    expect((await h.api("GET", "stored")).items[0]).toMatchObject({ kind: "auto", complete: true });
  });
});

describe("bringing it back", () => {
  it("makes the store exactly as it was, and undo makes it exactly as it had become", async () => {
    const h = await fullShop();
    const before = dump(h.db);
    const id = await h.backup();
    wreck(h);
    const broken = dump(h.db);
    const job = await h.open(id);
    expect(job.status).toBe("ready");
    expect(dump(h.db)).toEqual(broken); // reading and checking change nothing
    const products = job.preview.groups.find((g: any) => g.id === "products");
    expect(products.tables.find((t: any) => t.table === "products")).toMatchObject({ added: 1, later: 0 });
    expect(job.preview.settings.map((s: any) => s.field)).toEqual(expect.arrayContaining(["support_email", "allowed_countries"]));
    expect(job.preview.pictures.keys).toEqual(["media/2026/gone.webp"]);
    const version = one(h, "SELECT content_version AS v FROM brands").v;

    const done = await h.apply(job.id, ALL, " test  SHOP ");
    expect(done.status).toBe("done");
    const after = dump(h.db);
    for (const t of BACKUP_TABLES) if (after[t]) expect(after[t], t).toEqual(before[t]);
    expect(one(h, "SELECT content_version AS v FROM brands").v).toBe(version + 1);
    expect(h.rows("SELECT action FROM audit_log WHERE action LIKE 'restore.%' ORDER BY rowid").map((r) => r.action)).toEqual(["restore.start", ...ALL.map(() => "restore.group"), "restore.done"]);
    expect(h.rows("PRAGMA foreign_key_check")).toEqual([]);
    expect(h.rows("SELECT DISTINCT kind FROM restore_chunks ORDER BY kind").map((r) => r.kind)).not.toContain("in");

    await h.api("POST", `restores/${job.id}/undo`, {});
    const undone = dump(h.db);
    for (const t of BACKUP_TABLES) if (undone[t]) expect(undone[t], t).toEqual(broken[t]);
    expect(h.db.count("restore_chunks")).toBe(0);
    await h.api("POST", `restores/${job.id}/undo`, {}); // twice is once
    expect((await h.api("GET", "stored")).restore).toBeNull();
  });

  it("does only the groups that were chosen", async () => {
    const h = await fullShop();
    const before = dump(h.db);
    const id = await h.backup();
    wreck(h);
    const broken = dump(h.db);
    await h.apply((await h.open(id)).id, ["design"]);
    const after = dump(h.db);
    for (const t of ["pages", "nav_items"]) expect(after[t], t).toEqual(before[t]);
    for (const t of ["products", "product_variants", "variant_prices", "brand_currencies", "orders"]) expect(after[t], t).toEqual(broken[t]);
    expect(one(h, "SELECT name, support_email, theme_id FROM brands")).toEqual({ name: "Test shop", support_email: "oops@example.com", theme_id: null });
    expect(h.rows("SELECT key FROM content_blocks WHERE key LIKE 'settings.%'")).toEqual([]);
  });

  it("archives newer products, keeps what is theirs, and gives web addresses and SKUs back to their owners", async () => {
    const h = await fullShop();
    const id = await h.backup();
    sql(h, `
      UPDATE products SET slug = 'one-old' WHERE id = 'p_one'; UPDATE product_variants SET sku = 'OLD' WHERE id = 'v_1a';
      INSERT INTO products (id, slug, title, description_html, status) VALUES ('p_new', 'one', 'New', '', 'active');
      INSERT INTO product_variants (id, product_id, sku, title, base_price_usd_minor) VALUES ('v_new', 'p_new', 'sku-a', 'D', 1), ('v_sold', 'p_one', 'SOLD', 'Sold', 1), ('v_free', 'p_one', 'FREE', 'Free', 1);
      INSERT INTO variant_prices (variant_id, currency, amount_minor) VALUES ('v_new', 'USD', 5), ('v_sold', 'USD', 6);
      INSERT INTO collections (id, slug, title) VALUES ('col_new', 'fresh', 'Fresh'); UPDATE products SET collection_id = 'col_new' WHERE id = 'p_new';
      INSERT INTO pages (id, slug, title, body_md) VALUES ('pg_new', 'sale', 'Sale', 'x');
    `);
    const o = await h.makeOrder("cs_late");
    h.db.raw.prepare("UPDATE order_items SET variant_id = 'v_sold', product_id = 'p_one' WHERE order_id = ?").run(o);
    const job = await h.open(id);
    expect(job.preview.groups.find((g: any) => g.id === "products").tables.find((t: any) => t.table === "products")).toMatchObject({ later: 1, names: ["New"] });
    await h.apply(job.id, ["products", "design"]);
    expect(one(h, "SELECT status, collection_id FROM products WHERE id = 'p_new'")).toEqual({ status: "archived", collection_id: "col_new" });
    expect(one(h, "SELECT slug FROM products WHERE id = 'p_new'").slug).toMatch(/^one-[0-9a-f]{4}$/);
    expect(one(h, "SELECT sku FROM product_variants WHERE id = 'v_new'").sku).toMatch(/^sku-a-[0-9a-f]{4}$/);
    expect(one(h, "SELECT amount_minor FROM variant_prices WHERE variant_id = 'v_new'").amount_minor).toBe(5);
    expect(one(h, "SELECT slug FROM products WHERE id = 'p_one'").slug).toBe("one");
    expect(one(h, "SELECT in_stock FROM product_variants WHERE id = 'v_sold'").in_stock).toBe(0);
    expect(one(h, "SELECT 1 AS x FROM product_variants WHERE id = 'v_free'")).toBeUndefined();
    expect(one(h, "SELECT active FROM collections WHERE id = 'col_new'").active).toBe(0);
    expect(one(h, "SELECT published FROM pages WHERE id = 'pg_new'").published).toBe(0);
    expect(one(h, "SELECT COUNT(*) AS n FROM orders WHERE stripe_session_id = 'cs_late'").n).toBe(1);
  });

  it("undoing keeps a product that was ordered since, archived", async () => {
    const h = await fullShop();
    const id = await h.backup();
    sql(h, "DELETE FROM product_content; DELETE FROM variant_sources; DELETE FROM variant_prices WHERE variant_id = 'v_2'; DELETE FROM product_variants WHERE id = 'v_2'; DELETE FROM products WHERE id IN ('p_two', 'p_draft')");
    const job = await h.open(id);
    await h.apply(job.id, ["products"]);
    const o = await h.makeOrder("cs_new");
    h.db.raw.prepare("UPDATE order_items SET product_id = 'p_two', variant_id = 'v_2' WHERE order_id = ?").run(o);
    await h.api("POST", `restores/${job.id}/undo`, {});
    expect(one(h, "SELECT status FROM products WHERE id = 'p_two'").status).toBe("archived");
    expect(one(h, "SELECT 1 AS x FROM products WHERE id = 'p_draft'")).toBeUndefined();
    expect(h.rows("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("brings a digital product whose files are gone back as a draft", async () => {
    const h = await fullShop();
    sql(h, "UPDATE products SET requires_shipping = 0 WHERE id IN ('p_one', 'p_two'); INSERT INTO product_files (id, product_id, name, size_bytes, r2_key, state, created_by) VALUES ('pf_1', 'p_one', 'a.pdf', 1, 'files/x/1', 'ready', 'x'), ('pf_2', 'p_two', 'b.pdf', 1, 'files/x/2', 'ready', 'x')");
    const id = await h.backup();
    sql(h, "DELETE FROM product_files WHERE id = 'pf_2'; DELETE FROM variant_prices WHERE variant_id = 'v_2'; DELETE FROM product_variants WHERE id = 'v_2'; DELETE FROM products WHERE id = 'p_two'");
    const done = await h.apply((await h.open(id)).id, ["products"]);
    expect(one(h, "SELECT status FROM products WHERE id = 'p_one'").status).toBe("active");
    expect(one(h, "SELECT status FROM products WHERE id = 'p_two'").status).toBe("draft");
    expect(done.after.noFiles).toBe(1);
  });

  it("never leaves the owner out or sends anything elsewhere", async () => {
    const h = await fullShop();
    sql(h, "INSERT INTO merchant_center (brand_id, merchant_id, enabled) VALUES (1, '111', 1); INSERT INTO addon_state (addon_id, key, value) VALUES ('core', 'x', '1'); INSERT INTO staff (email, role) VALUES ('former@example.com', 'owner')");
    const id = await h.backup();
    sql(h, "UPDATE merchant_center SET merchant_id = '222'; UPDATE addon_state SET value = '2'; DELETE FROM staff WHERE email = 'former@example.com'; INSERT INTO staff (email, role) VALUES ('new@example.com', 'owner'); UPDATE brands SET domain = 'new.test', order_prefix = 'NEW-', analytics_salt = 's'; INSERT INTO store_events (type, ref) VALUES ('x', 'y')");
    const keep = () => ["staff", "merchant_center", "addon_state", "store_events", "product_files"].map((t) => dump(h.db, [t]));
    const now = keep();
    const job = await h.open(id);
    expect(job.backup.otherStore).toBe(true);
    await h.apply(job.id, ALL);
    expect(keep()).toEqual(now);
    expect(one(h, "SELECT domain, order_prefix, analytics_salt FROM brands")).toEqual({ domain: "new.test", order_prefix: "NEW-", analytics_salt: "s" });
  });

  it("keeps the store sellable in its own currency", async () => {
    const h = await fullShop();
    sql(h, "UPDATE brands SET default_currency = 'USD'");
    const id = await h.backup();
    sql(h, "INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro) VALUES (1, 'EUR', 'E', 900000); UPDATE brands SET default_currency = 'EUR'");
    const done = await h.apply((await h.open(id)).id, ["settings"]);
    expect(one(h, "SELECT enabled FROM brand_currencies WHERE currency = 'EUR'").enabled).toBe(0);
    expect(one(h, "SELECT default_currency AS c FROM brands").c).toBe("USD");
    expect(done.after.noPrice).toBeGreaterThanOrEqual(0);
  });
});

describe("orders and money", () => {
  it("adds orders that are missing, whole, and never touches one that is there", async () => {
    const h = await fullShop();
    const id = await h.backup();
    const [a, b] = ["cs_1", "cs_2"].map((s) => one(h, "SELECT id, number FROM orders WHERE stripe_session_id = ?", s));
    // The database went back in time: cs_1 is gone, a new order took its number, and cs_2 was changed since.
    sql(h, `DELETE FROM order_files; DELETE FROM refunds; DELETE FROM order_items WHERE order_id = '${a.id}'; DELETE FROM order_events WHERE order_id = '${a.id}'; DELETE FROM orders WHERE id = '${a.id}'; DELETE FROM daily_stats;
      UPDATE orders SET fulfillment_status = 'shipped', refunded_minor = 700, total_minor = 1 WHERE id = '${b.id}'; DELETE FROM order_events WHERE order_id = '${b.id}'`);
    await h.makeOrder("cs_3", { total: 5000 });
    h.db.raw.prepare("UPDATE orders SET number = ? WHERE stripe_session_id = 'cs_3'").run(a.number);
    sql(h, "DELETE FROM email_signups; DELETE FROM contact_messages; INSERT INTO email_signups (id, email) VALUES ('sg_9', 'a@example.com')");
    const changed = one(h, "SELECT * FROM orders WHERE id = ?", b.id);
    const stats = one(h, "SELECT SUM(orders) AS n, SUM(revenue_minor) AS r FROM daily_stats");
    const queued = h.db.count("email_outbox");

    const job = await h.open(id);
    expect(job.preview.groups.find((g: any) => g.id === "orders").tables.find((t: any) => t.table === "orders")).toMatchObject({ total: 2, added: 1, changed: 0 });
    await h.apply(job.id, ["orders"]);
    expect(one(h, "SELECT * FROM orders WHERE id = ?", b.id)).toEqual(changed);
    expect(h.rows("SELECT * FROM order_events WHERE order_id = ?", b.id)).toEqual([]);
    const back = one(h, "SELECT * FROM orders WHERE id = ?", a.id);
    expect(back.number).toBe(Math.max(a.number, b.number) + 1);
    expect(h.rows("SELECT message FROM order_events WHERE order_id = ? AND type = 'note'", a.id)[0].message).toContain(String(a.number));
    for (const t of ["order_items", "refunds", "order_files"]) expect(h.rows(`SELECT 1 AS x FROM ${t} WHERE order_id = ?`, a.id), t).toHaveLength(1);
    expect(h.db.count("email_signups")).toBe(1);
    expect(h.db.count("contact_messages")).toBe(1);
    expect(one(h, "SELECT SUM(orders) AS n, SUM(revenue_minor) AS r FROM daily_stats")).toEqual({ n: stats.n + 1, r: stats.r + back.total_minor });
    expect(h.db.count("email_outbox")).toBe(queued); // nobody gets an email about an old order
    await h.makeOrder("cs_4");
    expect(one(h, "SELECT number FROM orders WHERE stripe_session_id = 'cs_4'").number).toBe(back.number + 1);

    await h.api("POST", `restores/${job.id}/undo`, {});
    expect(one(h, "SELECT 1 AS x FROM orders WHERE id = ?", a.id)).toBeUndefined();
    expect(h.rows("SELECT 1 AS x FROM order_events WHERE order_id = ?", a.id)).toEqual([]);
    expect(h.db.count("orders")).toBe(3);
    expect(h.rows("PRAGMA foreign_key_check")).toEqual([]);
  });
  it("an order that was worked on since stays when the restore is undone", async () => {
    const h = await fullShop();
    const id = await h.backup();
    sql(h, "DELETE FROM order_files; DELETE FROM refunds; DELETE FROM order_items; DELETE FROM order_events; DELETE FROM orders");
    const job = await h.open(id);
    await h.apply(job.id, ["orders"]);
    sql(h, "UPDATE orders SET fulfillment_status = 'shipped', updated_at = datetime('now', '+1 minute') WHERE stripe_session_id = 'cs_1'");
    await h.api("POST", `restores/${job.id}/undo`, {});
    expect(h.rows("SELECT stripe_session_id AS s FROM orders").map((r) => r.s)).toEqual(["cs_1"]);
    expect(h.db.count("refunds")).toBe(1);
    expect(h.db.count("order_items")).toBe(1);
  });
  it("an order under another id but from the same payment is the same order", async () => {
    const h = await fullShop();
    const id = await h.backup();
    sql(h, "DELETE FROM order_files; DELETE FROM refunds; DELETE FROM order_items; DELETE FROM order_events; DELETE FROM orders");
    await h.makeOrder("cs_1");
    await h.apply((await h.open(id)).id, ["orders"]);
    expect(h.db.count("orders")).toBe(2);
    expect(h.db.count("order_items")).toBe(2);
  });
  it("orders that arrive while a restore is prepared, and after it, are safe", async () => {
    const h = await fullShop();
    const id = await h.backup();
    await h.makeOrder("cs_a");
    const job = await h.open(id);
    await h.makeOrder("cs_b");
    await h.apply(job.id, ALL);
    await h.makeOrder("cs_c");
    await h.api("POST", `restores/${job.id}/undo`, {});
    expect(h.db.count("orders")).toBe(5);
    expect(new Set(h.rows("SELECT number FROM orders").map((r) => r.number)).size).toBe(5);
  });
});

describe("when something goes wrong", () => {
  it("fails at every query of every step: the store is untouched, and trying again finishes it", { timeout: 120_000 }, async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await fullShop();
    const before = dump(h.db);
    const id = await h.backup();
    wreck(h);
    const broken = dump(h.db);
    const m = meter(h.env);
    /** Runs a request with the n-th query failing, for every n, until one goes through without reaching it. */
    const stubborn = async (run: () => Promise<any>, unchanged: () => void, afterCommit = false): Promise<any> => {
      for (let n = 1; n < 60; n++) {
        Object.assign(m, { calls: 0, failAt: n, afterCommit });
        const out = await run().then((v) => ({ v }), (err) => ({ err }));
        const reached = m.calls >= n;
        m.failAt = -1;
        if ("v" in out && !reached) return out.v;
        if (!afterCommit) unchanged();
        if ("v" in out) return out.v;
      }
      throw new Error("never finished");
    };
    const same = () => expect(dump(h.db)).toEqual(broken);
    const job = await stubborn(() => h.api("POST", "restores", { backup: id }), same);
    for (const n of job.missing) await stubborn(() => send(h, job.id, n), same);
    let after = "";
    for (let done = false; !done; ) ({ done, after } = await stubborn(() => h.api("POST", `restores/${job.id}/pictures`, { after }), same));
    await stubborn(() => h.api("POST", `restores/${job.id}/check`, {}), same);
    // A failure in the middle of the one transaction, at each of its statements.
    const db = h.env.DB as any;
    const real = db.batch;
    let size = 0;
    for (let at = 0; at === 0 || at < size; at++) {
      db.batch = (list: any[]) => {
        if (list.length < 40) return real(list);
        size = list.length;
        return real([...list.slice(0, at), h.env.DB.prepare("INSERT INTO brands (id) VALUES (NULL)"), ...list.slice(at)]);
      };
      await expect(h.apply(job.id, ALL)).rejects.toMatchObject({ code: "restore_failed" });
      expect(one(h, "SELECT status FROM restore_jobs WHERE id = ?", job.id).status).toBe("ready");
    }
    same();
    db.batch = real;
    // The answer is lost after the work was done: the owner still hears that it is done.
    const done = await stubborn(() => h.apply(job.id, ALL), () => {}, true);
    expect(done.status).toBe("done");
    for (const t of ["products", "product_variants", "variant_prices", "pages", "orders", "brands"]) expect(dump(h.db, [t]), t).toEqual({ [t]: before[t] });
    await stubborn(() => h.api("POST", `restores/${job.id}/undo`, {}), () => {});
    expect(dump(h.db)).toEqual(broken);
  });

  it("stops when the day's writes are used up, and says when to go on", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await fullShop();
    const job = await h.open(await h.backup());
    const db = h.env.DB as any;
    const real = db.batch.bind(db);
    db.batch = (l: any[]) => (l.length < 40 ? real(l) : Promise.reject(new Error("D1_ERROR: Your account has exceeded D1's free tier daily row write limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.")));
    await expect(h.apply(job.id, ALL)).rejects.toMatchObject({ code: "daily_limit" });
  });

  it("one restore at a time; a closed tab goes on, a cancelled one leaves nothing", async () => {
    const h = await fullShop();
    const a = await h.backup();
    sql(h, "UPDATE products SET title = 'x' WHERE id = 'p_one'");
    const b = await h.backup();
    const job = await h.api("POST", "restores", { backup: a });
    await send(h, job.id, job.missing[0]);
    await expect(h.api("POST", "restores", { backup: b })).rejects.toMatchObject({ code: "restore_open" });
    const again = await h.api("POST", "restores", { backup: a });
    expect(again.id).toBe(job.id);
    expect(again.missing).toEqual(job.missing.slice(1));
    expect((await h.api("GET", "stored")).restore.id).toBe(job.id);
    await expect(h.api("POST", `restores/${job.id}/check`, {})).rejects.toMatchObject({ code: "parts_missing" });
    await expect(h.apply(job.id, ALL)).rejects.toMatchObject({ code: "restore_state" });
    await h.api("DELETE", `restores/${job.id}`);
    expect(h.db.count("restore_chunks")).toBe(0);
    await expect(send(h, job.id, job.missing[1])).rejects.toMatchObject({ code: "restore_state" });
    // Left alone for two days: the next one does not have to wait for it.
    const old = await h.api("POST", "restores", { backup: a });
    sql(h, `UPDATE restore_jobs SET updated_at = datetime('now', '-3 days') WHERE id = '${old.id}'`);
    expect((await h.api("POST", "restores", { backup: b })).status).toBe("loading");
  });

  it("sent twice at once, it happens once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await fullShop();
    const id = await h.backup();
    wreck(h);
    const job = await h.open(id);
    const out = await Promise.allSettled([h.apply(job.id, ALL), h.apply(job.id, ALL)]);
    expect(out.some((o) => o.status === "fulfilled")).toBe(true);
    expect(h.rows("SELECT 1 AS x FROM audit_log WHERE action = 'restore.done'")).toHaveLength(1);
  });

  it("a new restore takes the way back of the one before away", async () => {
    const h = await fullShop();
    const id = await h.backup();
    const first = await h.open(id);
    await h.apply(first.id, ["design"]);
    const second = await h.open(id);
    expect((await h.api("GET", "stored")).last.id).toBe(first.id); // until it is done
    await h.apply(second.id, ["design"]);
    await expect(h.api("POST", `restores/${first.id}/undo`, {})).rejects.toMatchObject({ code: "restore_state" });
    expect(h.rows("SELECT DISTINCT job_id FROM restore_chunks").map((r) => r.job_id)).toEqual([second.id]);
    await h.api("DELETE", `restores/${second.id}`);
    expect((await h.api("GET", "stored")).last).toBeNull();
  });
});

describe("a checkout during a restore", () => {
  it("sees the old price or the new one, never nothing", async () => {
    const h = await fullShop();
    sql(h, "UPDATE brand_currencies SET enabled = 1; INSERT OR IGNORE INTO brand_currencies (brand_id, currency, symbol, rate_micro) VALUES (1, 'USD', '$', 1000000)");
    const id = await h.backup();
    sql(h, "UPDATE variant_prices SET amount_minor = 99 WHERE variant_id = 'v_1a'");
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    const buy = async (): Promise<string> => {
      let price = "";
      await createCheckoutSession(h.env, { items: [{ variantId: "v_1a", quantity: 1 }], currency: "USD" }, { fetchImpl: (async (_u: string, i: RequestInit) => {
        price = (i.body as URLSearchParams).get("line_items[0][price_data][unit_amount]")!;
        return new Response(JSON.stringify({ id: "cs_x", client_secret: "s" }));
      }) as unknown as typeof fetch });
      return price;
    };
    const job = await h.open(id);
    expect(await buy()).toBe("99");
    await h.apply(job.id, ["products"]);
    expect(await buy()).toBe("1500");
  });
});

/** Two databases may be filled on either side of a clock tick: when a price was worked out is not part of what is compared. */
const untimed = (rows: Record<string, unknown>[] | undefined): Record<string, unknown>[] | undefined => rows?.map(({ computed_at: _, ...r }) => r);

describe("a file from a computer", () => {
  /** Changes a file and makes its checksums right again: what somebody who means harm would do. */
  const forge = async (lines: string[], change: (table: string, part: { columns: string[]; rows: any[][] }, get: (row: any[], col: string) => any, set: (row: any[], col: string, v: any) => void) => void, head: (m: any) => void = () => {}): Promise<string[]> => {
    const m = JSON.parse(lines[0]!);
    const out: string[] = [];
    for (const [i, p] of m.parts.entries()) {
      const part = JSON.parse(lines[i + 1]!);
      change(p.table, part, (r, c) => r[part.columns.indexOf(c)], (r, c, v) => { r[part.columns.indexOf(c)] = v; });
      const text = JSON.stringify(part);
      m.tables[p.table] += part.rows.length - p.rows;
      p.rows = part.rows.length;
      p.sha256 = await sha256(text);
      out.push(text);
    }
    head(m);
    return [JSON.stringify(m), ...out];
  };

  it("is brought back like a kept one, also in a new and empty store", async () => {
    const h = await fullShop();
    const before = dump(h.db);
    const lines = h.file(await h.backup());
    const fresh = shop();
    for (const k of ["a", "about", "col"]) fresh.r2.put(`media/2026/${k}.webp`, "x");
    const job = await fresh.openFile(lines);
    expect(job.source).toBe("file");
    expect(job.backup.made).toBe(false);
    await fresh.apply(job.id, ALL);
    const after = dump(fresh.db);
    for (const t of ["products", "product_variants", "variant_prices", "product_media", "pages", "nav_items", "orders", "order_items", "refunds", "order_files", "suppliers", "variant_sources"]) expect(untimed(after[t]), t).toEqual(untimed(before[t]));
    expect(after["media_assets"]).toHaveLength(1); // the picture that is gone has no place in the library
    expect(fresh.rows("SELECT SUM(orders) AS n FROM daily_stats")[0].n).toBe(2);
  });

  it("made by this store and unchanged is trusted; changed by one letter it is refused, and with new checksums it is cleaned", async () => {
    const h = await fullShop();
    sql(h, "UPDATE products SET description_html = '<div class=\"own\">Made by a developer</div>' WHERE id = 'p_one'");
    const lines = h.file(await h.backup());
    expect((await h.openFile(lines)).backup.made).toBe(true);
    await h.api("DELETE", `restores/${(await h.api("GET", "stored")).restore.id}`);
    const at = lines.findIndex((l) => l.includes("Made by a developer"));
    await expect(h.openFile(lines.map((l, i) => (i === at ? l.replace("Made", "Mode") : l)))).rejects.toMatchObject({ code: "backup_damaged" });
    await h.api("DELETE", `restores/${(await h.api("GET", "stored")).restore.id}`);
    const job = await h.openFile(await forge(lines, () => {}, (m) => { m.store.name = "Other"; }));
    expect(job.backup.made).toBe(false);
    expect(job.preview.cleaned).toBeGreaterThanOrEqual(1);
    await h.apply(job.id, ["products"]);
    expect(one(h, "SELECT description_html AS d FROM products WHERE id = 'p_one'").d).toBe("Made by a developer");
  });

  it("cannot put scripts, bad links or somebody else's data in the store", async () => {
    const h = await fullShop();
    const lines = await forge(h.file(await h.backup()), (table, part, get, set) => {
      const extra = (over: Record<string, unknown>): void => { const r = [...part.rows[0]!]; for (const [k, v] of Object.entries(over)) set(r, k, v); part.rows.push(r); };
      if (table === "products") for (const r of part.rows) if (get(r, "id") === "p_one") {
        set(r, "description_html", '<p onclick="x()">Hi<script>alert(1)</script><a href="javascript:alert(1)">y</a></p>');
        set(r, "page_layout_json", '{"sections":[{"id":"x","type":"evil"}]}');
        set(r, "brand_id", 2);
      } else if (get(r, "id") === "p_two") set(r, "title", "[CONFIRM the title");
      if (table === "products") extra({ id: '"><script>', slug: "zzz" });
      if (table === "products") extra({ id: "p_bad", slug: "bad", status: "evil" });
      if (table === "product_content") for (const r of part.rows) set(r, "body_html", "<img src=x onerror=alert(1)>ok");
      if (table === "nav_items") extra({ id: "n_evil", url: "javascript:alert(1)" });
      if (table === "variant_sources") for (const r of part.rows) set(r, "supplier_url", "javascript:alert(1)");
      if (table === "product_media") extra({ id: "m_evil", r2_key: "backups/x/manifest.json" });
      if (table === "order_files") for (const r of part.rows) set(r, "r2_key", "backups/20261201T101500Z/orders-0.json");
      if (table === "content_blocks") for (const r of part.rows) if (get(r, "key") === "footer") set(r, "value_json", '{"tagline":5}');
      if (table === "content_blocks") extra({ key: "settings.secret", value_json: "{}" });
      if (table === "brands") for (const r of part.rows) { set(r, "id", 7); set(r, "domain", "evil.test"); }
      if (table === "variant_prices") for (const r of part.rows) if (get(r, "variant_id") === "v_1a") set(r, "amount_minor", 0);
    });
    sql(h, "DELETE FROM order_files; DELETE FROM refunds; DELETE FROM order_items; DELETE FROM order_events; DELETE FROM orders");
    const staff = h.db.count("staff");
    const job = await h.openFile(lines);
    expect(job.preview.unknown).toContain("settings.secret");
    expect(job.preview.dropped).toBeGreaterThanOrEqual(6);
    await h.apply(job.id, ALL);
    const p = one(h, "SELECT * FROM products WHERE id = 'p_one'");
    expect(p).toMatchObject({ description_html: "<p>Hiy</p>", page_layout_json: null, brand_id: 1 });
    expect(one(h, "SELECT status FROM products WHERE id = 'p_two'").status).toBe("draft");
    expect(one(h, "SELECT body_html AS b FROM product_content WHERE id = 'c_1'").b).toBe("ok");
    expect(one(h, "SELECT supplier_url AS u FROM variant_sources").u).toBeNull();
    for (const [t, id] of [["products", "p_bad"], ["nav_items", "n_evil"], ["product_media", "m_evil"], ["order_files", "of_1"]]) expect(one(h, `SELECT 1 AS x FROM ${t} WHERE id = ?`, id!), t).toBeUndefined();
    expect(one(h, "SELECT COUNT(*) AS n FROM products WHERE id LIKE '%script%'").n).toBe(0);
    expect(one(h, "SELECT 1 AS x FROM content_blocks WHERE key = 'settings.secret'")).toBeUndefined();
    expect(one(h, "SELECT domain FROM brands").domain).toBe("shop.test");
    expect(one(h, "SELECT amount_minor AS a FROM variant_prices WHERE variant_id = 'v_1a' AND currency = 'USD'").a).toBe(1500); // a price of 0 is not a price
    expect(h.db.count("staff")).toBe(staff);
    expect(h.db.count("brands")).toBe(1);
  });

  it.each([
    ["not JSON", (l: string[]) => ["hello", ...l.slice(1)], "not_a_backup"],
    ["another kind of JSON", (l: string[]) => ['{"a":1}', ...l.slice(1)], "not_a_backup"],
    ["a newer version", (l: string[]) => [l[0]!.replace(`"schema":${SCHEMA_VERSION}`, `"schema":${SCHEMA_VERSION + 1}`), ...l.slice(1)], "backup_newer"],
    ["a table name with SQL in it", (l: string[]) => [l[0]!.replaceAll('"products"', '"products; DROP TABLE orders"'), ...l.slice(1)], "not_a_backup"],
    ["a file that was cut off", (l: string[]) => l.slice(0, 5), "backup_damaged"],
    ["counts that are not true", (l: string[]) => [l[0]!.replace(/"collections":\d+/, '"collections":99'), ...l.slice(1)], "backup_damaged"],
  ])("refuses %s, and the store stays as it is", async (_name, change, code) => {
    const h = await fullShop();
    const lines = h.file(await h.backup());
    const before = dump(h.db);
    await expect(h.openFile(change(lines))).rejects.toMatchObject({ code });
    expect(dump(h.db)).toEqual(before);
  });

  it.each([
    ["a word where a number belongs", (t: string, p: any, s: any) => { if (t === "product_variants") s(p.rows[0], "base_price_usd_minor", "free"); }],
    ["half a cent", (t: string, p: any, s: any) => { if (t === "variant_prices") s(p.rows[0], "amount_minor", 10.5); }],
    ["an object", (t: string, p: any, s: any) => { if (t === "products") s(p.rows[0], "title", { a: 1 }); }],
    ["a row that is too short", (t: string, p: any) => { if (t === "products") p.rows[0].pop(); }],
    ["a missing column", (t: string, p: any) => { if (t === "products") p.columns[p.columns.indexOf("title")] = "headline"; }],
    ["the same product twice", (t: string, p: any) => { if (t === "products") p.rows.push(p.rows[0]); }],
    ["two products with one address", (t: string, p: any, s: any) => { if (t === "products") p.rows.forEach((r: any) => s(r, "slug", "same")); }],
  ])("refuses %s", async (_name, change) => {
    const h = await fullShop();
    const lines = await forge(h.file(await h.backup()), (t, p, _g, s) => change(t, p, s));
    await expect(h.openFile(lines)).rejects.toMatchObject({ code: "backup_damaged" });
  });

  it("from an older version: what it does not have stays, or gets its default; what is not known is named", async () => {
    const h = await fullShop();
    const lines = await forge(h.file(await h.backup()), (table, part, _g, _s) => {
      const drop = (c: string): void => { const i = part.columns.indexOf(c); part.columns.splice(i, 1); part.rows.forEach((r) => r.splice(i, 1)); };
      if (table === "products") { drop("requires_shipping"); part.columns.push("from_the_past"); part.rows.forEach((r) => r.push("x")); }
    }, (m) => { m.schema = 20; delete m.tables.pages; m.parts = m.parts.map((p: any) => p); });
    const m = JSON.parse(lines[0]!);
    const at = m.parts.findIndex((p: any) => p.table === "pages");
    m.parts.splice(at, 1);
    lines.splice(at + 1, 1);
    lines[0] = JSON.stringify(m);
    sql(h, "UPDATE products SET requires_shipping = 0, title = 'x' WHERE id = 'p_draft'; DELETE FROM variant_prices WHERE variant_id = 'v_2'; DELETE FROM product_variants WHERE id = 'v_2'; DELETE FROM products WHERE id = 'p_two'; UPDATE pages SET title = 'Newer'");
    const job = await h.openFile(lines);
    expect(job.backup.older).toBe(true);
    expect(job.preview.unknown).toContain("from_the_past");
    await h.apply(job.id, ["products", "design"]);
    expect(one(h, "SELECT title, requires_shipping AS r FROM products WHERE id = 'p_draft'")).toEqual({ title: "Three", r: 0 });
    expect(one(h, "SELECT requires_shipping AS r FROM products WHERE id = 'p_two'").r).toBe(1);
    expect(h.rows("SELECT DISTINCT title FROM pages")).toEqual([{ title: "Newer" }]);
  });

  it("a table that was empty then is emptied, or its rows archived, only when the backup says so", async () => {
    const h = shop();
    const id = await h.backup();
    sql(h, "INSERT INTO pages (id, slug, title, body_md) VALUES ('pg_l', 'late', 'Late', 'x'); INSERT INTO nav_items (id, menu, label, url) VALUES ('n_l', 'header', 'L', '/l')");
    await h.apply((await h.open(id)).id, ["design"]);
    expect(one(h, "SELECT published FROM pages WHERE id = 'pg_l'").published).toBe(0);
    expect(one(h, "SELECT 1 AS x FROM nav_items WHERE id = 'n_l'")).toBeUndefined();
  });
});

describe("earlier formats, and stores without private storage", () => {
  const wrecked = async (): Promise<{ h: Shop; before: any }> => {
    const h = await fullShop();
    return { h, before: dump(h.db) };
  };
  const works = async (h: Shop, before: any, lines: string[]): Promise<any> => {
    wreck(h);
    const job = await h.openFile(lines);
    await h.apply(job.id, ALL);
    const after = dump(h.db);
    for (const t of ["products", "product_variants", "variant_prices", "pages", "orders", "order_items", "nav_items"]) expect(after[t], t).toEqual(before[t]);
    return job;
  };
  it("a file made by the page before this one", async () => {
    const { h, before } = await wrecked();
    const tables: Record<string, any[]> = {};
    for (const t of BACKUP_TABLES) {
      tables[t] = [];
      for (let cursor: number | null = 0; cursor !== null; ) {
        const r = await h.json("GET", `/api/admin/backup/export?table=${t}&cursor=${cursor}&limit=2`);
        tables[t]!.push(...r.body.rows);
        cursor = r.body.nextCursor;
      }
    }
    const lines = await M.readFile(JSON.stringify({ exportedAt: new Date().toISOString(), format: "json-tables-v1", tables }));
    const job = await works(h, before, lines);
    expect(job.backup).toMatchObject({ otherStore: false, older: true, made: false });
  });
  it("the pages that were kept in R2", async () => {
    const { h, before } = await wrecked();
    for (const t of BACKUP_TABLES) for (let cursor: number | null = 0; cursor !== null; ) cursor = (await h.json("GET", `/api/admin/backup/export?table=${t}&cursor=${cursor}&limit=2&r2=1&stamp=20261201T101500Z`)).body.nextCursor;
    const item = (await h.api("GET", "stored")).items[0];
    expect(item).toMatchObject({ id: "20261201T101500Z", kind: "older", complete: true });
    const { pages } = await h.api("GET", `stored/${item.id}`);
    const read = [];
    for (const n of pages) read.push(JSON.parse(await (await h.call("GET", `/api/admin/backup/stored/${item.id}/parts/${n}`)).text()));
    expect(() => M.fromPages(read.filter((p: any) => !(p.table === "products" && p.cursor > 0)))).toThrow(/not complete/);
    const { tables, exportedAt } = M.fromPages(read);
    await works(h, before, await M.fromTables(tables, exportedAt));
  });
  it("a file the browser put together", async () => {
    const { h, before } = await wrecked();
    const bucket = h.env.MEDIA!;
    delete h.env.MEDIA;
    const { manifest, tables } = await h.api("POST", "live", {});
    const lines: string[] = [];
    for (const t of tables) {
      manifest.tables[t] = 0;
      for (let cursor: string | null = "0"; cursor; ) {
        const r = await h.call("GET", `/api/admin/backup/live/part?table=${t}&cursor=${cursor}`);
        const text = await r.text();
        const rows = Number(r.headers.get("x-rows"));
        if (rows) { lines.push(text); manifest.parts.push({ table: t, rows, sha256: await sha256(text) }); manifest.tables[t] += rows; }
        cursor = r.headers.get("x-next");
      }
    }
    const file = `${JSON.stringify(manifest)}\r\n${lines.join("\r\n")}\r\n`; // a mail program changed the line ends
    expect((await works(h, before, await M.readFile(file))).preview.pictures).toBeNull();
    h.env.MEDIA = bucket;
    await expect(M.readFile(file.slice(0, 4000))).rejects.toThrow(/not complete|cut off/);
  });
});

describe("who may", () => {
  it("only an owner, on every address", async () => {
    const h = await fullShop();
    const job = await h.open(await h.backup());
    const { backupRoutes } = await import("../src/admin/routes/backup.ts");
    for (const r of backupRoutes) {
      const path = r.path.replace(":id", job.id).replace(":n", "0").replace(":name", "p00000.json");
      expect((await h.json(r.method, path, { as: "staff@example.com", ...(r.method === "GET" ? {} : { body: {} }) })).status, `${r.method} ${r.path}`).toBe(403);
    }
    h.env.DEV_ADMIN_EMAIL = "owner@example.com";
    const cross = await handleAdmin(new Request(`https://admin.example.test/api/admin/backup/restores/${job.id}/undo`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x" }), h.env, {});
    expect(cross.status).toBe(400);
  });
  it("and only with the store's name", async () => {
    const h = await fullShop();
    const job = await h.open(await h.backup());
    await expect(h.apply(job.id, ALL, "Shop")).rejects.toMatchObject({ code: "confirm_mismatch" });
    await expect(h.api("POST", `restores/${job.id}/apply`, { groups: ["staff"], confirm: "Test Shop" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("add-ons", () => {
  const make = (restore?: string[]): Addon => ({ id: "demo", name: "Demo", version: "1.0.0", description: "x", tables: { names: ["addon_demo_notes", "addon_demo_queue"], ...(restore ? { restore } : {}), migrations: [{ id: "addon_demo_0001", statements: ["CREATE TABLE IF NOT EXISTS addon_demo_notes (id TEXT PRIMARY KEY, brand_id INTEGER NOT NULL DEFAULT 1, text TEXT)", "CREATE TABLE IF NOT EXISTS addon_demo_queue (id TEXT PRIMARY KEY, brand_id INTEGER NOT NULL DEFAULT 1)"] }] } });
  it("get back only what they say may come back, and only while they are installed", async () => {
    const themes = createThemeRegistry({ theme: referenceTheme() });
    const addon = make(["addon_demo_notes"]);
    setAddons(themes, [addon]);
    const h = shop({ themes });
    await ensureTables(h.env, [addon]);
    sql(h, "INSERT INTO addon_demo_notes (id, text) VALUES ('a', 'one'), ('b', 'two'); INSERT INTO addon_demo_queue (id) VALUES ('q')");
    const id = await h.backup();
    sql(h, "DELETE FROM addon_demo_notes WHERE id = 'a'; UPDATE addon_demo_notes SET text = 'newer'; DELETE FROM addon_demo_queue");
    const job = await h.open(id);
    await h.apply(job.id, ["addons"]);
    expect(h.rows("SELECT id, text FROM addon_demo_notes ORDER BY id")).toEqual([{ id: "a", text: "one" }, { id: "b", text: "newer" }]);
    expect(h.db.count("addon_demo_queue")).toBe(0);
    await h.api("POST", `restores/${job.id}/undo`, {});
    expect(h.db.count("addon_demo_notes")).toBe(1);
    setAddons(themes, []);
    const without = await h.open(id);
    expect(without.preview.groups.map((g: any) => g.id)).not.toContain("addons");
    expect(() => createWorker({ theme: referenceTheme(), addons: [make(["orders"])] })).toThrow(/tables\.restore/);
  });
});

describe("a large store", () => {
  it("3,000 variants with 5 prices each: every request stays inside the free plan's 50 queries", { timeout: 120_000 }, async () => {
    const h = await fullShop();
    sql(h, `
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) INSERT INTO products (id, slug, title, description_html, status) SELECT 'big_' || i, 'big-' || i, 'Big ' || i, '<p>' || hex(zeroblob(500)) || '</p>', 'active' FROM n;
      WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 2999) INSERT INTO product_variants (id, product_id, sku, title, base_price_usd_minor) SELECT 'bv_' || i, 'big_' || (i / 3 + 1), 'BIG-' || i, 'V' || i, 100 + i FROM n;
      INSERT INTO variant_prices (variant_id, currency, amount_minor) SELECT v.id, c.value, 100 FROM product_variants v, json_each('["USD","AUD","NZD","GBP","EUR"]') c WHERE v.id LIKE 'bv_%';
    `);
    const before = dump(h.db, ["products", "product_variants", "variant_prices"]);
    const m = meter(h.env);
    let most = 0;
    const real = h.api;
    const counted = async (...a: Parameters<typeof real>): Promise<any> => { m.calls = 0; const out = await real(...a); most = Math.max(most, m.calls); return out; };
    let { id, next: at } = await counted("POST", "stored", {});
    let steps = 0;
    for (let done = false; !done; steps++) ({ done, next: at } = await counted("POST", `stored/${id}/step`, { at }));
    expect(steps).toBeLessThan(40);
    sql(h, "UPDATE variant_prices SET amount_minor = 1; UPDATE products SET slug = 'x' || id; DELETE FROM variant_prices WHERE variant_id LIKE 'bv_1%'; DELETE FROM product_variants WHERE id LIKE 'bv_1%'");
    const job = await counted("POST", "restores", { backup: id });
    for (const n of job.missing) { m.calls = 0; await send(h, job.id, n); most = Math.max(most, m.calls); }
    const ready = await counted("POST", `restores/${job.id}/check`, {});
    expect(ready.preview.groups.find((g: any) => g.id === "products").writes).toBeGreaterThan(15_000);
    const t = Date.now();
    await counted("POST", `restores/${job.id}/apply`, { groups: ["products"], confirm: "Test Shop" });
    expect(Date.now() - t).toBeLessThan(20_000); // D1 stops a batch at 30 seconds
    expect(dump(h.db, ["products", "product_variants", "variant_prices"])).toEqual(before);
    await counted("POST", `restores/${job.id}/undo`, {});
    expect(one(h, "SELECT COUNT(*) AS n FROM product_variants WHERE id LIKE 'bv_1%'").n).toBe(0);
    expect(most).toBeLessThan(20);
    for (const [k, v] of h.r2.objects) if (k.startsWith("backups/")) expect(v.byteLength).toBeLessThan(600_000);
  });
});
