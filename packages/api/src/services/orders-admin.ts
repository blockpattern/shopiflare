import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { orderGiftCards } from "./gift-cards.ts";
import { orderFilesView } from "./order-files.ts";
import { retakeStatements, returnStatements } from "./stock.ts";
import { SOURCE_SELECT, toSourceView } from "./pricing-admin.ts";

// Admin order operations. Service functions only: the HTTP routes (behind Cloudflare Access) and the future MCP
// server are thin wrappers over these. Every mutation is zod-validated and writes `order_events` and `audit_log`.

export const FULFILLMENT_STATES = ["unfulfilled", "exported", "ordered", "shipped", "delivered", "cancelled"] as const;
export type FulfillmentState = (typeof FULFILLMENT_STATES)[number];

// Forward order of the happy path. `cancelled` sits outside it.
const RANK: Record<Exclude<FulfillmentState, "cancelled">, number> = { unfulfilled: 0, exported: 1, ordered: 2, shipped: 3, delivered: 4 };

export class OrderError extends Error {
  constructor(
    readonly code: "not_found" | "invalid_input" | "invalid_transition" | "conflict" | "tracking_required",
    message: string,
  ) {
    super(message);
  }
}

export function isAllowedTransition(from: FulfillmentState, to: FulfillmentState, allowBackward: boolean): boolean {
  if (from === to) return false;
  if (to === "cancelled") return from !== "delivered" || allowBackward;
  if (from === "cancelled") return allowBackward; // reviving a cancelled order is a backward move
  return RANK[to] > RANK[from] || allowBackward;
}

const ListSchema = z.object({
  status: z.enum(FULFILLMENT_STATES).optional(),
  needsReview: z.boolean().optional(),
  /** Keyset cursor: return orders with a number lower than this. */
  cursor: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export interface OrderSummary {
  id: string;
  number: number;
  customer_name: string;
  customer_email: string;
  ship_country: string;
  currency: string;
  total_minor: number;
  payment_status: string;
  fulfillment_status: string;
  needs_review: number;
  created_at: string;
}

export async function listOrders(env: Env, rawInput: unknown): Promise<{ orders: OrderSummary[]; nextCursor: number | null }> {
  const input = ListSchema.parse(rawInput ?? {});
  const brandId = getBrandId(env);
  const where = ["brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.status) {
    where.push("fulfillment_status = ?");
    params.push(input.status);
  }
  if (input.needsReview !== undefined) {
    where.push("needs_review = ?");
    params.push(input.needsReview ? 1 : 0);
  }
  if (input.cursor !== undefined) {
    where.push("number < ?");
    params.push(input.cursor);
  }
  const rows = (
    await env.DB.prepare(
      "SELECT id, number, customer_name, customer_email, ship_country, currency, total_minor, payment_status, fulfillment_status, needs_review, created_at " +
        `FROM orders WHERE ${where.join(" AND ")} ORDER BY number DESC LIMIT ?`,
    )
      .bind(...params, input.limit + 1)
      .all<OrderSummary>()
  ).results;
  const page = rows.slice(0, input.limit);
  return { orders: page, nextCursor: rows.length > input.limit ? page[page.length - 1]!.number : null };
}

export interface OrderItemSupplier {
  sourceId: string;
  supplierName: string;
  supplierKind: string;
  supplierUrl: string | null;
  supplierSku: string | null;
  dsersProductId: string | null;
  dsersState: string | null;
}

/**
 * Order detail. `order` and `items` are the raw rows (snake_case) plus these additive camelCase fields (docs/notes/dsers-surfacing-plan.md):
 * order.exportBatch ({ id, kind, fileName, createdAt } | null, from export_batch_id) and, per item, `supplier` (the variant's CURRENT primary
 * source, lowest priority, any supplier kind; null when the variant is gone or has no source) and `supplierSkuAtPurchase` (the snapshot).
 * `files` is there only when the order has a digital item: what it may download, and the titles of items with nothing to download.
 * `giftCards` is there only when the order was paid with one or bought one: { used, sold }, with last characters, never codes.
 * Seven queries at most (order, items, events, batch, sources, files), all brand-scoped; sources come in one set-based query.
 */
export async function getOrder(env: Env, orderId: string, who: { owner: boolean } = { owner: true }) {
  const brandId = getBrandId(env);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE brand_id = ? AND id = ?").bind(brandId, orderId).first<Record<string, unknown>>();
  if (!order) throw new OrderError("not_found", "order not found");
  const [itemRows, events] = await Promise.all([
    env.DB.prepare("SELECT * FROM order_items WHERE order_id = ? AND brand_id = ?").bind(orderId, brandId).all<Record<string, unknown>>(),
    env.DB.prepare("SELECT type, message, actor, created_at FROM order_events WHERE order_id = ? AND brand_id = ? ORDER BY created_at DESC, id LIMIT 200")
      .bind(orderId, brandId)
      .all<Record<string, unknown>>(),
  ]);
  const batchId = typeof order["export_batch_id"] === "string" ? order["export_batch_id"] : null;
  const variantIds = [...new Set(itemRows.results.map((i) => i["variant_id"]).filter((v): v is string => typeof v === "string"))];
  const [batch, sources] = await Promise.all([
    batchId
      ? env.DB.prepare("SELECT id, kind, file_name, created_at FROM export_batches WHERE brand_id = ? AND id = ?").bind(brandId, batchId).first<{ id: string; kind: string; file_name: string | null; created_at: string }>()
      : Promise.resolve(null),
    variantIds.length > 0
      ? env.DB.prepare(`${SOURCE_SELECT} WHERE s.brand_id = ? AND s.variant_id IN (SELECT value FROM json_each(?)) ORDER BY s.priority, s.id LIMIT 500`)
          .bind(brandId, JSON.stringify(variantIds))
          .all<Parameters<typeof toSourceView>[0]>()
      : Promise.resolve({ results: [] as Parameters<typeof toSourceView>[0][] }),
  ]);
  const primary = new Map<string, OrderItemSupplier>();
  for (const row of sources.results) {
    if (primary.has(row.variant_id)) continue; // ordered by priority, id: the first row per variant is the primary source
    const v = toSourceView(row);
    primary.set(row.variant_id, {
      sourceId: v.id, supplierName: v.supplierName, supplierKind: v.supplierKind, supplierUrl: v.supplierUrl, supplierSku: v.supplierSku, dsersProductId: v.dsersProductId, dsersState: v.dsersState,
    });
  }
  const items = itemRows.results.map((i) => ({
    ...i,
    supplierSkuAtPurchase: typeof i["supplier_sku"] === "string" ? i["supplier_sku"] : null,
    supplier: (typeof i["variant_id"] === "string" ? primary.get(i["variant_id"]) : undefined) ?? null,
  }));
  const digital = itemRows.results.filter((i) => i["requires_shipping"] === 0 && i["gift_card"] !== 1) as unknown as { product_id: string; variant_id: string; product_title: string }[];
  const files = digital.length > 0 ? await orderFilesView(env, order as unknown as Parameters<typeof orderFilesView>[1], digital) : null;
  const giftCards = Number(order["gift_card_minor"]) > 0 || itemRows.results.some((i) => i["gift_card"] === 1) ? await orderGiftCards(env, orderId) : null;
  return {
    ...(files ? { files } : {}),
    ...(giftCards ? { giftCards } : {}),
    // These two open the customer's own order page, which shows gift card codes. Codes are money, so on such an order only the owner gets them.
    order: { ...order, ...(!who.owner && itemRows.results.some((i) => i["gift_card"] === 1) ? { public_token: null, stripe_session_id: null } : {}), exportBatch: batch ? { id: batch.id, kind: batch.kind, fileName: batch.file_name, createdAt: batch.created_at } : null },
    items,
    events: events.results,
  };
}

const TransitionSchema = z
  .object({
    actor: z.string().min(1).max(100),
    orderId: z.string().min(1).max(100),
    to: z.enum(FULFILLMENT_STATES),
    trackingNumber: z.string().trim().min(1).max(100).optional(),
    trackingCarrier: z.string().trim().min(1).max(100).optional(),
    note: z.string().trim().max(500).optional(),
    /** The route sets this only for owners (spec 8.6: backward moves need an owner and are logged). */
    allowBackward: z.boolean().default(false),
    /** With `to: "cancelled"`: the items go back on the stock count (services/stock.ts). */
    restock: z.boolean().default(false),
  })
  .strict();

/** Moves an order along the fulfilment state machine. Guarded so two simultaneous edits cannot both apply. */
export async function transitionOrder(env: Env, rawInput: unknown): Promise<{ from: FulfillmentState; to: FulfillmentState }> {
  const parsed = TransitionSchema.safeParse(rawInput);
  if (!parsed.success) throw new OrderError("invalid_input", parsed.error.issues.map((i) => i.message).join("; "));
  const input = parsed.data;
  const brandId = getBrandId(env);

  const current = await env.DB.prepare("SELECT fulfillment_status, tracking_number, requires_shipping FROM orders WHERE brand_id = ? AND id = ?")
    .bind(brandId, input.orderId)
    .first<{ fulfillment_status: FulfillmentState; tracking_number: string | null; requires_shipping: number }>();
  if (!current) throw new OrderError("not_found", "order not found");
  const from = current.fulfillment_status;

  // An order of files has nothing to send, so it is delivered or cancelled and never in between.
  if (current.requires_shipping === 0 && input.to !== "delivered" && input.to !== "cancelled") {
    throw new OrderError("invalid_transition", "this order has only files, so there is nothing to send");
  }
  if (!isAllowedTransition(from, input.to, input.allowBackward)) {
    throw new OrderError("invalid_transition", `cannot move an order from ${from} to ${input.to}`);
  }
  if (input.to === "shipped" && !input.trackingNumber && !current.tracking_number) {
    throw new OrderError("tracking_required", "a tracking number is required to mark an order shipped");
  }

  const backward = input.to !== "cancelled" && from !== "cancelled" && RANK[input.to as keyof typeof RANK] < RANK[from as keyof typeof RANK];
  const message =
    `Status ${from} → ${input.to}` +
    (backward || (from === "cancelled" && input.to !== "cancelled") ? " (backward move)" : "") +
    (input.trackingNumber ? `; tracking ${input.trackingNumber}${input.trackingCarrier ? ` (${input.trackingCarrier})` : ""}` : "") +
    (input.note ? `; ${input.note}` : "");

  // The event and audit rows are inserted only if the order is still in `from`; the UPDATE is guarded the same way.
  const stillFrom = "WHERE EXISTS (SELECT 1 FROM orders WHERE brand_id = ? AND id = ? AND fulfillment_status = ?)";
  // Before the change of status, and only while the order is still in `from`.
  const move = { orderId: input.orderId, actor: input.actor, op: `move:${crypto.randomUUID()}` };
  const stock = input.to === "cancelled" ? (input.restock ? await returnStatements(env, { ...move, status: from }) : []) : from === "cancelled" ? await retakeStatements(env, move) : [];
  await env.DB.batch([
    ...stock,
    env.DB.prepare(`INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT ?, ?, ?, ?, ?, ? ${stillFrom}`).bind(
      `oev_${crypto.randomUUID()}`, input.orderId, brandId, input.to, message, input.actor, brandId, input.orderId, from,
    ),
    env.DB.prepare(
      `INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) SELECT ?, ?, ?, 'order.transition', 'orders', ?, ? ${stillFrom}`,
    ).bind(
      `aud_${crypto.randomUUID()}`, brandId, input.actor, input.orderId,
      JSON.stringify({ from, to: input.to, backward, trackingNumber: input.trackingNumber ?? null }),
      brandId, input.orderId, from,
    ),
    env.DB.prepare(
      "UPDATE orders SET fulfillment_status = ?, " +
        "tracking_number = COALESCE(?, tracking_number), tracking_carrier = COALESCE(?, tracking_carrier), " +
        "shipped_at = CASE WHEN ? = 'shipped' THEN datetime('now') ELSE shipped_at END, updated_at = datetime('now') " +
        "WHERE brand_id = ? AND id = ? AND fulfillment_status = ?",
    ).bind(input.to, input.trackingNumber ?? null, input.trackingCarrier ?? null, input.to, brandId, input.orderId, from),
  ]);

  const after = await env.DB.prepare("SELECT fulfillment_status FROM orders WHERE brand_id = ? AND id = ?").bind(brandId, input.orderId).first<{ fulfillment_status: string }>();
  if (after?.fulfillment_status !== input.to) throw new OrderError("conflict", "the order changed while you were editing it; reload and try again");
  return { from, to: input.to };
}

const ReviewSchema = z.object({ actor: z.string().min(1).max(100), orderId: z.string().min(1).max(100), note: z.string().trim().min(1).max(500) }).strict();

/** Clears the needs_review flag after a human has checked the order. A note saying what was checked is required. */
export async function resolveReview(env: Env, rawInput: unknown): Promise<void> {
  const parsed = ReviewSchema.safeParse(rawInput);
  if (!parsed.success) throw new OrderError("invalid_input", parsed.error.issues.map((i) => i.message).join("; "));
  const input = parsed.data;
  const brandId = getBrandId(env);
  const order = await env.DB.prepare("SELECT needs_review FROM orders WHERE brand_id = ? AND id = ?").bind(brandId, input.orderId).first<{ needs_review: number }>();
  if (!order) throw new OrderError("not_found", "order not found");
  if (order.needs_review !== 1) throw new OrderError("invalid_input", "order is not flagged for review");
  await env.DB.batch([
    env.DB.prepare("UPDATE orders SET needs_review = 0, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, input.orderId),
    env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'review_resolved', ?, ?)").bind(
      `oev_${crypto.randomUUID()}`, input.orderId, brandId, `Review cleared: ${input.note}`, input.actor,
    ),
    env.DB.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) VALUES (?, ?, ?, 'order.review_resolved', 'orders', ?, ?)").bind(
      `aud_${crypto.randomUUID()}`, brandId, input.actor, input.orderId, JSON.stringify({ note: input.note }),
    ),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------- shipping edit

const opt = (max: number) => z.string().trim().max(max).nullable().optional();
const ShippingEditSchema = z
  .object({
    actor: z.string().min(1).max(100),
    orderId: z.string().min(1).max(100),
    phone: opt(40),
    line1: z.string().trim().min(1).max(200).optional(),
    line2: opt(200),
    city: z.string().trim().min(1).max(100).optional(),
    state: opt(100),
    postalCode: z.string().trim().min(1).max(20).optional(),
    country: z.string().regex(/^[A-Z]{2}$/, "country must be a 2-letter upper-case code").optional(),
  })
  .strict();

export interface ShippingView {
  orderId: string;
  phone: string | null;
  line1: string;
  line2: string | null;
  city: string;
  state: string | null;
  postalCode: string;
  country: string;
  fulfillmentStatus: string;
  /** Names of the fields this call changed (empty when nothing differed). */
  changed: string[];
  /** Plain-language caution when the order has already left for the supplier, else null. */
  warning: string | null;
}

// Field name in the request, column in `orders`.
const SHIPPING_FIELDS = [
  ["phone", "customer_phone"], ["line1", "ship_line1"], ["line2", "ship_line2"], ["city", "ship_city"], ["state", "ship_state"],
  ["postalCode", "ship_postal_code"], ["country", "ship_country"],
] as const;
type ShippingRow = Record<(typeof SHIPPING_FIELDS)[number][1] | "fulfillment_status", string | null>;
const NO_EDIT_STATES = new Set(["shipped", "delivered", "cancelled"]);

function shippingView(orderId: string, row: ShippingRow, changed: string[]): ShippingView {
  const status = row.fulfillment_status ?? "";
  return {
    orderId,
    phone: row.customer_phone, line1: row.ship_line1 ?? "", line2: row.ship_line2, city: row.ship_city ?? "", state: row.ship_state,
    postalCode: row.ship_postal_code ?? "", country: row.ship_country ?? "", fulfillmentStatus: status, changed,
    warning:
      status === "ordered" ? "This order was already placed in DSers. Change the address there too; this edit does not reach DSers."
      : status === "exported" ? "This order was already sent to DSers. Download the file again (Batches) so the corrected address is used, unless you have uploaded it already."
      : null,
  };
}

/**
 * Edits the delivery address and phone of an order that has not shipped. Only the fields given are touched; empty phone, line2 and state
 * become null. Refused for shipped, delivered and cancelled orders. The event and audit rows name the FIELDS that changed, never their
 * values (an address is personal data). Guarded by the status read first, so a transition made in between cannot be overwritten.
 */
export async function editOrderShipping(env: Env, rawInput: unknown): Promise<ShippingView> {
  const parsed = ShippingEditSchema.safeParse(rawInput);
  if (!parsed.success) throw new OrderError("invalid_input", parsed.error.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ` : "") + i.message).join("; "));
  const input = parsed.data;
  const brandId = getBrandId(env);

  const given = SHIPPING_FIELDS.filter(([name]) => input[name] !== undefined);
  if (given.length === 0) throw new OrderError("invalid_input", "no shipping fields to change");

  const current = await env.DB.prepare(
    "SELECT fulfillment_status, customer_phone, ship_line1, ship_line2, ship_city, ship_state, ship_postal_code, ship_country FROM orders WHERE brand_id = ? AND id = ?",
  ).bind(brandId, input.orderId).first<ShippingRow>();
  if (!current) throw new OrderError("not_found", "order not found");
  if (NO_EDIT_STATES.has(current.fulfillment_status ?? "")) {
    throw new OrderError("conflict", `this order is ${current.fulfillment_status}, so its shipping details cannot be edited`);
  }

  const changes: { name: string; column: string; value: string | null; kind: string }[] = [];
  for (const [name, column] of given) {
    const raw = input[name] as string | null | undefined;
    const next = raw === undefined || raw === null || raw === "" ? null : raw;
    if ((name === "line1" || name === "city" || name === "postalCode" || name === "country") && next === null) throw new OrderError("invalid_input", `${name} cannot be empty`);
    const before = current[column] ?? null;
    if (before === next) continue;
    changes.push({ name, column, value: next, kind: before === null ? "added" : next === null ? "removed" : "changed" });
  }
  if (changes.length === 0) return shippingView(input.orderId, current, []);

  const names = changes.map((c) => c.name);
  const summary = changes.map((c) => `${c.name} ${c.kind}`).join(", ");
  const sameStatus = "WHERE EXISTS (SELECT 1 FROM orders WHERE brand_id = ? AND id = ? AND fulfillment_status = ?)";
  const status = current.fulfillment_status;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT ?, ?, ?, 'shipping_edited', ?, ? ${sameStatus}`).bind(
      `oev_${crypto.randomUUID()}`, input.orderId, brandId, `Shipping details edited (values not logged): ${summary}`, input.actor, brandId, input.orderId, status,
    ),
    env.DB.prepare(`INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) SELECT ?, ?, ?, 'order.shipping_edit', 'orders', ?, ? ${sameStatus}`).bind(
      `aud_${crypto.randomUUID()}`, brandId, input.actor, input.orderId, JSON.stringify({ fields: names }), brandId, input.orderId, status,
    ),
    env.DB.prepare(`UPDATE orders SET ${changes.map((c) => `${c.column} = ?`).join(", ")}, updated_at = datetime('now') WHERE brand_id = ? AND id = ? AND fulfillment_status = ?`).bind(
      ...changes.map((c) => c.value), brandId, input.orderId, status,
    ),
  ]);

  const after = await env.DB.prepare(
    "SELECT fulfillment_status, customer_phone, ship_line1, ship_line2, ship_city, ship_state, ship_postal_code, ship_country FROM orders WHERE brand_id = ? AND id = ?",
  ).bind(brandId, input.orderId).first<ShippingRow>();
  if (!after || changes.some((c) => (after[c.column as keyof ShippingRow] ?? null) !== c.value)) {
    throw new OrderError("conflict", "the order changed while you were editing it; reload and try again");
  }
  return shippingView(input.orderId, after, names);
}
