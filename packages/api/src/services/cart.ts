import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { MAX_QUANTITY_PER_LINE } from "./checkout.ts";
import { type CodeProblem, priceCodes } from "./checkout-codes.ts";
import { MAX_CART_LINES, MAX_CODES, isValidVariantId } from "../stripe/cart-metadata.ts";
import { STOCK_COLUMNS, type StockRow, sellable } from "./stock.ts";
import { placeholders } from "./storefront-util.ts";

// POST /api/cart/quote: turns a client cart ({variantId, quantity}[] + currency) into display data: titles, images, unit
// prices from `variant_prices`, line totals and a subtotal. The client never supplies a price; the numbers here are for
// display only and `createCheckoutSession` re-reads authoritative prices itself. Unavailable lines (sold out, product
// archived, no price in this currency, deleted) are returned with `available: false` and a `reason`, and are NOT counted
// in the subtotal, so the cart can show them and let the shopper remove them.

export class CartQuoteError extends Error {
  constructor(
    readonly code: "invalid_cart" | "currency_not_available",
    message: string,
  ) {
    super(message);
  }
}

const QuoteSchema = z.object({
  items: z
    .array(z.object({ variantId: z.string().refine(isValidVariantId, "invalid variant id"), quantity: z.number().int().min(1).max(MAX_QUANTITY_PER_LINE) }))
    .min(1)
    .max(MAX_CART_LINES),
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** Discount codes and gift cards to price. The checkout checks them again. */
  codes: z.array(z.string().trim().min(1).max(64)).max(MAX_CODES + 1).optional(),
  /** This browser's own open checkout, so that what it holds does not count against it. */
  replaces: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).optional(),
});

/** `not_enough`: there are some, but fewer than this quantity (`left` says how many). */
export type QuoteReason = "removed" | "sold_out" | "price" | "not_enough";

export interface QuoteLine {
  variantId: string;
  productSlug: string | null;
  title: string;
  variantTitle: string;
  quantity: number;
  /** A file: always one. */
  digital?: true;
  unitAmountMinor: number | null;
  lineTotalMinor: number | null;
  available: boolean;
  reason: QuoteReason | null;
  /** How many can be bought. Only for a counted variant with fewer left than one order may have. */
  left?: number;
  image: { r2Key: string | null; externalUrl: string | null; url: string | null; alt: string } | null;
}

export interface CartQuote {
  currency: string;
  currencySymbol: string;
  lines: QuoteLine[];
  /** Sum of the available lines, in minor units of `currency`. */
  subtotalMinor: number;
  allAvailable: boolean;
  maxQuantityPerLine: number;
  /** Set when everything in the cart is a file: nothing is posted. Absent otherwise. */
  digitalOnly?: true;
  /** Only when the request had codes: what they take off, what is wrong with the others, and what is left to pay. */
  codes?: { applied: { kind: string; code: string; label: string; amountMinor: number }[]; problems: CodeProblem[]; discountMinor: number; giftCardMinor: number; totalMinor: number; note?: string };
}

interface Row extends StockRow {
  id: string;
  variant_title: string;
  product_slug: string;
  product_title: string;
  status: string;
  requires_shipping: number;
  gift_card: number;
  amount_minor: number | null;
  img_key: string | null;
  img_url: string | null;
  img_alt: string | null;
}

export async function quoteCart(env: Env, rawInput: unknown): Promise<CartQuote> {
  const parsed = QuoteSchema.safeParse(rawInput);
  if (!parsed.success) throw new CartQuoteError("invalid_cart", parsed.error.issues.map((i) => i.message).join("; "));
  const { items, currency } = parsed.data;
  const brandId = getBrandId(env);

  // Merge duplicate variants, keeping first-seen order; a merged quantity is capped at the per-line maximum.
  const quantities = new Map<string, number>();
  for (const it of items) quantities.set(it.variantId, Math.min(MAX_QUANTITY_PER_LINE, (quantities.get(it.variantId) ?? 0) + it.quantity));
  const ids = [...quantities.keys()];

  const img = (col: string): string => `(SELECT m.${col} FROM product_media m WHERE m.brand_id = v.brand_id AND m.product_id = v.product_id AND m.kind = 'image' ORDER BY m.sort_order, m.id LIMIT 1)`;
  const [curRes, rowRes] = await env.DB.batch([
    env.DB.prepare("SELECT symbol FROM brand_currencies WHERE brand_id = ? AND currency = ? AND enabled = 1").bind(brandId, currency),
    env.DB.prepare(
      `SELECT v.id, v.title AS variant_title, p.slug AS product_slug, p.title AS product_title, p.status, p.requires_shipping, p.gift_card, ${STOCK_COLUMNS}, pr.amount_minor, ` +
        `${img("r2_key")} AS img_key, ${img("external_url")} AS img_url, ${img("alt_text")} AS img_alt ` +
        "FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id " +
        "LEFT JOIN variant_prices pr ON pr.variant_id = v.id AND pr.brand_id = v.brand_id AND pr.currency = ? " +
        `WHERE v.brand_id = ? AND v.id IN (${placeholders(ids.length)})`,
    ).bind(currency, brandId, ...ids),
  ]);
  const cur = (curRes as D1Result<{ symbol: string }>).results[0];
  if (!cur) throw new CartQuoteError("currency_not_available", "currency not available");
  const byId = new Map((rowRes as D1Result<Row>).results.map((r) => [r.id, r]));

  let subtotal = 0;
  const lines: QuoteLine[] = ids.map((id) => {
    const r = byId.get(id);
    // One file is one file, however many times it is in the cart: the order would hand it out once.
    const digital = r?.requires_shipping === 0 && r.gift_card !== 1; // each unit of a gift card is a card of its own
    const quantity = digital ? 1 : quantities.get(id)!;
    if (!r || r.status !== "active") {
      return { variantId: id, productSlug: null, title: "Item no longer available", variantTitle: "", quantity, unitAmountMinor: null, lineTotalMinor: null, available: false, reason: "removed", image: null };
    }
    const priced = r.amount_minor !== null && Number.isSafeInteger(r.amount_minor) && r.amount_minor > 0;
    const left = digital ? null : sellable(r);
    const enough = left === null || left >= quantity;
    const available = r.in_stock === 1 && priced && enough;
    const unit = priced ? r.amount_minor : null;
    const total = unit === null ? null : unit * quantity;
    if (available && total !== null) subtotal += total;
    return {
      variantId: id,
      productSlug: r.product_slug,
      title: r.product_title,
      variantTitle: r.variant_title === "Default" ? "" : r.variant_title,
      quantity,
      unitAmountMinor: unit,
      lineTotalMinor: total,
      available,
      reason: available ? null : !priced ? "price" : left && !enough ? "not_enough" : "sold_out",
      ...(left && left < MAX_QUANTITY_PER_LINE ? { left } : {}),
      ...(digital ? { digital: true as const } : {}),
      image: r.img_key || r.img_url ? { r2Key: r.img_key, externalUrl: r.img_url, url: null, alt: (r.img_alt ?? "").trim() || r.product_title } : null,
    };
  });

  const digitalOnly = ids.every((id) => byId.get(id)?.requires_shipping === 0);
  const typed = parsed.data.codes ?? [];
  const priced = typed.length > 0 ? await priceCodes(env, { codes: typed, currency, lines: lines.filter((l) => l.available).map((l) => ({ variantId: l.variantId, totalMinor: l.lineTotalMinor! })), nowMs: Date.now(), checkoutId: parsed.data.replaces ?? null }) : null;
  return {
    currency, currencySymbol: cur.symbol, lines, subtotalMinor: subtotal, allAvailable: lines.every((l) => l.available), maxQuantityPerLine: MAX_QUANTITY_PER_LINE, ...(digitalOnly ? { digitalOnly } : {}),
    ...(priced ? { codes: { ...priced, applied: priced.applied.map(({ id: _, ...a }) => a) } } : {}),
  };
}
