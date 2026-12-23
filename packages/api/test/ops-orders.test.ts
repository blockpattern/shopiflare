import { describe, expect, it } from "vitest";
import { handleStripeWebhook } from "../src/stripe/webhook.ts";
import { fakeStripe, harness } from "./ops-harness.ts";

describe("order search, counts, export, notes", () => {
  it("searches by number, prefixed reference, email prefix and name; filters and pages by keyset", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "kari@example.com", name: "Kari Berg" });
    await h.makeOrder("cs_2", { email: "jane@example.com", name: "Jane Parker" });
    await h.makeOrder("cs_3", { email: "jane@example.com", name: "Jane Parker" });
    expect((await h.json("GET", "/api/admin/order-search?q=1001")).body.orders.map((o: any) => o.number)).toEqual([1001]);
    expect((await h.json("GET", "/api/admin/order-search?q=RM-1002")).body.orders.map((o: any) => o.number)).toEqual([1002]);
    expect((await h.json("GET", "/api/admin/order-search?q=jane@")).body.orders.map((o: any) => o.number)).toEqual([1003, 1002]);
    expect((await h.json("GET", "/api/admin/order-search?q=Berg")).body.orders).toHaveLength(1);
    expect((await h.json("GET", "/api/admin/order-search?q=100%25")).body.orders).toHaveLength(0); // LIKE wildcard is escaped
    const p1 = await h.json("GET", "/api/admin/order-search?limit=2");
    expect(p1.body.orders.map((o: any) => o.number)).toEqual([1003, 1002]);
    expect(p1.body.nextCursor).toBe(1002);
    const p2 = await h.json("GET", `/api/admin/order-search?limit=2&cursor=${p1.body.nextCursor}`);
    expect(p2.body.orders.map((o: any) => o.number)).toEqual([1001]);
    expect(p2.body.nextCursor).toBeNull();
    expect(p1.body.orders[0]).toMatchObject({ reference: "RM-1003", itemCount: 1, refundedMinor: 0, needsReview: expect.any(Boolean) });
    expect((await h.json("GET", "/api/admin/order-search?country=us")).body.orders).toHaveLength(0);
    expect((await h.json("GET", "/api/admin/order-search?status=nope")).status).toBe(400);
    expect((await h.json("GET", "/api/admin/order-search?from=2999-01-01")).body.orders).toHaveLength(0);
  });

  it("counts for the tabs", async () => {
    const h = harness();
    await h.makeOrder("cs_1");
    await h.makeOrder("cs_2");
    h.db.raw.exec("UPDATE orders SET payment_status = 'refunded' WHERE number = 1001");
    const c = (await h.json("GET", "/api/admin/order-counts")).body;
    expect(c).toMatchObject({ total: 2, byFulfillment: { unfulfilled: 2 }, byPayment: { paid: 1, refunded: 1 }, refunded: 1 });
  });

  it("exports the current filter as formula-safe CSV and audits it", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { name: "=HYPERLINK(\"x\")", email: "a@e.com", total: 12345 });
    await h.makeOrder("cs_2", { name: "Plain", email: "b@e.com" });
    const res = await h.call("GET", "/api/admin/order-export?q=a@");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("attachment");
    const text = await res.text();
    const lines = text.trim().split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("Total (minor units)");
    expect(lines[1]).toContain("'=HYPERLINK");
    expect(lines[1]).toContain("123.45,12345");
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'orders.csv_export'")).toHaveLength(1);
  });

  it("adds and lists internal notes (staff allowed), validates, 404s", async () => {
    const h = harness();
    const id = await h.makeOrder("cs_1");
    expect((await h.json("POST", `/api/admin/orders/${id}/notes`, { as: "staff@example.com", body: { note: "Hold until Monday" } })).body.note.message).toBe("Hold until Monday");
    expect((await h.json("GET", `/api/admin/orders/${id}/notes`)).body.notes).toHaveLength(1);
    expect((await h.json("POST", `/api/admin/orders/${id}/notes`, { body: { note: "  " } })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/orders/nope/notes", { body: { note: "x" } })).status).toBe(404);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'order.note'")).toHaveLength(1);
    // the note is an order event, and never a customer-facing field
    expect(h.rows("SELECT type FROM order_events WHERE order_id = ? AND type = 'note'", id)).toHaveLength(1);
  });
});

describe("refunds", () => {
  const ok = (id: string, amount: number, status = "succeeded") => ({ body: { id, object: "refund", amount, status, currency: "aud" } });

  it("is owner only", async () => {
    const h = harness();
    const id = await h.makeOrder("cs_1");
    const r = await h.json("POST", `/api/admin/orders/${id}/refunds`, { as: "staff@example.com", body: {} });
    expect(r.status).toBe(403);
  });

  it("needs STRIPE_SECRET_KEY, a payment reference, and a valid amount", async () => {
    const h = harness();
    const id = await h.makeOrder("cs_1");
    expect((await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: {} })).body.error).toBe("stripe_not_configured");
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    const none = await h.makeOrder("cs_2", { pi: null });
    expect((await h.json("POST", `/api/admin/orders/${none}/refunds`, { body: {} })).body.error).toBe("no_payment_reference");
    const s = fakeStripe(() => ok("re_1", 100));
    expect((await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 0 }, fetchImpl: s.impl })).status).toBe(400);
    expect((await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 1.5 }, fetchImpl: s.impl })).status).toBe(400);
    expect((await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { reason: "because" }, fetchImpl: s.impl })).status).toBe(400);
    const over = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 20000 }, fetchImpl: s.impl });
    expect(over.status).toBe(409);
    expect(over.body).toMatchObject({ error: "amount_exceeds_refundable", refundableMinor: 19999 });
    expect(s.calls).toHaveLength(0);
    expect((await h.json("POST", "/api/admin/orders/nope/refunds", { body: {}, fetchImpl: s.impl })).status).toBe(404);
  });

  it("partial then full refund: Stripe request shape, order totals, refunds row, event and audit", async () => {
    const h = harness();
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    const id = await h.makeOrder("cs_1", { total: 20000 });
    const s = fakeStripe((n) => ok(`re_${n}`, n === 0 ? 5000 : 15000));
    const first = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 5000, reason: "requested_by_customer", note: "damaged box" }, fetchImpl: s.impl });
    expect(first.status).toBe(200);
    expect(first.body.order).toEqual({ refundedMinor: 5000, paymentStatus: "partially_refunded", refundableMinor: 15000 });
    expect(first.body.refund).toMatchObject({ stripeRefundId: "re_0", amountMinor: 5000, status: "succeeded", currency: "AUD", inFlight: false });
    const call = s.calls[0]!;
    expect(call.url).toBe("https://api.stripe.com/v1/refunds");
    expect(call.headers.get("authorization")).toBe(`Basic ${btoa("sk_test_x:")}`);
    expect(call.headers.get("idempotency-key")).toMatch(/^shopiflare-refund-ref_/);
    expect(call.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(call.form)).toMatchObject({ payment_intent: "pi_cs_1", amount: "5000", reason: "requested_by_customer", "metadata[order_id]": id });

    const full = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: {}, fetchImpl: s.impl });
    expect(s.calls[1]!.form.get("amount")).toBe("15000");
    expect(s.calls[1]!.form.has("reason")).toBe(false);
    expect(full.body.order).toEqual({ refundedMinor: 20000, paymentStatus: "refunded", refundableMinor: 0 });
    expect(s.calls[0]!.headers.get("idempotency-key")).not.toBe(s.calls[1]!.headers.get("idempotency-key"));

    expect((await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: {}, fetchImpl: s.impl })).body.error).toBe("fully_refunded");
    expect(h.rows("SELECT amount_minor, status FROM refunds ORDER BY rowid")).toEqual([{ amount_minor: 5000, status: "succeeded" }, { amount_minor: 15000, status: "succeeded" }]);
    expect(h.rows("SELECT * FROM order_events WHERE type = 'refund'")).toHaveLength(2);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'order.refund'")).toHaveLength(2);
    const list = (await h.json("GET", `/api/admin/orders/${id}/refunds`)).body;
    expect(list).toMatchObject({ refundedMinor: 20000, canRefund: false, cannotRefundReason: "fully_refunded" });
    expect(list.refunds).toHaveLength(2);
  });

  it("a Stripe rejection marks the row failed and changes nothing on the order", async () => {
    const h = harness();
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    const id = await h.makeOrder("cs_1");
    const s = fakeStripe(() => ({ status: 400, body: { error: { type: "invalid_request_error", code: "charge_already_refunded", message: "Charge has already been refunded." } } }));
    const r = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: {}, fetchImpl: s.impl });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe("already_refunded");
    expect(h.rows("SELECT status FROM refunds")).toEqual([{ status: "failed" }]);
    expect(h.rows("SELECT refunded_minor, payment_status FROM orders WHERE id = ?", id)).toEqual([{ refunded_minor: 0, payment_status: "paid" }]);
    const disputed = fakeStripe(() => ({ status: 400, body: { error: { code: "charge_disputed", message: "disputed" } } }));
    expect((await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: {}, fetchImpl: disputed.impl })).body.error).toBe("disputed");
    const other = fakeStripe(() => ({ status: 402, body: { error: { code: "something", message: "nope" } } }));
    const e = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: {}, fetchImpl: other.impl });
    expect(e.status).toBe(502);
    expect(e.body.stripeCode).toBe("something");
  });

  it("a network failure leaves the refund in flight; repeating the same request reuses the idempotency key; a different one waits", async () => {
    const h = harness();
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    const id = await h.makeOrder("cs_1", { total: 20000 });
    const down = fakeStripe(() => "network");
    const first = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 3000 }, fetchImpl: down.impl });
    expect(first.status).toBe(502);
    expect(first.body.error).toBe("stripe_unreachable");
    expect(h.rows("SELECT refunded_minor FROM orders WHERE id = ?", id)[0].refunded_minor).toBe(0);
    expect((await h.json("GET", `/api/admin/orders/${id}/refunds`)).body.refunds[0]).toMatchObject({ status: "pending", inFlight: true });

    const different = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 4000 }, fetchImpl: down.impl });
    expect(different.body.error).toBe("refund_in_progress");

    const up = fakeStripe(() => ok("re_9", 3000));
    const again = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 3000 }, fetchImpl: up.impl });
    expect(again.status).toBe(200);
    expect(up.calls[0]!.headers.get("idempotency-key")).toBe(down.calls[0]!.headers.get("idempotency-key"));
    expect(h.rows("SELECT * FROM refunds")).toHaveLength(1);
    expect(again.body.order.refundedMinor).toBe(3000);
  });

  it("a pending Stripe refund counts toward the total; a 5xx keeps the row in flight", async () => {
    const h = harness();
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    const id = await h.makeOrder("cs_1", { total: 10000 });
    const pending = fakeStripe(() => ok("re_p", 2500, "pending"));
    const r = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 2500 }, fetchImpl: pending.impl });
    expect(r.body.order.refundedMinor).toBe(2500);
    expect(r.body.refund).toMatchObject({ status: "pending", inFlight: false });
    const five = fakeStripe(() => ({ status: 500, body: { error: { message: "boom" } } }));
    const e = await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 100 }, fetchImpl: five.impl });
    expect(e.status).toBe(502);
    expect(e.body.retryable).toBe(true);
    expect(h.rows("SELECT status, stripe_refund_id FROM refunds ORDER BY rowid")[1]).toEqual({ status: "pending", stripe_refund_id: null });
  });
});

describe("refund and dispute webhooks", () => {
  async function sign(secret: string, body: string): Promise<string> {
    const t = Math.floor(Date.now() / 1000);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
    return `t=${t},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  async function send(h: ReturnType<typeof harness>, id: string, type: string, object: Record<string, unknown>) {
    h.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    const body = JSON.stringify({ id, type, data: { object } });
    const req = new Request("https://x.test/api/stripe/webhook", { method: "POST", body, headers: { "stripe-signature": await sign("whsec_test", body) } });
    return handleStripeWebhook(req, h.env);
  }

  it("charge.refunded syncs a refund made in the Stripe Dashboard, is idempotent, and never lowers the total", async () => {
    const h = harness();
    const id = await h.makeOrder("cs_1", { total: 10000 });
    expect((await send(h, "evt_r1", "charge.refunded", { payment_intent: "pi_cs_1", amount_refunded: 4000, currency: "aud" })).status).toBe(200);
    expect(h.rows("SELECT refunded_minor, payment_status FROM orders WHERE id = ?", id)).toEqual([{ refunded_minor: 4000, payment_status: "partially_refunded" }]);
    expect(h.rows("SELECT amount_minor, reason, actor FROM refunds")).toEqual([{ amount_minor: 4000, reason: "external", actor: "stripe" }]);
    expect((await send(h, "evt_r1", "charge.refunded", { payment_intent: "pi_cs_1", amount_refunded: 4000, currency: "aud" })).status).toBe(200);
    expect(h.rows("SELECT * FROM refunds")).toHaveLength(1);
    await send(h, "evt_r2", "charge.refunded", { payment_intent: "pi_cs_1", amount_refunded: 10000, currency: "aud" });
    expect(h.rows("SELECT refunded_minor, payment_status FROM orders WHERE id = ?", id)).toEqual([{ refunded_minor: 10000, payment_status: "refunded" }]);
    expect(h.rows("SELECT SUM(amount_minor) AS s FROM refunds")[0].s).toBe(10000);
    await send(h, "evt_r3", "charge.refunded", { payment_intent: "pi_cs_1", amount_refunded: 4000, currency: "aud" }); // late, stale event
    expect(h.rows("SELECT refunded_minor FROM orders WHERE id = ?", id)[0].refunded_minor).toBe(10000);
    await send(h, "evt_r4", "charge.refunded", { payment_intent: "pi_unknown", amount_refunded: 1, currency: "aud" });
  });

  it("charge.dispute.created flags the order as disputed and needing review", async () => {
    const h = harness();
    const id = await h.makeOrder("cs_1");
    await send(h, "evt_d1", "charge.dispute.created", { payment_intent: "pi_cs_1", amount: 19999, reason: "fraudulent", evidence_details: { due_by: 1_800_000_000 } });
    const o = h.rows("SELECT payment_status, needs_review, note FROM orders WHERE id = ?", id)[0];
    expect(o.payment_status).toBe("disputed");
    expect(o.needs_review).toBe(1);
    expect(o.note).toContain("fraudulent");
    expect(h.rows("SELECT * FROM order_events WHERE type = 'dispute'")).toHaveLength(1);
  });

  it("refund.failed reduces the counted total for our own refunds", async () => {
    const h = harness();
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    const id = await h.makeOrder("cs_1", { total: 10000 });
    const s = fakeStripe(() => ({ body: { id: "re_f", amount: 6000, status: "pending" } }));
    await h.json("POST", `/api/admin/orders/${id}/refunds`, { body: { amountMinor: 6000 }, fetchImpl: s.impl });
    await send(h, "evt_f1", "refund.failed", { id: "re_f", payment_intent: "pi_cs_1", failure_reason: "expired_or_canceled_card" });
    expect(h.rows("SELECT refunded_minor, payment_status, needs_review FROM orders WHERE id = ?", id)).toEqual([{ refunded_minor: 0, payment_status: "paid", needs_review: 1 }]);
    expect(h.rows("SELECT status FROM refunds")).toEqual([{ status: "failed" }]);
  });
});

describe("customers", () => {
  it("groups orders by lower(email), pages by last order, and shows detail", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "Kari@Example.com", name: "Kari Berg", total: 10000 });
    await h.makeOrder("cs_2", { email: "jane@example.com", name: "Jane Parker", total: 5000 });
    await h.makeOrder("cs_3", { email: "kari@example.com", name: "Kari B.", total: 7000 });
    h.db.raw.exec("UPDATE orders SET refunded_minor = 2000 WHERE number = 1003");
    const list = (await h.json("GET", "/api/admin/customers?limit=1")).body;
    expect(list.customers).toHaveLength(1);
    expect(list.customers[0]).toMatchObject({ email: "kari@example.com", orderCount: 2, lastOrderNumber: 1003, lastOrderReference: "RM-1003", name: "Kari B.", totals: [{ currency: "AUD", orders: 2, spentMinor: 17000, refundedMinor: 2000 }] });
    expect(list.nextCursor).toBe(1003);
    const next = (await h.json("GET", `/api/admin/customers?limit=1&cursor=${list.nextCursor}`)).body;
    expect(next.customers[0].email).toBe("jane@example.com");
    expect(next.nextCursor).toBeNull();
    expect((await h.json("GET", "/api/admin/customers?q=jane")).body.customers).toHaveLength(1);
    const detail = (await h.json("GET", "/api/admin/customer?email=KARI@example.com")).body;
    expect(detail.customer).toMatchObject({ email: "kari@example.com", phone: "+61400000000", address: { city: "Sydney", country: "AU" } });
    expect(detail.orders.map((o: any) => o.number)).toEqual([1003, 1001]);
    expect((await h.json("GET", "/api/admin/customer?email=nobody@example.com")).status).toBe(404);
    expect((await h.json("GET", "/api/admin/customer")).status).toBe(400);
  });
});
