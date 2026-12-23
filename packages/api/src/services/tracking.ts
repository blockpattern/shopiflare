import { getBrandId } from "@shopiflare/shared";
import type { OrderPublicView } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { publicGiftCards } from "./gift-cards.ts";
import { publicDownloads } from "./order-files.ts";
import type { StoreBase } from "./storefront-context.ts";
import { countryName, mediaRef, toIso } from "./storefront-util.ts";

// Customer-facing order views: the confirmation page (looked up by Stripe session id, which only the buyer's browser
// holds), the order status page (looked up by the unguessable `orders.public_token`) and the tracking form (order
// reference + email). Nothing here returns the street address, phone number or email address: the public view carries
// city and country only, the first name, and a masked email.

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const SESSION_PATTERN = /^cs_[A-Za-z0-9_]{8,250}$/;

interface OrderRow {
  id: string;
  number: number;
  public_token: string | null;
  created_at: string;
  currency: string;
  subtotal_minor: number;
  total_minor: number;
  discount_minor: number;
  discount_code: string | null;
  gift_card_minor: number;
  customer_email: string;
  customer_name: string;
  ship_city: string;
  ship_country: string;
  fulfillment_status: string;
  payment_status: string;
  requires_shipping: number;
  tracking_number: string | null;
  tracking_carrier: string | null;
  shipped_at: string | null;
}

interface ItemRow {
  product_id: string;
  variant_id: string;
  requires_shipping: number;
  gift_card: number;
  product_title: string;
  variant_title: string;
  quantity: number;
  unit_price_minor: number;
  img_key: string | null;
  img_url: string | null;
  img_alt: string | null;
}

interface EventRow {
  type: string;
  created_at: string;
}

const ORDER_COLUMNS =
  "o.id, o.number, o.public_token, o.created_at, o.currency, o.subtotal_minor, o.total_minor, o.discount_minor, o.discount_code, o.gift_card_minor, o.customer_email, o.customer_name, o.ship_city, o.ship_country, o.fulfillment_status, o.payment_status, o.requires_shipping, o.tracking_number, o.tracking_carrier, o.shipped_at";

type Where = { sql: string; value: string };

async function loadOrder(env: Env, base: StoreBase, where: Where): Promise<OrderPublicView | null> {
  const brandId = getBrandId(env);
  const idOf = `(SELECT id FROM orders WHERE brand_id = ? AND ${where.sql})`;
  const img = (col: string): string => `(SELECT m.${col} FROM product_media m WHERE m.brand_id = oi.brand_id AND m.product_id = oi.product_id AND m.kind = 'image' ORDER BY m.sort_order, m.id LIMIT 1)`;
  const [orderRes, itemRes, eventRes] = await env.DB.batch([
    env.DB.prepare(`SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.brand_id = ? AND o.${where.sql}`).bind(brandId, where.value),
    env.DB.prepare(
      `SELECT oi.product_id, oi.variant_id, oi.requires_shipping, oi.gift_card, oi.product_title, oi.variant_title, oi.quantity, oi.unit_price_minor, ${img("r2_key")} AS img_key, ${img("external_url")} AS img_url, ${img("alt_text")} AS img_alt ` +
        `FROM order_items oi WHERE oi.brand_id = ? AND oi.order_id = ${idOf} ORDER BY oi.rowid LIMIT 100`,
    ).bind(brandId, brandId, where.value),
    env.DB.prepare(
      `SELECT type, created_at FROM order_events WHERE brand_id = ? AND order_id = ${idOf} AND type IN ('created','ordered','shipped','delivered','cancelled') ORDER BY created_at, id LIMIT 50`,
    ).bind(brandId, brandId, where.value),
  ]);
  const o = (orderRes as D1Result<OrderRow>).results[0];
  if (!o || !o.public_token) return null;
  const items = (itemRes as D1Result<ItemRow>).results;
  const view = toPublicView(base, o, items, (eventRes as D1Result<EventRow>).results);
  const digital = items.filter((i) => i.requires_shipping === 0 && i.gift_card !== 1);
  if (digital.length > 0) view.downloads = await publicDownloads(env, { id: o.id, public_token: o.public_token, payment_status: o.payment_status, fulfillment_status: o.fulfillment_status }, digital);
  if (items.some((i) => i.gift_card === 1)) view.giftCards = await publicGiftCards(env, o.id);
  if (o.requires_shipping === 0) {
    view.digitalOnly = true;
    // Nothing travels: no address, and no parcel steps unless the order was cancelled.
    view.shipTo = { city: "", country: "" };
    if (view.fulfillment !== "cancelled") view.timeline = [];
  }
  return view;
}

export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "";
  return `${email[0]}***${email.slice(at)}`;
}

export function referenceFor(prefix: string, number: number): string {
  return `${prefix}${number}`;
}

type Timeline = OrderPublicView["timeline"];

/** The Quest Log. Steps are derived from the fulfilment status only; we do not have carrier scan events. */
export function buildTimeline(status: string, createdAt: string, times: { ordered: string | null; shipped: string | null; delivered: string | null; cancelled: string | null }): Timeline {
  if (status === "cancelled") {
    return [
      { key: "ordered", label: "Ordered", done: true, current: false, at: createdAt },
      { key: "cancelled", label: "Cancelled", done: true, current: true, at: times.cancelled },
    ];
  }
  // How many steps are finished. The first unfinished step is the current one; "ordered" is always done (payment cleared).
  const doneCount = status === "delivered" ? 4 : status === "shipped" ? 3 : status === "ordered" ? 2 : 1;
  const steps: { key: string; label: string; at: string | null }[] = [
    { key: "ordered", label: "Ordered", at: createdAt },
    { key: "processing", label: "Processing", at: times.ordered },
    { key: "dispatched", label: "Dispatched", at: times.shipped },
    { key: "delivered", label: "Delivered", at: times.delivered },
  ];
  return steps.map((s, i) => ({ key: s.key, label: s.label, done: i < doneCount, current: i === doneCount, at: i < doneCount ? s.at : null }));
}

/**
 * Carrier link-out templates. A link is only produced for carriers whose URL format has been checked on the carrier's own
 * site. NONE are verified yet (VERIFY, docs/verify.md): until one is added here the page shows the number and carrier name only.
 * Candidates to check from official pages: Australia Post, USPS, Royal Mail, NZ Post, Cainiao, YunExpress, China Post.
 */
export const VERIFIED_CARRIER_TEMPLATES: Record<string, string> = {};

export function carrierTrackingUrl(carrier: string | null, trackingNumber: string | null): string | null {
  if (!carrier || !trackingNumber) return null;
  const key = carrier.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const template = VERIFIED_CARRIER_TEMPLATES[key];
  if (!template || !template.startsWith("https://") || !template.includes("{number}")) return null;
  return template.replace("{number}", encodeURIComponent(trackingNumber.trim()));
}

function toPublicView(base: StoreBase, o: OrderRow, items: ItemRow[], events: EventRow[]): OrderPublicView {
  const firstAt = (type: string): string | null => {
    const e = events.find((x) => x.type === type);
    return e ? toIso(e.created_at) : null;
  };
  const createdAt = toIso(o.created_at);
  const tracking = o.tracking_number ? { number: o.tracking_number, carrier: o.tracking_carrier, url: carrierTrackingUrl(o.tracking_carrier, o.tracking_number) } : null;
  const status = (["unfulfilled", "exported", "ordered", "shipped", "delivered", "cancelled"] as const).find((s) => s === o.fulfillment_status) ?? "unfulfilled";
  const adjustments = orderAdjustments(o);
  const first = o.customer_name.trim().split(/\s+/)[0] ?? "";
  return {
    number: o.number,
    reference: referenceFor(base.brand.orderPrefix, o.number),
    token: o.public_token!,
    createdAt,
    currency: o.currency,
    subtotalMinor: o.subtotal_minor,
    totalMinor: o.total_minor,
    customerFirstName: first,
    emailMasked: maskEmail(o.customer_email),
    shipTo: { city: o.ship_city, country: countryName(o.ship_country) },
    items: items.map((i) => ({
      title: i.product_title,
      variantTitle: i.variant_title === "Default" ? "" : i.variant_title,
      quantity: i.quantity,
      unitPriceMinor: i.unit_price_minor,
      image: i.img_key || i.img_url ? mediaRef(i.img_key, i.img_url, i.img_alt, i.product_title) : null,
    })),
    fulfillment: status,
    timeline: buildTimeline(status, createdAt, {
      ordered: firstAt("ordered"),
      shipped: toIso(o.shipped_at) || firstAt("shipped"),
      delivered: firstAt("delivered"),
      cancelled: firstAt("cancelled"),
    }),
    tracking,
    ...(adjustments.length > 0 ? { adjustments } : {}),
  };
}

/** What came off an order's subtotal, for its page and its email. */
export function orderAdjustments(o: { discount_minor: number; discount_code: string | null; gift_card_minor: number }): NonNullable<OrderPublicView["adjustments"]> {
  return [
    ...(o.discount_minor > 0 ? [{ label: `Discount${o.discount_code ? ` (${o.discount_code})` : ""}`, amountMinor: -o.discount_minor }] : []),
    ...(o.gift_card_minor > 0 ? [{ label: "Paid with gift card", amountMinor: -o.gift_card_minor }] : []),
  ];
}

export async function getOrderByToken(env: Env, base: StoreBase, token: string): Promise<OrderPublicView | null> {
  if (!TOKEN_PATTERN.test(token)) return null;
  return loadOrder(env, base, { sql: "public_token = ?", value: token });
}

export async function getOrderBySession(env: Env, base: StoreBase, sessionId: string): Promise<OrderPublicView | null> {
  if (!SESSION_PATTERN.test(sessionId)) return null;
  return loadOrder(env, base, { sql: "stripe_session_id = ?", value: sessionId });
}

/** What `/api/order-status` and the confirmation page poll. Never PII. */
export type OrderStatus = { state: "paid"; reference: string; token: string } | { state: "pending" } | { state: "not_found" };

export async function getOrderStatus(env: Env, base: StoreBase, sessionId: string | null): Promise<OrderStatus> {
  if (!sessionId || !SESSION_PATTERN.test(sessionId)) return { state: "not_found" };
  const row = await env.DB.prepare("SELECT number, public_token FROM orders WHERE brand_id = ? AND stripe_session_id = ?").bind(getBrandId(env), sessionId).first<{ number: number; public_token: string | null }>();
  // No order yet: the webhook may simply not have arrived. The caller polls.
  if (!row || !row.public_token) return { state: "pending" };
  return { state: "paid", reference: referenceFor(base.brand.orderPrefix, row.number), token: row.public_token };
}

/** "PFX-1001", "pfx-1001", "#1001" and "1001" all mean number 1001 (the brand prefix is optional). Null when it is not an order number. */
export function parseOrderReference(raw: string, prefix: string): number | null {
  let t = raw.trim().replace(/^#/, "");
  if (prefix && t.toLowerCase().startsWith(prefix.toLowerCase())) t = t.slice(prefix.length);
  t = t.replace(/^#/, "").trim();
  if (!/^[0-9]{1,9}$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * Reference + email -> the order's public token, or null. The caller must answer a miss and a mismatch identically
 * (never reveal which of the two was wrong). Uses UNIQUE(brand_id, number).
 */
export async function lookupOrderToken(env: Env, base: StoreBase, reference: string, email: string): Promise<string | null> {
  const number = parseOrderReference(reference, base.brand.orderPrefix);
  const mail = email.trim();
  if (number === null || mail === "" || mail.length > 254) return null;
  const row = await env.DB.prepare("SELECT public_token FROM orders WHERE brand_id = ? AND number = ? AND customer_email = ? COLLATE NOCASE")
    .bind(getBrandId(env), number, mail)
    .first<{ public_token: string | null }>();
  return row?.public_token ?? null;
}
