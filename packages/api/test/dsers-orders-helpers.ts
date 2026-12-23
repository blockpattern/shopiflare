import { harness, type Harness } from "./ops-harness.ts";

export { harness, type Harness };

/** An order made through the real checkout path, with address columns overridden by `patch`. Default address: Sydney, no state, +61 phone. */
export async function mk(h: Harness, id: string, patch: Record<string, string | number | null> = {}): Promise<string> {
  const orderId = await h.makeOrder(id);
  const cols = Object.keys(patch);
  if (cols.length > 0) h.db.raw.prepare(`UPDATE orders SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(patch), orderId);
  return orderId;
}

/** Marks the primary DSers source of a variant as sent (and optionally mapped) and gives it a supplier SKU. */
export function sent(h: Harness, variantId: string, opts: { mapped?: boolean; productId?: string | null; supplierSku?: string | null } = {}): void {
  h.db.raw
    .prepare("UPDATE variant_sources SET dsers_sent_at = '2026-12-01 00:00:00', dsers_mapped_at = ?, dsers_product_id = ?, supplier_sku = ? WHERE variant_id = ?")
    .run(opts.mapped === false ? null : "2026-12-02 00:00:00", opts.productId ?? null, opts.supplierSku === undefined ? "SUP-1" : opts.supplierSku, variantId);
}

/** Adds another line item to an order (copying the first item's shape). */
export function addItem(h: Harness, orderId: string, variantId: string, qty = 1): void {
  const v = h.db.raw.prepare("SELECT id, product_id, sku, title FROM product_variants WHERE id = ?").get(variantId) as { id: string; product_id: string; sku: string; title: string };
  h.db.raw
    .prepare("INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES (?, ?, 1, ?, ?, ?, 'P', ?, ?, 1000)")
    .run(`oit_${Math.random().toString(36).slice(2)}`, orderId, v.product_id, v.id, v.sku, v.title, qty);
}

/** An order that passes every check with no warning: variant sent and mapped, state given. */
export async function ready(h: Harness, id: string, patch: Record<string, string | number | null> = {}): Promise<string> {
  sent(h, "var_go_max", { mapped: true, supplierSku: "SUP-1" });
  return mk(h, id, { ship_state: "NSW", ship_line2: "Unit 2", ...patch });
}

/** Counts the statements prepared while `fn` runs (each statement, also inside a batch, is one query toward the D1 Free budget of 50). */
export async function counted<T>(h: Harness, fn: () => Promise<T>): Promise<{ value: T; queries: number }> {
  const original = h.db.prepare.bind(h.db);
  let n = 0;
  (h.db as unknown as { prepare: unknown }).prepare = (sql: string) => {
    n++;
    return original(sql);
  };
  try {
    return { value: await fn(), queries: n };
  } finally {
    delete (h.db as unknown as { prepare?: unknown }).prepare;
  }
}

export const status = (h: Harness, orderId: string): string => (h.db.raw.prepare("SELECT fulfillment_status AS s FROM orders WHERE id = ?").get(orderId) as { s: string }).s;
export const events = (h: Harness, orderId: string, type?: string): any[] =>
  h.db.raw.prepare(`SELECT * FROM order_events WHERE order_id = ? ${type ? "AND type = ?" : ""} ORDER BY rowid`).all(...(type ? [orderId, type] : [orderId])) as any[];
