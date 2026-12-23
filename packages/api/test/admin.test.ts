import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidTeamDomain, resetAccessKeyCache, verifyAccessJwt } from "../src/admin/access.ts";
import { handleAdmin } from "../src/admin/routes.ts";
import type { Env } from "../src/env.ts";
import { handleCheckoutPaid } from "../src/services/orders.ts";
import type { StripeEvent } from "../src/stripe/webhook.ts";
import { ShimD1, type ShimStatement } from "./d1-shim.ts";

const TEAM = "https://acme.cloudflareaccess.com";
const AUD = "aud-tag-123";
const NOW = 1_800_000_000;

const enc = new TextEncoder();
const b64url = (data: Uint8Array | string): string => {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

interface TestKey {
  kid: string;
  privateKey: CryptoKey;
  jwk: JsonWebKey & { kid: string };
}

async function makeKey(kid: string): Promise<TestKey> {
  const pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  return { kid, privateKey: pair.privateKey, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
}

async function signJwt(key: TestKey, claims: Record<string, unknown>, headerOverrides: Record<string, unknown> = {}): Promise<string> {
  const header = { alg: "RS256", kid: key.kid, typ: "JWT", ...headerOverrides };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key.privateKey, enc.encode(signingInput)));
  return `${signingInput}.${b64url(sig)}`;
}

const goodClaims = (over: Record<string, unknown> = {}) => ({ iss: TEAM, aud: [AUD], email: "Owner@Example.com", exp: NOW + 600, nbf: NOW - 10, ...over });

function certsFetch(keys: TestKey[]) {
  return vi.fn(async () => new Response(JSON.stringify({ keys: keys.map((k) => k.jwk) }), { status: 200 }));
}

describe("verifyAccessJwt", () => {
  let key: TestKey;
  beforeEach(async () => {
    resetAccessKeyCache();
    key = await makeKey("kid-1");
  });
  const cfg = { teamDomain: TEAM, aud: AUD };

  it("accepts a valid token and lowercases the email", async () => {
    const fetchImpl = certsFetch([key]);
    const r = await verifyAccessJwt(await signJwt(key, goodClaims()), cfg, { fetchImpl: fetchImpl as unknown as typeof fetch, nowSeconds: NOW });
    expect(r).toEqual({ ok: true, email: "owner@example.com" });
    expect(fetchImpl).toHaveBeenCalledWith(`${TEAM}/cdn-cgi/access/certs`);
  });

  it("accepts aud as a plain string", async () => {
    const r = await verifyAccessJwt(await signJwt(key, goodClaims({ aud: AUD })), cfg, { fetchImpl: certsFetch([key]) as unknown as typeof fetch, nowSeconds: NOW });
    expect(r.ok).toBe(true);
  });

  it.each([
    ["wrong audience", { aud: ["other"] }, "bad_audience"],
    ["wrong issuer", { iss: "https://evil.cloudflareaccess.com" }, "bad_issuer"],
    ["expired", { exp: NOW - 60 }, "expired"],
    ["not yet valid", { nbf: NOW + 3600 }, "not_yet_valid"],
    ["no email", { email: undefined }, "no_email"],
    ["no exp", { exp: undefined }, "expired"],
  ])("rejects %s", async (_n, over, reason) => {
    const r = await verifyAccessJwt(await signJwt(key, goodClaims(over)), cfg, { fetchImpl: certsFetch([key]) as unknown as typeof fetch, nowSeconds: NOW });
    expect(r).toEqual({ ok: false, reason });
  });

  it("rejects a missing token, junk, alg none, HS256 and a token with no kid", async () => {
    const deps = { fetchImpl: certsFetch([key]) as unknown as typeof fetch, nowSeconds: NOW };
    expect(await verifyAccessJwt(null, cfg, deps)).toEqual({ ok: false, reason: "missing_token" });
    expect(await verifyAccessJwt("a.b", cfg, deps)).toEqual({ ok: false, reason: "malformed_token" });
    expect(await verifyAccessJwt("a.b.c", cfg, deps)).toEqual({ ok: false, reason: "malformed_token" });
    const none = `${b64url(JSON.stringify({ alg: "none", kid: "kid-1" }))}.${b64url(JSON.stringify(goodClaims()))}.x`;
    expect(await verifyAccessJwt(none, cfg, deps)).toEqual({ ok: false, reason: "unsupported_algorithm" });
    const hs = await signJwt(key, goodClaims(), { alg: "HS256" });
    expect(await verifyAccessJwt(hs, cfg, deps)).toEqual({ ok: false, reason: "unsupported_algorithm" });
    const nokid = await signJwt(key, goodClaims(), { kid: undefined });
    expect(await verifyAccessJwt(nokid, cfg, deps)).toEqual({ ok: false, reason: "malformed_token" });
  });

  it("rejects a tampered payload and a token signed by a different key", async () => {
    const deps = { fetchImpl: certsFetch([key]) as unknown as typeof fetch, nowSeconds: NOW };
    const good = await signJwt(key, goodClaims());
    const [h, , s] = good.split(".") as [string, string, string];
    const forgedPayload = b64url(JSON.stringify(goodClaims({ email: "attacker@example.com" })));
    expect(await verifyAccessJwt(`${h}.${forgedPayload}.${s}`, cfg, deps)).toEqual({ ok: false, reason: "bad_signature" });
    const other = await makeKey("kid-1"); // same kid, different key material
    expect(await verifyAccessJwt(await signJwt(other, goodClaims()), cfg, deps)).toEqual({ ok: false, reason: "bad_signature" });
  });

  it("caches keys and does not refetch for every request", async () => {
    const fetchImpl = certsFetch([key]);
    const deps = { fetchImpl: fetchImpl as unknown as typeof fetch, nowSeconds: NOW };
    const token = await signJwt(key, goodClaims());
    await verifyAccessJwt(token, cfg, deps);
    await verifyAccessJwt(token, cfg, deps);
    await verifyAccessJwt(token, cfg, deps);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("refetches once when an unknown kid arrives after a rotation, but not more than once a minute", async () => {
    const key2 = await makeKey("kid-2");
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ keys: [key.jwk] }))).mockResolvedValue(new Response(JSON.stringify({ keys: [key.jwk, key2.jwk] })));
    await verifyAccessJwt(await signJwt(key, goodClaims()), cfg, { fetchImpl: fetchImpl as unknown as typeof fetch, nowSeconds: NOW });
    const later = NOW + 120;
    const t2 = await signJwt(key2, goodClaims({ exp: later + 600 }));
    expect((await verifyAccessJwt(t2, cfg, { fetchImpl: fetchImpl as unknown as typeof fetch, nowSeconds: later })).ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    // An unknown kid right after a fetch does not trigger another fetch.
    const stranger = await makeKey("kid-9");
    const r = await verifyAccessJwt(await signJwt(stranger, goodClaims({ exp: later + 600 })), cfg, { fetchImpl: fetchImpl as unknown as typeof fetch, nowSeconds: later + 5 });
    expect(r).toEqual({ ok: false, reason: "unknown_key" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reports keys_unavailable when the certs endpoint fails and nothing is cached", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 500 }));
    const r = await verifyAccessJwt(await signJwt(key, goodClaims()), cfg, { fetchImpl: fetchImpl as unknown as typeof fetch, nowSeconds: NOW });
    expect(r).toEqual({ ok: false, reason: "keys_unavailable" });
  });

  it("only accepts a *.cloudflareaccess.com https team domain", () => {
    expect(isValidTeamDomain(TEAM)).toBe(true);
    for (const bad of ["http://acme.cloudflareaccess.com", "https://acme.cloudflareaccess.com/", "https://evil.com", "https://acme.cloudflareaccess.com.evil.com", ""]) {
      expect(isValidTeamDomain(bad)).toBe(false);
    }
  });
});

describe("admin routes", () => {
  let db: ShimD1;
  let env: Env;
  let key: TestKey;
  let fetchImpl: ReturnType<typeof certsFetch>;
  const HOST = "admin.example.test";

  const deps = () => ({ fetchImpl: fetchImpl as unknown as typeof fetch, nowSeconds: NOW });
  async function call(method: string, path: string, opts: { email?: string; body?: unknown; host?: string; token?: string | null; contentType?: string; noXhr?: boolean } = {}): Promise<Response> {
    const headers = new Headers();
    if (!opts.noXhr) headers.set("x-shopiflare", "1");
    const token = opts.token === undefined ? await signJwt(key, goodClaims({ email: opts.email ?? "owner@example.com" })) : opts.token;
    if (token) headers.set("Cf-Access-Jwt-Assertion", token);
    if (opts.body !== undefined) headers.set("content-type", opts.contentType ?? "application/json");
    const init: RequestInit = { method, headers };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
    return handleAdmin(new Request(`https://${opts.host ?? HOST}${path}`, init), env, deps());
  }

  async function makeOrder(id: string): Promise<string> {
    const ev: StripeEvent = {
      id: `evt_${id}`,
      type: "checkout.session.completed",
      data: {
        object: {
          id, payment_status: "paid", currency: "aud", amount_subtotal: 19999, amount_total: 19999,
          metadata: { brand_id: "1", cart_v: "1", l1: "var_go_max:1:19999" },
          customer_details: { email: "b@e.com", name: "B", phone: "+61400000000" },
          collected_information: { shipping_details: { name: "B", address: { line1: "1 St", city: "Sydney", postal_code: "2000", country: "AU" } } },
        },
      },
    };
    await db.batch((await handleCheckoutPaid(ev, env)) as unknown as ShimStatement[]);
    return (db.raw.prepare("SELECT id FROM orders WHERE stripe_session_id = ?").get(id) as { id: string }).id;
  }

  beforeEach(async () => {
    resetAccessKeyCache();
    key = await makeKey("kid-1");
    fetchImpl = certsFetch([key]);
    db = new ShimD1();
    env = { DB: db as unknown as D1Database, ADMIN_HOSTNAME: HOST, CF_ACCESS_TEAM_DOMAIN: TEAM, CF_ACCESS_AUD: AUD };
    db.raw.exec("INSERT INTO staff (brand_id, email, role) VALUES (1, 'owner@example.com', 'owner'), (1, 'staff@example.com', 'staff')");
  });

  it("answers 404 on any other hostname, including with a valid token", async () => {
    expect((await call("GET", "/api/admin/me", { host: "store.example" })).status).toBe(404);
    expect((await call("GET", "/api/admin/me", { host: "x.workers.dev" })).status).toBe(404);
  });

  it("is disabled (404) when ADMIN_HOSTNAME is not set", async () => {
    delete env.ADMIN_HOSTNAME;
    expect((await call("GET", "/api/admin/me")).status).toBe(404);
  });

  it("returns 401 without a token or with a bad one", async () => {
    expect((await call("GET", "/api/admin/me", { token: null })).status).toBe(401);
    expect((await call("GET", "/api/admin/me", { token: "garbage" })).status).toBe(401);
    const expired = await signJwt(key, goodClaims({ exp: NOW - 1000 }));
    expect((await call("GET", "/api/admin/me", { token: expired })).status).toBe(401);
  });

  it("returns 403 for a valid Access user who is not in staff", async () => {
    expect((await call("GET", "/api/admin/me", { email: "stranger@example.com" })).status).toBe(403);
  });

  it("fails closed with 503 when Access is not configured, and never falls back to open", async () => {
    delete env.CF_ACCESS_AUD;
    const res = await call("GET", "/api/admin/me");
    expect(res.status).toBe(503);
    env.CF_ACCESS_AUD = AUD;
    env.CF_ACCESS_TEAM_DOMAIN = "https://evil.example.com";
    expect((await call("GET", "/api/admin/me")).status).toBe(503);
  });

  it("matches staff emails case-insensitively and returns the role", async () => {
    db.raw.exec("UPDATE staff SET email = 'Owner@Example.com' WHERE role = 'owner'");
    const res = await call("GET", "/api/admin/me");
    expect(await res.json()).toMatchObject({ email: "owner@example.com", role: "owner" });
  });

  it("DEV_ADMIN_EMAIL works only when ENVIRONMENT is development", async () => {
    env.DEV_ADMIN_EMAIL = "owner@example.com";
    expect((await call("GET", "/api/admin/me", { token: null })).status).toBe(401);
    env.ENVIRONMENT = "production";
    expect((await call("GET", "/api/admin/me", { token: null })).status).toBe(401);
    env.ENVIRONMENT = "development";
    expect((await call("GET", "/api/admin/me", { token: null })).status).toBe(200);
    // The dev user must still be in staff.
    env.DEV_ADMIN_EMAIL = "nobody@example.com";
    expect((await call("GET", "/api/admin/me", { token: null })).status).toBe(403);
    // And the hostname gate still applies.
    env.DEV_ADMIN_EMAIL = "owner@example.com";
    expect((await call("GET", "/api/admin/me", { token: null, host: "other.example" })).status).toBe(404);
  });

  it("lists and fetches orders", async () => {
    const id = await makeOrder("cs_1");
    const list = (await (await call("GET", "/api/admin/orders?limit=10")).json()) as { orders: { number: number }[]; nextCursor: null };
    expect(list.orders.map((o) => o.number)).toEqual([1001]);
    const one = (await (await call("GET", `/api/admin/orders/${id}`)).json()) as { order: { number: number }; items: unknown[] };
    expect(one.order.number).toBe(1001);
    expect(one.items).toHaveLength(1);
    expect((await call("GET", "/api/admin/orders/nope")).status).toBe(404);
    expect((await call("GET", "/api/admin/orders?limit=1000")).status).toBe(400);
    expect((await call("GET", "/api/admin/orders?status=flying")).status).toBe(400);
  });

  it("transitions an order, using the signed-in email as the actor", async () => {
    const id = await makeOrder("cs_1");
    const res = await call("POST", `/api/admin/orders/${id}/transition`, { email: "staff@example.com", body: { to: "ordered" } });
    expect(res.status).toBe(200);
    expect(db.raw.prepare("SELECT actor FROM order_events WHERE type = 'ordered'").get()).toEqual({ actor: "staff@example.com" });
  });

  it("does not let the client choose the actor", async () => {
    const id = await makeOrder("cs_1");
    await call("POST", `/api/admin/orders/${id}/transition`, { email: "staff@example.com", body: { to: "ordered", actor: "ceo@example.com" } });
    expect(db.raw.prepare("SELECT actor FROM order_events WHERE type = 'ordered'").get()).toEqual({ actor: "staff@example.com" });
  });

  it("honours allowBackward for owners only", async () => {
    const id = await makeOrder("cs_1");
    await call("POST", `/api/admin/orders/${id}/transition`, { body: { to: "ordered" } });
    const asStaff = await call("POST", `/api/admin/orders/${id}/transition`, { email: "staff@example.com", body: { to: "unfulfilled", allowBackward: true } });
    expect(asStaff.status).toBe(409);
    const asOwner = await call("POST", `/api/admin/orders/${id}/transition`, { body: { to: "unfulfilled", allowBackward: true } });
    expect(asOwner.status).toBe(200);
  });

  it("maps service errors to statuses", async () => {
    const id = await makeOrder("cs_1");
    expect((await call("POST", `/api/admin/orders/${id}/transition`, { body: { to: "shipped" } })).status).toBe(400); // tracking required
    expect((await call("POST", `/api/admin/orders/${id}/transition`, { body: { to: "nonsense" } })).status).toBe(400);
    expect((await call("POST", "/api/admin/orders/nope/transition", { body: { to: "ordered" } })).status).toBe(404);
  });

  it("requires a JSON content type on mutations and rejects non-object bodies", async () => {
    const id = await makeOrder("cs_1");
    expect((await call("POST", `/api/admin/orders/${id}/transition`, { body: { to: "ordered" }, contentType: "text/plain" })).status).toBe(415);
    expect((await call("POST", `/api/admin/orders/${id}/transition`, { body: [1] })).status).toBe(400);
  });

  it("refuses every change that cannot prove it came from the admin app (CSRF guard), including ones with no body", async () => {
    const id = await makeOrder("cs_1");
    // A cross-site form can send a body-less POST, but not a JSON content type or the X-Shopiflare header.
    const bare = await call("POST", `/api/admin/orders/${id}/resend-confirmation`, { noXhr: true });
    expect(bare.status).toBe(400);
    expect(((await bare.json()) as { error: string }).error).toBe("xhr_required");
    const form = await handleAdmin(
      new Request(`https://${HOST}/api/admin/orders/${id}/resend-confirmation`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "Cf-Access-Jwt-Assertion": await signJwt(key, goodClaims({ email: "owner@example.com" })) },
        body: "a=1",
      }),
      env,
      deps(),
    );
    expect(form.status).toBe(400);
    expect((await call("DELETE", "/api/admin/products/nope", { noXhr: true })).status).toBe(400);
    // The same request with the header goes through to the route (404: no such product).
    expect((await call("DELETE", "/api/admin/products/nope")).status).toBe(404);
    // Reads need no header.
    expect((await call("GET", "/api/admin/me", { noXhr: true })).status).toBe(200);
  });

  it("clears a review flag with a note", async () => {
    const id = await makeOrder("cs_1");
    db.raw.exec("UPDATE orders SET needs_review = 1");
    expect((await call("POST", `/api/admin/orders/${id}/resolve-review`, { body: {} })).status).toBe(400);
    expect((await call("POST", `/api/admin/orders/${id}/resolve-review`, { body: { note: "Checked address" } })).status).toBe(200);
  });

  it("recomputes prices for owners only", async () => {
    expect((await call("POST", "/api/admin/prices/recompute", { email: "staff@example.com", body: {} })).status).toBe(403);
    const res = await call("POST", "/api/admin/prices/recompute", { body: {} });
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveProperty("processedVariants");
    expect((await call("GET", "/api/admin/prices/recompute")).status).toBe(405);
  });

  it("unknown admin paths are 404 for signed-in staff", async () => {
    expect((await call("GET", "/api/admin/nothing")).status).toBe(404);
  });
});
