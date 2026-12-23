import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";

// Record lookup for the admin's search box (GET /api/admin/find). It runs while someone types, so what was typed picks ONE cheap lookup:
//   digits (with or without the order prefix)  the order with exactly that number            unique index (brand_id, number)
//   something with an @                        customers whose email starts with it          index (brand_id, lower(customer_email))
//   other text, 3 characters or more           products by title or address, variants by SKU  at most FIND_PRODUCT_SCAN product rows
// Customer names are deliberately not searched here: that needs a read of every order. The box links to the Customers page for it.
// (globalSearch in customers-orders.ts is the older, wider search and is unchanged.)

export const FIND_LIMIT = 5;
export const FIND_PRODUCT_SCAN = 500;
const HIGH = "\u{10FFFF}";

export interface FindResult {
  orders: { id: string; reference: string; customerName: string; status: string }[];
  customers: { email: string; name: string }[];
  products: { id: string; title: string; status: string; sku: string | null }[];
  /** True when the store has more products than one lookup reads, so a missing title may still exist. */
  truncated: boolean;
}

export async function findRecords(env: Env, rawQ: string): Promise<FindResult> {
  const q = rawQ.trim().slice(0, 120);
  if (q.length < 2) throw new ServiceError("invalid_input", "type at least 2 characters", 400);
  const brandId = getBrandId(env);
  const out: FindResult = { orders: [], customers: [], products: [], truncated: false };

  if (q.includes("@")) {
    const start = q.toLowerCase();
    if (start.length < 3) return out;
    // Grouped in index order, so LIMIT stops the read. The name comes from that customer's newest order (SQLite: bare columns follow MAX).
    const rows = (
      await env.DB.prepare(
        "SELECT lower(customer_email) AS email, customer_name AS name, MAX(number) AS n FROM orders WHERE brand_id = ? AND lower(customer_email) >= ? AND lower(customer_email) < ? GROUP BY lower(customer_email) LIMIT ?",
      )
        .bind(brandId, start, start + HIGH, FIND_LIMIT)
        .all<{ email: string; name: string }>()
    ).results;
    out.customers = rows.map((r) => ({ email: r.email, name: r.name }));
    return out;
  }

  const brand = await env.DB.prepare("SELECT order_prefix, (SELECT COUNT(*) FROM (SELECT 1 FROM products WHERE brand_id = b.id LIMIT ?)) AS n FROM brands b WHERE id = ?")
    .bind(FIND_PRODUCT_SCAN + 1, brandId)
    .first<{ order_prefix: string; n: number }>();
  out.truncated = (brand?.n ?? 0) > FIND_PRODUCT_SCAN;
  const prefix = brand?.order_prefix ?? "";
  // "1001", "#1001", "order 1001" and the number with the store's prefix all mean the same. A prefix can itself be digits, so both readings are tried.
  const plain = q.replace(/^order\s+/i, "").replace(/^#/, "").trim();
  const bare = prefix && plain.toUpperCase().startsWith(prefix.toUpperCase()) ? plain.slice(prefix.length).trim() : plain;
  const numbers = [plain, bare].filter((x) => /^\d{1,9}$/.test(x)).map(Number);
  if (numbers.length > 0) {
    const [a, b] = [numbers[0]!, numbers[numbers.length - 1]!];
    const o = await env.DB.prepare("SELECT id, number, customer_name, fulfillment_status FROM orders WHERE brand_id = ? AND number IN (?, ?) ORDER BY number = ? DESC LIMIT 1")
      .bind(brandId, a, b, b)
      .first<{ id: string; number: number; customer_name: string; fulfillment_status: string }>();
    if (o) out.orders = [{ id: o.id, reference: `${prefix}${o.number}`, customerName: o.customer_name, status: o.fulfillment_status }];
  }
  if (q.length < 3) return out;

  const low = q.toLowerCase();
  const [byText, bySku] = await env.DB.batch([
    env.DB.prepare(
      "SELECT id, title, status FROM (SELECT id, slug, title, status FROM products WHERE brand_id = ? ORDER BY slug LIMIT ?) WHERE instr(lower(title), ?) > 0 OR instr(slug, ?) > 0 LIMIT ?",
    ).bind(brandId, FIND_PRODUCT_SCAN, low, low, FIND_LIMIT),
    // Read in index order and grouped, so many variants of one product count as one row (at most FIND_PRODUCT_SCAN variants are read).
    env.DB.prepare(
      "SELECT p.id, p.title, p.status, MIN(m.sku) AS sku FROM (SELECT product_id, sku FROM product_variants WHERE brand_id = ? AND lower(sku) >= ? AND lower(sku) < ? ORDER BY lower(sku) LIMIT ?) m JOIN products p ON p.id = m.product_id AND p.brand_id = ? GROUP BY p.id ORDER BY MIN(m.sku) LIMIT ?",
    ).bind(brandId, low, low + HIGH, FIND_PRODUCT_SCAN, brandId, FIND_LIMIT),
  ]);
  const seen = new Set<string>();
  for (const r of [...(byText as D1Result<{ id: string; title: string; status: string }>).results, ...(bySku as D1Result<{ id: string; title: string; status: string; sku: string }>).results]) {
    if (seen.has(r.id) || out.products.length >= FIND_LIMIT) continue;
    seen.add(r.id);
    out.products.push({ id: r.id, title: r.title, status: r.status, sku: "sku" in r ? (r.sku as string) : null });
  }
  return out;
}
