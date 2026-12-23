import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import type { BatchListItem, DsersFilePayload, DsersSummary, IssueSeverity, OrderCheck, OrderIssue } from "./types.ts";
import { ADDRESS2_FALLBACK, ORDER_COL, ORDER_HEADERS } from "./templates.ts";
import { cleanPhone, cleanText, cleanZip, expandProvince, hasProvinceTable, lookupCountry, orderDate } from "./normalize.ts";

// DSers hand-off, orders half (docs/notes/dsers-plan.md sections 1 and 2). Service functions: zod-validated, brand scoped, audited. The HTTP
// routes (admin/routes/dsers-orders.ts) are thin wrappers. D1 Free budget: every function here uses a small FIXED number of queries
// (never one per order): checks 2, export about 7, release/mark-ordered 5, summary 1 round trip of 3 selects, batch list 2.

/** Ids per request: D1 allows 100 bound parameters per statement, and each statement binds the brand id and a few more besides the ids. */
export const MAX_ORDER_IDS = 90;
export const MAX_MARK_ORDERED = 40;

const IdsSchema = z.array(z.string().min(1).max(100)).min(1).max(MAX_ORDER_IDS);
const ActorSchema = z.string().min(1).max(100);

const qs = (n: number): string => Array.from({ length: n }, () => "?").join(",");
const dedupe = (ids: string[]): string[] => [...new Set(ids)];
const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`;

// ------------------------------------------------------------------------------------------------------------ loading

interface OrderData {
  id: string;
  number: number;
  customer_email: string;
  customer_name: string;
  customer_phone: string | null;
  ship_line1: string;
  ship_line2: string | null;
  ship_city: string;
  ship_state: string | null;
  ship_postal_code: string;
  ship_country: string;
  fulfillment_status: string;
  payment_status: string;
  needs_review: number;
  created_at: string;
  export_batch_id: string | null;
  order_prefix: string;
}

interface ItemData {
  order_id: string;
  id: string;
  sku: string;
  supplier_sku: string | null;
  quantity: number;
  v_id: string | null;
  v_sku: string | null;
  p_slug: string | null;
  s_id: string | null;
  s_dsers_product_id: string | null;
  s_sent_at: string | null;
  s_mapped_at: string | null;
  s_supplier_sku: string | null;
}

const ORDER_COLUMNS =
  "o.id, o.number, o.customer_email, o.customer_name, o.customer_phone, o.ship_line1, o.ship_line2, o.ship_city, o.ship_state, o.ship_postal_code, " +
  "o.ship_country, o.fulfillment_status, o.payment_status, o.needs_review, o.created_at, o.export_batch_id, b.order_prefix";

// The primary DSers source of a variant: the lowest priority number among its sources whose supplier is of kind 'dsers'.
const ITEM_SQL =
  "SELECT i.order_id, i.id, i.sku, i.supplier_sku, i.quantity, v.id AS v_id, v.sku AS v_sku, p.slug AS p_slug, s.id AS s_id, " +
  "s.dsers_product_id AS s_dsers_product_id, s.dsers_sent_at AS s_sent_at, s.dsers_mapped_at AS s_mapped_at, s.supplier_sku AS s_supplier_sku " +
  "FROM order_items i JOIN orders o ON o.id = i.order_id AND o.brand_id = i.brand_id AND i.requires_shipping = 1 " + // only what is posted
  "LEFT JOIN product_variants v ON v.id = i.variant_id AND v.brand_id = i.brand_id " +
  "LEFT JOIN products p ON p.id = i.product_id AND p.brand_id = i.brand_id " +
  "LEFT JOIN variant_sources s ON s.id = (SELECT vs.id FROM variant_sources vs JOIN suppliers su ON su.id = vs.supplier_id AND su.brand_id = vs.brand_id " +
  "WHERE vs.brand_id = i.brand_id AND vs.variant_id = i.variant_id AND su.kind = 'dsers' ORDER BY vs.priority, vs.id LIMIT 1) ";

type Selector = { ids: string[] } | { batchId: string; limit: number };

/** Two set-based queries (orders with the brand's order prefix, then all their items with variant and DSers source). */
async function loadOrders(env: Env, sel: Selector): Promise<{ orders: OrderData[]; items: Map<string, ItemData[]> }> {
  const brandId = getBrandId(env);
  let where: string;
  let params: (string | number)[];
  let tail = "";
  if ("ids" in sel) {
    where = `o.brand_id = ? AND o.id IN (${qs(sel.ids.length)})`;
    params = [brandId, ...sel.ids];
  } else {
    where = "o.brand_id = ? AND o.export_batch_id = ?";
    params = [brandId, sel.batchId];
    tail = " LIMIT ?";
  }
  const limitParams = "limit" in sel ? [sel.limit] : [];
  const orders = (
    await env.DB.prepare(`SELECT ${ORDER_COLUMNS} FROM orders o JOIN brands b ON b.id = o.brand_id WHERE ${where} ORDER BY o.number${tail}`)
      .bind(...params, ...limitParams)
      .all<OrderData>()
  ).results;
  const items = new Map<string, ItemData[]>();
  if (orders.length > 0) {
    const itemLimit = "limit" in sel ? 2000 : 0;
    const rows = (
      await env.DB.prepare(`${ITEM_SQL}WHERE ${where} ORDER BY o.number, i.sku, i.id${itemLimit ? " LIMIT ?" : ""}`)
        .bind(...params, ...(itemLimit ? [itemLimit] : []))
        .all<ItemData>()
    ).results;
    for (const it of rows) (items.get(it.order_id) ?? items.set(it.order_id, []).get(it.order_id)!).push(it);
  }
  return { orders, items };
}

// ------------------------------------------------------------------------------------------------------------ preparing one order

export interface Prepared {
  order: OrderData;
  ref: string;
  countryName: string;
  /** Data and item issues only (no status rules: those apply to a new export, not to rebuilding an old file). */
  issues: OrderIssue[];
  rows: string[][];
}

const refOf = (o: OrderData): string => `${o.order_prefix}${o.number}`;

const issue = (code: OrderIssue["code"], severity: IssueSeverity, message: string, field?: OrderIssue["field"], willSend?: string): OrderIssue => ({
  code, severity, message, ...(field ? { field } : {}), ...(willSend !== undefined ? { willSend } : {}),
});

/** Pure: cleans one order's address and builds one DSers row per order item, with every issue found on the way. */
export function prepareOrder(order: OrderData, items: ItemData[]): Prepared {
  const issues: OrderIssue[] = [];
  const ref = refOf(order);

  // Phone
  const phone = cleanPhone(order.customer_phone, order.ship_country);
  if (!/\d/.test(phone.value)) issues.push(issue("no_phone", "block", "No phone number. DSers needs a mobile number to place the order.", "phone"));
  else if (phone.changed)
    issues.push(issue("phone_cleaned", phone.lossy ? "warn" : "info", `Phone number cleaned to digits${phone.value.startsWith("+") ? " and a leading +" : ""}.`, "phone", phone.value));

  // Country
  const rawCountry = (order.ship_country ?? "").trim();
  const country = lookupCountry(rawCountry);
  if (rawCountry === "") issues.push(issue("no_country", "block", "No country on the order.", "country"));
  else if (!country.recognised)
    issues.push(issue("country_not_recognised", "block", `"${rawCountry}" is not a country code we can turn into a country name for DSers.`, "country"));

  // Province: expand first, then clean
  const rawState = (order.ship_state ?? "").trim();
  let province = "";
  if (rawState === "") {
    if (hasProvinceTable(rawCountry)) issues.push(issue("no_province", "block", `No state or province. DSers needs one for ${country.name}.`, "state"));
    else issues.push(issue("no_province", "warn", "No state or province. DSers lists it as required, so it may reject the row; add one here if you can.", "state"));
  } else {
    const ex = expandProvince(rawCountry, rawState);
    const cl = cleanText(ex.value);
    province = cl.value;
    if (ex.changed) issues.push(issue("province_expanded", "info", `State "${rawState}" is sent as "${ex.value}" (DSers wants the full name).`, "state", cl.value));
    if (cl.changed) issues.push(issue("text_cleaned", cl.lossy ? "warn" : "info", "State: special characters removed.", "state", cl.value));
  }

  // Postcode
  const zip = cleanZip(order.ship_postal_code);
  if (zip.value === "") issues.push(issue("no_postcode", "block", "No usable postcode. DSers requires one.", "postalCode"));
  else if (zip.changed) issues.push(issue("text_cleaned", zip.lossy ? "warn" : "info", "Postcode cleaned.", "postalCode", zip.value));

  // Address lines and city
  const line1 = cleanText(order.ship_line1);
  if (line1.value === "") {
    issues.push(
      issue("no_address", "block", (order.ship_line1 ?? "").trim() === "" ? "No street address." : "The street address has no letters or digits DSers can accept (non-Latin text?). Retype it in plain letters.", "line1"),
    );
  } else if (line1.changed) issues.push(issue("text_cleaned", line1.lossy ? "warn" : "info", "Address line 1: special characters removed or accents replaced.", "line1", line1.value));

  const line2 = cleanText(order.ship_line2);
  if (line2.value === "") {
    issues.push(issue("address2_placeholder", "info", `No address line 2. DSers lists it as required, so "${ADDRESS2_FALLBACK}" is sent.`, "line2", ADDRESS2_FALLBACK));
    if ((order.ship_line2 ?? "").trim() !== "") issues.push(issue("text_cleaned", "warn", "Address line 2 had no characters DSers can accept; it is sent as the placeholder.", "line2", ADDRESS2_FALLBACK));
  } else if (line2.changed) issues.push(issue("text_cleaned", line2.lossy ? "warn" : "info", "Address line 2: special characters removed or accents replaced.", "line2", line2.value));

  const city = cleanText(order.ship_city);
  if (city.value === "") {
    issues.push(issue("no_address", "block", (order.ship_city ?? "").trim() === "" ? "No city." : "The city has no letters DSers can accept (non-Latin text?). Retype it in plain letters.", "city"));
  } else if (city.changed) issues.push(issue("text_cleaned", city.lossy ? "warn" : "info", "City: special characters removed or accents replaced.", "city", city.value));

  const name = cleanText(order.customer_name);
  if (name.value === "") issues.push(issue("text_cleaned", "warn", "Contact name is empty (or has no characters DSers can accept), so the Contact_person cell is empty."));
  else if (name.changed) issues.push(issue("text_cleaned", name.lossy ? "warn" : "info", "Contact name: special characters removed or accents replaced.", undefined, name.value));

  // Items
  if (items.length === 0) issues.push(issue("no_items", "block", "The order has no items."));
  const rows: string[][] = [];
  for (const it of items) {
    const label = it.v_sku ?? it.sku;
    if (it.v_id === null || it.p_slug === null || it.v_sku === null) {
      issues.push(issue("variant_missing", "block", `${it.sku}: this product variant no longer exists in the catalogue, so there is no SKU to send.`));
      continue;
    }
    if (it.sku !== it.v_sku) {
      issues.push(issue("item_sku_changed", "warn", `${it.sku}: the SKU was changed to ${it.v_sku} after the order. The file sends the CURRENT SKU (${it.v_sku}), because that is what DSers holds.`));
    }
    if (it.s_id === null) issues.push(issue("item_not_in_dsers", "warn", `${label}: no DSers supplier source. DSers will reject this row until the product is sent to DSers and mapped.`));
    else if (it.s_sent_at === null) issues.push(issue("item_not_in_dsers", "warn", `${label}: not sent to DSers yet. DSers will reject this row until the product is sent and mapped.`));
    else if (it.s_mapped_at === null) issues.push(issue("item_not_mapped", "warn", `${label}: sent to DSers but not marked as mapped there yet. DSers will not place the order until it is mapped.`));
    if (!(it.s_supplier_sku ?? it.supplier_sku)) issues.push(issue("item_no_supplier_sku", "info", `${label}: no supplier SKU saved. DSers mapping has to pick the variant by hand.`));

    const row = ORDER_HEADERS.map(() => "");
    row[ORDER_COL.orderNumber] = refOf(order);
    row[ORDER_COL.date] = orderDate(order.created_at);
    row[ORDER_COL.country] = country.name;
    row[ORDER_COL.productId] = it.s_dsers_product_id ?? it.p_slug;
    row[ORDER_COL.sku] = it.v_sku;
    row[ORDER_COL.count] = String(it.quantity);
    row[ORDER_COL.memo] = "";
    row[ORDER_COL.contact] = name.value;
    row[ORDER_COL.mobile] = phone.value;
    row[ORDER_COL.email] = order.customer_email ?? "";
    row[ORDER_COL.address] = line1.value;
    row[ORDER_COL.address2] = line2.value === "" ? ADDRESS2_FALLBACK : line2.value;
    row[ORDER_COL.province] = province;
    row[ORDER_COL.city] = city.value;
    row[ORDER_COL.zip] = zip.value;
    rows.push(row);
  }
  const rank: Record<IssueSeverity, number> = { block: 0, warn: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return { order, ref, countryName: country.name, issues, rows };
}

/** Rules that only apply when an order is about to be (re)exported. */
function statusIssues(order: OrderData): OrderIssue[] {
  const out: OrderIssue[] = [];
  if (order.fulfillment_status !== "unfulfilled") out.push(issue("not_unfulfilled", "block", `This order is already ${order.fulfillment_status}, so it cannot be exported again.`));
  if (order.payment_status === "refunded" || order.payment_status === "disputed")
    out.push(issue("not_unfulfilled", "block", `This order is ${order.payment_status}. Do not buy it from the supplier.`));
  if (order.needs_review === 1) out.push(issue("needs_review", "block", "This order is flagged for review. Resolve the flag first."));
  return out;
}

function toCheck(p: Prepared): OrderCheck {
  const issues = [...statusIssues(p.order), ...p.issues];
  const rank: Record<IssueSeverity, number> = { block: 0, warn: 1, info: 2 };
  issues.sort((a, b) => rank[a.severity] - rank[b.severity]);
  return {
    orderId: p.order.id,
    ref: p.ref,
    customerName: p.order.customer_name,
    country: p.countryName,
    itemCount: p.rows.length,
    status: issues.some((i) => i.severity === "block") ? "blocked" : issues.some((i) => i.severity === "warn") ? "warning" : "ok",
    issues,
    preview: p.rows[0] ?? null,
  };
}

const notFoundCheck = (orderId: string): OrderCheck => ({
  orderId, ref: orderId, customerName: "", country: "", itemCount: 0, status: "blocked", preview: null,
  issues: [issue("not_unfulfilled", "block", "Order not found.")],
});

// ------------------------------------------------------------------------------------------------------------ (a) check

/** What DSers would receive for each order, and what needs fixing first. Read-only. Two queries however many orders. */
export async function checkOrders(env: Env, orderIds: string[]): Promise<{ checks: OrderCheck[] }> {
  const ids = dedupe(IdsSchema.parse(orderIds));
  const { orders, items } = await loadOrders(env, { ids });
  const byId = new Map(orders.map((o) => [o.id, o]));
  const checks = ids.map((id) => {
    const o = byId.get(id);
    return o ? toCheck(prepareOrder(o, items.get(id) ?? [])) : notFoundCheck(id);
  });
  return { checks };
}

// ------------------------------------------------------------------------------------------------------------ (b) export

const ExportSchema = z.object({ orderIds: IdsSchema, actor: ActorSchema }).strict();

function fileBaseNow(): string {
  const iso = new Date().toISOString(); // 2026-12-10T14:32:05.000Z, UTC
  return `dsers-orders-${iso.slice(0, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

/**
 * Claims the exportable orders into one new batch and returns the rows for the file. Blocked orders are left alone and named in `warnings`.
 * The claim is ONE D1 batch (transaction): batch row, status UPDATE guarded by the current status, count, events, audit. Two people (or one
 * double click) exporting the same order cannot both win: the guard is `fulfillment_status = 'unfulfilled'` in the UPDATE itself.
 * The claim does not require `export_batch_id IS NULL`: an owner who moved an order backward to unfulfilled leaves a stale batch id on it,
 * and that order must stay exportable. Refunded and disputed orders are refused here as well as in the check.
 * `Product_id` is the frozen DSers product id when one exists, otherwise the product slug. Nothing is frozen here: the products screen
 * freezes it when the product row is sent (docs/notes/dsers-plan.md), so exporting an order never changes product data.
 */
export async function exportOrders(env: Env, rawInput: unknown): Promise<DsersFilePayload> {
  const input = ExportSchema.parse(rawInput);
  const ids = dedupe(input.orderIds);
  const brandId = getBrandId(env);

  const { checks } = await checkOrders(env, ids);
  const warnings: string[] = [];
  const exportable: string[] = [];
  const blocked: { orderId: string; ref: string; issues: string[] }[] = [];
  for (const c of checks) {
    if (c.status === "blocked") {
      const reasons = c.issues.filter((i) => i.severity === "block").map((i) => i.message);
      blocked.push({ orderId: c.orderId, ref: c.ref, issues: reasons });
      warnings.push(`${c.ref}: not exported. ${reasons.join(" ")}`);
    } else {
      exportable.push(c.orderId);
      for (const i of c.issues) if (i.severity === "warn") warnings.push(`${c.ref}: ${i.message}`);
    }
  }
  if (exportable.length === 0) {
    throw new ServiceError("nothing_to_export", "None of the selected orders can be exported.", 400, { details: blocked });
  }

  const batchId = newId("exb");
  const fileBase = fileBaseNow();
  const eligible = "brand_id = ? AND export_batch_id = ?";
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO export_batches (id, brand_id, supplier_id, kind, order_count, created_by, file_name) " +
        "VALUES (?, ?, (SELECT id FROM suppliers WHERE brand_id = ? AND kind = 'dsers' ORDER BY active DESC, id LIMIT 1), 'dsers_orders', 0, ?, ?)",
    ).bind(batchId, brandId, brandId, input.actor, fileBase),
    env.DB.prepare(
      `UPDATE orders SET export_batch_id = ?, fulfillment_status = 'exported', updated_at = datetime('now') ` +
        `WHERE brand_id = ? AND id IN (${qs(exportable.length)}) AND fulfillment_status = 'unfulfilled' AND requires_shipping = 1 AND needs_review = 0 AND payment_status NOT IN ('refunded', 'disputed')`,
    ).bind(batchId, brandId, ...exportable),
    env.DB.prepare(`UPDATE export_batches SET order_count = (SELECT COUNT(*) FROM orders WHERE ${eligible}) WHERE id = ? AND brand_id = ?`).bind(brandId, batchId, batchId, brandId),
    env.DB.prepare(
      "INSERT INTO order_events (id, order_id, brand_id, type, message, actor) " +
        `SELECT 'oev_' || lower(hex(randomblob(16))), id, brand_id, 'exported', ?, ? FROM orders WHERE ${eligible}`,
    ).bind(`Sent to DSers: export batch ${fileBase} (${batchId})`, input.actor, brandId, batchId),
    env.DB.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) VALUES (?, ?, ?, 'dsers.orders_export', 'export_batches', ?, ?)").bind(
      newId("aud"), brandId, input.actor, batchId, JSON.stringify({ fileName: fileBase, requested: ids.length, exported: exportable.length, blocked: blocked.length, orderIds: exportable }),
    ),
  ]);

  // Rows come from what the database now says is in the batch, so a lost race shows up as fewer orders, never as a row for an unclaimed order.
  const { orders, items } = await loadOrders(env, { batchId, limit: MAX_ORDER_IDS });
  if (orders.length === 0) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM export_batches WHERE id = ? AND brand_id = ?").bind(batchId, brandId),
      env.DB.prepare("DELETE FROM audit_log WHERE brand_id = ? AND entity = 'export_batches' AND entity_id = ?").bind(brandId, batchId),
    ]);
    throw new ServiceError("nothing_to_export", "The selected orders changed while exporting (someone else sent them first). Reload and try again.", 409, { details: blocked });
  }
  const claimed = new Set(orders.map((o) => o.id));
  for (const id of exportable) {
    if (!claimed.has(id)) {
      const ref = checks.find((c) => c.orderId === id)?.ref ?? id;
      warnings.push(`${ref}: not exported. It changed while the file was being made.`);
    }
  }
  const rows: string[][] = [];
  for (const o of orders) rows.push(...prepareOrder(o, items.get(o.id) ?? []).rows);
  return { batchId, kind: "dsers_orders", fileBase, headers: [...ORDER_HEADERS], rows, count: orders.length, warnings };
}

/** Kind of a batch of this brand, or null when there is no such batch. The file route uses it to pick the right rebuilder. */
export async function getBatchKind(env: Env, batchId: string): Promise<BatchListItem["kind"] | null> {
  const row = await env.DB.prepare("SELECT kind FROM export_batches WHERE brand_id = ? AND id = ?").bind(getBrandId(env), batchId).first<{ kind: BatchListItem["kind"] }>();
  return row?.kind ?? null;
}

/**
 * Rebuilds an orders batch from CURRENT data (a corrected address shows up). Read-only: statuses never change, so it works for batches
 * whose orders have since been ordered or shipped. Orders released from the batch are no longer part of it.
 */
export async function getBatchFile(env: Env, batchId: string): Promise<DsersFilePayload> {
  const brandId = getBrandId(env);
  const batch = await env.DB.prepare("SELECT id, kind, file_name, created_at FROM export_batches WHERE brand_id = ? AND id = ?")
    .bind(brandId, batchId)
    .first<{ id: string; kind: string; file_name: string | null; created_at: string }>();
  if (!batch) throw new ServiceError("batch_not_found", "Batch not found.", 404);
  if (batch.kind !== "dsers_orders") throw new ServiceError("wrong_batch_kind", "This is not an orders batch.", 400);
  const { orders, items } = await loadOrders(env, { batchId, limit: 500 });
  const rows: string[][] = [];
  const warnings: string[] = [];
  for (const o of orders) {
    const p = prepareOrder(o, items.get(o.id) ?? []);
    rows.push(...p.rows);
    for (const i of p.issues) if (i.severity !== "info") warnings.push(`${p.ref}: ${i.message}`);
  }
  const fileBase = batch.file_name ?? `dsers-orders-${batch.created_at.slice(0, 10)}`;
  return { batchId, kind: "dsers_orders", fileBase, headers: [...ORDER_HEADERS], rows, count: orders.length, warnings };
}

// ------------------------------------------------------------------------------------------------------------ (c) release, (d) mark ordered

export interface BulkOrderResult {
  /** Orders that were moved. */
  changed: number;
  /** Orders left as they were, with the reason in plain words. */
  skipped: { orderId: string; ref: string; reason: string }[];
}

const BulkSchema = (max: number) => z.object({ orderIds: z.array(z.string().min(1).max(100)).min(1).max(max), actor: ActorSchema }).strict();

async function bulkFromExported(
  env: Env,
  input: { orderIds: string[]; actor: string },
  spec: { action: string; eventType: string; message: string; set: string; after: (o: { fulfillment_status: string; export_batch_id: string | null }) => boolean; skipVerb: string },
): Promise<BulkOrderResult> {
  const ids = dedupe(input.orderIds);
  const brandId = getBrandId(env);
  const found = (
    await env.DB.prepare(`SELECT o.id, o.number, o.fulfillment_status, b.order_prefix FROM orders o JOIN brands b ON b.id = o.brand_id WHERE o.brand_id = ? AND o.id IN (${qs(ids.length)})`)
      .bind(brandId, ...ids)
      .all<{ id: string; number: number; fulfillment_status: string; order_prefix: string }>()
  ).results;
  const byId = new Map(found.map((o) => [o.id, o]));
  const eligible: string[] = [];
  const skipped: BulkOrderResult["skipped"] = [];
  for (const id of ids) {
    const o = byId.get(id);
    if (!o) skipped.push({ orderId: id, ref: id, reason: "Order not found." });
    else if (o.fulfillment_status !== "exported") skipped.push({ orderId: id, ref: `${o.order_prefix}${o.number}`, reason: `It is ${o.fulfillment_status}, not exported, so it was ${spec.skipVerb}.` });
    else eligible.push(id);
  }
  if (eligible.length === 0) return { changed: 0, skipped };

  // Set-based: three statements however many orders (a loop of single transitions would be 3 queries per order). Events and audit rows are
  // written first, while the orders are still `exported`, and every statement carries the same status guard.
  const where = `brand_id = ? AND id IN (${qs(eligible.length)}) AND fulfillment_status = 'exported'`;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO order_events (id, order_id, brand_id, type, message, actor) " +
        `SELECT 'oev_' || lower(hex(randomblob(16))), id, brand_id, ?, ${spec.message}, ? FROM orders WHERE ${where}`,
    ).bind(spec.eventType, input.actor, brandId, ...eligible),
    env.DB.prepare(
      "INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) " +
        `SELECT 'aud_' || lower(hex(randomblob(16))), brand_id, ?, ?, 'orders', id, json_object('from', 'exported', 'to', ?, 'via', 'dsers') FROM orders WHERE ${where}`,
    ).bind(input.actor, spec.action, spec.eventType, brandId, ...eligible),
    env.DB.prepare(`UPDATE orders SET ${spec.set}, updated_at = datetime('now') WHERE ${where}`).bind(brandId, ...eligible),
  ]);

  const after = (
    await env.DB.prepare(`SELECT id, fulfillment_status, export_batch_id FROM orders WHERE brand_id = ? AND id IN (${qs(eligible.length)})`)
      .bind(brandId, ...eligible)
      .all<{ id: string; fulfillment_status: string; export_batch_id: string | null }>()
  ).results;
  const done = new Set(after.filter((o) => spec.after(o)).map((o) => o.id));
  for (const id of eligible) {
    if (!done.has(id)) {
      const o = byId.get(id)!;
      skipped.push({ orderId: id, ref: `${o.order_prefix}${o.number}`, reason: "It changed while this ran, so it was left as it is." });
    }
  }
  return { changed: done.size, skipped };
}

/** Exported (not yet ordered) orders go back to unfulfilled and out of their batch. Anything else is reported, not changed. */
export async function releaseOrders(env: Env, rawInput: unknown): Promise<BulkOrderResult> {
  const input = BulkSchema(MAX_ORDER_IDS).parse(rawInput);
  return bulkFromExported(env, input, {
    action: "dsers.order_release",
    eventType: "unfulfilled",
    message: "'Taken back from DSers export batch ' || COALESCE(export_batch_id, '(none)') || ' (status exported to unfulfilled)'",
    set: "fulfillment_status = 'unfulfilled', export_batch_id = NULL",
    after: (o) => o.fulfillment_status === "unfulfilled" && o.export_batch_id === null,
    skipVerb: "not released",
  });
}

/** Exported orders become ordered (placed in DSers). At most 40 per call. */
export async function markOrdered(env: Env, rawInput: unknown): Promise<BulkOrderResult> {
  const input = BulkSchema(MAX_MARK_ORDERED).parse(rawInput);
  return bulkFromExported(env, input, {
    action: "order.transition",
    eventType: "ordered",
    message: "'Status exported → ordered (placed in DSers)'",
    set: "fulfillment_status = 'ordered'",
    after: (o) => o.fulfillment_status === "ordered",
    skipVerb: "not marked as ordered",
  });
}

// ------------------------------------------------------------------------------------------------------------ (e) summary

/**
 * Counts for the DSers overview. One round trip of three selects, each served by an index on (brand_id, ...):
 * statuses by idx_orders_brand_fulfil (index only), needs-review by idx_orders_brand_review, shipped by idx_orders_brand_fulfil.
 * `needsReview` counts unfulfilled orders with the flag (the ones holding up a send); `toSend` is the unfulfilled orders without it.
 * `shippedLast30Days` counts orders shipped or delivered in the last 30 days (indexed by migration 0014: brand_id, shipped_at).
 */
export async function orderSummary(env: Env): Promise<DsersSummary["orders"]> {
  const brandId = getBrandId(env);
  const [statuses, review, shipped] = await env.DB.batch([
    env.DB.prepare("SELECT fulfillment_status AS s, COUNT(*) AS n FROM orders WHERE brand_id = ? AND fulfillment_status IN ('unfulfilled', 'exported', 'ordered') GROUP BY fulfillment_status").bind(brandId),
    env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE brand_id = ? AND needs_review = 1 AND fulfillment_status = 'unfulfilled'").bind(brandId),
    env.DB.prepare(
      "SELECT COUNT(*) AS n FROM orders WHERE brand_id = ? AND fulfillment_status IN ('shipped', 'delivered') AND shipped_at >= datetime('now', '-30 days')",
    ).bind(brandId),
  ]) as unknown as { results: Record<string, number | string>[] }[];
  const by = new Map(statuses!.results.map((r) => [String(r["s"]), Number(r["n"])]));
  const needsReview = Number(review!.results[0]?.["n"] ?? 0);
  return {
    toSend: Math.max(0, (by.get("unfulfilled") ?? 0) - needsReview),
    needsReview,
    exported: by.get("exported") ?? 0,
    ordered: by.get("ordered") ?? 0,
    shippedLast30Days: Number(shipped!.results[0]?.["n"] ?? 0),
  };
}

// ------------------------------------------------------------------------------------------------------------ (f) batches

const ListSchema = z
  .object({
    kind: z.enum(["dsers_orders", "dsers_products"]).optional(),
    limit: z.number().int().min(1).max(50).default(20),
    cursor: z.string().max(100).optional(),
  })
  .strict();

/** Batch history, newest first. Cursor is "<created_at>|<id>" of the last row of the previous page. */
export async function listBatches(env: Env, rawInput: unknown): Promise<{ items: BatchListItem[]; nextCursor: string | null }> {
  const input = ListSchema.parse(rawInput ?? {});
  const brandId = getBrandId(env);
  const where = ["brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.kind) {
    where.push("kind = ?");
    params.push(input.kind);
  } else where.push("kind IN ('dsers_orders', 'dsers_products')");
  if (input.cursor) {
    const [at, id] = input.cursor.split("|");
    if (!at || !id) throw new ServiceError("invalid_input", "bad cursor", 400);
    where.push("(created_at < ? OR (created_at = ? AND id < ?))");
    params.push(at, at, id);
  }
  const rows = (
    await env.DB.prepare(
      `SELECT id, kind, order_count, created_at, created_by, file_name FROM export_batches WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
      .bind(...params, input.limit + 1)
      .all<{ id: string; kind: BatchListItem["kind"]; order_count: number | null; created_at: string; created_by: string; file_name: string | null }>()
  ).results;
  const page = rows.slice(0, input.limit);
  const orderBatchIds = page.filter((b) => b.kind === "dsers_orders").map((b) => b.id);
  const still = new Map<string, number>();
  if (orderBatchIds.length > 0) {
    const counts = (
      await env.DB.prepare(
        `SELECT export_batch_id AS id, COUNT(*) AS n FROM orders WHERE brand_id = ? AND export_batch_id IN (${qs(orderBatchIds.length)}) AND fulfillment_status = 'exported' GROUP BY export_batch_id`,
      )
        .bind(brandId, ...orderBatchIds)
        .all<{ id: string; n: number }>()
    ).results;
    for (const c of counts) still.set(c.id, c.n);
  }
  const items: BatchListItem[] = page.map((b) => ({
    id: b.id,
    kind: b.kind,
    count: b.order_count ?? 0,
    createdAt: b.created_at,
    createdBy: b.created_by,
    fileName: b.file_name,
    stillExported: b.kind === "dsers_orders" ? (still.get(b.id) ?? 0) : null,
  }));
  const last = page[page.length - 1];
  return { items, nextCursor: rows.length > input.limit && last ? `${last.created_at}|${last.id}` : null };
}
