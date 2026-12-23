import type { Env } from "../env.ts";
import { STRIPE_SIGNATURE_HEADER, verifyStripeSignature } from "./signature.ts";
import { expiredStatements } from "../services/checkout-codes.ts";
import { flushOutbox } from "../services/email.ts";
import { handleCheckoutPaid } from "../services/orders.ts";
import { handleChargeRefunded, handleDisputeCreated, handleRefundFailed } from "../services/refunds.ts";

// Minimal shape of a Stripe event: this file only needs `id` and `type`. The Checkout Session fields the order
// handler reads are documented (and marked VERIFY where unconfirmed) in services/orders.ts.
export interface StripeEvent {
  id: string;
  type: string;
  livemode?: boolean;
  created?: number;
  data: { object: Record<string, unknown> };
}

/**
 * A handler returns the D1 statements that apply the event. The webhook runs them in ONE `D1.batch`
 * together with the `webhook_events` insert, so the event is recorded if and only if its effects were
 * applied (a batch is a single transaction in D1; VERIFY the rollback-on-error behaviour on real D1, see docs/verify.md).
 */
export type WebhookHandler = (event: StripeEvent, env: Env) => Promise<D1PreparedStatement[]>;
export type WebhookHandlers = Record<string, WebhookHandler>;

/**
 * Event types that must never be silently acknowledged. If one arrives with no handler registered we answer
 * 500 so Stripe retries, instead of returning 200 and losing a paid order. The event name is confirmed in Stripe's fulfillment guide (2026-11-30).
 */
const MUST_HANDLE = new Set(["checkout.session.completed"]);

const endedWithoutPayment: WebhookHandler = async (event, env) => (typeof event.data.object["id"] === "string" ? expiredStatements(env, event.data.object["id"]) : []);

/** Event handlers. Both events create the order through the same idempotent function (see services/orders.ts). */
export const DEFAULT_HANDLERS: WebhookHandlers = {
  "checkout.session.completed": handleCheckoutPaid,
  "checkout.session.async_payment_succeeded": handleCheckoutPaid,
  // Event names checked on docs.stripe.com/api/events/types (2026-12-01); handlers live in services/refunds.ts.
  "charge.refunded": handleChargeRefunded,
  "charge.dispute.created": handleDisputeCreated,
  "refund.failed": handleRefundFailed,
  // Optional: without it, the hourly cron asks Stripe how a checkout with a code ended. Name checked 2026-12-24 (see services/stripe-sessions.ts).
  "checkout.session.expired": endedWithoutPayment,
  // A delayed payment method that did not come through. Name checked 2026-12-24 (docs.stripe.com/checkout/fulfillment). The store asks for cards only, so it should not happen.
  "checkout.session.async_payment_failed": endedWithoutPayment,
};

const PROVIDER = "stripe";

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function parseEvent(rawBody: string): StripeEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(rawBody);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  const data = v["data"];
  if (typeof v["id"] !== "string" || v["id"] === "" || typeof v["type"] !== "string" || v["type"] === "") return null;
  if (typeof data !== "object" || data === null) return null;
  return value as StripeEvent;
}

async function alreadyProcessed(env: Env, eventId: string): Promise<boolean> {
  const row = await env.DB.prepare("SELECT 1 AS found FROM webhook_events WHERE event_id = ?")
    .bind(eventId)
    .first<{ found: number }>();
  return row !== null;
}

/**
 * POST /api/stripe/webhook
 *  1. Read the raw body (before any JSON parsing) and verify the signature.
 *  2. If the event id is already in `webhook_events`, return 200 without doing anything (replays are normal).
 *  3. Run the handler's statements plus the `webhook_events` insert in one batch.
 *
 * Status codes: 400 bad signature or body (retrying cannot help), 200 handled, duplicate or ignored type,
 * 500 anything Stripe should retry (handler failure, missing secret, required handler not built yet).
 */
export async function handleStripeWebhook(
  request: Request,
  env: Env,
  handlers: WebhookHandlers = DEFAULT_HANDLERS,
  nowSeconds: number = Math.floor(Date.now() / 1000),
  waitUntil?: (p: Promise<unknown>) => void,
): Promise<Response> {
  if (request.method !== "POST") return reply(405, { error: "method_not_allowed" });

  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    console.error("stripe webhook: STRIPE_WEBHOOK_SECRET is not set");
    return reply(500, { error: "webhook_not_configured" });
  }

  const rawBody = await request.text();
  const verdict = await verifyStripeSignature(rawBody, request.headers.get(STRIPE_SIGNATURE_HEADER), secret, nowSeconds);
  if (!verdict.ok) return reply(400, { error: "invalid_signature", reason: verdict.reason });

  const event = parseEvent(rawBody);
  if (!event) return reply(400, { error: "invalid_event" });

  const handler = handlers[event.type];
  if (!handler) {
    if (MUST_HANDLE.has(event.type)) {
      console.error(`stripe webhook: no handler for required event type ${event.type} (${event.id})`);
      return reply(500, { error: "handler_not_implemented", type: event.type });
    }
    // Not an event we act on. Acknowledge without writing anything (saves D1 writes).
    return reply(200, { received: true, ignored: true });
  }

  if (await alreadyProcessed(env, event.id)) return reply(200, { received: true, duplicate: true });

  try {
    const effects = await handler(event, env);
    const record = env.DB.prepare("INSERT INTO webhook_events (event_id, provider, event_type) VALUES (?, ?, ?)").bind(
      event.id,
      PROVIDER,
      event.type,
    );
    await env.DB.batch([...effects, record]);
    // Send any queued emails (order confirmation) after the response is on its way. A failure never changes the answer to Stripe.
    if (waitUntil) waitUntil(flushOutbox(env));
    return reply(200, { received: true });
  } catch (err) {
    // Two deliveries of the same event can race past the check above; the loser's batch fails on the primary key
    // and rolls back, so the work is not applied twice. Treat that as a duplicate, not an error.
    if (await alreadyProcessed(env, event.id)) return reply(200, { received: true, duplicate: true });
    console.error(`stripe webhook: handler failed for ${event.type} (${event.id})`, err);
    return reply(500, { error: "handler_failed" });
  }
}
