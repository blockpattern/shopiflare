import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { type DecodedCart, decodeCartMetadata } from "../stripe/cart-metadata.ts";
import type { StripeEvent } from "../stripe/webhook.ts";
import { codesPlan } from "./checkout-codes.ts";
import { queueEmailStatement } from "./email.ts";
import { soldCards } from "./gift-cards.ts";
import { deliveredStatement, orderFilesPlan } from "./order-files.ts";
import { earlyEvents } from "./refunds.ts";
import { saleStatements } from "./stock.ts";

// Turns a paid Checkout Session into an order. Called from the webhook for `checkout.session.completed` and
// `checkout.session.async_payment_succeeded`; returns the D1 statements for the webhook to run in ONE batch together
// with its `webhook_events` row, so the order and the "seen" marker commit or roll back together.
//
// Stripe's fulfillment guide (https://docs.stripe.com/checkout/fulfillment, checked 2026-11-30) says the fulfilment
// function must cope with being called several times, possibly at once, for the same session; it must check
// `payment_status` (anything other than `unpaid` is fulfillable); and it names the two events above.
// Idempotency here has two layers: (1) we look the session up by `orders.stripe_session_id` and emit nothing if it
// exists, (2) that column is UNIQUE, so a concurrent duplicate fails the batch and the retry lands on layer 1.
//
// Field names read from the Checkout Session object (reference checked 2026-11-30): id, payment_status,
// payment_intent, currency (lowercase), amount_subtotal, amount_total, metadata, customer_details.{email,name,phone,
// address.{line1,line2,city,state,postal_code,country}}, collected_information.shipping_details.{name,address.*}.
// A top-level `shipping_details` is also shown (null) in the reference example, so we fall back to it.
// VERIFY against a real test-mode event: which of the two shipping locations is populated at our endpoint's API version.


interface Address {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
}

interface CheckoutSessionObject {
  id?: unknown;
  payment_status?: unknown;
  payment_intent?: unknown;
  currency?: unknown;
  amount_subtotal?: unknown;
  amount_total?: unknown;
  metadata?: unknown;
  customer_details?: { email?: string | null; name?: string | null; phone?: string | null; address?: Address | null } | null;
  collected_information?: { shipping_details?: { name?: string | null; address?: Address | null } | null } | null;
  shipping_details?: { name?: string | null; address?: Address | null } | null;
}

interface VariantRow {
  id: string;
  product_id: string;
  sku: string;
  title: string;
  product_title: string;
  requires_shipping: number;
  counted: number;
  gift_card: number;
}

interface SourceRow {
  variant_id: string;
  supplier_sku: string | null;
  unit_cost_usd_minor: number;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function int(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) ? v : null;
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

function parseCountries(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((c): c is string => typeof c === "string") : [];
  } catch {
    return [];
  }
}

interface Item {
  v: VariantRow;
  quantity: number;
  unitMinor: number;
  supplierSku: string | null;
  costUsd: number | null;
}

/** The cart joined to the catalogue as it is now, and what is wrong with it. */
async function loadItems(env: Env, brandId: number, cart: DecodedCart | null, subtotal: number | null): Promise<{ items: Item[]; itemReasons: string[] }> {
  const items: Item[] = [];
  const reasons: string[] = [];
  if (!cart) {
    reasons.push("cart metadata missing or unreadable; items must be added by hand");
  } else {
    const ids = cart.lines.map((l) => l.variantId);
    const variants = (
      await env.DB.prepare(
        "SELECT v.id, v.product_id, v.sku, v.title, p.title AS product_title, p.requires_shipping, p.gift_card, v.stock_count IS NOT NULL AS counted " +
          "FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id " +
          `WHERE v.brand_id = ? AND v.id IN (${placeholders(ids.length)})`,
      )
        .bind(brandId, ...ids)
        .all<VariantRow>()
    ).results;
    const sources = (
      await env.DB.prepare(
        "SELECT variant_id, supplier_sku, unit_cost_usd_minor FROM variant_sources " +
          `WHERE brand_id = ? AND variant_id IN (${placeholders(ids.length)}) ORDER BY priority, id`,
      )
        .bind(brandId, ...ids)
        .all<SourceRow>()
    ).results;
    const primary = new Map<string, SourceRow>();
    for (const s of sources) if (!primary.has(s.variant_id)) primary.set(s.variant_id, s);
    const byId = new Map(variants.map((v) => [v.id, v]));

    let lineTotal = 0;
    for (const line of cart.lines) {
      const v = byId.get(line.variantId);
      if (!v) {
        reasons.push(`variant ${line.variantId} no longer exists`);
        continue;
      }
      const src = primary.get(line.variantId);
      if (!src && v.requires_shipping === 1 && v.counted !== 1) reasons.push(`variant ${line.variantId} has no supplier source`); // what the owner has in stock needs none
      items.push({ v, quantity: line.quantity, unitMinor: line.unitMinor, supplierSku: src?.supplier_sku ?? null, costUsd: src && src.unit_cost_usd_minor > 0 ? src.unit_cost_usd_minor : null }); // unit cost 0 = "cost not set", not a free item
      lineTotal += line.quantity * line.unitMinor;
    }
    // Stripe computed amount_subtotal from the amounts we sent; if our own sum disagrees, something is off.
    if (subtotal !== null && lineTotal !== subtotal) reasons.push(`cart sums to ${lineTotal} but Stripe subtotal is ${subtotal}`);
  }
  return { items, itemReasons: reasons };
}

/** The handler registered for both completion events. */
export async function handleCheckoutPaid(event: StripeEvent, env: Env): Promise<D1PreparedStatement[]> {
  const session = (event.data?.object ?? {}) as CheckoutSessionObject;
  const sessionId = str(session.id);
  if (!sessionId) throw new Error("checkout event has no session id");

  // Delayed payment methods complete the session as `unpaid`; the money arrives with a later
  // `checkout.session.async_payment_succeeded` event, which comes back through this same function.
  // A free session (a code that covers everything) has nothing left to pay, whatever its status is called.
  if (session.payment_status === "unpaid" && !(event.type === "checkout.session.completed" && session.amount_total === 0)) return [];

  const brandId = getBrandId(env);

  const existing = await env.DB.prepare("SELECT id FROM orders WHERE brand_id = ? AND stripe_session_id = ?")
    .bind(brandId, sessionId)
    .first<{ id: string }>();
  if (existing) return [];

  const cart = decodeCartMetadata(session.metadata);
  if (cart && cart.brandId !== brandId) {
    // Another install sharing this Stripe account. Not ours to record.
    console.warn(`orders: session ${sessionId} belongs to brand ${cart.brandId}, this install is ${brandId}; ignored`);
    return [];
  }

  const reasons: string[] = [];
  const currency = (str(session.currency) ?? "").toUpperCase();
  const subtotal = int(session.amount_subtotal);
  const total = int(session.amount_total);
  if (!currency) reasons.push("no currency on the session");
  if (subtotal === null || total === null) reasons.push("no amounts on the session");

  const brand = await env.DB.prepare("SELECT order_prefix, allowed_countries FROM brands WHERE id = ?")
    .bind(brandId)
    .first<{ order_prefix: string; allowed_countries: string }>();
  if (!brand) throw new Error(`brand ${brandId} not found`);

  // Line items from the cart we put in metadata, joined to current catalogue rows for snapshots.
  const { items, itemReasons } = await loadItems(env, brandId, cart, subtotal);
  // Only files: nothing is posted, so no address was asked for (services/checkout.ts). An item we cannot find counts as posted.
  const digitalItems = items.filter((i) => i.v.requires_shipping === 0);
  const digitalOnly = cart !== null && items.length === cart.lines.length && digitalItems.length === items.length && items.length > 0;

  // Customer and shipping details. A paid order is never dropped for missing details; it is flagged instead.
  const shipping = session.collected_information?.shipping_details ?? session.shipping_details ?? null;
  const addr = shipping?.address ?? session.customer_details?.address ?? null;
  const email = str(session.customer_details?.email);
  const name = str(shipping?.name) ?? str(session.customer_details?.name);
  if (!email) reasons.push("no customer email");
  if (!name && !digitalOnly) reasons.push("no customer name");
  // For files the only address is the one that came with the card. Its country decides whether we sell there; the street is nobody's business.
  const line1 = digitalOnly ? null : str(addr?.line1);
  const city = digitalOnly ? null : str(addr?.city);
  const postal = str(addr?.postal_code);
  const country = str(addr?.country)?.toUpperCase() ?? null;
  if (!digitalOnly && (!line1 || !city || !postal || !country)) reasons.push("incomplete shipping address");
  if (country && !parseCountries(brand.allowed_countries).includes(country)) reasons.push(`${digitalOnly ? "billing" : "ship"} country ${country} is not allowed`);
  reasons.push(...itemReasons);

  // Analytics attribution: `an_sid` is the visit that started this checkout (set in services/checkout.ts). It only counts when that visit
  // still exists (it may have been sampled out, or deleted by retention); the order is created either way.
  let analyticsSessionId: string | null = null;
  const rawSid = (typeof session.metadata === "object" && session.metadata !== null ? (session.metadata as Record<string, unknown>)["an_sid"] : null) ?? null;
  if (typeof rawSid === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(rawSid)) {
    const hit = await env.DB.prepare("SELECT id FROM an_sessions WHERE brand_id = ? AND id = ?").bind(brandId, rawSid).first<{ id: string }>();
    analyticsSessionId = hit?.id ?? null;
  }

  // What the customer may download, written with the order below.
  const orderId = `ord_${crypto.randomUUID()}`;
  const files = await orderFilesPlan(env, orderId, digitalItems.filter((i) => i.v.gift_card !== 1).map((i) => ({ productId: i.v.product_id, variantId: i.v.id, title: i.v.product_title })));
  for (const title of files.missing) reasons.push(`"${title}" has no file to download: add one to the product, then send the files from this order`);

  const paymentIntent = typeof session.payment_intent === "string" ? session.payment_intent : null;
  const before = await earlyEvents(env, { id: orderId, paymentIntent, currency, totalMinor: total ?? 0 });
  reasons.push(...before.reasons);
  const codes = await codesPlan(env, { id: orderId, metadata: session.metadata, currency, subtotalMinor: subtotal, totalMinor: total, email });
  reasons.push(...codes.reasons);
  // A gift card is money: none is handed out while Stripe says that this payment went back or is disputed.
  const gifts = soldCards(env, { id: orderId, currency, active: before.reasons.length === 0 }, items.filter((i) => i.v.gift_card === 1));
  const needsReview = reasons.length > 0 ? 1 : 0;
  const note = needsReview ? `Needs review: ${reasons.join("; ")}` : null;

  const statements: D1PreparedStatement[] = [];
  statements.push(
    env.DB.prepare(
      "INSERT INTO orders (id, brand_id, number, stripe_session_id, stripe_payment_intent_id, customer_email, customer_name, customer_phone, " +
        "ship_line1, ship_line2, ship_city, ship_state, ship_postal_code, ship_country, currency, subtotal_minor, total_minor, needs_review, note, public_token, analytics_session_id, requires_shipping, fulfillment_status) " +
        "VALUES (?, ?, (SELECT COALESCE(MAX(number), 1000) + 1 FROM orders WHERE brand_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      orderId,
      brandId,
      brandId,
      sessionId,
      paymentIntent,
      email ?? "",
      name ?? "",
      str(session.customer_details?.phone),
      line1 ?? "",
      digitalOnly ? null : str(addr?.line2),
      city ?? "",
      str(addr?.state),
      postal ?? "",
      country ?? "",
      currency || "UNKNOWN",
      subtotal ?? 0,
      total ?? 0,
      needsReview,
      note,
      newPublicToken(),
      analyticsSessionId,
      digitalOnly ? 0 : 1,
      digitalOnly ? "delivered" : "unfulfilled", // so an order of files is never in a list of things to send
    ),
  );

  // First order wins: a visit that already has an order keeps it (a second purchase in the same visit is still a real order, it just is
  // not counted again in conversion). Revenue is the order total in the order's currency, integer minor units.
  if (analyticsSessionId && currency && total !== null) {
    statements.push(
      env.DB.prepare("UPDATE an_sessions SET order_id = ?, revenue_minor = ?, currency = ? WHERE brand_id = ? AND id = ? AND order_id IS NULL").bind(orderId, total, currency, brandId, analyticsSessionId),
    );
  }

  for (const it of items) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, supplier_sku, quantity, unit_price_minor, unit_cost_usd_minor, requires_shipping, gift_card) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(`oit_${crypto.randomUUID()}`, orderId, brandId, it.v.product_id, it.v.id, it.v.sku, it.v.product_title, it.v.title, it.supplierSku, it.quantity, it.unitMinor, it.costUsd, it.v.requires_shipping, it.v.gift_card),
    );
  }

  statements.push(
    env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, ?, ?, ?)").bind(
      `oev_${crypto.randomUUID()}`,
      orderId,
      brandId,
      "created",
      needsReview ? `Order created from Stripe payment. ${note}` : "Order created from Stripe payment.",
      "stripe",
    ),
  );

  statements.push(...(await saleStatements(env, orderId, items.some((i) => i.v.counted === 1))));
  // The codes first: whether an early refund was the whole order depends on what a gift card paid.
  statements.push(...codes.statements, ...before.statements, ...files.statements, ...gifts);
  // Add-ons that wait for a delivery hear about it here. Not while a file is missing: then nothing has arrived yet.
  if (digitalOnly && files.missing.length === 0) statements.push(deliveredStatement(env, orderId, "system", digitalItems.every((i) => i.v.gift_card === 1) ? "Gift card ready to use." : undefined));

  // The confirmation email is queued in the same batch as the order, so it exists exactly when the order does; the webhook sends it afterwards.
  if (email) statements.push(queueEmailStatement(env, { kind: "order_confirmation", ref: orderId, to: email, dedupeKey: `order_confirmation:${orderId}` }));

  if (currency && total !== null) {
    statements.push(
      env.DB.prepare(
        "INSERT INTO daily_stats (brand_id, day, currency, orders, revenue_minor) VALUES (?, date('now'), ?, 1, ?) " +
          "ON CONFLICT (brand_id, day, currency) DO UPDATE SET orders = orders + 1, revenue_minor = revenue_minor + excluded.revenue_minor",
      ).bind(brandId, currency, total),
    );
  }

  return statements;
}

/** 24 url-safe characters (144 bits) used in /order/:token links. */
export function newPublicToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_");
}
