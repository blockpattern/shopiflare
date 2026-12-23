import { referenceTheme } from "@shopiflare/shared";
import { describe, expect, it, vi } from "vitest";
import { type Addon, type StoreEvent, checkAddons, queueAddonEmail, sendAddonEmailNow } from "../src/addon.ts";
import { sendAddonEmails } from "../src/addons/emails.ts";
import { runAddonsHour } from "../src/addons/hourly.ts";
import { ensureTables } from "../src/addons/tables.ts";
import { wireSchedule } from "../scripts/addon-files.mjs";
import { createWorker } from "../src/index.ts";
import { createThemeRegistry } from "../src/storefront/themes.ts";
import { submitSignup } from "../src/services/contact.ts";
import { harness } from "./ops-harness.ts";

const base = { version: "1.0.0", description: "x" };
const make = (over: Partial<Addon> = {}): Addon => ({ id: "demo", name: "Demo", ...base, ...over });
const tables: Addon["tables"] = { names: ["addon_demo_notes"], migrations: [{ id: "addon_demo_0001", statements: ["CREATE TABLE IF NOT EXISTS addon_demo_notes (id TEXT PRIMARY KEY, brand_id INTEGER NOT NULL DEFAULT 1, text TEXT)", "CREATE INDEX IF NOT EXISTS idx_addon_demo_notes ON addon_demo_notes (brand_id, text)"] }] };
const themes = createThemeRegistry({ theme: referenceTheme() });
const deps = { themes, waitUntil: () => {} };
const setup = (addon: Addon) => {
  const h = harness();
  const w = createWorker({ theme: referenceTheme(), addons: [addon] });
  const later: Promise<unknown>[] = [];
  return { h, later, get: (path: string, init: RequestInit = {}) => w.fetch!(new Request(`https://shop.test${path}`, init) as never, h.env, { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} } as never) as Promise<Response> };
};
const resend = (reply: (emails: any[], n: number) => number = () => 200) => {
  const calls: { key: string; emails: any[] }[] = [];
  const impl = (async (_u: string, init: RequestInit) => {
    const emails = JSON.parse(String(init.body)); calls.push({ key: new Headers(init.headers).get("idempotency-key")!, emails });
    const status = reply(emails, calls.length);
    return new Response(JSON.stringify(status === 200 ? { data: emails.map((_: unknown, i: number) => ({ id: `re_${calls.length}_${i}` })) } : { message: "no" }), { status });
  }) as unknown as typeof fetch;
  return { impl, calls };
};
const writer: Addon["emails"] = { render: async (l) => new Map(l.filter((x) => x.ref !== "gone").map((x) => [x.id, { subject: `Hi ${x.ref}`, text: `Stop: ${x.unsubscribeUrl}` }])) };

describe("tables of add-ons", () => {
  it("are made once, may only be its own, and are in the owner's backup", async () => {
    const { h } = setup(make({ tables }));
    const a = [make({ tables })];
    await Promise.all([ensureTables(h.env, a), ensureTables(h.env, a)]);
    expect(h.rows("SELECT id, addon_id FROM addon_migrations")).toEqual([{ id: "addon_demo_0001", addon_id: "demo" }]);
    // A later version adds one more; the first is not run again.
    const next = make({ version: "1.1.0", tables: { names: tables!.names, migrations: [...tables!.migrations, { id: "addon_demo_0002", statements: ["ALTER TABLE addon_demo_notes ADD COLUMN extra TEXT"] }] } });
    await ensureTables(h.env, [next]);
    expect(h.rows("SELECT id FROM addon_migrations")).toHaveLength(2);
  });
  it.each([
    "DROP TABLE orders", "CREATE TABLE IF NOT EXISTS orders2 (id TEXT)", "UPDATE orders SET note = ''", "ALTER TABLE orders ADD COLUMN x TEXT",
    "CREATE TABLE IF NOT EXISTS addon_demo_x (id TEXT); DROP TABLE orders", "CREATE INDEX IF NOT EXISTS idx_addon_demo_x ON orders (id)", "ALTER TABLE addon_demo_x RENAME TO y",
  ])("refuses %s", (s) => {
    expect(() => checkAddons([make({ tables: { names: [], migrations: [{ id: "addon_demo_0001", statements: [s] }] } })])).toThrow(/may only add/);
  });
  it.each([
    ["brand_id", ["CREATE TABLE IF NOT EXISTS addon_demo_notes (id TEXT PRIMARY KEY)"]],
    ["WITHOUT ROWID", ["CREATE TABLE IF NOT EXISTS addon_demo_notes (id TEXT PRIMARY KEY, brand_id INTEGER NOT NULL DEFAULT 1) WITHOUT ROWID"]],
    ["may not reference", ["CREATE TABLE IF NOT EXISTS addon_demo_notes (id TEXT PRIMARY KEY, brand_id INTEGER NOT NULL DEFAULT 1, p TEXT REFERENCES products(id))"]],
    ["must list exactly", ["CREATE TABLE IF NOT EXISTS addon_demo_other (id TEXT PRIMARY KEY, brand_id INTEGER NOT NULL DEFAULT 1)"]],
  ])("refuses tables that would hurt the backup or the store (%s)", (why, statements) => {
    expect(() => checkAddons([make({ tables: { names: ["addon_demo_notes"], migrations: [{ id: "addon_demo_0001", statements }] } })])).toThrow(new RegExp(why));
  });
  it("refuses two add-ons whose table names overlap", () => {
    expect(() => checkAddons([make({ id: "shop" }), make({ id: "shop-reviews" })])).toThrow(/overlap/);
  });
  it("refuses names that belong to somebody else", () => {
    expect(() => checkAddons([make({ tables: { names: ["orders"], migrations: [] } })])).toThrow(/must list exactly/);
    expect(() => checkAddons([make({ id: "unsubscribe" })])).toThrow(/taken/);
    expect(() => checkAddons([make({ places: { scripts: ["../../x.js"] } })])).toThrow(/file name/);
  });
});

describe("events for add-ons", () => {
  it("hands over what is new, once, and nothing from before it was installed", async () => {
    const seen: StoreEvent[] = [];
    const a = [make({ events: { on: ["order.paid", "subscriber.added"], handle: async (e) => void seen.push(...e) } })];
    const h = harness();
    await h.makeOrder("cs_old");
    await runAddonsHour(h.env, a, deps);
    expect(seen).toEqual([]);
    const id = await h.makeOrder("cs_new");
    await submitSignup(h.env, { email: "a@b.co" });
    await submitSignup(h.env, { email: "a@b.co" });
    await runAddonsHour(h.env, a, deps);
    await runAddonsHour(h.env, a, deps);
    expect(seen.map((e) => [e.type, "orderId" in e ? e.orderId : e.email])).toEqual([["order.paid", id], ["subscriber.added", "a@b.co"]]);
  });
  it("tries again after a failure, gets past one bad event, and says what went wrong", async () => {
    const ok: string[] = [];
    let bad = "";
    const a = [make({ events: { on: ["order.paid"], handle: async (e) => { if (e.some((x) => "orderId" in x && x.orderId === bad)) throw new Error("bad order"); for (const x of e) if ("orderId" in x) ok.push(x.orderId); } } })];
    const h = harness();
    await runAddonsHour(h.env, a, deps);
    bad = await h.makeOrder("cs_1");
    const good = await h.makeOrder("cs_2");
    await runAddonsHour(h.env, a, deps);
    expect(ok).toEqual([]);
    expect(h.rows("SELECT json_extract(value, '$.error') AS e FROM addon_state WHERE addon_id = 'demo'")[0].e).toBe("bad order");
    for (let i = 0; i < 9; i++) await runAddonsHour(h.env, a, deps);
    expect(ok).toEqual([good]);
    expect(h.rows("SELECT json_extract(value, '$.error') AS e FROM addon_state WHERE addon_id = 'demo'")[0].e).toBeNull();
  });
  it("finds one bad event among many quickly", async () => {
    const ok: string[] = []; let bad = "";
    const a = [make({ events: { on: ["order.paid"], handle: async (e) => { if (e.some((x) => "orderId" in x && x.orderId === bad)) throw new Error("no"); for (const x of e) if ("orderId" in x) ok.push(x.orderId); } } })];
    const h = harness();
    await runAddonsHour(h.env, a, deps);
    for (let i = 0; i < 30; i++) { const id = await h.makeOrder(`cs_${i}`); if (i === 14) bad = id; }
    let runs = 0;
    while (ok.length < 29 && runs < 60) { await runAddonsHour(h.env, a, deps); runs++; }
    expect(ok).toHaveLength(29);
    expect(runs).toBeLessThanOrEqual(15);
  });
  it("still gets a sign-up that came after the newest one was deleted", async () => {
    const seen: string[] = [];
    const a = [make({ events: { on: ["subscriber.added"], handle: async (e) => { for (const x of e) if (x.type === "subscriber.added") seen.push(x.email); } } })];
    const h = harness();
    await runAddonsHour(h.env, a, deps);
    await submitSignup(h.env, { email: "one@x.co" });
    await runAddonsHour(h.env, a, deps);
    h.db.raw.exec("DELETE FROM email_signups");
    await submitSignup(h.env, { email: "two@x.co" });
    await runAddonsHour(h.env, a, deps);
    expect(seen).toEqual(["one@x.co", "two@x.co"]);
  });
  it("hears the first order after it was installed", async () => {
    const seen: StoreEvent[] = [];
    const { h, get, later } = setup(make({ events: { on: ["order.paid"], handle: async (e) => void seen.push(...e) }, places: { checkout: async () => null } }));
    await get("/checkout");
    await h.makeOrder("cs_1");
    await Promise.all(later);
    await runAddonsHour(h.env, [make({ events: { on: ["order.paid"], handle: async (e) => void seen.push(...e) }, places: { checkout: async () => null } })], deps);
    expect(seen).toHaveLength(1);
  });
  it("an add-on whose tables cannot be made does not stop the others", async () => {
    const seen: StoreEvent[] = [];
    const h = harness();
    const broken = make({ id: "broken", tables: { names: ["addon_broken_x"], migrations: [{ id: "addon_broken_0001", statements: ["CREATE TABLE IF NOT EXISTS addon_broken_x (brand_id INTEGER NOT NULL, not valid sql here (("] }] } });
    const a = [broken, make({ events: { on: ["order.paid"], handle: async (e) => void seen.push(...e) } })];
    await runAddonsHour(h.env, a, deps);
    await h.makeOrder("cs_1");
    await runAddonsHour(h.env, a, deps);
    expect(seen).toHaveLength(1);
  });
  it("starts at the newest when the list is shorter than its place (a database put back from a copy)", async () => {
    const seen: StoreEvent[] = [];
    const a = [make({ events: { on: ["order.paid"], handle: async (e) => void seen.push(...e) } })];
    const h = harness();
    h.db.raw.exec("INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (1, 'demo', 'events:orders', '{\"at\":9999,\"fails\":0}')");
    await runAddonsHour(h.env, a, deps);
    await h.makeOrder("cs_1");
    await runAddonsHour(h.env, a, deps);
    expect(seen).toHaveLength(1);
  });
});

describe("emails of add-ons", () => {
  const ready = () => { const h = harness(); h.env.RESEND_API_KEY = "re_x"; h.env.EMAIL_FROM = "Shop <a@b.co>"; return h; };
  const queue = async (h: ReturnType<typeof harness>, refs: string[]) => { await h.env.DB.batch(refs.map((r) => queueAddonEmail(h.env, { addonId: "demo", ref: r, to: `${r}@x.co`, key: r }))); };
  const a = [make({ emails: writer })];
  it("go in one call, each with its own unsubscribe link, never twice, and not to people who said stop", async () => {
    const h = ready(); const r = resend();
    h.db.raw.exec("INSERT INTO email_optouts (brand_id, email, source) VALUES (1, 'stop@x.co', 't')");
    await queue(h, ["one", "two", "stop", "gone"]); await queue(h, ["one"]);
    const report = await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    expect(report.sent).toBe(2);
    expect(r.calls).toHaveLength(1);
    expect(r.calls[0]!.emails.map((e) => e.to[0]).sort()).toEqual(["one@x.co", "two@x.co"]); // any order
    const e = r.calls[0]!.emails[0];
    expect(e.headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(e.text).toContain(e.headers["List-Unsubscribe"].slice(1, -1));
    const place = (to: string) => `re_1_${r.calls[0]!.emails.findIndex((e) => e.to[0] === to)}`;
    expect(h.rows("SELECT ref, status, provider_id, subject FROM email_outbox ORDER BY ref")).toEqual([
      { ref: "gone", status: "skipped", provider_id: null, subject: null }, { ref: "one", status: "sent", provider_id: place("one@x.co"), subject: "Hi one" },
      { ref: "stop", status: "skipped", provider_id: null, subject: null }, { ref: "two", status: "sent", provider_id: place("two@x.co"), subject: "Hi two" },
    ]);
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    expect(r.calls).toHaveLength(1);
  });
  it("stop at the daily limit and go on the next day", async () => {
    const h = ready(); const r = resend();
    h.db.raw.exec("INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (1, 'core', 'email_daily_limit', '3')");
    await queue(h, ["a", "b", "c", "d", "e"]);
    const day = Date.UTC(2026, 11, 23, 9);
    for (let i = 0; i < 3; i++) await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl, nowMs: day + i * 3_600_000 });
    expect(r.calls.flatMap((c) => c.emails)).toHaveLength(3);
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl, nowMs: day + 86_400_000 });
    expect(r.calls.flatMap((c) => c.emails)).toHaveLength(5);
  });
  it("one address the provider refuses does not hold up the others", async () => {
    const h = ready(); const r = resend((emails) => (emails.some((e) => e.to[0] === "bad@x.co") ? 422 : 200));
    await queue(h, ["a", "bad", "c"]);
    for (let i = 0; i < 8; i++) await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    expect(h.rows("SELECT ref, status FROM email_outbox ORDER BY ref")).toEqual([{ ref: "a", status: "sent" }, { ref: "bad", status: "failed" }, { ref: "c", status: "sent" }]);
  });
  it("a newsletter: the same ref for many people, each with their own text and link", async () => {
    const h = ready(); const r = resend();
    const own: Addon["emails"] = { render: async (l) => new Map(l.map((x) => [x.id, { subject: "News", text: `For ${x.to}` }])) };
    await h.env.DB.batch(["a@x.co", "b@x.co"].map((to) => queueAddonEmail(h.env, { addonId: "demo", ref: "news1", to, key: `news1:${to}` })));
    await sendAddonEmails(h.env, [make({ emails: own })], { ...deps, fetchImpl: r.impl });
    const mails = r.calls[0]!.emails;
    expect(mails.map((m) => m.text.split("\n")[0]).sort()).toEqual(mails.map((m) => `For ${m.to[0]}`).sort());
    for (const m of mails) expect(m.text).toContain(m.headers["List-Unsubscribe"].slice(1, -1)); // added, because this add-on forgot it
  });
  it("never twice: two runs at once take different people, and a lost answer is asked again under the same name", async () => {
    const h = ready(); let lose = true;
    const r = resend(() => 200);
    const flaky = (async (u: string, init: RequestInit) => { const res = await r.impl(u, init); if (lose) throw new TypeError("connection lost"); return res; }) as unknown as typeof fetch;
    await queue(h, ["a"]);
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: flaky });
    await queue(h, ["b"]);
    lose = false;
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: flaky }); // a's group is still open: only b goes
    h.db.raw.exec("UPDATE email_outbox SET claimed_at = datetime('now', '-20 minutes') WHERE status = 'sending'");
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: flaky });
    expect(r.calls.map((c) => c.emails.map((e) => e.to[0]))).toEqual([["a@x.co"], ["b@x.co"], ["a@x.co"]]);
    expect(r.calls[2]!.key).toBe(r.calls[0]!.key);
    expect(r.calls[1]!.key).not.toBe(r.calls[0]!.key);
    expect(h.rows("SELECT status FROM email_outbox").map((x) => x.status)).toEqual(["sent", "sent"]);
    await queue(h, ["c", "d"]);
    await Promise.all([1, 2].map(() => sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl })));
    expect(r.calls.flatMap((c) => c.emails.map((e) => e.to[0])).filter((x) => x === "c@x.co" || x === "d@x.co")).toHaveLength(2);
  });
  it("a lost answer is not asked again for somebody who unsubscribed meanwhile", async () => {
    const h = ready(); let status = 500; const r = resend(() => status);
    await queue(h, ["a", "b"]);
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    h.db.raw.exec("INSERT INTO email_optouts (brand_id, email, source) VALUES (1, 'a@x.co', 't'); UPDATE email_outbox SET claimed_at = datetime('now', '-20 minutes')");
    status = 200;
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    expect(r.calls[1]!.emails.map((e) => e.to[0])).toEqual(["b@x.co"]);
    expect(h.rows("SELECT ref, status FROM email_outbox ORDER BY ref")).toEqual([{ ref: "a", status: "skipped" }, { ref: "b", status: "sent" }]);
  });
  it("tells the add-on which emails were asked for before", async () => {
    const h = ready(); let status = 500; const r = resend(() => status); const seen: unknown[] = [];
    const spy = [make({ emails: { render: async (l, rt) => { seen.push(l.map((x) => x.askedBefore)); return writer.render(l, rt); } } })];
    await queue(h, ["a"]);
    await sendAddonEmails(h.env, spy, { ...deps, fetchImpl: r.impl });
    h.db.raw.exec("UPDATE email_outbox SET claimed_at = datetime('now', '-20 minutes')"); status = 200;
    await sendAddonEmails(h.env, spy, { ...deps, fetchImpl: r.impl });
    expect(seen).toEqual([[undefined], [true]]);
  });
  it("what a removed add-on left waiting ends after a day, and does not go out when it comes back", async () => {
    const h = ready(); const r = resend();
    await queueAddonEmail(h.env, { addonId: "old", ref: "x", to: "x@x.co", key: "x" }).run();
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    expect(h.rows("SELECT status FROM email_outbox")).toEqual([{ status: "queued" }]);
    h.db.raw.exec("UPDATE email_outbox SET created_at = datetime('now', '-2 days')");
    await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    expect(h.rows("SELECT status FROM email_outbox")).toEqual([{ status: "skipped" }]);
  });
  it("one add-on that cannot write its emails does not hold up another's", async () => {
    const h = ready(); const r = resend();
    const bad = make({ id: "bad", emails: { render: async () => { throw new Error("oops"); } } });
    await queueAddonEmail(h.env, { addonId: "bad", ref: "x", to: "x@x.co", key: "x" }).run();
    await queue(h, ["a"]);
    for (let i = 0; i < 4; i++) await sendAddonEmails(h.env, [bad, ...a], { ...deps, fetchImpl: r.impl });
    expect(h.rows("SELECT ref, status FROM email_outbox ORDER BY ref")).toEqual([{ ref: "a", status: "sent" }, { ref: "x", status: "failed" }]);
  });
  it.each([401, 403, 429])("wait, without counting it against them, on HTTP %i (not set up, or out of allowance)", async (status) => {
    const h = ready(); const r = resend(() => status);
    await queue(h, ["a"]);
    for (let i = 0; i < 9; i++) await sendAddonEmails(h.env, a, { ...deps, fetchImpl: r.impl });
    expect(h.rows("SELECT status, attempts FROM email_outbox")).toEqual([{ status: "queued", attempts: 0 }]);
    expect(JSON.parse(h.rows("SELECT value FROM addon_state WHERE key = 'email_sent'")[0].value).n).toBe(0);
  });
});

describe("one email now", () => {
  const ready = () => { const h = harness(); h.env.RESEND_API_KEY = "re_x"; h.env.EMAIL_FROM = "Shop <a@b.co>"; return h; };
  const input = { addonId: "demo", ref: "test", to: "Me@x.co", write: (u: string) => ({ subject: "Test", text: `Stop: ${u}` }) };
  it("is sent once, counts towards the day, and its unsubscribe link is on record", async () => {
    const h = ready(); const r = resend();
    await sendAddonEmailNow(h.env, input, { fetchImpl: r.impl });
    await sendAddonEmails(h.env, [make({ emails: writer })], { ...deps, fetchImpl: r.impl });
    expect(r.calls).toHaveLength(1);
    const e = r.calls[0]!.emails[0];
    expect(e.to).toEqual(["me@x.co"]);
    expect(e.text).toContain(h.rows("SELECT id FROM email_outbox WHERE status = 'sent'")[0].id);
    expect(h.rows("SELECT json_extract(value, '$.n') AS n FROM addon_state WHERE key = 'email_sent'")).toEqual([{ n: 1 }]);
  });
  it("is not queued again when the answer is lost, and still counts", async () => {
    const h = ready(); const r = resend(() => 500);
    await expect(sendAddonEmailNow(h.env, input, { fetchImpl: r.impl })).rejects.toMatchObject({ code: "email_unknown" });
    expect(h.rows("SELECT status FROM email_outbox")).toEqual([{ status: "sending" }]);
    expect(h.rows("SELECT json_extract(value, '$.n') AS n FROM addon_state WHERE key = 'email_sent'")).toEqual([{ n: 1 }]);
  });
  it("is refused when the limit is used up, the person unsubscribed, email is not set up, or the provider says no", async () => {
    const h = ready(); const r = resend(() => 422);
    await expect(sendAddonEmailNow(h.env, input, { fetchImpl: r.impl })).rejects.toMatchObject({ code: "email_failed" });
    expect(h.rows("SELECT status FROM email_outbox")).toEqual([{ status: "failed" }]);
    h.db.raw.exec("INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (1, 'core', 'email_daily_limit', '0')");
    await expect(sendAddonEmailNow(h.env, input, { fetchImpl: r.impl })).rejects.toMatchObject({ code: "email_limit" });
    h.db.raw.exec("DELETE FROM addon_state; INSERT INTO email_optouts (brand_id, email, source) VALUES (1, 'me@x.co', 't')");
    await expect(sendAddonEmailNow(h.env, input, { fetchImpl: r.impl })).rejects.toMatchObject({ code: "opted_out" });
    delete h.env.RESEND_API_KEY;
    await expect(sendAddonEmailNow(h.env, input, { fetchImpl: r.impl })).rejects.toMatchObject({ code: "email_not_configured" });
    expect(r.calls).toHaveLength(1);
  });
});

describe("public pages and addresses of add-ons", () => {
  const places: Addon["places"] = {
    styles: ["demo.css"],
    product: async (p) => ({ underTitle: `<i>T:${p.slug}</i>`, sections: "<i>S</i>", rating: { aggregateRating: { "@type": "AggregateRating", ratingValue: 5, reviewCount: 1 } } }),
    cards: async (ids) => Object.fromEntries(ids.map((i) => [i, `<i>C:${i}</i>`])),
  };
  it("puts its parts on the page, and leaves out an add-on that fails", async () => {
    const { h, get } = setup(make({ places }));
    h.db.raw.exec("UPDATE products SET status = 'active'"); const slug = h.rows("SELECT slug FROM products LIMIT 1")[0].slug;
    const page = await (await get(`/products/${slug}`)).text();
    expect(page).toContain('<link rel="stylesheet" href="/s/addons/demo/demo.css?v=1.0.0">');
    const broken = setup(make({ places: { product: async () => { throw new Error("x"); }, cards: async () => { throw new Error("y"); } } })); broken.h.db.raw.exec("UPDATE products SET status = 'active'");
    expect((await broken.get(`/products/${slug}`)).status).toBe(200);
    expect((await broken.get("/")).status).toBe(200);
  });
  it("answers under /x/<id>/ in the store's own look, without cookies or caching", async () => {
    const { get } = setup(make({ visit: async (_r, v) => (v.path === "/hi" ? v.page({ title: "Hi there", bodyHtml: "<p>ok</p>" }) : v.path === "/c" ? new Response("c", { headers: { "set-cookie": "a=b" } }) : null) }));
    const hi = await get("/x/demo/hi");
    expect(hi.status).toBe(200); expect(hi.headers.get("cache-control")).toContain("no-store"); expect(await hi.text()).toContain("Hi there");
    expect((await get("/x/demo/c")).headers.get("set-cookie")).toBeNull();
    expect((await get("/x/demo/no")).status).toBe(404); expect((await get("/x/other/hi")).status).toBe(404);
  });
  it("keeps the private part of an address out of the log and away from other pages", async () => {
    const { get } = setup(make({ visit: async (_r, v) => { if (v.path.startsWith("/bad")) throw new Error("oops"); return v.page({ title: "T", bodyHtml: "" }); } }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await get("/x/demo/bad/SECRET")).status).toBe(500);
    expect(JSON.stringify(log.mock.calls)).not.toContain("SECRET");
    log.mockRestore();
    expect((await get("/x/demo/r/SECRET")).headers.get("referrer-policy")).toBe("no-referrer");
  });
  it("unsubscribes only when the person presses the button or their mail app does", async () => {
    const { h, get } = setup(make({ emails: writer }));
    await queueAddonEmail(h.env, { addonId: "demo", ref: "a", to: "A@x.co", key: "a" }).run();
    const id = h.rows("SELECT id FROM email_outbox")[0].id;
    expect(await (await get(`/x/unsubscribe/${id}`)).text()).toContain("<form method=\"post\">");
    expect(h.rows("SELECT * FROM email_optouts")).toHaveLength(0);
    expect((await get(`/x/unsubscribe/${id}`, { method: "POST", body: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded" } })).status).toBe(200);
    expect(h.rows("SELECT email FROM email_optouts")).toEqual([{ email: "a@x.co" }]);
    expect((await get("/x/unsubscribe/eml_nope")).status).toBe(404);
    // Anybody can type somebody else's address into the sign-up form, so that does not undo it.
    await get("/api/signup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "a@x.co" }) });
    expect(h.rows("SELECT email FROM email_optouts")).toHaveLength(1);
  });
});

describe("asking people to confirm", () => {
  const post = (body: string, type = "application/json") => ({ method: "POST", headers: { "content-type": type, accept: "text/html" }, body });
  const settled = async (later: Promise<unknown>[]) => { while (later.length) await later.shift(); };
  it("tells an add-on about every sign-up, and shows everybody the same words, a robot too", async () => {
    const heard: unknown[] = [];
    const { get, later } = setup(make({ signup: { handle: async (x) => void heard.push(x), message: async () => "Look in your inbox." } }));
    const say = async (b: object) => { const r = await get("/api/signup", post(JSON.stringify(b))); return [r.status, await r.json()]; };
    const same = [200, { ok: true, message: "Look in your inbox." }];
    for (const b of [{ email: "A@x.co", source: "footer" }, { email: "a@x.co" }, { email: "bot@x.co", website: "x" }]) expect(await say(b)).toEqual(same);
    const page = await get("/api/signup", post("email=b%40x.co&website=", "application/x-www-form-urlencoded"));
    expect(await page.text()).toContain("Look in your inbox.");
    await settled(later);
    expect(heard).toEqual([{ email: "a@x.co", source: "footer" }, { email: "a@x.co", source: null }, { email: "b@x.co", source: null }]);
  });
  it("can count a visitor over the sign-up form and its own addresses together, without keeping the IP address", async () => {
    const seen: boolean[] = [];
    const { h, get, later } = setup(make({ signup: { handle: async (_s, rt) => void seen.push(await rt.allow("ask", 2, 86_400)) }, visit: async (_r, v) => { seen.push(await v.allow("ask", 2, 86_400)); return new Response("ok"); } }));
    const from = (ip: string) => ({ "cf-connecting-ip": ip, "content-type": "application/json" });
    await get("/x/demo/a", { headers: from("9.8.7.6") });
    for (const [ip, n] of [["9.8.7.6", 1], ["9.8.7.6", 2], ["1.2.3.4", 3]] as const) { await get("/api/signup", { method: "POST", headers: from(ip), body: JSON.stringify({ email: `p${n}@x.co` }) }); await settled(later); }
    expect(seen).toEqual([true, true, false, true]);
    expect(JSON.stringify(h.rows("SELECT * FROM rate_limits"))).not.toMatch(/9\.8\.7\.6|1\.2\.3\.4/);
  });
  it("answers as before without such an add-on, without words, or when it fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const bad = async () => { throw new Error("x"); };
    for (const a of [make(), make({ signup: { handle: bad, message: async () => null } }), make({ signup: { handle: bad, message: bad } })]) {
      const { h, get, later } = setup(a);
      expect(await (await get("/api/signup", post('{"email":"a@x.co"}'))).text()).toBe('{"ok":true}');
      await settled(later);
      expect(h.rows("SELECT email FROM email_signups")).toHaveLength(1);
      expect(await (await get("/api/signup", post("email=b%40x.co", "application/x-www-form-urlencoded"))).text()).toContain("You are on the list for");
    }
    log.mockRestore();
  });
  it("only an email that asks for a yes reaches somebody who unsubscribed", async () => {
    const { h } = setup(make());
    Object.assign(h.env, { RESEND_API_KEY: "re_x", EMAIL_FROM: "Shop <a@b.co>" });
    h.db.raw.exec("INSERT INTO email_optouts (brand_id, email, source, created_at) VALUES (1, 'a@x.co', 't', '2026-01-01 00:00:00')");
    await queueAddonEmail(h.env, { addonId: "demo", ref: "news", to: "a@x.co", key: "k:consent:1" }).run();
    await queueAddonEmail(h.env, { addonId: "demo", ref: "ask", to: "a@x.co", key: "1", consent: true }).run();
    expect(() => queueAddonEmail(h.env, { addonId: "demo", ref: "news", to: "a@x.co", key: "consent:2" })).toThrow();
    const { impl, calls } = resend();
    await sendAddonEmails(h.env, [make({ emails: writer })], { ...deps, fetchImpl: impl });
    expect(calls.flatMap((c) => c.emails.map((e) => e.subject))).toEqual(["Hi ask"]);
    expect(h.rows("SELECT ref, status FROM email_outbox ORDER BY ref")).toEqual([{ ref: "ask", status: "sent" }, { ref: "news", status: "skipped" }]);
    expect(h.rows("SELECT * FROM email_optouts")).toHaveLength(1);
  });
  it("a quarter of the day's limit is for questions, at least one, and yesterday's are dropped", async () => {
    const { h } = setup(make());
    Object.assign(h.env, { RESEND_API_KEY: "re_x", EMAIL_FROM: "Shop <a@b.co>" });
    const ask = async (n: number, from = 0) => { for (let i = from; i < from + n; i++) await queueAddonEmail(h.env, { addonId: "demo", ref: "ask", to: `p${i}@x.co`, key: String(i), consent: true }).run(); };
    const count = () => h.rows("SELECT COUNT(*) AS n FROM email_outbox")[0].n;
    await ask(40);
    expect(count()).toBe(17); // of 70
    await queueAddonEmail(h.env, { addonId: "demo", ref: "news", to: "a@x.co", key: "n" }).run();
    expect(count()).toBe(18);
    h.db.raw.exec("DELETE FROM email_outbox; INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (1, 'core', 'email_daily_limit', '2')");
    await ask(3);
    expect(count()).toBe(1);
    await queueAddonEmail(h.env, { addonId: "demo", ref: "news", to: "a@x.co", key: "n" }).run();
    h.db.raw.exec("UPDATE email_outbox SET created_at = datetime('now', '-25 hours')");
    const { impl, calls } = resend();
    await sendAddonEmails(h.env, [make({ emails: writer })], { ...deps, fetchImpl: impl });
    expect(calls.flatMap((c) => c.emails.map((e) => e.subject))).toEqual(["Hi news"]);
    expect(h.rows("SELECT status FROM email_outbox WHERE ref = 'ask'")).toEqual([{ status: "skipped" }]);
    await ask(1, 50); // a new day
    expect(h.rows("SELECT COUNT(*) AS n FROM email_outbox WHERE status = 'queued'")[0].n).toBe(1);
  });
  it("sends at once from a public address, and saying stop again renews its date", async () => {
    const real = globalThis.fetch;
    const { impl, calls } = resend();
    globalThis.fetch = impl;
    try {
      const { h, get, later } = setup(make({ emails: writer, visit: async (_r, v) => { await queueAddonEmail(v.env, { addonId: "demo", ref: "a", to: "a@x.co", key: "a" }).run(); v.sendSoon(); return new Response("ok"); } }));
      Object.assign(h.env, { RESEND_API_KEY: "re_x", EMAIL_FROM: "Shop <a@b.co>" });
      await get("/x/demo/go");
      await settled(later);
      expect(calls).toHaveLength(1);
      h.db.raw.exec("INSERT INTO email_optouts (brand_id, email, source, created_at) VALUES (1, 'a@x.co', 't', '2026-01-01 00:00:00')");
      await get(`/x/unsubscribe/${h.rows("SELECT id FROM email_outbox")[0].id}`, { method: "POST" });
      expect(h.rows("SELECT source, created_at > '2026-06-01' AS now FROM email_optouts")).toEqual([{ source: "t", now: 1 }]);
    } finally { globalThis.fetch = real; }
  });
});

describe("the add-ons' run each hour", () => {
  it("is added to a store's schedule, and a schedule somebody wrote is left alone", () => {
    expect(wireSchedule('{\n  "triggers": { "crons": ["17 * * * *"] },')).toContain('"17,47 * * * *"');
    expect(wireSchedule('{\n  "observability": { "enabled": true },')).toContain('"triggers": { "crons": ["17,47 * * * *"] },\n  "observability"');
    expect(wireSchedule('{ "crons": ["5 4 * * *"] }')).toBe('{ "crons": ["5 4 * * *"] }');
  });
});

it("after an order, add-ons wait until the order confirmation went out: it comes first for the provider and for the 50 calls of the run", async () => {
  const h = harness();
  Object.assign(h.env, { RESEND_API_KEY: "re_x", EMAIL_FROM: "Shop <a@b.co>", STRIPE_WEBHOOK_SECRET: "whsec_t" });
  await queueAddonEmail(h.env, { addonId: "demo", ref: "a", to: "a@x.co", key: "a" }).run();
  const order: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: string) => { const batch = String(u).endsWith("/batch"); order.push(batch ? "add-on" : "asked"); if (!batch) { await new Promise((ok) => setTimeout(ok, 40)); order.push("confirmed"); } return new Response('{"id":"x","data":[{"id":"x"}]}'); }) as never;
  try {
    const later: Promise<unknown>[] = [];
    const w = createWorker({ theme: referenceTheme(), addons: [make({ emails: writer, events: { on: ["order.paid"], handle: async () => {} } })] });
    const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_1", payment_status: "paid", currency: "usd", amount_subtotal: 100, amount_total: 100, payment_intent: "pi_1", metadata: { brand_id: "1", cart_v: "1", l1: "var_go_max:1:100" }, customer_details: { email: "z@e.com", name: "Z" }, collected_information: { shipping_details: { name: "Z", address: { line1: "1", city: "S", postal_code: "2", country: "US" } } } } } });
    const t = Math.floor(Date.now() / 1000);
    const { createHmac } = await import("node:crypto");
    const sig = createHmac("sha256", "whsec_t").update(`${t}.${body}`).digest("hex");
    const res = await (w.fetch!(new Request("https://shop.test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": `t=${t},v1=${sig}` }, body }) as never, h.env, { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} } as never) as Promise<Response>);
    expect(res.status).toBe(200);
    while (later.length) await later.shift();
  } finally { globalThis.fetch = real; }
  expect(order).toEqual(["asked", "confirmed", "add-on"]);
});
