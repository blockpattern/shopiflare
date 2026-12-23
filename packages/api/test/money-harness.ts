import type { Env } from "../src/env.ts";
import { createCheckoutSession } from "../src/services/checkout.ts";
import { DEFAULT_HANDLERS, handleStripeWebhook } from "../src/stripe/webhook.ts";
import { type Harness, harness } from "./ops-harness.ts";

// A small Stripe that keeps its word: sessions are open, complete or expired, coupons lower the total, and paying sends the signed event the real
// webhook route reads. For the tests of discount codes and gift cards.

const SECRET = "whsec_money";

export interface Session {
  id: string;
  status: "open" | "complete" | "expired";
  form: URLSearchParams;
  subtotal: number;
  total: number;
}

async function sign(body: string, now: number): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${now}.${body}`)));
  return `t=${now},v1=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export class Shop {
  readonly h: Harness;
  readonly env: Env;
  readonly sessions = new Map<string, Session>();
  readonly coupons = new Map<string, URLSearchParams>();
  readonly calls: { method: string; path: string; form: URLSearchParams }[] = [];
  /** Answers instead of Stripe when it returns something. */
  fail: ((method: string, path: string) => number | "network" | undefined) | null = null;
  private n = 0;
  private events = 0;

  constructor() {
    this.h = harness();
    this.env = this.h.env;
    this.env.STRIPE_SECRET_KEY = "sk_test_fake";
    this.env.STRIPE_WEBHOOK_SECRET = SECRET;
    this.sql("UPDATE products SET status = 'active'");
    // The in-memory database has one connection, so batches take turns, as they do in D1.
    const batch = this.h.db.batch.bind(this.h.db);
    let turn: Promise<unknown> = Promise.resolve();
    this.h.db.batch = (list) => { const next = turn.then(() => batch(list)); turn = next.catch(() => {}); return next; };
  }
  sql(text: string): void { this.h.db.raw.exec(text); }
  rows(text: string, ...params: (string | number | null)[]): any[] { return this.h.rows(text, ...params); }
  row(text: string, ...params: (string | number | null)[]): any { return this.rows(text, ...params)[0]; }

  readonly fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const method = init?.method ?? "GET";
    const form = new URLSearchParams(String(init?.body ?? ""));
    this.calls.push({ method, path, form });
    const failed = this.fail?.(method, path);
    if (failed === "network") throw new TypeError("fetch failed");
    if (failed) return Response.json({ error: { message: "no" } }, { status: failed });
    if (path === "/v1/coupons") {
      this.coupons.set(form.get("id")!, form);
      return Response.json({ id: form.get("id") });
    }
    if (path === "/v1/checkout/sessions") {
      const id = `cs_test_${String(++this.n).padStart(8, "0")}`;
      let subtotal = 0;
      for (let i = 0; form.has(`line_items[${i}][quantity]`); i++) subtotal += Number(form.get(`line_items[${i}][price_data][unit_amount]`)) * Number(form.get(`line_items[${i}][quantity]`));
      const coupon = form.get("discounts[0][coupon]");
      const off = coupon ? Number(this.coupons.get(coupon)!.get("amount_off")) : 0;
      this.sessions.set(id, { id, status: "open", form, subtotal, total: Math.max(0, subtotal - off) });
      return Response.json({ id, client_secret: `${id}_secret_abcdef` });
    }
    const m = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
    const s = m && this.sessions.get(m[1]!);
    if (!s) return Response.json({ error: { code: "resource_missing" } }, { status: 404 });
    if (m[2]) {
      if (s.status !== "open") return Response.json({ error: { message: "not open" } }, { status: 400 });
      s.status = "expired";
    }
    return Response.json({ id: s.id, status: s.status });
  }) as unknown as typeof fetch;

  checkout(items: [string, number][], extra: Record<string, unknown> = {}, deps: { nowSeconds?: number; customerEmail?: string; currency?: string } = {}) {
    const { currency = "AUD", ...rest } = deps;
    return createCheckoutSession(this.env, { currency, items: items.map(([variantId, quantity]) => ({ variantId, quantity })), ...extra }, { fetchImpl: this.fetch, ...rest });
  }
  session(id: string): Session { return this.sessions.get(id)!; }

  async send(type: string, object: Record<string, unknown>, id = `evt_${++this.events}`): Promise<Response> {
    const now = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id, type, data: { object } });
    const waits: Promise<unknown>[] = [];
    const res = await handleStripeWebhook(new Request("https://shop.example/api/stripe/webhook", { method: "POST", body, headers: { "Stripe-Signature": await sign(body, now) } }), this.env, DEFAULT_HANDLERS, now, (p) => waits.push(p));
    await Promise.all(waits);
    return res;
  }
  /** What Stripe sends when the session is paid. */
  paidObject(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
    const s = this.session(id);
    const metadata = Object.fromEntries([...s.form].filter(([k]) => k.startsWith("metadata[")).map(([k, v]) => [k.slice(9, -1), v]));
    return {
      id, payment_status: s.total === 0 ? "no_payment_required" : "paid", payment_intent: s.total === 0 ? null : `pi_${id}`, currency: s.form.get("line_items[0][price_data][currency]"), amount_subtotal: s.subtotal, amount_total: s.total, metadata,
      customer_details: { email: "buyer@example.com", name: "Bea Buyer" },
      collected_information: { shipping_details: { name: "Bea Buyer", address: { line1: "1 St", city: "Sydney", postal_code: "2000", country: "AU" } } },
      ...over,
    };
  }
  /** Pays a session and delivers the event. Returns the order. */
  async pay(id: string, over: Record<string, unknown> = {}): Promise<any> {
    this.session(id).status = "complete";
    const res = await this.send("checkout.session.completed", this.paidObject(id, over));
    if (res.status !== 200) throw new Error(`webhook ${res.status}`);
    return this.order(id);
  }
  order(id: string): any { return this.row("SELECT * FROM orders WHERE stripe_session_id = ?", id); }
  admin<T = any>(method: string, path: string, body?: unknown, as?: string) { return this.h.json<T>(method, `/api/admin${path}`, { ...(body === undefined ? {} : { body }), ...(as ? { as } : {}), fetchImpl: this.fetch }); }
}
