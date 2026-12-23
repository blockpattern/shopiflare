import { describe, expect, it } from "vitest";
import { type Addon, checkAddons } from "../src/addon.ts";
import { createWorker } from "../src/index.ts";
import { referenceTheme } from "@shopiflare/shared";
import { closedPage } from "../src/admin/shell.ts";
import type { Env } from "../src/env.ts";
import { ShimD1 } from "./d1-shim.ts";

const hello = (over: Partial<Addon> = {}): Addon => ({
  id: "hello", name: "Hello", version: "1.0.0", description: "Says hello.", page: true,
  routes: [
    { method: "GET", path: "/api/admin/addons/hello/hi", handler: async (r) => ({ hi: r.user.email }) },
    { method: "POST", path: "/api/admin/addons/hello/own", role: "owner", handler: async () => ({ ok: true }) },
  ],
  endpoint: { path: "/hello", handler: async (_req, ctx) => new Response(`tool for ${ctx.user.email} (${ctx.user.role})`) },
  ...over,
});
const theme = referenceTheme();
const make = (email: string, addons: Addon[] = [hello()]) => {
  const env = { DB: new ShimD1(), ADMIN_HOSTNAME: "admin.test", ENVIRONMENT: "development", DEV_ADMIN_EMAIL: email } as unknown as Env;
  const w = createWorker({ theme, addons });
  return { env, get: (url: string, init: RequestInit = {}) => w.fetch!(new Request(url, init) as never, env, { waitUntil() {}, passThroughOnException() {} } as never) };
};
const owner = "owner@demo.local";

describe("add-ons", () => {
  it("lists what is installed and answers its calls and its own address, to signed-in staff", async () => {
    const { env, get } = make(owner);
    (env.DB as any).raw.exec(`INSERT INTO staff (brand_id, email, role) VALUES (1, '${owner}', 'owner') ON CONFLICT DO NOTHING; INSERT INTO staff (brand_id, email, role) VALUES (1, 'staff@demo.local', 'staff')`);
    expect(await (await get("https://admin.test/api/admin/addons")).json()).toEqual({ installed: [{ id: "hello", name: "Hello", version: "1.0.0", description: "Says hello.", page: true, endpoint: "/hello" }] });
    expect(await (await get("https://admin.test/api/admin/addons/hello/hi")).json()).toEqual({ hi: owner });
    expect(await (await get("https://admin.test/hello")).text()).toContain("(owner)");
    env.DEV_ADMIN_EMAIL = "staff@demo.local";
    expect((await get("https://admin.test/api/admin/addons/hello/own", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(403);
    env.DEV_ADMIN_EMAIL = "stranger@demo.local";
    expect((await get("https://admin.test/hello")).status).toBe(403);
    expect((await get("https://admin.test/api/admin/addons/hello/hi")).status).toBe(403);
  });
  it("is closed without a sign-in, and does not exist on the public address", async () => {
    const { env, get } = make(owner);
    delete (env as any).ENVIRONMENT;
    expect((await get("https://admin.test/hello")).status).toBe(503);
    Object.assign(env, { CF_ACCESS_TEAM_DOMAIN: "https://t.cloudflareaccess.com", CF_ACCESS_AUD: "a".repeat(64) });
    expect((await get("https://admin.test/hello")).status).toBe(401);
    expect((await get("https://shop.test/hello")).status).toBe(404);
    expect(await (await get("https://shop.test/hello")).text()).not.toContain("tool for");
  });
  it("refuses an add-on that reaches outside its own addresses", () => {
    expect(() => checkAddons([hello({ routes: [{ method: "GET", path: "/api/admin/orders", handler: async () => 1 }] })])).toThrow(/must be under/);
    for (const path of ["/", "/api", "/_admin", "/media", "/s", "/a/b"]) expect(() => checkAddons([hello({ endpoint: { path, handler: async () => new Response() } })]), path).toThrow(/cannot be used/);
    expect(() => checkAddons([hello(), hello()])).toThrow(/twice/);
    expect(() => checkAddons([hello({ id: "../x", routes: [] })])).toThrow(/not valid/);
  });
});

describe("the admin while its setup is not finished", () => {
  it("says which step is missing, without giving any value away", async () => {
    const { env, get } = make(owner);
    delete (env as any).ENVIRONMENT;
    env.STRIPE_SECRET_KEY = "sk_test_never";
    const res = await get("https://admin.test/");
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(text).toContain("pnpm go-live");
    expect(text).toContain("CF_ACCESS_AUD");
    expect(text).not.toContain("sk_test_never");
  });
  it("shows the email that is not on the staff list, escaped", () => {
    expect(closedPage(403, {} as Env, "<img src=x>@a.b")).not.toContain("<img");
  });
});
