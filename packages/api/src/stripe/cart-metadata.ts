// How a cart travels through Stripe. We attach it to the Checkout Session as `metadata` when the session is created
// and read it back from the `checkout.session.completed` event, so the webhook needs no extra Stripe API call.
//
// Stripe documents metadata as up to 50 keys, key names up to 40 characters, values up to 500 characters, and no
// square brackets in keys (https://docs.stripe.com/api/metadata, checked 2026-11-30).
//
// Format: { brand_id: "1", cart_v: "1", l1: "<variantId>:<quantity>:<unitMinor>", l2: "...", ... }
// Money in the order comes from the amounts we sent as `unit_amount`; the webhook cross-checks their sum against
// the session's `amount_subtotal`, which Stripe computed, and flags the order for review if they differ.

export const CART_METADATA_VERSION = "1";
export const MAX_CART_LINES = 20; // 2 fixed keys + 20 lines is far below Stripe's 50-key limit

/** Codes one order can use: a discount code and gift cards. Their metadata is written in services/checkout-codes.ts. */
export const MAX_GIFT_CARDS = 3;
export const MAX_CODES = 1 + MAX_GIFT_CARDS;

export interface CartLine {
  variantId: string;
  quantity: number;
  /** Unit price in the session currency's minor units, exactly as sent to Stripe. */
  unitMinor: number;
}

export interface DecodedCart {
  brandId: number;
  lines: CartLine[];
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function isValidVariantId(id: string): boolean {
  return ID_PATTERN.test(id);
}

export function encodeCartMetadata(brandId: number, lines: CartLine[]): Record<string, string> {
  if (!Number.isSafeInteger(brandId) || brandId < 1) throw new RangeError("brandId must be a positive integer");
  if (lines.length < 1 || lines.length > MAX_CART_LINES) throw new RangeError("cart must have 1 to 20 lines");
  const out: Record<string, string> = { brand_id: String(brandId), cart_v: CART_METADATA_VERSION };
  lines.forEach((line, i) => {
    if (!isValidVariantId(line.variantId)) throw new RangeError(`invalid variant id: ${line.variantId}`);
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1) throw new RangeError("quantity must be a positive integer");
    if (!Number.isSafeInteger(line.unitMinor) || line.unitMinor < 1) throw new RangeError("unitMinor must be a positive integer");
    out[`l${i + 1}`] = `${line.variantId}:${line.quantity}:${line.unitMinor}`;
  });
  return out;
}

/** Returns null when the metadata is not one of ours or is malformed. Never throws on bad input. */
export function decodeCartMetadata(metadata: unknown): DecodedCart | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const m = metadata as Record<string, unknown>;
  if (m["cart_v"] !== CART_METADATA_VERSION) return null;
  const rawBrand = m["brand_id"];
  if (typeof rawBrand !== "string" || !/^[1-9][0-9]{0,9}$/.test(rawBrand)) return null;

  const lines: CartLine[] = [];
  for (let i = 1; i <= MAX_CART_LINES; i++) {
    const raw = m[`l${i}`];
    if (raw === undefined) break;
    if (typeof raw !== "string") return null;
    const parts = raw.split(":");
    if (parts.length !== 3) return null;
    const [variantId, qty, unit] = parts as [string, string, string];
    if (!isValidVariantId(variantId) || !/^[1-9][0-9]{0,6}$/.test(qty) || !/^[1-9][0-9]{0,12}$/.test(unit)) return null;
    lines.push({ variantId, quantity: Number(qty), unitMinor: Number(unit) });
  }
  if (lines.length === 0) return null;
  return { brandId: Number(rawBrand), lines };
}
