import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { toCsv } from "../exports/csv.ts";
import { type ItemRow, type OrderRow, isValidField, resolveField } from "../exports/fields.ts";
import type { Env } from "../env.ts";

// Supplier order export. The export profile (in `export_profiles.columns_json`) says which supplier-template header
// gets which of our fields, so no column name is hard-coded here (spec v2 section 8). `columns_json` is an ordered
// ARRAY of {header, field} rather than the spec's header->field object, because JSON object key order is not
// reliable for integer-like keys and column order matters in a CSV.
//
// Flow: (1) one batch atomically claims up to N unfulfilled, not-needs-review orders into a new export batch and
// moves them to `exported`, so an order can never be exported twice by accident; (2) the CSV is then generated
// from the database by batch id. Because step 2 only reads, a batch can be downloaded again at any time with
// `getExportBatchCsv`, and no object storage is needed for this.

export const MAX_EXPORT_ORDERS = 500;
/** Bound parameters per statement are believed to be 100 on D1 (VERIFY); explicit id lists stay well under it. */
export const MAX_EXPLICIT_IDS = 90;

export class ExportError extends Error {
  constructor(
    readonly code: "invalid_input" | "profile_not_found" | "invalid_profile" | "nothing_to_export" | "batch_not_found",
    message: string,
  ) {
    super(message);
  }
}

const ColumnsSchema = z.array(z.object({ header: z.string().min(1).max(100), field: z.string().min(1).max(200) })).min(1).max(100);

const ExportSchema = z
  .object({
    actor: z.string().min(1).max(100),
    profileId: z.string().min(1).max(100),
    orderIds: z.array(z.string().min(1).max(100)).min(1).max(MAX_EXPLICIT_IDS).optional(),
    limit: z.number().int().min(1).max(MAX_EXPORT_ORDERS).default(100),
  })
  .strict();

export interface ExportResult {
  batchId: string;
  orderCount: number;
  csv: string;
  warnings: string[];
}

async function loadProfile(env: Env, brandId: number, profileId: string): Promise<{ id: string; supplier_id: string | null; columns: { header: string; field: string }[] }> {
  const row = await env.DB.prepare("SELECT id, supplier_id, columns_json FROM export_profiles WHERE brand_id = ? AND id = ?")
    .bind(brandId, profileId)
    .first<{ id: string; supplier_id: string | null; columns_json: string }>();
  if (!row) throw new ExportError("profile_not_found", "export profile not found");
  let json: unknown;
  try {
    json = JSON.parse(row.columns_json);
  } catch {
    throw new ExportError("invalid_profile", "export profile columns are not valid JSON");
  }
  const parsed = ColumnsSchema.safeParse(json);
  if (!parsed.success) throw new ExportError("invalid_profile", "export profile columns must be a list of {header, field}");
  const unknown = parsed.data.filter((c) => !isValidField(c.field)).map((c) => c.field);
  if (unknown.length > 0) throw new ExportError("invalid_profile", `unknown export fields: ${[...new Set(unknown)].join(", ")}`);
  return { id: row.id, supplier_id: row.supplier_id, columns: parsed.data };
}

/** Builds the CSV for an existing batch by reading it back from D1. Read-only. */
async function renderBatch(env: Env, brandId: number, batchId: string, columns: { header: string; field: string }[]): Promise<{ csv: string; orderCount: number; warnings: string[] }> {
  const prefix = (await env.DB.prepare("SELECT order_prefix FROM brands WHERE id = ?").bind(brandId).first<{ order_prefix: string }>())?.order_prefix ?? "";
  const orders = (
    await env.DB.prepare(
      "SELECT id, number, customer_email, customer_name, customer_phone, ship_line1, ship_line2, ship_city, ship_state, ship_postal_code, ship_country, currency " +
        "FROM orders WHERE brand_id = ? AND export_batch_id = ? ORDER BY number LIMIT ?",
    )
      .bind(brandId, batchId, MAX_EXPORT_ORDERS)
      .all<OrderRow>()
  ).results;
  const items = (
    await env.DB.prepare(
      "SELECT i.order_id, i.sku, i.supplier_sku, i.product_title, i.variant_title, i.quantity, i.unit_price_minor " +
        "FROM order_items i JOIN orders o ON o.id = i.order_id AND o.brand_id = i.brand_id " +
        "WHERE o.brand_id = ? AND o.export_batch_id = ? AND i.requires_shipping = 1 ORDER BY o.number, i.sku", // files are not the supplier's business
    )
      .bind(brandId, batchId)
      .all<ItemRow & { order_id: string }>()
  ).results;

  const byOrder = new Map<string, (ItemRow & { order_id: string })[]>();
  for (const it of items) (byOrder.get(it.order_id) ?? byOrder.set(it.order_id, []).get(it.order_id)!).push(it);

  const warnings: string[] = [];
  const rows: string[][] = [];
  for (const order of orders) {
    const label = `${prefix}${order.number}`;
    if (!order.customer_phone) warnings.push(`${label}: no phone number`);
    const orderItems = byOrder.get(order.id) ?? [];
    if (orderItems.length === 0) warnings.push(`${label}: no items, so it has no rows in the file`);
    for (const item of orderItems) {
      if (!item.supplier_sku) warnings.push(`${label}: item ${item.sku} has no supplier SKU`);
      rows.push(columns.map((c) => resolveField(c.field, { order, item, orderPrefix: prefix })));
    }
  }
  return { csv: toCsv(columns.map((c) => c.header), rows), orderCount: orders.length, warnings };
}

export async function exportOrders(env: Env, rawInput: unknown): Promise<ExportResult> {
  const parsed = ExportSchema.safeParse(rawInput);
  if (!parsed.success) throw new ExportError("invalid_input", parsed.error.issues.map((i) => i.message).join("; "));
  const input = parsed.data;
  const brandId = getBrandId(env);
  const profile = await loadProfile(env, brandId, input.profileId);

  // Only orders that are unfulfilled AND not flagged for review are ever claimed.
  const eligible = ["brand_id = ?", "fulfillment_status = 'unfulfilled'", "needs_review = 0", "export_batch_id IS NULL", "requires_shipping = 1"];
  const eligibleParams: (string | number)[] = [brandId];
  if (input.orderIds) {
    eligible.push(`id IN (${input.orderIds.map(() => "?").join(",")})`);
    eligibleParams.push(...input.orderIds);
  }
  const probe = await env.DB.prepare(`SELECT id FROM orders WHERE ${eligible.join(" AND ")} LIMIT 1`).bind(...eligibleParams).first<{ id: string }>();
  if (!probe) throw new ExportError("nothing_to_export", "no unfulfilled orders without review flags to export");

  const batchId = `exb_${crypto.randomUUID()}`;
  const claim = `(SELECT id FROM orders WHERE ${eligible.join(" AND ")} ORDER BY number LIMIT ?)`;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO export_batches (id, brand_id, supplier_id, kind, order_count, created_by, profile_id) VALUES (?, ?, ?, 'dsers_orders', 0, ?, ?)").bind(
      batchId, brandId, profile.supplier_id, input.actor, profile.id,
    ),
    env.DB.prepare(
      `UPDATE orders SET export_batch_id = ?, fulfillment_status = 'exported', updated_at = datetime('now') WHERE brand_id = ? AND id IN ${claim}`,
    ).bind(batchId, brandId, ...eligibleParams, input.limit),
    env.DB.prepare("UPDATE export_batches SET order_count = (SELECT COUNT(*) FROM orders WHERE brand_id = ? AND export_batch_id = ?) WHERE id = ? AND brand_id = ?").bind(
      brandId, batchId, batchId, brandId,
    ),
    env.DB.prepare(
      "INSERT INTO order_events (id, order_id, brand_id, type, message, actor) " +
        "SELECT 'oev_' || lower(hex(randomblob(16))), id, brand_id, 'exported', ?, ? FROM orders WHERE brand_id = ? AND export_batch_id = ?",
    ).bind(`Included in export batch ${batchId}`, input.actor, brandId, batchId),
    env.DB.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) VALUES (?, ?, ?, 'orders.export', 'export_batches', ?, ?)").bind(
      `aud_${crypto.randomUUID()}`, brandId, input.actor, batchId, JSON.stringify({ profileId: profile.id, explicit: input.orderIds?.length ?? null, limit: input.limit }),
    ),
  ]);

  const { csv, orderCount, warnings } = await renderBatch(env, brandId, batchId, profile.columns);
  return { batchId, orderCount, csv, warnings };
}

/** Re-download an earlier batch exactly as it was generated (using the profile as it is now). Changes nothing. */
export async function getExportBatchCsv(env: Env, batchId: string): Promise<ExportResult> {
  const brandId = getBrandId(env);
  const batch = await env.DB.prepare("SELECT id, profile_id FROM export_batches WHERE brand_id = ? AND id = ?").bind(brandId, batchId).first<{ id: string; profile_id: string | null }>();
  if (!batch) throw new ExportError("batch_not_found", "export batch not found");
  if (!batch.profile_id) throw new ExportError("invalid_profile", "this batch has no export profile recorded");
  const profile = await loadProfile(env, brandId, batch.profile_id);
  const { csv, orderCount, warnings } = await renderBatch(env, brandId, batchId, profile.columns);
  return { batchId, orderCount, csv, warnings };
}
