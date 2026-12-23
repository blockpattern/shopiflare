import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { OVERSOLD } from "./stock.ts";
import { referenceFor } from "./tracking.ts";

/** Tells the owner that an order was paid for something that had just run out. */
export async function renderOversold(env: Env, row: { ref: string; to_email: string }) {
  const o = await env.DB.prepare(
    "SELECT o.number, b.order_prefix, (SELECT e.message FROM order_events e WHERE e.brand_id = o.brand_id AND e.order_id = o.id AND e.type = ? LIMIT 1) AS what FROM orders o JOIN brands b ON b.id = o.brand_id WHERE o.brand_id = ? AND o.id = ?",
  )
    .bind(OVERSOLD, getBrandId(env), row.ref)
    .first<{ number: number; order_prefix: string; what: string | null }>();
  if (!o?.what) return null;
  const reference = referenceFor(o.order_prefix, o.number);
  const text = [
    `Order ${reference}: ${o.what}.`,
    "",
    "Somebody else bought the last one while this customer was paying. The order is paid and waits for your review.",
    ...(env.ADMIN_HOSTNAME ? ["", `https://${env.ADMIN_HOSTNAME}/#/orders/${encodeURIComponent(row.ref)}`] : []),
  ].join("\n");
  return { to: row.to_email, replyTo: null, subject: `Not enough stock for order ${reference}`, text, tags: [{ name: "kind", value: "oversold" }] };
}
