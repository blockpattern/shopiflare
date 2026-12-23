import { handleAdmin } from "../src/admin/routes.ts";
import type { Env } from "../src/env.ts";
import type { ThemeRegistry } from "../src/storefront/themes.ts";
import { handleCheckoutPaid } from "../src/services/orders.ts";
import type { StripeEvent } from "../src/stripe/webhook.ts";
import { ShimD1, type ShimStatement } from "./d1-shim.ts";

// End-to-end harness for the operations tests: real SQL (node:sqlite), the real admin router, the development sign-in bypass.
export const HOST = "admin.example.test";

export interface Harness {
  db: ShimD1;
  env: Env;
  call(method: string, path: string, opts?: { as?: string; body?: unknown; fetchImpl?: typeof fetch }): Promise<Response>;
  json<T = any>(method: string, path: string, opts?: { as?: string; body?: unknown; fetchImpl?: typeof fetch }): Promise<{ status: number; body: T }>;
  makeOrder(id: string, over?: { email?: string; name?: string; pi?: string | null; total?: number; qty?: number }): Promise<string>;
  rows(sql: string, ...params: (string | number | null)[]): any[];
}

export function harness(options: { themes?: ThemeRegistry } = {}): Harness {
  const db = new ShimD1();
  const env: Env = { DB: db as unknown as D1Database, ADMIN_HOSTNAME: HOST, ENVIRONMENT: "development", DEV_ADMIN_EMAIL: "owner@example.com" };
  db.raw.exec("INSERT INTO staff (brand_id, email, role) VALUES (1, 'owner@example.com', 'owner'), (1, 'staff@example.com', 'staff')");

  async function call(method: string, path: string, opts: { as?: string; body?: unknown; fetchImpl?: typeof fetch } = {}): Promise<Response> {
    env.DEV_ADMIN_EMAIL = opts.as ?? "owner@example.com";
    const headers = new Headers({ "x-shopiflare": "1" });
    const init: RequestInit = { method, headers };
    if (opts.body !== undefined) {
      headers.set("content-type", "application/json");
      init.body = JSON.stringify(opts.body);
    }
    return handleAdmin(new Request(`https://${HOST}${path}`, init), env, { ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(options.themes ? { themes: options.themes } : {}) });
  }
  return {
    db,
    env,
    call,
    async json(method, path, opts = {}) {
      const res = await call(method, path, opts);
      const text = await res.text();
      let body: any = text;
      try { body = JSON.parse(text); } catch { /* keep text */ }
      return { status: res.status, body };
    },
    async makeOrder(id, over = {}) {
      const total = over.total ?? 19999;
      const ev: StripeEvent = {
        id: `evt_${id}`,
        type: "checkout.session.completed",
        data: {
          object: {
            id, payment_status: "paid", currency: "aud", amount_subtotal: total, amount_total: total,
            payment_intent: over.pi === null ? undefined : (over.pi ?? `pi_${id}`),
            metadata: { brand_id: "1", cart_v: "1", l1: `var_go_max:${over.qty ?? 1}:${Math.round(total / (over.qty ?? 1))}` },
            customer_details: { email: over.email ?? "b@e.com", name: over.name ?? "Bea Buyer", phone: "+61400000000" },
            collected_information: { shipping_details: { name: over.name ?? "Bea Buyer", address: { line1: "1 St", city: "Sydney", postal_code: "2000", country: "AU" } } },
          },
        },
      };
      await db.batch((await handleCheckoutPaid(ev, env)) as unknown as ShimStatement[]);
      return (db.raw.prepare("SELECT id FROM orders WHERE stripe_session_id = ?").get(id) as { id: string }).id;
    },
    rows(sql, ...params) {
      return db.raw.prepare(sql).all(...params) as any[];
    },
  };
}

/** A fake Stripe: records requests and answers with `reply(callIndex)`. */
export function fakeStripe(reply: (n: number, form: URLSearchParams, headers: Headers) => { status?: number; body: unknown } | "network") {
  const calls: { url: string; headers: Headers; form: URLSearchParams }[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const form = new URLSearchParams(String(init?.body ?? ""));
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), headers, form });
    const out = reply(calls.length - 1, form, headers);
    if (out === "network") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(out.body), { status: out.status ?? 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}
