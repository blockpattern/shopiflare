import { beforeEach, describe, expect, it, vi } from "vitest";
import { sessionIdForCheckout } from "../src/analytics/ingest.ts";
import { createCheckoutSession } from "../src/services/checkout.ts";
import { handleCheckoutPaid } from "../src/services/orders.ts";
import type { StripeEvent } from "../src/stripe/webhook.ts";
import type { ShimStatement } from "./d1-shim.ts";
import { type Ctx, IP, MIN, T0, UA, pv, setup } from "./analytics-ingest-harness.ts";

// End to end: a visit is recorded by the beacon, the checkout request finds it and puts `an_sid` in the Stripe metadata, and the
// webhook turns that into a linked order with revenue on the visit.

function checkoutRequest(over: { ip?: string; ua?: string; headers?: Record<string, string> } = {}): Request {
  const headers = new Headers({ "content-type": "application/json", "user-agent": over.ua ?? UA, "cf-connecting-ip": over.ip ?? IP, ...(over.headers ?? {}) });
  return new Request("https://shop.example.test/api/checkout", { method: "POST", headers, body: "{}" });
}

describe("checkout attribution", () => {
  let c: Ctx;
  let fetchMock: ReturnType<typeof vi.fn>;
  const NOW_SECONDS = Math.floor((T0 + 5 * MIN) / 1000);

  beforeEach(() => {
    c = setup({ STRIPE_SECRET_KEY: "sk_test_fake" });
    c.db.raw.exec("UPDATE products SET status = 'active'");
    fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "cs_test_1", client_secret: "cs_test_1_secret" }), { status: 200 }));
  });

  const checkout = (request?: Request) =>
    createCheckoutSession(c.env, { items: [{ variantId: "var_go_max", quantity: 1 }], currency: "AUD" }, { fetchImpl: fetchMock as unknown as typeof fetch, nowSeconds: NOW_SECONDS, ...(request ? { request } : {}) });
  const sentMetadata = (): URLSearchParams => new URLSearchParams((fetchMock.mock.calls[0]![1] as RequestInit).body as URLSearchParams);

  async function pay(sessionId: string, metadata: Record<string, string>, total = 19999) {
    const ev: StripeEvent = {
      id: `evt_${sessionId}`,
      type: "checkout.session.completed",
      data: {
        object: {
          id: sessionId, payment_status: "paid", currency: "aud", amount_subtotal: total, amount_total: total, payment_intent: `pi_${sessionId}`,
          metadata: { brand_id: "1", cart_v: "1", l1: `var_go_max:1:${total}`, ...metadata },
          customer_details: { email: "b@e.com", name: "Bea Buyer", phone: "+61400000000" },
          collected_information: { shipping_details: { name: "Bea Buyer", address: { line1: "1 St", city: "Sydney", postal_code: "2000", country: "AU" } } },
        },
      },
    };
    await c.db.batch((await handleCheckoutPaid(ev, c.env)) as unknown as ShimStatement[]);
    return c.db.raw.prepare("SELECT id, analytics_session_id FROM orders WHERE stripe_session_id = ?").get(sessionId) as { id: string; analytics_session_id: string | null };
  }

  it("puts an_sid in the Checkout Session metadata, within Stripe's limits", async () => {
    await c.send(pv("/products/go-max", { r: "https://www.google.com/" }));
    await c.send(pv("/checkout"), { now: T0 + 2 * MIN });
    const sid = c.sessions()[0].id;
    await checkout(checkoutRequest());
    const body = sentMetadata();
    expect(body.get("metadata[an_sid]")).toBe(sid);
    expect(body.get("metadata[l1]")).toBe("var_go_max:1:19999"); // the cart metadata is untouched
    const meta = [...body.entries()].filter(([k]) => k.startsWith("metadata["));
    expect(meta.length).toBeLessThanOrEqual(50);
    for (const [k, v] of meta) {
      expect(k.slice("metadata[".length, -1).length).toBeLessThanOrEqual(40);
      expect(v.length).toBeLessThanOrEqual(500);
    }
  });

  it("adds nothing when there is no visit, a different visitor, an opted-out shopper, or no request", async () => {
    await checkout(checkoutRequest());
    expect(sentMetadata().get("metadata[an_sid]")).toBeNull();

    fetchMock.mockClear();
    await c.send(pv("/products/go-max"));
    await checkout(checkoutRequest({ ip: "198.51.100.9" }));
    expect(sentMetadata().get("metadata[an_sid]")).toBeNull();

    fetchMock.mockClear();
    await checkout(checkoutRequest({ headers: { dnt: "1" } }));
    expect(sentMetadata().get("metadata[an_sid]")).toBeNull();

    fetchMock.mockClear();
    await checkout(); // callers that pass no request (existing tests, scripts)
    expect(sentMetadata().get("metadata[an_sid]")).toBeNull();
  });

  it("a failing analytics lookup never blocks checkout", async () => {
    const real = c.env.DB;
    c.env.DB = new Proxy(real, { get: (t, k) => (k === "prepare" ? (sql: string) => { if (/an_sessions|analytics_salt/.test(sql)) throw new Error("boom"); return t.prepare(sql); } : (t as any)[k]) }) as D1Database;
    const result = await checkout(checkoutRequest());
    expect(result.clientSecret).toBe("cs_test_1_secret");
    expect(sentMetadata().get("metadata[an_sid]")).toBeNull();
  });

  it("finds a visit that has been quiet longer than the idle window, up to one ping later", async () => {
    await c.send(pv("/checkout"));
    expect(await sessionIdForCheckout(c.env, checkoutRequest(), T0 + 45 * MIN)).toBe(c.sessions()[0].id);
    expect(await sessionIdForCheckout(c.env, checkoutRequest(), T0 + 61 * MIN)).toBeNull();
  });

  it("the paid webhook links the order and the revenue to the visit", async () => {
    await c.send(pv("/products/go-max", { r: "https://l.facebook.com/" }));
    await c.send(pv("/checkout"), { now: T0 + 2 * MIN });
    await checkout(checkoutRequest());
    const sid = sentMetadata().get("metadata[an_sid]")!;

    const order = await pay("cs_test_1", { an_sid: sid }, 19999);
    expect(order.analytics_session_id).toBe(sid);
    expect(c.sessions()[0]).toMatchObject({ id: sid, order_id: order.id, revenue_minor: 19999, currency: "AUD", channel: "social" });
  });

  it("is idempotent: a replayed webhook changes nothing", async () => {
    await c.send(pv("/checkout"));
    const sid = c.sessions()[0].id;
    await pay("cs_test_1", { an_sid: sid });
    const before = JSON.stringify(c.sessions());
    await pay("cs_test_1", { an_sid: sid });
    expect(JSON.stringify(c.sessions())).toBe(before);
    expect(c.count("orders")).toBe(1);
  });

  it("first order wins: a second order from the same visit does not take the revenue over", async () => {
    await c.send(pv("/checkout"));
    const sid = c.sessions()[0].id;
    const first = await pay("cs_test_1", { an_sid: sid }, 19999);
    const second = await pay("cs_test_2", { an_sid: sid }, 5000);
    expect(second.analytics_session_id).toBe(sid);
    expect(c.sessions()[0]).toMatchObject({ order_id: first.id, revenue_minor: 19999 });
    expect(c.count("orders")).toBe(2);
  });

  it("an order whose visit is gone (or whose an_sid is junk) is still created, just not attributed", async () => {
    const a = await pay("cs_test_1", { an_sid: "00000000-0000-4000-8000-000000000000" });
    const b = await pay("cs_test_2", { an_sid: "x'; DROP TABLE orders; --" });
    const d = await pay("cs_test_3", {});
    expect([a, b, d].map((o) => o.analytics_session_id)).toEqual([null, null, null]);
    expect(c.count("orders")).toBe(3);
  });

  it("only the install's own visits can be linked", async () => {
    await c.send(pv("/checkout"));
    const sid = c.sessions()[0].id;
    c.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) SELECT 2, 'B', 'b.example', 'BB', default_currency, allowed_countries, support_email FROM brands WHERE id = 1");
    c.env.BRAND_ID = "2";
    const o = await (async () => {
      const ev: StripeEvent = { id: "evt_x", type: "checkout.session.completed", data: { object: { id: "cs_other", payment_status: "paid", currency: "aud", amount_subtotal: 100, amount_total: 100, metadata: { brand_id: "2", cart_v: "1", l1: "var_go_max:1:100", an_sid: sid } } } };
      return handleCheckoutPaid(ev, c.env);
    })();
    await c.db.batch(o as unknown as ShimStatement[]);
    expect((c.db.raw.prepare("SELECT analytics_session_id FROM orders WHERE stripe_session_id = 'cs_other'").get() as any).analytics_session_id).toBeNull();
    expect(c.sessions()[0].order_id).toBeNull();
  });

  it("does not let sessionIdForCheckout see another day's visit", async () => {
    await c.send(pv("/checkout"));
    expect(await sessionIdForCheckout(c.env, checkoutRequest(), T0 + 30 * MIN + 24 * 60 * MIN)).toBeNull();
  });
});
