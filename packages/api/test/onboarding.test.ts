import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { dismissOnboarding, getOnboardingState, looksLikePlaceholderEmail, reopenOnboarding } from "../src/services/onboarding.ts";
import { createThemeRegistry, EMPTY_THEMES } from "../src/storefront/themes.ts";
import { ShimD1 } from "./d1-shim.ts";
import { harness } from "./ops-harness.ts";
import { fakeTheme } from "./storefront-harness.ts";

const migrationDir = new URL("../migrations/", import.meta.url);
const migrationFiles = readdirSync(migrationDir).filter((f) => f.endsWith(".sql")).sort();
const seedSql = ["0001_brand.sql"].map((f) => readFileSync(new URL(`./fixtures/seed/${f}`, import.meta.url), "utf8")).join("\n");
const brandRow = "INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (1, 'Shop', 'shop.test', 'S-', 'USD', '[\"US\"]', 'a@shop.test')";

const manifest = (id: string) => ({ id, name: `Theme ${id}`, description: "A test theme.", settings: [{ key: "accent", label: "Accent", type: "color" as const, default: "#112233" }] });
const selectable = () => createThemeRegistry({ themes: [fakeTheme("alpha", manifest("alpha")), fakeTheme("beta", manifest("beta"))], defaultThemeId: "alpha" });

type H = ReturnType<typeof harness>;
const state = async (h: H, path = "/api/admin/onboarding", as?: string) => (await h.json("GET", path, as ? { as } : {})).body;
const step = (s: any, id: string) => s.steps.find((x: any) => x.id === id);
const STEP_STATUS = (s: any) => Object.fromEntries(s.steps.map((x: any) => [x.id, x.status]));
/** Counts the SQL statements prepared while `fn` runs (each one is a D1 query). */
async function countQueries(h: H, fn: () => Promise<unknown>): Promise<number> {
  let n = 0;
  const orig = h.db.prepare.bind(h.db);
  h.db.prepare = (sql: string) => { n++; return orig(sql); };
  try { await fn(); } finally { h.db.prepare = orig; }
  return n;
}

describe("migration 0019 (backfill and fresh install)", () => {
  const apply = (db: DatabaseSync, files: string[]) => files.forEach((f) => db.exec(readFileSync(new URL(f, migrationDir), "utf8")));

  it("backfills every brand row that exists when it runs, so an upgraded install does not show the guide", () => {
    const db = new DatabaseSync(":memory:");
    apply(db, migrationFiles.filter((f) => f < "0019"));
    db.exec(brandRow);
    db.exec(brandRow.replace("(1, 'Shop', 'shop.test'", "(2, 'Other', 'other.test'"));
    apply(db, ["0019_onboarding.sql"]);
    const rows = db.prepare("SELECT id, onboarding_dismissed_at AS at FROM brands ORDER BY id").all() as { id: number; at: string | null }[];
    expect(rows.map((r) => r.at !== null)).toEqual([true, true]);
    expect(rows[0]!.at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it("leaves a brand row inserted after the migrations (a fresh install's seed) NULL", () => {
    const db = new DatabaseSync(":memory:");
    apply(db, migrationFiles);
    expect(db.prepare("SELECT COUNT(*) AS n FROM brands").get()).toEqual({ n: 0 });
    db.exec(brandRow);
    expect(db.prepare("SELECT onboarding_dismissed_at AS at FROM brands WHERE id = 1").get()).toEqual({ at: null });
  });

  it("is additive: one nullable column and nothing dropped", () => {
    const sql = readFileSync(new URL("0019_onboarding.sql", migrationDir), "utf8").replace(/^--.*$/gm, "");
    expect(sql).toMatch(/ALTER TABLE brands ADD COLUMN onboarding_dismissed_at TEXT;/);
    expect(sql).not.toMatch(/DROP|RENAME|NOT NULL/i);
  });

  it("an upgraded install gets dismissed: true from the API and no step list; a fresh install gets the guide", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON");
    apply(raw, migrationFiles.filter((f) => f < "0019"));
    raw.exec(seedSql); // an existing, already-seeded install...
    apply(raw, migrationFiles.filter((f) => f >= "0019")); // ...upgraded
    const db = Object.assign(Object.create(ShimD1.prototype), { raw }) as ShimD1;
    const env = { DB: db as unknown as D1Database } as Env;
    expect(await getOnboardingState(env, EMPTY_THEMES)).toEqual({ dismissed: true, dismissedAt: expect.any(String), movedNote: true, steps: null, progress: null });

    const fresh = new ShimD1(); // migrations, THEN the seed
    const s = await getOnboardingState({ DB: fresh as unknown as D1Database } as Env, EMPTY_THEMES);
    expect(s.dismissed).toBe(false);
    expect(s.movedNote).toBe(false);
    expect(s.steps?.length).toBeGreaterThan(0);
  });
});

describe("onboarding state: what each step checks", () => {
  it("a fresh install: the guide is open and the steps reflect the seeded data", async () => {
    const h = harness();
    const s = await state(h);
    expect(s).toMatchObject({ dismissed: false, dismissedAt: null });
    expect(s.steps.map((x: any) => x.id)).toEqual(["basics", "product", "payments", "policies", "launch"]); // no Look step: this install has one fixed theme
    // The fixture's support email is on the reserved .example domain, so basics is not done yet: the guide does not trust a placeholder.
    expect(STEP_STATUS(s)).toEqual({ basics: "partial", product: "partial", payments: "todo", policies: "todo", launch: "partial" });
    expect(step(s, "basics").facts.missing).toEqual(["a real support email (the current one is on a reserved example domain)"]);
    expect(s.progress).toEqual({ done: 0, total: 5, next: "basics" });
    expect(step(s, "product").facts).toEqual({ live: false, draft: true });
    expect(step(s, "launch").facts.items.length).toBeGreaterThan(5);
  });

  it("an empty store: nothing is done", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE brands SET support_email = 'me@example.com', legal_name = NULL, allowed_countries = '[]' WHERE id = 1");
    h.db.raw.exec("UPDATE brand_currencies SET enabled = 0");
    h.db.raw.exec("UPDATE products SET status = 'archived'");
    const s = await state(h);
    // The store name can never be empty (the column is NOT NULL), so basics is at best "partial" here.
    expect(STEP_STATUS(s)).toMatchObject({ basics: "partial", product: "todo", payments: "todo", policies: "todo" });
    expect(step(s, "basics").facts.missing).toEqual(["a real support email (the current one is on a reserved example domain)", "legal name", "countries you sell to", "a default currency that is enabled"]);
    expect(s.progress.done).toBe(0);
    expect(s.progress.next).toBe("basics");
  });

  it("partly set up: a live product, only some Stripe values, basics missing one thing", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE products SET status = 'active' WHERE id = (SELECT id FROM products LIMIT 1)");
    h.db.raw.exec("UPDATE brands SET legal_name = NULL, support_email = 'hello@shop.com.au' WHERE id = 1");
    h.env.STRIPE_SECRET_KEY = "sk_test_abcdefghijkl";
    const s = await state(h);
    expect(STEP_STATUS(s)).toMatchObject({ basics: "partial", product: "done", payments: "partial", policies: "todo" });
    expect(step(s, "payments").summary).toBe("Not set yet: STRIPE_PUBLISHABLE_KEY, STRIPE_WEBHOOK_SECRET.");
    expect(s.progress.next).toBe("basics");
  });

  it("fully set up: every step is done and nothing is next", async () => {
    const h = harness({ themes: selectable() });
    h.db.raw.exec("UPDATE brands SET support_email = 'hello@shop.com.au' WHERE id = 1");
    h.db.raw.exec("UPDATE products SET status = 'archived'"); // the fixture's draft products carry unconfirmed-claim markers on purpose
    h.db.raw.exec("INSERT INTO products (id, brand_id, slug, title, description_html, status) VALUES ('prd_clean', 1, 'clean', 'Clean', '<p>Plain.</p>', 'active')");
    await h.json("PUT", "/api/admin/theme/active", { body: { themeId: "alpha" } }); // the owner picks a look (while the dev sign-in still works)
    h.db.raw.exec("INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'policy_copy', '{}', 'owner@example.com')");
    Object.assign(h.env, {
      STRIPE_SECRET_KEY: "sk_live_abcdefghijkl", STRIPE_WEBHOOK_SECRET: "whsec_abcdefghijkl", STRIPE_PUBLISHABLE_KEY: "pk_live_abcdefghijkl",
      ENVIRONMENT: "production", CF_ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com", CF_ACCESS_AUD: "aud", MEDIA: {},
    });
    const s = await getOnboardingState(h.env, selectable());
    expect(STEP_STATUS(s)).toEqual({ basics: "done", look: "done", product: "done", payments: "done", policies: "done", launch: "done" });
    expect(s.progress).toEqual({ done: 6, total: 6, next: null });
  });

  it("the Look step exists only when the install offers a picker, and is done once a choice was made", async () => {
    const h = harness({ themes: selectable() });
    let s = await state(h);
    expect(STEP_STATUS(s).look).toBe("todo");
    expect(step(s, "look").facts).toMatchObject({ selectable: true, chosen: false, defaultId: "alpha" });
    await h.json("PUT", "/api/admin/theme/settings", { body: { themeId: "alpha", values: { accent: "#abcdef" } } });
    s = await state(h);
    expect(STEP_STATUS(s).look).toBe("done");
    expect(step(await state(harness()), "look")).toBeUndefined();
  });

  it("payments reports set / missing and the mode, never a key value", async () => {
    const h = harness();
    Object.assign(h.env, { STRIPE_SECRET_KEY: "sk_test_SECRETVALUE123", STRIPE_WEBHOOK_SECRET: "whsec_SECRETVALUE123", STRIPE_PUBLISHABLE_KEY: "pk_test_PUBLICVALUE123" });
    const s = await state(h);
    expect(step(s, "payments")).toMatchObject({ status: "done", facts: { publishableKey: "set", secretKey: "set", webhookSecret: "set", mode: "test", webhookUrl: "https://shop.example/api/stripe/webhook" } });
    expect(JSON.stringify(s)).not.toMatch(/SECRETVALUE|PUBLICVALUE/);
    h.env.STRIPE_PUBLISHABLE_KEY = "not-a-key";
    expect(step(await state(h), "payments")).toMatchObject({ status: "partial", facts: { publishableKey: "invalid" } });
  });

  it("policies are done only after the owner saved their own wording (the built-in wording does not count)", async () => {
    const h = harness();
    expect(step(await state(h), "policies").status).toBe("todo");
    const put = await h.json("PUT", "/api/admin/content/policy_copy", { body: { value: { dispatch: "Ships in two days.", warranty: "One year.", returns: "Within 14 days.", shipping: "Paid at checkout" } } });
    expect(put.status).toBe(200);
    expect(step(await state(h), "policies")).toMatchObject({ status: "done", done: true });
  });

  it("a step finished anywhere else turns done by itself (the product, through the normal product endpoints)", async () => {
    const h = harness();
    h.db.raw.exec("UPDATE products SET status = 'archived'");
    expect(step(await state(h), "product").status).toBe("todo");
    const p = await h.json("POST", "/api/admin/products", { body: { title: "Guide test product" } });
    expect(p.status).toBe(200);
    const v = await h.json("POST", `/api/admin/products/${p.body.product.id}/variants`, { body: { sku: "GUIDE-1", title: "Default", baseUsdMinor: 2599 } });
    expect(v.status).toBe(200);
    expect(step(await state(h), "product").status).toBe("partial"); // a draft is not live
    await h.json("POST", `/api/admin/products/${p.body.product.id}/status`, { body: { status: "active" } });
    expect(step(await state(h), "product").status).toBe("done");
  });

  it("recognises reserved example addresses as placeholders", () => {
    for (const e of ["a@example.com", "a@mail.example.org", "a@shop.test", "a@x.invalid", "a@localhost", "nope"]) expect(looksLikePlaceholderEmail(e)).toBe(true);
    for (const e of ["a@shop.com.au", "help@demo.local", "a@notexample.com"]) expect(looksLikePlaceholderEmail(e)).toBe(false);
  });
});

describe("dismiss and reopen", () => {
  it("the owner dismisses: the state turns light, an audit row is written once, repeating changes nothing", async () => {
    const h = harness();
    const d = await h.json("POST", "/api/admin/onboarding/dismiss");
    expect(d.status).toBe(200);
    expect(d.body).toMatchObject({ dismissed: true, steps: null, progress: null });
    expect(h.rows("SELECT onboarding_dismissed_at AS at FROM brands WHERE id = 1")[0].at).not.toBeNull();
    await h.json("POST", "/api/admin/onboarding/dismiss");
    const audit = h.rows("SELECT actor, action, entity, entity_id FROM audit_log WHERE action LIKE 'onboarding.%'");
    expect(audit).toEqual([{ actor: "owner@example.com", action: "onboarding.dismiss", entity: "brand", entity_id: "1" }]);
    expect((await state(h)).steps).toBeNull();
    expect((await state(h, "/api/admin/onboarding?full=1")).steps.length).toBe(5); // the Setup guide screen can still read the steps
  });

  it("the owner reopens: the full state comes back and the audit log records it", async () => {
    const h = harness();
    await h.json("POST", "/api/admin/onboarding/dismiss");
    const r = await h.json("POST", "/api/admin/onboarding/reopen");
    expect(r.body.dismissed).toBe(false);
    expect(r.body.steps.length).toBe(5);
    expect(h.rows("SELECT onboarding_dismissed_at AS at FROM brands WHERE id = 1")[0].at).toBeNull();
    await h.json("POST", "/api/admin/onboarding/reopen");
    expect(h.rows("SELECT action FROM audit_log WHERE action LIKE 'onboarding.%' ORDER BY created_at, rowid").map((r) => r.action)).toEqual(["onboarding.dismiss", "onboarding.reopen"]);
  });

  it("only the owner can change it; staff can read it", async () => {
    const h = harness();
    expect((await h.json("POST", "/api/admin/onboarding/dismiss", { as: "staff@example.com" })).status).toBe(403);
    expect((await h.json("POST", "/api/admin/onboarding/reopen", { as: "staff@example.com" })).status).toBe(403);
    expect(h.rows("SELECT onboarding_dismissed_at AS at FROM brands WHERE id = 1")[0].at).toBeNull();
    expect((await h.json("GET", "/api/admin/onboarding", { as: "staff@example.com" })).status).toBe(200);
  });

  it("refuses a change without the XHR guard and a person who is not on the staff list", async () => {
    const h = harness();
    const res = await (await import("../src/admin/routes.ts")).handleAdmin(new Request("https://admin.example.test/api/admin/onboarding/dismiss", { method: "POST" }), h.env);
    expect(res.status).toBe(400);
    expect((await h.json("GET", "/api/admin/onboarding", { as: "stranger@example.com" })).status).toBe(403);
  });

  it("service functions are zod-validated: the actor is required", async () => {
    const h = harness();
    await expect(dismissOnboarding(h.env, EMPTY_THEMES, {})).rejects.toThrow();
    await expect(reopenOnboarding(h.env, EMPTY_THEMES, { actor: "" })).rejects.toThrow();
  });

  it("only this install's brand is touched", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@o.test')");
    await h.json("POST", "/api/admin/onboarding/dismiss");
    expect(h.rows("SELECT id, onboarding_dismissed_at IS NULL AS open FROM brands ORDER BY id")).toEqual([{ id: 1, open: 0 }, { id: 2, open: 1 }]);
  });
});

describe("cost", () => {
  it("a dismissed guide costs one query; the full state stays far below D1's 50 queries per invocation", async () => {
    const h = harness({ themes: selectable() });
    const full = await countQueries(h, () => h.call("GET", "/api/admin/onboarding"));
    expect(full).toBeLessThan(25);
    await h.json("POST", "/api/admin/onboarding/dismiss");
    const light = await countQueries(h, () => getOnboardingState(h.env, EMPTY_THEMES));
    expect(light).toBe(1);
    // The route adds only the sign-in check (staff lookup) on top of the service.
    expect(await countQueries(h, () => h.call("GET", "/api/admin/onboarding"))).toBeLessThanOrEqual(3);
  });
});
