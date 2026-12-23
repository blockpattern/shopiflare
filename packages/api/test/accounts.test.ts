import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledThemes } from "../../themes/src/index.ts";
import { emailAllowance } from "../src/addons/emails.ts";
import { normalizePath } from "../src/analytics/ingest.ts";
import type { Env } from "../src/env.ts";
import { createWorker } from "../src/index.ts";
import { resetContentVersionCache } from "../src/public/cache.ts";
import { ACCOUNT_ORDERS_SQL, codeToTerminal, customerFromRequest, normalizeEmail, visitorNetwork } from "../src/services/accounts.ts";
import { BACKUP_TABLES } from "../src/services/backup.ts";
import { createCheckoutSession } from "../src/services/checkout.ts";
import { queueEmailStatement } from "../src/services/email.ts";
import { resetStoreBaseMemo } from "../src/services/storefront-context.ts";
import { fromOwnPage, orderState } from "../src/storefront/account.ts";
import { ShimD1 } from "./d1-shim.ts";
import { addCatalog, addOrder, fakeTheme, MapCache } from "./storefront-harness.ts";

// Customer accounts through the real Worker: every request goes in as a browser sends it, and only the email service is made up.

const ORIGIN = "https://shop.test";
type Mail = { to: string[]; subject: string; text: string };

let db: ShimD1;
let env: Env;
let mails: Mail[];
let mailAnswer: () => Response;
let worker: ReturnType<typeof createWorker>;
const theme = fakeTheme();

/** One browser: keeps cookies like one does, and can only send what a page of the store would send. */
class Browser {
  jar = new Map<string, string>();
  setCookies: string[] = [];
  constructor(readonly ip = "203.0.113.7", readonly origin = ORIGIN) {}
  async send(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (!headers.has("cookie") && this.jar.size) headers.set("cookie", [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "));
    if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", this.ip);
    const waits: Promise<unknown>[] = [];
    const res = await worker.fetch!(new Request(`${this.origin}${path}`, { redirect: "manual", ...init, headers }) as never, env, { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {} } as never);
    await Promise.all(waits);
    this.setCookies = res.headers.getSetCookie();
    for (const c of this.setCookies) {
      const [pair = ""] = c.split(";");
      const i = pair.indexOf("=");
      if (/Max-Age=0\b/.test(c)) this.jar.delete(pair.slice(0, i));
      else this.jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  }
  get = (path = "/account"): Promise<string> => this.send(path).then((r) => r.text());
  post(body: Record<string, string>, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }): Promise<Response> {
    return this.send("/account", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(body).toString() });
  }
  async signIn(email: string): Promise<Response> {
    const asked = await this.post({ do: "ask", email });
    expect(asked.status).toBe(303);
    return this.post({ do: "code", code: lastCode() });
  }
  get session(): string | undefined {
    return this.jar.get("__Host-sf_account");
  }
}
const lastCode = (): string => /^(\d{6})\n/.exec(mails[mails.length - 1]!.text)![1]!;
const wrong = (code: string): string => (code === "111111" ? "222222" : "111111");
const switchOn = (value: unknown = { enabled: true }): void => {
  db.raw.prepare("INSERT INTO content_blocks (brand_id, key, value_json) VALUES (1, 'settings.accounts', ?) ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json").run(JSON.stringify(value));
  resetStoreBaseMemo(env);
  resetContentVersionCache();
};
const later = (seconds: number): void => void vi.setSystemTime(Date.now() + seconds * 1000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T01:00:00Z") });
  db = new ShimD1();
  // One connection: batches take turns, as they do in D1.
  const batch = db.batch.bind(db);
  let turn: Promise<unknown> = Promise.resolve();
  db.batch = (list) => { const next = turn.then(() => batch(list)); turn = next.catch(() => {}); return next; };
  addCatalog(db);
  env = { DB: db, BRAND_ID: "1", RESEND_API_KEY: "re_test", EMAIL_FROM: "Shop <orders@mail.shop.test>", STRIPE_SECRET_KEY: "sk_test_x" } as unknown as Env;
  mails = [];
  mailAnswer = () => new Response('{"id":"m1"}');
  worker = createWorker({ theme });
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const res = mailAnswer();
    mails.push(JSON.parse(String(init.body)) as Mail);
    return res;
  });
  resetContentVersionCache();
  switchOn();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("while accounts are off", () => {
  beforeEach(() => switchOn({ enabled: false }));
  it("/account is an unknown address, and no page has a link or a trace of it", async () => {
    const b = new Browser();
    expect((await b.send("/account")).status).toBe(404);
    expect((await b.post({ do: "ask", email: "a@example.com" })).status).toBe(404);
    expect(mails).toHaveLength(0);
    for (const t of bundledThemes) {
      worker = createWorker({ theme: t });
      for (const p of ["/", "/checkout", "/track"]) expect(await b.get(p)).not.toContain("/account");
    }
  });
  it("also when they are switched on and the store cannot send email any more", async () => {
    switchOn();
    env = { ...env, RESEND_API_KEY: undefined } as unknown as Env;
    resetStoreBaseMemo(env);
    expect((await new Browser().send("/account")).status).toBe(404);
  });
  it("a session from before opens nothing", async () => {
    switchOn();
    const b = new Browser();
    await b.signIn("a@example.com");
    switchOn({ enabled: false });
    expect(await customerFromRequest(env, new Request(`${ORIGIN}/`, { headers: { cookie: `__Host-sf_account=${b.session}` } }))).toBeNull();
  });
});

describe("signing in", () => {
  it("sends a code, takes it, and shows the orders of that address only, also earlier guest orders", async () => {
    addOrder(db, { number: 1001, email: "Alex@Example.com", status: "shipped" });
    addOrder(db, { number: 1002, email: "other@example.com" });
    const b = new Browser();
    expect(await b.get()).toContain("Send me a code");
    const asked = await b.post({ do: "ask", email: " Alex@example.com " });
    expect([asked.status, asked.headers.get("location")]).toEqual([303, "/account?code"]);
    expect(mails).toMatchObject([{ to: ["alex@example.com"] }]);
    expect(mails[0]!.subject).not.toMatch(/\d{6}/);
    expect(await b.get()).toContain("alex@example.com");
    const done = await b.post({ do: "code", code: ` ${lastCode().slice(0, 3)} ${lastCode().slice(3)}` });
    expect([done.status, done.headers.get("location")]).toEqual([303, "/account"]);
    const page = await b.get();
    expect(page).toContain("/order/tok1001ABCDEFGHIJKLMNOP");
    expect(page).toContain("Dispatched");
    expect(page).not.toContain("tok1002");
    for (const secret of ["12 Secret Street", "Alex Sample"]) expect(page).not.toContain(secret); // what somebody typed on an order is not shown as yours
  });
  it("answers the same for an address with orders and one without, in words, headers and emails", async () => {
    addOrder(db, { email: "known@example.com" });
    await new Browser("198.51.100.1").signIn("known@example.com");
    const seen = [];
    for (const [ip, email] of [["198.51.100.2", "known@example.com"], ["198.51.100.3", "stranger@example.com"]] as const) {
      const b = new Browser(ip);
      const res = await b.post({ do: "ask", email });
      const page = (await b.get()).replaceAll(email, "X");
      seen.push([res.status, [...res.headers].map(([k, v]) => [k, v.replace(/=[A-Za-z0-9_-]{43}/, "=T")]), page, mails[mails.length - 1]!.text.replace(/^\d{6}/, "C")]);
    }
    expect(seen[0]).toEqual(seen[1]);
  });
  it("keeps only hashes, and the code cannot be worked out from the database", async () => {
    const b = new Browser();
    await b.post({ do: "ask", email: "a@example.com" });
    const row = db.raw.prepare("SELECT * FROM customer_codes").get() as Record<string, unknown>;
    expect(JSON.stringify(row)).not.toContain(lastCode());
    expect(JSON.stringify(row)).not.toContain(b.jar.get("__Host-sf_signin"));
    await b.post({ do: "code", code: lastCode() });
    expect(JSON.stringify(db.raw.prepare("SELECT * FROM customer_sessions").all())).not.toContain(b.session);
    expect(db.count("customer_codes")).toBe(0);
  });
  it("sets cookies nothing else can read, plant or send along", async () => {
    const b = new Browser();
    await b.post({ do: "ask", email: "a@example.com" });
    expect(b.setCookies[0]).toMatch(/^__Host-sf_signin=[\w-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    await b.post({ do: "code", code: lastCode() });
    expect(b.setCookies[0]).toMatch(/^__Host-sf_account=[\w-]{43}; Path=\/; Max-Age=5184000; HttpOnly; SameSite=Lax; Secure$/);
  });
  it("is private, never kept, never in a search engine, never in a frame", async () => {
    const res = await new Browser().send("/account");
    expect(Object.fromEntries(res.headers)).toMatchObject({ "cache-control": "private, no-store", "x-robots-tag": "noindex", "x-frame-options": "DENY", "referrer-policy": "same-origin" });
    expect(await res.text()).toContain('name="robots" content="noindex');
  });
  it("goes to https first, because the cookies need it", async () => {
    const res = await new Browser("203.0.113.7", "http://shop.test").send("/account");
    expect(res.headers.get("location")).toBe("https://shop.test/account");
  });
});

describe("codes", () => {
  const ask = async (b = new Browser(), email = "a@example.com") => { await b.post({ do: "ask", email }); return { b, code: lastCode() }; };
  it("can be tried five times, also when all tries come at once", async () => {
    const { b, code } = await ask();
    const cookie = `__Host-sf_signin=${b.jar.get("__Host-sf_signin")}`;
    const results = await Promise.all(Array.from({ length: 12 }, () => b.send("/account", { method: "POST", headers: { cookie, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" }, body: `do=code&code=${wrong(code)}` }).then((r) => r.text())));
    expect(results.filter((t) => t.includes("That is not the code")).length).toBe(4);
    b.jar.set("__Host-sf_signin", cookie.split("=")[1]!);
    expect(await (await b.post({ do: "code", code })).text()).toContain("no longer works");
    expect(b.session).toBeUndefined();
  });
  it("says how many tries are left, and still takes the right one", async () => {
    const { b, code } = await ask();
    expect(await (await b.post({ do: "code", code: wrong(code) })).text()).toContain("You can try 4 more times");
    expect((await b.post({ do: "code", code })).status).toBe(303);
    expect(b.session).toBeTruthy();
  });
  it("works for ten minutes", async () => {
    const { b, code } = await ask();
    later(601);
    expect((await b.post({ do: "code", code })).status).toBe(400);
    expect(b.session).toBeUndefined();
  });
  it("works once, also for two requests at the same moment", async () => {
    const { b, code } = await ask();
    const cookie = `__Host-sf_signin=${b.jar.get("__Host-sf_signin")}`;
    const go = () => new Browser().send("/account", { method: "POST", headers: { cookie, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" }, body: `do=code&code=${code}` });
    const two = await Promise.all([go(), go()]);
    expect(two.map((r) => r.status).sort()).toEqual([303, 400]);
    expect(db.count("customer_sessions")).toBe(1);
  });
  it("is no use in another browser, and somebody else's tries do not count against it", async () => {
    const { b, code } = await ask();
    const thief = new Browser("198.51.100.9");
    for (let i = 0; i < 6; i++) expect((await thief.post({ do: "code", code })).status).toBe(400);
    thief.jar.set("__Host-sf_signin", "x".repeat(43));
    expect((await thief.post({ do: "code", code })).status).toBe(400);
    expect((await b.post({ do: "code", code })).status).toBe(303);
  });
  it("only the newest one for an address works", async () => {
    const one = await ask(new Browser("198.51.100.1"));
    const two = await ask(new Browser("198.51.100.2"));
    expect((await one.b.post({ do: "code", code: one.code })).status).toBe(400);
    expect((await two.b.post({ do: "code", code: two.code })).status).toBe(303);
  });
  it.each(["", "12345", "1234567", "abcdef", "' OR 1=1 --"])("refuses %j", async (code) => {
    const { b } = await ask();
    expect((await b.post({ do: "code", code })).status).toBe(400);
  });
  it.each(["", "nope", "a@b", "a@example.com,b@example.com", "a@example.com\nBcc: b@example.com", "ä@example.com", `${"a".repeat(250)}@example.com`])("does not write to %j", async (email) => {
    expect((await new Browser().post({ do: "ask", email })).status).toBe(400);
    expect(mails).toHaveLength(0);
  });
  it("lower-cases like the database does, so a letter that only looks the same is refused", () => {
    expect(normalizeEmail("MI\u212AE@example.com")).toBeNull(); // the Kelvin sign becomes a "k" in JavaScript
    expect(normalizeEmail(" Mike@Example.com ")).toBe("mike@example.com");
  });
});

describe("limits", () => {
  it("one address gets four codes an hour from anywhere, and the page does not tell", async () => {
    const pages: string[] = [];
    for (let i = 1; i <= 6; i++) {
      const b = new Browser(`198.51.100.${i}`);
      expect((await b.post({ do: "ask", email: `a${i > 4 ? "+tag" : ""}@example.com` })).status).toBe(303);
      pages.push((await b.get()).replaceAll("a+tag@", "a@"));
    }
    expect(mails).toHaveLength(4);
    expect(new Set(pages).size).toBe(1);
  });
  it("the code that was sent last keeps working while others ask for more", async () => {
    const victim = new Browser("198.51.100.50");
    for (let i = 1; i <= 3; i++) await new Browser(`198.51.100.${i}`).post({ do: "ask", email: "a@example.com" });
    await victim.post({ do: "ask", email: "a@example.com" });
    for (let i = 5; i <= 8; i++) await new Browser(`198.51.100.${i}`).post({ do: "ask", email: "a@example.com" });
    expect((await victim.post({ do: "code", code: lastCode() })).status).toBe(303);
  });
  it("eight a day for one address", async () => {
    for (let h = 0; h < 4; h++) { for (let i = 0; i < 4; i++) await new Browser(`198.51.${h}.${i}`).post({ do: "ask", email: "a@example.com" }); later(3600); }
    expect(mails).toHaveLength(8);
  });
  it("one visitor gets five in ten minutes, whatever the addresses", async () => {
    const b = new Browser();
    const got = [];
    for (let i = 0; i < 6; i++) got.push((await b.post({ do: "ask", email: `p${i}@example.com` })).status);
    expect(got).toEqual([303, 303, 303, 303, 303, 429]);
    expect(b.setCookies).toEqual([]);
  });
  it("counts a home's IPv6 addresses as one", () => {
    const of = (ip: string) => visitorNetwork(new Request(ORIGIN, { headers: { "cf-connecting-ip": ip } }));
    expect(of("2001:db8:0:1::5")).toBe(of("2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd"));
    expect(of("2001:db8:0:2::5")).not.toBe(of("2001:db8:0:1::5"));
    expect(of("203.0.113.7")).toBe("203.0.113.7");
    expect(of("::1")).toBe("0:0:0:0");
  });
  it("the store sends its daily share and no more, also in a rush, and says so honestly", async () => {
    switchOn({ enabled: true, dailyEmails: 3 });
    const all = await Promise.all(Array.from({ length: 8 }, (_, i) => new Browser(`198.51.100.${i}`).post({ do: "ask", email: `p${i}@example.com` })));
    expect(all.map((r) => r.status).sort()).toEqual([303, 303, 303, 503, 503, 503, 503, 503]);
    expect(await all.find((r) => r.status === 503)!.text()).toContain("You can still buy without an account");
    expect(mails).toHaveLength(3);
    later(86_400);
    expect((await new Browser().post({ do: "ask", email: "z@example.com" })).status).toBe(303);
  });
  it("order emails keep theirs: codes are not in their queue, and add-ons give up twenty of their seventy", async () => {
    await new Browser().post({ do: "ask", email: "a@example.com" });
    expect(db.count("email_outbox")).toBe(0);
    await queueEmailStatement(env, { kind: "order_confirmation", ref: "x", to: "a@example.com" }).run();
    expect(db.count("email_outbox")).toBe(1);
    expect((await emailAllowance(env)).dailyLimit).toBe(50);
    const set = (n: number) => db.raw.prepare("INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (1, 'core', 'email_daily_limit', ?) ON CONFLICT DO UPDATE SET value = excluded.value").run(String(n));
    for (const [saved, used] of [[70, 50], [30, 30], [2000, 2000]] as const) { set(saved); expect((await emailAllowance(env)).dailyLimit).toBe(used); }
    set(70); switchOn({ enabled: false });
    expect((await emailAllowance(env)).dailyLimit).toBe(70);
  });
  it("a code the email service refuses is not sent again, and does not count as asked", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mailAnswer = () => new Response('{"name":"daily_quota_exceeded"}', { status: 429 });
    const b = new Browser();
    const res = await b.post({ do: "ask", email: "a@example.com" });
    expect(res.status).toBe(503);
    expect([mails.length, db.count("customer_codes"), db.count("email_outbox"), b.jar.size]).toEqual([1, 0, 0, 0]);
  });
  it("after an unclear answer the code may have arrived, so it is asked for", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mailAnswer = () => new Response("", { status: 502 });
    const b = new Browser();
    expect((await b.post({ do: "ask", email: "a@example.com" })).status).toBe(303);
    expect((await b.post({ do: "code", code: lastCode() })).status).toBe(303);
  });
  it("writes no address and no code to the log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mailAnswer = () => new Response('{"message":"no"}', { status: 403 });
    await new Browser().post({ do: "ask", email: "a@example.com" });
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/a@example|\d{6}/);
  });
});

describe("codes in the terminal", () => {
  const at = (origin: string) => new Request(`${origin}/account`);
  const dev = (over: object = {}) => ({ DB: db, BRAND_ID: "1", ENVIRONMENT: "development", ...over }) as unknown as Env;
  it("only for a store that runs on this computer, is marked as development and has no email service", () => {
    expect(codeToTerminal(dev(), at("http://localhost:8787"))).toBe(true);
    expect(codeToTerminal(dev(), at("http://127.0.0.1:8787"))).toBe(true);
    for (const origin of ["https://shop.test", "http://shop.test", "https://localhost", "http://localhost.shop.test", "http://evil.test/http://localhost"]) expect(codeToTerminal(dev(), at(origin)), origin).toBe(false);
    for (const e of [{ ENVIRONMENT: undefined }, { ENVIRONMENT: "production" }, { ENVIRONMENT: "Development" }, { RESEND_API_KEY: "re_x", EMAIL_FROM: "a@b.co" }]) expect(codeToTerminal(dev(e), at("http://localhost:8787")), JSON.stringify(e)).toBe(false);
  });
  it("a real store that was put online with the development setting prints nothing, whatever the browser claims", async () => {
    env = dev();
    resetStoreBaseMemo(env);
    const log = ["log", "info", "warn", "error", "debug"].map((m) => vi.spyOn(console, m as "log").mockImplementation(() => {}));
    const res = await new Browser().post({ do: "ask", email: "a@example.com" }, { "sec-fetch-site": "same-origin", "x-forwarded-host": "localhost", "x-forwarded-proto": "http", origin: "http://localhost" });
    expect(res.status).toBe(503);
    expect(log.flatMap((l) => l.mock.calls)).toEqual([]);
    expect(db.count("customer_codes")).toBe(0);
  });
  it("no file that goes online sets the development mark", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync(new URL("../../../demo/wrangler.jsonc", import.meta.url), "utf8").replace(/\/\/.*$/gm, "")).not.toContain("ENVIRONMENT");
  });
  it("works on localhost, with cookies a browser takes without https", async () => {
    env = dev();
    resetStoreBaseMemo(env);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const b = new Browser("203.0.113.7", "http://localhost:8787");
    await b.post({ do: "ask", email: "a@example.com" });
    expect(b.setCookies[0]).toMatch(/^sf_signin=[\w-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax$/);
    const code = /: (\d{6})\n/.exec(String(log.mock.calls[0]![0]))![1]!;
    expect((await b.post({ do: "code", code })).status).toBe(303);
    expect(await b.get()).toContain("Your account");
  });
});

describe("requests from other sites", () => {
  it("change nothing, and nobody can be signed in from elsewhere", async () => {
    const b = new Browser();
    await b.signIn("a@example.com");
    const attempts: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.test" }, { origin: "null" }, {}];
    for (const h of attempts) for (const what of ["delete", "out", "out_everywhere", "save", "email", "ask", "code", "cancel"]) expect((await b.post({ do: what, email: "e@evil.test" }, h)).status, `${what} ${JSON.stringify(h)}`).toBe(403);
    expect([db.count("customer_accounts"), db.count("customer_sessions"), mails.length]).toEqual([1, 1, 1]);
    // A link does nothing either.
    await b.get("/account?do=delete&code=123456");
    expect(db.count("customer_accounts")).toBe(1);
  });
  it("an attacker's own right code does not work in the victim's browser", async () => {
    const attacker = new Browser("198.51.100.1");
    await attacker.post({ do: "ask", email: "attacker@example.com" });
    const victim = new Browser();
    expect((await victim.post({ do: "code", code: lastCode() })).status).toBe(400);
    expect(victim.session).toBeUndefined();
  });
  it("trusts Origin only in browsers without Sec-Fetch-Site", () => {
    const r = (h: Record<string, string>) => fromOwnPage(new Request(`${ORIGIN}/account`, { method: "POST", headers: h }));
    expect(r({ origin: ORIGIN })).toBe(true);
    expect(r({ origin: ORIGIN, "sec-fetch-site": "cross-site" })).toBe(false);
  });
});

describe("sessions", () => {
  it("a new key at every sign-in, and a planted or older one stops working", async () => {
    const b = new Browser();
    b.jar.set("__Host-sf_account", "p".repeat(43));
    await b.signIn("a@example.com");
    const first = b.session!;
    expect(first).not.toBe("p".repeat(43));
    await b.post({ do: "ask", email: "a@example.com" }); // signed in already: nothing is sent
    expect(mails).toHaveLength(1);
    b.jar.delete("__Host-sf_account");
    const cookie = (t: string) => new Request(ORIGIN, { headers: { cookie: `__Host-sf_account=${t}` } });
    await b.post({ do: "ask", email: "a@example.com" });
    b.jar.set("__Host-sf_account", first);
    await b.post({ do: "code", code: lastCode() });
    expect(b.session).not.toBe(first);
    expect(await customerFromRequest(env, cookie(first))).toBeNull();
    expect(await customerFromRequest(env, cookie(b.session!))).toMatchObject({ email: "a@example.com" });
  });
  it("lasts sixty days from the last visit, is written at most once a day, and ends after a year", async () => {
    const b = new Browser();
    await b.signIn("a@example.com");
    const until = () => (db.raw.prepare("SELECT expires_at AS e FROM customer_sessions").get() as { e: number } | undefined)?.e;
    const start = until();
    later(3600); await b.get();
    expect([until(), b.setCookies]).toEqual([start, []]);
    later(30 * 86_400);
    expect(await b.get()).toContain("Your account");
    expect(until()).toBeGreaterThan(start!);
    expect(b.setCookies[0]).toMatch(/Max-Age=5184000/);
    for (let i = 0; i < 6; i++) { later(55 * 86_400); await b.get(); }
    later(55 * 86_400);
    expect(await b.get()).toContain("Send me a code");
  });
  it("is over after sixty days without a visit", async () => {
    const b = new Browser();
    await b.signIn("a@example.com");
    later(60 * 86_400 + 1);
    expect(await b.get()).toContain("Send me a code");
  });
  it("sign out ends this one, sign out everywhere ends all of them, and of nobody else", async () => {
    const [a1, a2, other] = [new Browser("198.51.100.1"), new Browser("198.51.100.2"), new Browser("198.51.100.3")];
    await a1.signIn("a@example.com"); await a2.signIn("a@example.com"); await other.signIn("b@example.com");
    const stolen = a1.session!;
    await a1.post({ do: "out" });
    expect(a1.session).toBeUndefined();
    a1.jar.set("__Host-sf_account", stolen);
    expect(await a1.get()).toContain("Send me a code");
    expect(await a2.get()).toContain("Your account");
    a1.jar.clear(); await a1.signIn("a@example.com");
    await a2.post({ do: "out_everywhere" });
    expect(await a1.get()).toContain("Send me a code");
    expect(await other.get()).toContain("Your account");
  });
  it("costs no query for a visitor without the cookie, and a broken database only means nobody is signed in", async () => {
    const prepare = vi.spyOn(db, "prepare");
    expect(await customerFromRequest(env, new Request(ORIGIN))).toBeNull();
    expect(await customerFromRequest(env, new Request(ORIGIN, { headers: { cookie: "__Host-sf_account=short; sf_account=" + "a".repeat(43) } }))).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    vi.spyOn(console, "error").mockImplementation(() => {});
    prepare.mockImplementation(() => { throw new Error("down"); });
    expect(await customerFromRequest(env, new Request(ORIGIN, { headers: { cookie: `__Host-sf_account=${"a".repeat(43)}` } }))).toBeNull();
  });
});

describe("the account", () => {
  it("deletes itself with its sessions, codes and details, and leaves the orders", async () => {
    addOrder(db, { email: "a@example.com" });
    const b = new Browser();
    await b.signIn("a@example.com");
    await b.post({ do: "save", name: "Alex", line1: "1 St", city: "Sydney", country: "AU" });
    await b.post({ do: "email", email: "new@example.com" });
    const res = await b.post({ do: "delete" });
    expect(res.headers.get("location")).toBe("/account?done=deleted");
    expect(["customer_accounts", "customer_sessions", "customer_codes", "customer_former_emails", "orders"].map((t) => db.count(t))).toEqual([0, 0, 0, 0, 1]);
    expect(b.jar.size).toBe(0);
  });
  it("saves a name and an address as plain text, for countries the store delivers to", async () => {
    const b = new Browser();
    await b.signIn("a@example.com");
    expect((await b.post({ do: "save", name: '"><script>x</script>', line1: "1 St", line2: "", city: "Sydney", state: "NSW", postal_code: "2000", country: "AU", phone: "" })).status).toBe(303);
    const page = await b.get();
    expect(page).toContain("&quot;&gt;&lt;script&gt;x&lt;/script&gt;");
    expect(page).not.toContain("<script>x");
    for (const bad of [{ line1: "1 St", city: "X", country: "KP" }, { line1: "1 St", city: "", country: "AU" }, { phone: "123" }]) expect((await b.post({ do: "save", ...bad })).status).toBe(400);
    await b.post({ do: "save", name: "Alex", country: "AU" });
    expect(db.raw.prepare("SELECT name, address_json FROM customer_accounts").get()).toEqual({ name: "Alex", address_json: null });
  });
  it("needs a session for every change", async () => {
    const b = new Browser();
    for (const what of ["save", "email", "out", "out_everywhere", "delete", "nonsense"]) expect((await b.post({ do: what, email: "x@example.com" })).headers.get("location")).toBe("/account");
    expect(mails).toHaveLength(0);
  });
  it("pages through many orders, newest first", async () => {
    for (let n = 1001; n <= 1045; n++) addOrder(db, { number: n, email: "a@example.com" });
    const b = new Browser();
    await b.signIn("a@example.com");
    const one = await b.get();
    expect(one.match(/\/order\//g)).toHaveLength(20);
    expect(one).toContain("/account?before=1026");
    expect((await b.get("/account?before=1006")).match(/\/order\//g)).toHaveLength(5);
    expect(await b.get("/account?before=1;drop")).toContain("before=1026");
  });
  it("finds orders through the indexes", () => {
    const plan = (db.raw.prepare(`EXPLAIN QUERY PLAN ${ACCOUNT_ORDERS_SQL}`).all(1, "a@example.com", "cus_x", 9_999) as { detail: string }[]).map((r) => r.detail).join("\n");
    expect(plan).toContain("idx_orders_brand_email_lower");
    expect(plan.match(/idx_orders_brand_email_lower/g)).toHaveLength(2);
    expect(plan).not.toMatch(/SCAN (orders|o|f)\b/);
    expect(plan).toMatch(/SEARCH orders USING INDEX \S+ \(brand_id=\? AND number=\?\)/);
  });
  it("words for the state of an order never show a dispute", () => {
    const s = (payment_status: string, fulfillment_status: string) => orderState({ payment_status, fulfillment_status });
    expect([s("paid", "unfulfilled"), s("paid", "exported"), s("disputed", "shipped"), s("refunded", "shipped"), s("partially_refunded", "delivered"), s("paid", "cancelled")]).toEqual(["Processing", "Processing", "Dispatched", "Refunded", "Delivered, partly refunded", "Cancelled"]);
  });
});

describe("changing the email address", () => {
  const start = async () => { const b = new Browser(); await b.signIn("old@example.com"); return b; };
  it("needs a code from the new address; until then nothing changes", async () => {
    const b = await start();
    await b.post({ do: "email", email: "new@example.com" });
    expect(mails[1]).toMatchObject({ to: ["new@example.com"] });
    expect(await b.get()).toContain("Change my email address");
    expect((await b.post({ do: "code", code: wrong(lastCode()) })).status).toBe(400);
    expect(db.raw.prepare("SELECT email FROM customer_accounts").get()).toEqual({ email: "old@example.com" });
  });
  it("keeps the orders made with the old address until now, not later ones; tells the old address; signs out other devices", async () => {
    addOrder(db, { number: 1001, email: "old@example.com" });
    const other = new Browser("198.51.100.2");
    await other.signIn("old@example.com");
    const b = await start();
    const before = b.session;
    await b.post({ do: "email", email: "new@example.com" });
    const res = await b.post({ do: "code", code: lastCode() });
    expect(res.headers.get("location")).toBe("/account?done=email");
    expect(b.session).not.toBe(before);
    expect(mails[mails.length - 1]).toMatchObject({ to: ["old@example.com"], subject: expect.stringContaining("was changed") });
    expect(mails[mails.length - 1]!.text).not.toContain("new@example.com");
    addOrder(db, { number: 1002, email: "old@example.com" });
    db.raw.exec("UPDATE orders SET created_at = '2026-12-25 00:00:00' WHERE number = 1002");
    addOrder(db, { number: 1003, email: "new@example.com" });
    const page = await b.get();
    expect([1001, 1002, 1003].map((n) => page.includes(`tok${n}`))).toEqual([true, false, true]);
    expect(await other.get()).toContain("Send me a code");
  });
  it("is refused when that address has an account, and changes nothing", async () => {
    await new Browser("198.51.100.2").signIn("new@example.com");
    const b = await start();
    await b.post({ do: "email", email: "new@example.com" });
    const res = await b.post({ do: "code", code: lastCode() });
    expect(res.status).toBe(409);
    expect(db.count("customer_accounts")).toBe(2);
    expect(await b.get()).toContain("old@example.com");
  });
  it("needs a recent sign-in", async () => {
    const b = await start();
    later(86_401);
    expect((await b.post({ do: "email", email: "new@example.com" })).status).toBe(403);
    expect(mails).toHaveLength(1);
  });
  it("a code for a change signs nobody in, and only works for the account that asked", async () => {
    const b = await start();
    await b.post({ do: "email", email: "new@example.com" });
    const code = lastCode();
    const pending = b.jar.get("__Host-sf_signin")!;
    const x = new Browser("198.51.100.2");
    await x.signIn("x@example.com");
    x.jar.set("__Host-sf_signin", pending);
    await x.post({ do: "code", code });
    expect((db.raw.prepare("SELECT email FROM customer_accounts ORDER BY email").all() as { email: string }[]).map((r) => r.email)).toEqual(["old@example.com", "x@example.com"]);
    const none = new Browser("198.51.100.3");
    await b.post({ do: "email", email: "new@example.com" });
    none.jar.set("__Host-sf_signin", b.jar.get("__Host-sf_signin")!);
    await none.post({ do: "code", code: lastCode() });
    expect(none.session).toBeUndefined();
  });
});

describe("checkout", () => {
  const pay = async (request?: Request): Promise<{ form: URLSearchParams; out: Awaited<ReturnType<typeof createCheckoutSession>> }> => {
    let form = new URLSearchParams();
    const fetchImpl = (async (_u: string, init: RequestInit) => { form = new URLSearchParams(String(init.body)); return new Response(JSON.stringify({ id: "cs_1", client_secret: "cs_1_secret_x" })); }) as unknown as typeof fetch;
    const out = await createCheckoutSession(env, { items: [{ variantId: "var_a1", quantity: 1 }], currency: "USD" }, { fetchImpl, ...(request ? { request } : {}) });
    return { form, out };
  };
  const as = (b: Browser) => new Request(`${ORIGIN}/api/checkout`, { method: "POST", headers: { cookie: `__Host-sf_account=${b.session}` } });
  it("sends Stripe the same as before for a guest, also with accounts on or a wrong cookie", async () => {
    const keys = async (r?: Request) => [...(await pay(r)).form.keys()];
    const plain = await keys();
    expect(plain).not.toContain("customer_email");
    expect(await keys(new Request(ORIGIN, { headers: { cookie: `__Host-sf_account=${"z".repeat(43)}` } }))).toEqual(plain);
  });
  it("fills in the proven address of a signed-in customer, and nothing the browser says", async () => {
    const b = new Browser();
    await b.signIn("a@example.com");
    const { form, out } = await pay(as(b));
    expect([form.get("customer_email"), form.get("customer_creation")]).toEqual(["a@example.com", "always"]);
    expect(out.contact).toBeUndefined();
  });
  it("hands the saved delivery address to the payment form, only for a country we deliver to", async () => {
    const b = new Browser();
    await b.signIn("a@example.com");
    await b.post({ do: "save", name: "Alex", line1: "1 St", city: "Sydney", state: "NSW", postal_code: "2000", country: "AU", phone: "0400" });
    expect((await pay(as(b))).out.contact).toEqual({ name: "Alex", phone: "0400", address: { line1: "1 St", city: "Sydney", state: "NSW", postal_code: "2000", country: "AU" } });
    db.raw.exec("UPDATE brands SET allowed_countries = '[\"US\"]'");
    expect((await pay(as(b))).out.contact).toBeUndefined();
    db.raw.exec("UPDATE brands SET allowed_countries = '[\"AU\"]'; UPDATE products SET requires_shipping = 0");
    expect((await pay(as(b))).out.contact).toBeUndefined(); // a file needs no address
  });
});

describe("the storefront", () => {
  it("every bundled theme links to the account in the header, the same for everybody, and draws the page", async () => {
    const signedIn = new Browser();
    await signedIn.signIn("a@example.com");
    for (const t of bundledThemes) {
      worker = createWorker({ theme: t });
      const guest = new Browser();
      const home = await guest.get("/");
      expect(/<header class="hdr[\s\S]*?<\/header>/.exec(home)![0].match(/href="\/account"/g)!.length, t.id).toBe(2); // the bar and the phone menu
      expect(await signedIn.get("/")).toBe(home);
      const page = await signedIn.get();
      expect(page).toContain("a@example.com");
      expect(page.match(/<h1/g)).toHaveLength(1);
    }
  });
  it("does not double a link the owner has in the menu", async () => {
    db.raw.exec("INSERT INTO nav_items (id, brand_id, menu, label, url, sort_order) VALUES ('n1', 1, 'header', 'My orders', '/account', 1)");
    resetStoreBaseMemo(env);
    await new Browser().get("/");
    expect(theme.last().ctx.account).toBeUndefined();
  });
  it("never keeps the account page at the edge", async () => {
    const cache = new MapCache();
    vi.stubGlobal("caches", { default: cache });
    const b = new Browser();
    await b.signIn("a@example.com");
    await b.get(); await b.get("/");
    expect([...cache.store.keys()].filter((k) => k.includes("/account"))).toEqual([]);
    expect([...cache.store.values()].some((r) => r.headers.has("set-cookie"))).toBe(false);
  });
  it("a theme may draw the page itself", async () => {
    const own = { ...fakeTheme("own"), account: (_c: unknown, d: { state: string; bodyHtml: string }) => `<!doctype html><title>${d.state}</title>${d.bodyHtml}` };
    worker = createWorker({ theme: own as never });
    expect(await new Browser().get()).toContain("<title>sign_in</title>");
  });
  it("the statistics see one address, without anything personal", () => {
    expect(normalizePath("/account?code")).toBe("/account");
    expect(normalizePath("/account?before=1001")).toBe("/account");
  });
  it("accounts are in the backup, keys to them are not", () => {
    expect(BACKUP_TABLES).toEqual(expect.arrayContaining(["customer_accounts", "customer_former_emails"]));
    for (const t of ["customer_sessions", "customer_codes"]) expect(BACKUP_TABLES).not.toContain(t);
  });
});
