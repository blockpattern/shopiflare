import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import type { StripeEvent } from "../stripe/webhook.ts";
import { Actor, auditStatement, newId, notFound } from "./audit.ts";
import { STRIPE_API_BASE, STRIPE_API_VERSION } from "./checkout.ts";
import { openSoldCards } from "./gift-cards.ts";
import { minorToDecimal } from "./customers-orders.ts";

// Refunds through Stripe's Refunds API with plain `fetch` (no SDK).
//
// Checked 2026-12-01 against docs.stripe.com:
//   POST /v1/refunds (api/refunds/create): form-encoded; `payment_intent` or `charge` (one is required), `amount` (integer, smallest
//   currency unit, optional: omitted = the whole remaining amount), `reason` (duplicate | fraudulent | requested_by_customer), `metadata`.
//   Refunding more than remains, or an already fully refunded charge, raises an error (`charge_already_refunded`); a disputed charge
//   raises `charge_disputed` / `refund_disputed_payment` (docs.stripe.com/error-codes).
//   Refund object `status`: pending | requires_action | succeeded | failed | canceled; `currency` is lowercase.
//   Idempotency (api/idempotent_requests): header `Idempotency-Key`, up to 255 characters, keys prune after >= 24 h, a retry with the same key
//   returns the saved response INCLUDING 500s, and reusing a key with different parameters is an error.
//   Errors: `{ error: { type, code, message, param } }`; HTTP 400/402/404 = rejected, 409 = conflict (idempotency key in use), 429 = rate limit, 5xx = Stripe side.
//   Events (api/events/types): `charge.refunded` (data.object = charge: `amount_refunded`, `payment_intent`, `currency`), `charge.dispute.created`
//   (data.object = dispute: `payment_intent`, `charge`, `amount`, `currency`, `reason`, `status`, `evidence_details.due_by`), `refund.failed` (data.object = refund).
// VERIFY with a real test-mode refund: the exact failure body for an over-refund, that `payment_intent` is accepted for Checkout payments,
// and that the three webhook events above arrive with these fields at the API version pinned in services/checkout.ts.

const REASONS = ["duplicate", "fraudulent", "requested_by_customer"] as const;
const IN_FLIGHT_WINDOW = "-1 hour";

export interface RefundDeps {
  fetchImpl?: typeof fetch;
}

export interface RefundView {
  id: string;
  stripeRefundId: string | null;
  amountMinor: number;
  currency: string;
  reason: string | null;
  status: string;
  inFlight: boolean;
  actor: string;
  createdAt: string;
}

interface RefundRow {
  id: string;
  stripe_refund_id: string | null;
  amount_minor: number;
  currency: string;
  reason: string | null;
  status: string;
  actor: string;
  created_at: string;
}

const toView = (r: RefundRow): RefundView => ({
  id: r.id,
  stripeRefundId: r.stripe_refund_id,
  amountMinor: r.amount_minor,
  currency: r.currency,
  reason: r.reason,
  status: r.status,
  inFlight: r.status === "pending" && r.stripe_refund_id === null,
  actor: r.actor,
  createdAt: r.created_at,
});

interface OrderForRefund {
  id: string;
  currency: string;
  total_minor: number;
  refunded_minor: number;
  stripe_payment_intent_id: string | null;
  gift_card_minor: number;
  gift_card_refunded_minor: number;
}

async function loadOrder(env: Env, orderId: string): Promise<OrderForRefund> {
  const order = await env.DB.prepare("SELECT id, currency, total_minor, refunded_minor, stripe_payment_intent_id, gift_card_minor, gift_card_refunded_minor FROM orders WHERE brand_id = ? AND id = ?")
    .bind(getBrandId(env), orderId)
    .first<OrderForRefund>();
  if (!order) throw notFound("order");
  return order;
}

export async function listRefunds(env: Env, orderId: string) {
  const order = await loadOrder(env, orderId);
  const rows = (
    await env.DB.prepare("SELECT id, stripe_refund_id, amount_minor, currency, reason, status, actor, created_at FROM refunds WHERE order_id = ? AND brand_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 100")
      .bind(orderId, getBrandId(env))
      .all<RefundRow>()
  ).results;
  const refundable = Math.max(0, order.total_minor - order.refunded_minor);
  // A free order (a code covered it all) has no payment, and nothing is wrong with that.
  const cannot = order.total_minor === 0 ? "nothing_paid" : !order.stripe_payment_intent_id ? "no_payment_reference" : refundable === 0 ? "fully_refunded" : !env.STRIPE_SECRET_KEY ? "stripe_not_configured" : null;
  return {
    orderId,
    currency: order.currency,
    totalMinor: order.total_minor,
    refundedMinor: order.refunded_minor,
    refundableMinor: refundable,
    canRefund: cannot === null,
    cannotRefundReason: cannot,
    /** Only for an order that was partly or wholly paid with gift cards: that part goes back on them (`POST /orders/:id/gift-card-refund`). */
    ...(order.gift_card_minor > 0 ? { giftCardMinor: order.gift_card_minor, giftCardRefundedMinor: order.gift_card_refunded_minor, giftCardRefundableMinor: Math.max(0, order.gift_card_minor - order.gift_card_refunded_minor) } : {}),
    refunds: rows.map(toView),
  };
}

// SQL: the amount of an order's refunds that really exist at Stripe (succeeded, or accepted by Stripe and still pending).
const COUNTED_REFUNDS =
  "(SELECT COALESCE(SUM(r.amount_minor), 0) FROM refunds r WHERE r.order_id = orders.id AND r.brand_id = orders.brand_id AND (r.status = 'succeeded' OR (r.status = 'pending' AND r.stripe_refund_id IS NOT NULL)))";

/** "Refunded" means everything went back: what Stripe took and what gift cards paid (services/gift-cards-admin.ts). Updates `refunded_minor` and `payment_status` from the refunds table. `max` never lowers the total (webhook order is not guaranteed). */
export function syncOrderStatement(env: Env, orderId: string, mode: "max" | "exact", stripeReportedMinor = 0): D1PreparedStatement {
  const next = mode === "max" ? `MAX(refunded_minor, ${COUNTED_REFUNDS}, ${Math.max(0, Math.trunc(stripeReportedMinor))})` : COUNTED_REFUNDS;
  return env.DB.prepare(
    `UPDATE orders SET refunded_minor = ${next}, ` +
      `payment_status = CASE WHEN ${next} + gift_card_refunded_minor >= total_minor + gift_card_minor AND total_minor + gift_card_minor > 0 THEN 'refunded' ` +
      `WHEN ${next} + gift_card_refunded_minor > 0 AND payment_status != 'disputed' THEN 'partially_refunded' ` +
      `WHEN ${next} + gift_card_refunded_minor = 0 AND payment_status IN ('refunded', 'partially_refunded') THEN 'paid' ELSE payment_status END, ` +
      "updated_at = datetime('now') WHERE brand_id = ? AND id = ?",
  ).bind(getBrandId(env), orderId);
}

const RefundInput = z
  .object({
    actor: Actor,
    orderId: z.string().min(1).max(120),
    amountMinor: z.number().int().positive().max(99_999_999).optional(),
    reason: z.enum(REASONS).optional(),
    note: z.string().trim().max(500).optional(),
  })
  .strict();

interface StripeRefundPayload {
  id?: unknown;
  status?: unknown;
  amount?: unknown;
  error?: { code?: unknown; message?: unknown; type?: unknown };
}

export async function createRefund(env: Env, rawInput: unknown, deps: RefundDeps = {}) {
  const input = RefundInput.parse(rawInput);
  const brandId = getBrandId(env);
  const secretKey = env.STRIPE_SECRET_KEY;
  if (!secretKey) throw new ServiceError("stripe_not_configured", "STRIPE_SECRET_KEY is not set", 503);

  const order = await loadOrder(env, input.orderId);
  if (!order.stripe_payment_intent_id) {
    throw new ServiceError("no_payment_reference", "this order has no Stripe payment on file: refund it in the Stripe Dashboard", 409);
  }
  const refundable = order.total_minor - order.refunded_minor;
  if (refundable <= 0) throw new ServiceError("fully_refunded", "this order is already fully refunded", 409);
  const amount = input.amountMinor ?? refundable;
  if (amount > refundable) throw new ServiceError("amount_exceeds_refundable", `at most ${minorToDecimal(refundable, order.currency)} ${order.currency} can still be refunded`, 409, { refundableMinor: refundable });
  const reason = input.reason ?? null;

  // A request that was sent but never answered (network error) is still "in flight". The same request resumes it, using the same
  // idempotency key, so the customer cannot be refunded twice. A different request waits.
  const inFlight = await env.DB.prepare(
    `SELECT id, amount_minor, reason FROM refunds WHERE order_id = ? AND brand_id = ? AND status = 'pending' AND stripe_refund_id IS NULL AND created_at > datetime('now', '${IN_FLIGHT_WINDOW}') ORDER BY rowid DESC LIMIT 1`,
  )
    .bind(input.orderId, brandId)
    .first<{ id: string; amount_minor: number; reason: string | null }>();
  let refundId: string;
  if (inFlight) {
    if (inFlight.amount_minor !== amount || inFlight.reason !== reason) {
      throw new ServiceError("refund_in_progress", "another refund for this order is still being sent to Stripe; repeat that same request or wait an hour", 409);
    }
    refundId = inFlight.id;
  } else {
    refundId = newId("ref");
    // The insert is conditional so two simultaneous requests cannot both reserve the same money.
    await env.DB.prepare(
      "INSERT INTO refunds (id, brand_id, order_id, amount_minor, currency, reason, status, actor) " +
        "SELECT ?, ?, ?, ?, ?, ?, 'pending', ? WHERE (SELECT total_minor - refunded_minor FROM orders WHERE brand_id = ? AND id = ?) >= ? " +
        `AND NOT EXISTS (SELECT 1 FROM refunds WHERE order_id = ? AND brand_id = ? AND status = 'pending' AND stripe_refund_id IS NULL AND created_at > datetime('now', '${IN_FLIGHT_WINDOW}'))`,
    )
      .bind(refundId, brandId, input.orderId, amount, order.currency, reason, input.actor, brandId, input.orderId, amount, input.orderId, brandId)
      .run();
    const made = await env.DB.prepare("SELECT 1 AS ok FROM refunds WHERE id = ? AND brand_id = ?").bind(refundId, brandId).first();
    if (!made) throw new ServiceError("refund_in_progress", "the order changed while you were refunding it; reload and try again", 409);
  }

  const body = new URLSearchParams();
  body.set("payment_intent", order.stripe_payment_intent_id);
  body.set("amount", String(amount));
  if (reason) body.set("reason", reason);
  body.set("metadata[order_id]", input.orderId);
  body.set("metadata[refund_id]", refundId);

  let response: Response;
  try {
    response = await (deps.fetchImpl ?? fetch)(`${STRIPE_API_BASE}/v1/refunds`, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${secretKey}:`)}`,
        "content-type": "application/x-www-form-urlencoded",
        "stripe-version": STRIPE_API_VERSION,
        "idempotency-key": `shopiflare-refund-${refundId}`,
      },
      body,
    });
  } catch (err) {
    console.error("refund: could not reach Stripe", err);
    throw new ServiceError("stripe_unreachable", "could not reach Stripe: the refund may or may not have been created. Repeat the same request; it is safe (idempotent).", 502);
  }
  const payload = (await response.json().catch(() => null)) as StripeRefundPayload | null;

  if (!response.ok || !payload || typeof payload.id !== "string") {
    const code = typeof payload?.error?.code === "string" ? payload.error.code : null;
    const message = typeof payload?.error?.message === "string" ? payload.error.message : `Stripe answered HTTP ${response.status}`;
    // 409 (idempotency key in use), 429 and 5xx do not prove that nothing happened: keep the row in flight so the same request can resume.
    const definitive = response.status < 500 && response.status !== 409 && response.status !== 429;
    if (definitive) {
      await env.DB.batch([
        env.DB.prepare("UPDATE refunds SET status = 'failed' WHERE id = ? AND brand_id = ?").bind(refundId, brandId),
        env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'refund_failed', ?, ?)").bind(
          newId("oev"), input.orderId, brandId, `Refund of ${minorToDecimal(amount, order.currency)} ${order.currency} was rejected by Stripe${code ? ` (${code})` : ""}`, input.actor,
        ),
        auditStatement(env, input.actor, "order.refund_failed", "orders", input.orderId, { refundId, amountMinor: amount, stripeCode: code }),
      ]);
    }
    console.error("refund: Stripe rejected the request", response.status, code);
    if (code === "charge_already_refunded") throw new ServiceError("already_refunded", message, 409, { stripeCode: code });
    if (code === "charge_disputed" || code === "refund_disputed_payment") throw new ServiceError("disputed", message, 409, { stripeCode: code });
    throw new ServiceError("stripe_error", message, 502, { stripeCode: code, stripeStatus: response.status, retryable: !definitive });
  }

  const stripeStatus = typeof payload.status === "string" ? payload.status : "pending";
  const status = stripeStatus === "succeeded" ? "succeeded" : stripeStatus === "failed" || stripeStatus === "canceled" ? "failed" : "pending";
  const confirmedAmount = typeof payload.amount === "number" ? payload.amount : amount;
  await env.DB.batch([
    env.DB.prepare("UPDATE refunds SET stripe_refund_id = ?, status = ? WHERE id = ? AND brand_id = ?").bind(payload.id, status, refundId, brandId),
    syncOrderStatement(env, input.orderId, "max"),
    env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'refund', ?, ?)").bind(
      newId("oev"),
      input.orderId,
      brandId,
      status === "failed"
        ? `Refund of ${minorToDecimal(amount, order.currency)} ${order.currency} failed at Stripe (${stripeStatus})`
        : `Refunded ${minorToDecimal(confirmedAmount, order.currency)} ${order.currency} via Stripe${status === "pending" ? " (pending)" : ""}${reason ? `; reason: ${reason}` : ""}${input.note ? `; ${input.note}` : ""}`,
      input.actor,
    ),
    auditStatement(env, input.actor, "order.refund", "orders", input.orderId, { refundId, stripeRefundId: payload.id, amountMinor: confirmedAmount, currency: order.currency, reason, status, note: input.note ?? null }),
  ]);

  const [row, after] = await Promise.all([
    env.DB.prepare("SELECT id, stripe_refund_id, amount_minor, currency, reason, status, actor, created_at FROM refunds WHERE id = ? AND brand_id = ?").bind(refundId, brandId).first<RefundRow>(),
    env.DB.prepare("SELECT total_minor, refunded_minor, payment_status FROM orders WHERE brand_id = ? AND id = ?").bind(brandId, input.orderId).first<{ total_minor: number; refunded_minor: number; payment_status: string }>(),
  ]);
  return {
    refund: toView(row!),
    order: { refundedMinor: after!.refunded_minor, paymentStatus: after!.payment_status, refundableMinor: Math.max(0, after!.total_minor - after!.refunded_minor) },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Webhook handlers (registered in stripe/webhook.ts). Each returns the D1 statements the webhook runs in one batch with its
// `webhook_events` row, so a replay is a no-op.

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);

async function orderByPaymentIntent(env: Env, paymentIntent: string): Promise<OrderForRefund | null> {
  return env.DB.prepare("SELECT id, currency, total_minor, refunded_minor, stripe_payment_intent_id, gift_card_minor, gift_card_refunded_minor FROM orders WHERE brand_id = ? AND stripe_payment_intent_id = ?")
    .bind(getBrandId(env), paymentIntent)
    .first<OrderForRefund>();
}

// A refund or a dispute can arrive before the order it belongs to: Stripe retries a missed `checkout.session.completed` for days, and the owner may
// have refunded by then. It is noted in `webhook_events` (the payment may also not be ours, so refusing the event would only make Stripe retry it
// for nothing), and the order picks it up when it is made.
const early = (pi: string): string => `early:${pi}:`;
const noteEarly = (env: Env, event: StripeEvent, pi: string, what: string): D1PreparedStatement[] => [
  env.DB.prepare("INSERT INTO webhook_events (event_id, provider, event_type) VALUES (?, 'stripe', ?) ON CONFLICT (event_id) DO NOTHING").bind(`${early(pi)}${what}`, event.type),
];

/** What Stripe said about this payment before the order existed: why to review the order, and the statements that follow its insert. */
export async function earlyEvents(env: Env, order: { id: string; paymentIntent: string | null; currency: string; totalMinor: number }): Promise<{ reasons: string[]; statements: D1PreparedStatement[] }> {
  if (!order.paymentIntent) return { reasons: [], statements: [] };
  const from = early(order.paymentIntent);
  const notes = (await env.DB.prepare("SELECT event_id FROM webhook_events WHERE event_id >= ? AND event_id < ? LIMIT 100").bind(from, `${from.slice(0, -1)};`).all<{ event_id: string }>()).results.map((r) => r.event_id.slice(from.length).split(":"));
  const reasons: string[] = [];
  const statements: D1PreparedStatement[] = [];
  const refunds = notes.filter((n) => n[0] === "refund");
  const refunded = Math.min(order.totalMinor, Math.max(0, ...refunds.filter((n) => n[1] === order.currency).map((n) => Number(n[2]))));
  if (refunded > 0) {
    reasons.push(`Stripe had already refunded ${minorToDecimal(refunded, order.currency)} ${order.currency} when this order arrived`);
    statements.push(
      env.DB.prepare("INSERT INTO refunds (id, brand_id, order_id, amount_minor, currency, reason, status, actor) VALUES (?, ?, ?, ?, ?, 'external', 'succeeded', 'stripe')").bind(newId("ref"), getBrandId(env), order.id, refunded, order.currency),
      syncOrderStatement(env, order.id, "max", refunded),
    );
  } else if (refunds.length > 0) reasons.push("Stripe reported a refund before this order arrived: check it by hand");
  if (notes.some((n) => n[0] === "dispute")) {
    reasons.push("the payment was already disputed when this order arrived: respond in the Stripe Dashboard");
    statements.push(env.DB.prepare("UPDATE orders SET payment_status = 'disputed' WHERE brand_id = ? AND id = ? AND payment_status != 'refunded'").bind(getBrandId(env), order.id));
  }
  return { reasons, statements };
}

/** Holds an order for review and adds the reason to its note. */
const reviewStatement = (env: Env, orderId: string, why: string): D1PreparedStatement =>
  env.DB.prepare("UPDATE orders SET needs_review = 1, note = CASE WHEN note IS NULL OR note = '' THEN ? ELSE note || char(10) || ? END, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(`Needs review: ${why}`, `Needs review: ${why}`, getBrandId(env), orderId);

/** `charge.refunded`: Stripe's `amount_refunded` is the running total, so the update is absolute and safe to replay or reorder. */
export async function handleChargeRefunded(event: StripeEvent, env: Env): Promise<D1PreparedStatement[]> {
  const charge = event.data?.object ?? {};
  const pi = str(charge["payment_intent"]);
  const refunded = int(charge["amount_refunded"]);
  if (!pi || refunded === null) return [];
  const order = await orderByPaymentIntent(env, pi);
  if (!order) return noteEarly(env, event, pi, `refund:${(str(charge["currency"]) ?? "").toUpperCase()}:${refunded}`);
  const brandId = getBrandId(env);
  const currency = str(charge["currency"])?.toUpperCase();
  if (currency && currency !== order.currency) {
    return [
      env.DB.prepare("UPDATE orders SET needs_review = 1, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, order.id),
      env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'refund_synced', ?, 'stripe')").bind(
        newId("oev"), order.id, brandId, `Stripe reports a refund in ${currency} but the order is in ${order.currency}: check it by hand`,
      ),
    ];
  }
  const counted = `(SELECT COALESCE(SUM(amount_minor), 0) FROM refunds WHERE order_id = ? AND brand_id = ? AND (status = 'succeeded' OR (status = 'pending' AND stripe_refund_id IS NOT NULL)))`;
  const statements: D1PreparedStatement[] = [];
  // A refund made in the Stripe Dashboard has no row of ours: record the difference, unless one of OUR refunds is still being sent
  // (its row will account for the money when it completes).
  statements.push(
    env.DB.prepare(
      "INSERT INTO refunds (id, brand_id, order_id, amount_minor, currency, reason, status, actor) " +
        `SELECT ?, ?, ?, ? - ${counted}, ?, 'external', 'succeeded', 'stripe' WHERE ? - ${counted} > 0 ` +
        `AND NOT EXISTS (SELECT 1 FROM refunds WHERE order_id = ? AND brand_id = ? AND status = 'pending' AND stripe_refund_id IS NULL AND created_at > datetime('now', '${IN_FLIGHT_WINDOW}'))`,
    ).bind(newId("ref"), brandId, order.id, refunded, order.id, brandId, order.currency, refunded, order.id, brandId, order.id, brandId),
  );
  statements.push(syncOrderStatement(env, order.id, "max", Math.min(refunded, order.total_minor)));
  if (refunded > order.refunded_minor) {
    // Money of a sold gift card went back while the card can still be spent. Refunds made in this admin ask about it before they start.
    const open = (await env.DB.prepare("SELECT 1 AS ok FROM refunds WHERE brand_id = ? AND order_id = ? AND status = 'pending' AND stripe_refund_id IS NULL LIMIT 1").bind(brandId, order.id).first()) ? "" : await openSoldCards(env, order.id);
    if (open) statements.push(reviewStatement(env, order.id, open));
    statements.push(
      env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'refund_synced', ?, 'stripe')").bind(
        newId("oev"), order.id, brandId, `Stripe reports ${minorToDecimal(refunded, order.currency)} ${order.currency} refunded in total`,
      ),
      auditStatement(env, "stripe", "order.refund_synced", "orders", order.id, { amountRefundedMinor: refunded, eventId: event.id }),
    );
  }
  return statements;
}

/** `charge.dispute.created`: flag the order so nothing ships or exports until a human has looked at it. */
export async function handleDisputeCreated(event: StripeEvent, env: Env): Promise<D1PreparedStatement[]> {
  const dispute = event.data?.object ?? {};
  const pi = str(dispute["payment_intent"]);
  if (!pi) return [];
  const order = await orderByPaymentIntent(env, pi);
  if (!order) return noteEarly(env, event, pi, "dispute");
  const brandId = getBrandId(env);
  const reason = str(dispute["reason"]) ?? "unknown";
  const amount = int(dispute["amount"]);
  const dueBy = int((dispute["evidence_details"] as { due_by?: unknown } | undefined)?.due_by);
  const due = dueBy ? new Date(dueBy * 1000).toISOString().slice(0, 10) : null;
  const sold = await openSoldCards(env, order.id);
  const text = `Dispute opened (${reason})${amount !== null ? `, ${minorToDecimal(amount, order.currency)} ${order.currency}` : ""}${due ? `; evidence due ${due}` : ""}. Respond in the Stripe Dashboard.${sold ? ` ${sold}` : ""}`;
  return [
    env.DB.prepare(
      "UPDATE orders SET payment_status = CASE WHEN payment_status = 'refunded' THEN payment_status ELSE 'disputed' END, needs_review = 1, " +
        "note = CASE WHEN note IS NULL OR note = '' THEN ? ELSE note || char(10) || ? END, updated_at = datetime('now') WHERE brand_id = ? AND id = ?",
    ).bind(`Needs review: ${text}`, `Needs review: ${text}`, brandId, order.id),
    env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'dispute', ?, 'stripe')").bind(newId("oev"), order.id, brandId, text),
    auditStatement(env, "stripe", "order.dispute", "orders", order.id, { reason, amountMinor: amount, dueBy: due, eventId: event.id }),
  ];
}

/** `refund.failed`: a refund we counted did not go through (for example an expired or closed card). */
export async function handleRefundFailed(event: StripeEvent, env: Env): Promise<D1PreparedStatement[]> {
  const refund = event.data?.object ?? {};
  const stripeId = str(refund["id"]);
  if (!stripeId) return [];
  const brandId = getBrandId(env);
  const failure = str(refund["failure_reason"]) ?? "unknown reason";
  const ours = await env.DB.prepare("SELECT id, order_id, amount_minor FROM refunds WHERE brand_id = ? AND stripe_refund_id = ?").bind(brandId, stripeId).first<{ id: string; order_id: string; amount_minor: number }>();
  if (!ours) {
    const pi = str(refund["payment_intent"]);
    const order = pi ? await orderByPaymentIntent(env, pi) : null;
    if (!order) return [];
    return [
      env.DB.prepare("UPDATE orders SET needs_review = 1, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, order.id),
      env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'refund_failed', ?, 'stripe')").bind(newId("oev"), order.id, brandId, `A refund made outside this admin failed (${failure}): check the Stripe Dashboard`),
    ];
  }
  return [
    env.DB.prepare("UPDATE refunds SET status = 'failed' WHERE id = ? AND brand_id = ?").bind(ours.id, brandId),
    syncOrderStatement(env, ours.order_id, "exact"),
    env.DB.prepare("UPDATE orders SET needs_review = 1 WHERE brand_id = ? AND id = ?").bind(brandId, ours.order_id),
    env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'refund_failed', ?, 'stripe')").bind(newId("oev"), ours.order_id, brandId, `Refund ${stripeId} failed (${failure}); the refunded total was reduced`),
    auditStatement(env, "stripe", "order.refund_failed", "orders", ours.order_id, { stripeRefundId: stripeId, failure, eventId: event.id }),
  ];
}
