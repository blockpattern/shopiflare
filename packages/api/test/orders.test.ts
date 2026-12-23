import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { handleCheckoutPaid } from "../src/services/orders.ts";
import { DEFAULT_HANDLERS, handleStripeWebhook, type StripeEvent } from "../src/stripe/webhook.ts";
import { ShimD1, type ShimStatement } from "./d1-shim.ts";

const SECRET = "whsec_test_orders";
const NOW = 1_800_000_000;

async function sign(body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${NOW}.${body}`)));
  return `t=${NOW},v1=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function session(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "cs_test_1",
    payment_status: "paid",
    payment_intent: "pi_test_1",
    currency: "aud",
    amount_subtotal: 2 * 19999 + 2599,
    amount_total: 2 * 19999 + 2599,
    metadata: { brand_id: "1", cart_v: "1", l1: "var_go_max:2:19999", l2: "var_go_max_case:1:2599" },
    customer_details: { email: "buyer@example.com", name: "Billing Name", phone: "+61400000000" },
    collected_information: {
      shipping_details: {
        name: "Ship Name",
        address: { line1: "1 Test St", line2: null, city: "Sydney", state: "NSW", postal_code: "2000", country: "AU" },
      },
    },
    ...overrides,
  };
}

function event(id: string, obj: Record<string, unknown>, type = "checkout.session.completed"): StripeEvent {
  return { id, type, livemode: false, created: NOW, data: { object: obj } };
}

describe("order creation from a paid Checkout Session", () => {
  let db: ShimD1;
  let env: Env;

  const count = (table: string): number => (db.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const orders = () => db.raw.prepare("SELECT * FROM orders ORDER BY number").all() as Array<Record<string, unknown>>;

  async function deliver(ev: StripeEvent): Promise<Response> {
    const body = JSON.stringify(ev);
    const request = new Request("https://shop.example/api/stripe/webhook", { method: "POST", body, headers: { "Stripe-Signature": await sign(body) } });
    return handleStripeWebhook(request, env, DEFAULT_HANDLERS, NOW);
  }

  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database, STRIPE_WEBHOOK_SECRET: SECRET };
  });

  it("creates one order with items, snapshots, event and stats", async () => {
    const res = await deliver(event("evt_1", session()));
    expect(res.status).toBe(200);

    const [o] = orders();
    expect(o).toMatchObject({
      brand_id: 1,
      number: 1001,
      stripe_session_id: "cs_test_1",
      stripe_payment_intent_id: "pi_test_1",
      customer_email: "buyer@example.com",
      customer_name: "Ship Name",
      ship_line1: "1 Test St",
      ship_city: "Sydney",
      ship_state: "NSW",
      ship_postal_code: "2000",
      ship_country: "AU",
      currency: "AUD",
      subtotal_minor: 42597,
      total_minor: 42597,
      needs_review: 0,
      payment_status: "paid",
      fulfillment_status: "unfulfilled",
      note: null,
    });

    const items = db.raw.prepare("SELECT * FROM order_items ORDER BY sku").all() as Array<Record<string, unknown>>;
    expect(items.map((i) => [i.sku, i.quantity, i.unit_price_minor, i.unit_cost_usd_minor])).toEqual([
      ["RM-GO-MAX", 2, 19999, 8123],
      ["RM-GO-MAX-CASE", 1, 2599, 512],
    ]);
    expect(items[0]!.product_title).toBe("Sample GO MAX");
    expect(count("order_events")).toBe(1);
    expect(db.raw.prepare("SELECT orders, revenue_minor, currency FROM daily_stats").get()).toEqual({ orders: 1, revenue_minor: 42597, currency: "AUD" });
    expect(count("webhook_events")).toBe(1);
  });

  it("creates exactly one order when the same event is delivered twice", async () => {
    await deliver(event("evt_1", session()));
    const again = await deliver(event("evt_1", session()));
    expect(again.status).toBe(200);
    expect(count("orders")).toBe(1);
    expect(count("order_items")).toBe(2);
    expect(count("webhook_events")).toBe(1);
  });

  it("creates exactly one order when two different events carry the same session", async () => {
    await deliver(event("evt_1", session()));
    const second = await deliver(event("evt_2", session(), "checkout.session.async_payment_succeeded"));
    expect(second.status).toBe(200);
    expect(count("orders")).toBe(1);
    expect(count("order_items")).toBe(2); // no duplicate items either
    expect(count("webhook_events")).toBe(2); // both events recorded as seen
    expect((db.raw.prepare("SELECT orders FROM daily_stats").get() as { orders: number }).orders).toBe(1);
  });

  it("numbers orders per brand sequentially", async () => {
    await deliver(event("evt_1", session()));
    await deliver(event("evt_2", session({ id: "cs_test_2" })));
    expect(orders().map((o) => o.number)).toEqual([1001, 1002]);
  });

  it("does not create an order for an unpaid (delayed-method) session, but does when it later succeeds", async () => {
    await deliver(event("evt_1", session({ payment_status: "unpaid" })));
    expect(count("orders")).toBe(0);
    expect(count("webhook_events")).toBe(1);
    await deliver(event("evt_2", session(), "checkout.session.async_payment_succeeded"));
    expect(count("orders")).toBe(1);
  });

  it("accepts payment_status no_payment_required (anything but unpaid)", async () => {
    await deliver(event("evt_1", session({ payment_status: "no_payment_required" })));
    expect(count("orders")).toBe(1);
  });

  it("flags a country outside the allowed list but still records the paid order", async () => {
    await deliver(
      event(
        "evt_1",
        session({ collected_information: { shipping_details: { name: "X", address: { line1: "1 Rue", city: "Paris", postal_code: "75001", country: "FR" } } } }),
      ),
    );
    const [o] = orders();
    expect(o!.needs_review).toBe(1);
    expect(o!.note).toContain("ship country FR is not allowed");
  });

  it("flags and still records an order whose metadata is missing", async () => {
    await deliver(event("evt_1", session({ metadata: {} })));
    const [o] = orders();
    expect(o!.needs_review).toBe(1);
    expect(o!.note).toContain("cart metadata missing");
    expect(count("order_items")).toBe(0);
  });

  it("flags when our line sum disagrees with Stripe's subtotal", async () => {
    await deliver(event("evt_1", session({ amount_subtotal: 100 })));
    const [o] = orders();
    expect(o!.needs_review).toBe(1);
    expect(o!.note).toContain("Stripe subtotal is 100");
  });

  it("flags missing customer and address fields instead of failing", async () => {
    await deliver(event("evt_1", session({ customer_details: null, collected_information: null })));
    const [o] = orders();
    expect(o!.needs_review).toBe(1);
    expect(o!.note).toContain("no customer email");
    expect(o!.note).toContain("incomplete shipping address");
  });

  it("falls back to top-level shipping_details", async () => {
    await deliver(
      event(
        "evt_1",
        session({
          collected_information: null,
          shipping_details: { name: "Legacy Ship", address: { line1: "9 Old Rd", city: "Perth", state: "WA", postal_code: "6000", country: "AU" } },
        }),
      ),
    );
    const [o] = orders();
    expect(o).toMatchObject({ customer_name: "Legacy Ship", ship_city: "Perth", needs_review: 0 });
  });

  it("ignores a session that belongs to a different brand", async () => {
    await deliver(event("evt_1", session({ metadata: { brand_id: "2", cart_v: "1", l1: "var_go_max:1:100" } })));
    expect(count("orders")).toBe(0);
    expect(count("webhook_events")).toBe(1);
  });

  it("rolls everything back if an item insert fails, so Stripe's retry can succeed", async () => {
    // Break order_items by dropping the table; the batch must leave no order and no webhook_events row.
    db.raw.exec("DROP TABLE order_items");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await deliver(event("evt_1", session()));
    expect(res.status).toBe(500);
    expect(count("orders")).toBe(0);
    expect(count("webhook_events")).toBe(0);
    spy.mockRestore();
  });

  it("handler returns no statements for an existing order", async () => {
    await deliver(event("evt_1", session()));
    const stmts = await handleCheckoutPaid(event("evt_9", session()), env);
    expect(stmts).toEqual([] as ShimStatement[]);
  });
});
