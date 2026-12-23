import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { sessionIdForCheckout } from "../analytics/ingest.ts";
import type { Env } from "../env.ts";
import { type CartLine, MAX_CART_LINES, MAX_CODES, encodeCartMetadata, isValidVariantId } from "../stripe/cart-metadata.ts";
import { type CustomerAddress, checkoutCustomer } from "./accounts.ts";
import { startCodes } from "./checkout-codes.ts";
import { loadMaxQtyPerLine } from "./settings.ts";
import { RULES, clientAddress, hitRateLimit } from "./storefront-ratelimit.ts";
import { STOCK_COLUMNS, type StockRow, sellable } from "./stock.ts";

// Creates a Stripe Checkout Session for a cart, shown inside /checkout as Stripe's embedded form (ui_mode `form`). Prices are read from `variant_prices` in the requested
// currency and sent to Stripe as inline `price_data`; the browser never supplies a price.
//
// Parameter names below were checked against Stripe's Checkout Session create reference on 2026-11-30
// (https://docs.stripe.com/api/checkout/sessions/create): mode, line_items[].price_data.{currency, unit_amount,
// product_data.name}, line_items[].quantity (max 100 lines in payment mode), shipping_address_collection.
// allowed_countries[], success_url with the {CHECKOUT_SESSION_ID} placeholder, cancel_url, client_reference_id
// (max 200 chars), expires_at (30 minutes to 24 hours from creation), metadata, adaptive_pricing.enabled.
// Basic auth with the secret key as the username is how Stripe's own v1 examples authenticate.
// Checked 2026-12-01 on the same page: `phone_number_collection.enabled` (boolean, payment and subscription mode) and
// `allowed_payment_method_types[]` (a filter on the dynamically eligible methods). Stripe's Express Checkout docs say the
// `card` type automatically enables Apple Pay and Google Pay.
// Checked 2026-12-07 (https://docs.stripe.com/checkout/form/quickstart): `ui_mode=form` is the embedded form; it takes `return_url`
// (with the {CHECKOUT_SESSION_ID} placeholder) instead of success_url/cancel_url and returns a `client_secret` for Stripe.js
// (`initCheckoutFormSdk`). It supports shipping_address_collection and phone_number_collection and does not support
// `consent_collection` (not used here). The same page lists Adaptive Pricing as supported, so it stays switched off below.
// VERIFY with a real test-mode session: that the pinned API version below accepts ui_mode=form, and: that only card, Apple Pay and Google Pay appear (Link, Klarna and Zip gone), and the
// API version pin below against the version configured on the webhook endpoint.

export const STRIPE_API_BASE = "https://api.stripe.com";
/** Pinned so Stripe changes cannot alter behaviour silently. Taken from Stripe's docs examples on 2026-11-30. */
export const STRIPE_API_VERSION = "2026-11-18.endive";
export const MAX_QUANTITY_PER_LINE = 10;
const SESSION_LIFETIME_SECONDS = 3600; // Stripe allows 30 minutes to 24 hours; shorter limits stale prices.

export type CheckoutErrorCode =
  | "invalid_cart"
  | "currency_not_available"
  | "unavailable_item"
  | "not_enough_stock"
  | "price_missing"
  | "store_unavailable"
  | "checkout_not_configured"
  | "stripe_error"
  /** A code does not work any more; `extra` says which and why. */
  | "code_problem"
  /** The earlier checkout this one replaces was paid; `extra.sessionId` is that one. */
  | "already_paid"
  | "rate_limited";

export class CheckoutError extends Error {
  constructor(
    readonly code: CheckoutErrorCode,
    readonly status: number,
    message: string,
    /** Safe to send to the shopper. */
    readonly extra: Record<string, string> = {},
  ) {
    super(message);
  }
}

const InputSchema = z.object({
  items: z
    .array(
      z.object({
        variantId: z.string().refine(isValidVariantId, "invalid variant id"),
        quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_LINE),
      }),
    )
    .min(1)
    .max(MAX_CART_LINES),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** A discount code and gift cards, as the shopper typed them. */
  codes: z.array(z.string().trim().min(1).max(64)).max(MAX_CODES).optional(),
  /** The `checkoutId` this browser got last time: that checkout is closed and what it held is free again. */
  replaces: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).optional(),
});

export interface CheckoutDeps {
  fetchImpl?: typeof fetch;
  nowSeconds?: number;
  /** The shopper's request. When given, the live analytics visit is attached to the Checkout Session so the order can be attributed. */
  request?: Request;
  /** The signed-in customer's address, when there is one: "once per customer" is then checked before the payment. */
  customerEmail?: string | null;
}

export interface CheckoutResult {
  /** Goes to the browser, which hands it to Stripe.js to show the form. Not a secret from the shopper, but never log it. */
  clientSecret: string;
  sessionId: string;
  /** A signed-in customer's saved address, for Stripe's form (see `contacts` in the shared checkout script). */
  contact?: StripeContact;
  /** Only when a code was used: the browser sends it back as `replaces` if it starts over. */
  checkoutId?: string;
}

interface VariantRow extends StockRow {
  id: string;
  variant_title: string;
  product_title: string;
  status: string;
  requires_shipping: number;
  gift_card: number;
  amount_minor: number | null;
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

export async function createCheckoutSession(env: Env, rawInput: unknown, deps: CheckoutDeps = {}): Promise<CheckoutResult> {
  const secretKey = env.STRIPE_SECRET_KEY;
  if (!secretKey) throw new CheckoutError("checkout_not_configured", 500, "STRIPE_SECRET_KEY is not set");

  const parsed = InputSchema.safeParse(rawInput);
  if (!parsed.success) throw new CheckoutError("invalid_cart", 400, "invalid cart");
  const { currency } = parsed.data;
  if (parsed.data.codes?.length && deps.request && !(await hitRateLimit(env, RULES.codes, clientAddress(deps.request))).allowed) throw new CheckoutError("rate_limited", 429, "too many tries");

  // Merge duplicate lines so one variant appears once, then re-apply the per-line cap.
  const quantities = new Map<string, number>();
  for (const item of parsed.data.items) quantities.set(item.variantId, (quantities.get(item.variantId) ?? 0) + item.quantity);
  // The admin can lower the per-line limit (Settings > Checkout); MAX_QUANTITY_PER_LINE stays the ceiling.
  const maxQty = Math.min(MAX_QUANTITY_PER_LINE, await loadMaxQtyPerLine(env));
  for (const q of quantities.values()) if (q > maxQty) throw new CheckoutError("invalid_cart", 400, "quantity too high");

  const brandId = getBrandId(env);
  const brand = await env.DB.prepare("SELECT domain, allowed_countries, active FROM brands WHERE id = ?")
    .bind(brandId)
    .first<{ domain: string; allowed_countries: string; active: number }>();
  if (!brand || brand.active !== 1) throw new CheckoutError("store_unavailable", 503, "store unavailable");

  const countries = parseCountries(brand.allowed_countries);
  if (countries.length === 0) throw new CheckoutError("store_unavailable", 503, "no shipping countries configured");

  const enabled = await env.DB.prepare("SELECT 1 AS ok FROM brand_currencies WHERE brand_id = ? AND currency = ? AND enabled = 1")
    .bind(brandId, currency)
    .first<{ ok: number }>();
  if (!enabled) throw new CheckoutError("currency_not_available", 400, "currency not available");

  const ids = [...quantities.keys()];
  const rows = (
    await env.DB.prepare(
      `SELECT v.id, v.title AS variant_title, p.title AS product_title, p.status, p.requires_shipping, p.gift_card, ${STOCK_COLUMNS}, pr.amount_minor ` +
        "FROM product_variants v " +
        "JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id " +
        "LEFT JOIN variant_prices pr ON pr.variant_id = v.id AND pr.brand_id = v.brand_id AND pr.currency = ? " +
        `WHERE v.brand_id = ? AND v.id IN (${placeholders(ids.length)})`,
    )
      .bind(currency, brandId, ...ids)
      .all<VariantRow>()
  ).results;
  const byId = new Map(rows.map((r) => [r.id, r]));

  const lines: CartLine[] = [];
  const names: string[] = [];
  for (const id of ids) {
    const row = byId.get(id);
    const left = row ? sellable(row) : 0;
    if (!row || row.status !== "active" || left === 0) throw new CheckoutError("unavailable_item", 409, `item unavailable: ${id}`);
    // Checked here and not held: somebody else can pay for the last one first (services/stock.ts says what happens then).
    if (left !== null && row.requires_shipping === 1 && quantities.get(id)! > left) throw new CheckoutError("not_enough_stock", 409, `only ${left} left: ${id}`);
    if (row.amount_minor === null || !Number.isSafeInteger(row.amount_minor) || row.amount_minor < 1) {
      throw new CheckoutError("price_missing", 409, `no ${currency} price for ${id}`);
    }
    lines.push({ variantId: id, quantity: row.requires_shipping === 0 && row.gift_card !== 1 ? 1 : quantities.get(id)!, // a file is sold once, as in services/cart.ts
      unitMinor: row.amount_minor });
    names.push(row.variant_title && row.variant_title !== "Default" ? `${row.product_title} (${row.variant_title})` : row.product_title);
  }

  const now = deps.nowSeconds ?? Math.floor(Date.now() / 1000);
  const body = new URLSearchParams();
  body.set("mode", "payment");
  lines.forEach((line, i) => {
    body.set(`line_items[${i}][price_data][currency]`, currency.toLowerCase());
    body.set(`line_items[${i}][price_data][unit_amount]`, String(line.unitMinor));
    body.set(`line_items[${i}][price_data][product_data][name]`, names[i]!);
    body.set(`line_items[${i}][quantity]`, String(line.quantity));
  });
  // Only files in the cart: nothing is posted, so no address and no phone number for the courier. Checked 2026-12-23: the parameter is optional
  // ("When set, provides configuration for Checkout to collect a shipping address", docs.stripe.com/api/checkout/sessions/create) and the
  // embedded form lists it as an option (docs.stripe.com/checkout/form/quickstart). `billing_address_collection` stays at its default `auto`,
  // "only collect the billing address when necessary"; the country it gives, if any, is checked in services/orders.ts.
  // VERIFY with a test-mode session: that a card payment in this form fills customer_details.address.country.
  const posted = ids.some((id) => byId.get(id)!.requires_shipping === 1);
  if (posted) countries.forEach((c, i) => body.set(`shipping_address_collection[allowed_countries][${i}]`, c));
  body.set("ui_mode", "form");
  body.set("return_url", `https://${brand.domain}/checkout/success?session_id={CHECKOUT_SESSION_ID}`);
  body.set("client_reference_id", crypto.randomUUID());
  body.set("expires_at", String(now + SESSION_LIFETIME_SECONDS));
  // Our prices are our own per-currency prices. Stripe's Adaptive Pricing defaults to the dashboard setting, so
  // switch it off explicitly rather than depend on that setting.
  body.set("adaptive_pricing[enabled]", "false");
  // Cards plus the Apple Pay / Google Pay wallets that ride on `card`. A filter, so Klarna, Zip and Link are not offered.
  body.set("allowed_payment_method_types[0]", "card");
  if (posted) body.set("phone_number_collection[enabled]", "true");
  // Checked 2026-12-08 (https://docs.stripe.com/api/checkout/sessions/create): in payment mode Stripe creates no Customer by default
  // (`customer_creation` is `if_required`), so the payment is filed under a "guest customer" and the Dashboard's Customer name stays empty
  // even though the billing name is on the payment. `always` creates a Customer from what is entered at checkout. Our order data does not
  // depend on this (it reads customer_details and shipping_details). VERIFY with a test-mode purchase that Customer name is now filled;
  // if it is still empty, add `name_collection[individual][enabled]=true` (documented as saved to the Customer; it adds a name field).
  body.set("customer_creation", "always");
  for (const [k, v] of Object.entries(encodeCartMetadata(brandId, lines))) body.set(`metadata[${k}]`, v);
  // Analytics attribution: the id of the shopper's live visit (a random UUID, nothing personal). Stripe's metadata limits are 50 keys,
  // key names up to 40 characters and values up to 500 (docs.stripe.com/api/metadata, checked 2026-11-30, same page as cart-metadata.ts):
  // `an_sid` is 6 characters, its value 36, and a full cart uses 22 keys, so there is room. Lookup failures return null and never block checkout.
  if (deps.request) {
    const analyticsSessionId = await sessionIdForCheckout(env, deps.request, now * 1000);
    if (analyticsSessionId) body.set("metadata[an_sid]", analyticsSessionId);
  }

  // A signed-in customer pays with the address of their account. Checked 2026-12-24: `customer_email` is "used when the Customer object is created", so it goes
  // with customer_creation=always (docs.stripe.com/api/checkout/sessions/create), and the embedded form lists it as supported and shows it without letting
  // the shopper change it (docs.stripe.com/checkout/form/quickstart). It says who pays and opens nothing: orders are matched by it, as for a guest.
  const customer = deps.request ? await checkoutCustomer(env, deps.request) : null;
  if (customer) body.set("customer_email", customer.email);
  // Only a whole one: Stripe's `contacts` have a name and a postcode.
  const contact = posted && customer?.address && customer.name && customer.address.postalCode && countries.includes(customer.address.country) ? stripeContact(customer.name, customer.address) : null;
  const codes = await startCodes(env, {
    codes: parsed.data.codes ?? [], currency, lines: lines.map((l) => ({ variantId: l.variantId, totalMinor: l.unitMinor * l.quantity })), nowMs: now * 1000, expiresAt: now + SESSION_LIFETIME_SECONDS,
    replaces: parsed.data.replaces ?? null, checkoutId: parsed.data.replaces ?? null, customerEmail: customer?.email ?? deps.customerEmail ?? null, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
  });
  codes?.addTo(body);

  const doFetch = deps.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`${STRIPE_API_BASE}/v1/checkout/sessions`, {
      method: "POST",
      headers: {
        authorization: `Basic ${btoa(`${secretKey}:`)}`,
        "content-type": "application/x-www-form-urlencoded",
        "stripe-version": STRIPE_API_VERSION,
      },
      body,
    });
  } catch (err) {
    console.error("checkout: could not reach Stripe", err);
    await codes?.release(); // if a session was made, nobody was given its form
    throw new CheckoutError("stripe_error", 502, "payment provider unreachable");
  }

  const payload = (await response.json().catch(() => null)) as { id?: unknown; client_secret?: unknown; error?: { message?: unknown } } | null;
  if (!response.ok || !payload || typeof payload.id !== "string" || typeof payload.client_secret !== "string") {
    // Log Stripe's message for us; never hand it to the shopper.
    console.error("checkout: Stripe rejected the session", response.status, payload?.error?.message);
    await codes?.release();
    throw new CheckoutError("stripe_error", 502, "payment provider error");
  }
  await codes?.attach(payload.id);
  return { clientSecret: payload.client_secret, sessionId: payload.id, ...(codes ? { checkoutId: codes.checkoutId } : {}), ...(contact ? { contact } : {}) };
}

/** One of Stripe's `contacts`: "saved addresses in the embedded form. The first contact is automatically selected" (docs.stripe.com/js/custom_checkout/create_form, read 2026-12-24). */
export interface StripeContact {
  name: string;
  phone?: string;
  address: { line1: string; line2?: string; city: string; state?: string; postal_code: string; country: string };
}
const stripeContact = (name: string, a: CustomerAddress): StripeContact => ({
  name,
  ...(a.phone ? { phone: a.phone } : {}),
  address: { line1: a.line1, ...(a.line2 ? { line2: a.line2 } : {}), city: a.city, ...(a.state ? { state: a.state } : {}), postal_code: a.postalCode, country: a.country },
});

function parseCountries(json: string): string[] {
  try {
    const value: unknown = JSON.parse(json);
    if (!Array.isArray(value)) return [];
    return value.filter((c): c is string => typeof c === "string" && /^[A-Z]{2}$/.test(c));
  } catch {
    return [];
  }
}
