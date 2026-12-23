import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { toCsv } from "../exports/csv.ts";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { type AccountView, accountsByEmail } from "./accounts-admin.ts";
import { Actor, DayString, addDays, auditStatement, likeEscape, loadBrand, newId, notFound, placeholders } from "./audit.ts";
import { FULFILLMENT_STATES } from "./orders-admin.ts";

// Order extras for the admin (search with filters, tab counts, CSV export, internal notes) and customers derived
// from orders (no customers table: grouped by lower(email)). Read paths use the (brand_id, number) key for paging.

export const PAYMENT_STATES = ["paid", "partially_refunded", "refunded", "disputed"] as const;
export const MAX_ORDER_EXPORT_ROWS = 500;

const FilterSchema = z.object({
  q: z.string().trim().max(120).optional(),
  status: z.enum(FULFILLMENT_STATES).optional(),
  payment: z.enum(PAYMENT_STATES).optional(),
  country: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/)
    .transform((c) => c.toUpperCase())
    .optional(),
  from: DayString.optional(),
  to: DayString.optional(),
  needsReview: z.boolean().optional(),
  cursor: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(100).default(50),
});
export type OrderFilter = z.infer<typeof FilterSchema>;

export interface OrderRow {
  id: string;
  number: number;
  reference: string;
  customerName: string;
  customerEmail: string;
  shipCountry: string;
  currency: string;
  totalMinor: number;
  refundedMinor: number;
  paymentStatus: string;
  fulfillmentStatus: string;
  needsReview: boolean;
  itemCount: number;
  createdAt: string;
}

interface RawOrder {
  id: string;
  number: number;
  customer_name: string;
  customer_email: string;
  ship_country: string;
  currency: string;
  total_minor: number;
  refunded_minor: number;
  payment_status: string;
  fulfillment_status: string;
  needs_review: number;
  item_count: number;
  created_at: string;
  tracking_number?: string | null;
  tracking_carrier?: string | null;
  subtotal_minor?: number;
  discount_minor?: number;
  discount_code?: string | null;
  gift_card_minor?: number;
  gift_card_refunded_minor?: number;
}

const ORDER_COLUMNS =
  "o.id, o.number, o.customer_name, o.customer_email, o.ship_country, o.currency, o.total_minor, o.refunded_minor, o.payment_status, o.fulfillment_status, o.needs_review, o.created_at, " +
  "o.tracking_number, o.tracking_carrier, o.subtotal_minor, o.discount_minor, o.discount_code, o.gift_card_minor, o.gift_card_refunded_minor, " +
  "(SELECT COALESCE(SUM(i.quantity), 0) FROM order_items i WHERE i.order_id = o.id AND i.brand_id = o.brand_id) AS item_count";

function toRow(r: RawOrder, prefix: string): OrderRow {
  return {
    id: r.id,
    number: r.number,
    reference: `${prefix}${r.number}`,
    customerName: r.customer_name,
    customerEmail: r.customer_email,
    shipCountry: r.ship_country,
    currency: r.currency,
    totalMinor: r.total_minor,
    refundedMinor: r.refunded_minor,
    paymentStatus: r.payment_status,
    fulfillmentStatus: r.fulfillment_status,
    needsReview: r.needs_review === 1,
    itemCount: r.item_count,
    createdAt: r.created_at,
  };
}

/** Parses query-string style input (strings) into a filter. Empty strings count as absent. */
export function parseOrderFilter(query: URLSearchParams | Record<string, unknown>): OrderFilter {
  const get = (k: string): unknown => {
    const v = query instanceof URLSearchParams ? query.get(k) : query[k];
    return v === null || v === undefined || v === "" ? undefined : v;
  };
  const num = (v: unknown) => (v === undefined ? undefined : Number(v));
  const nr = get("needsReview");
  return FilterSchema.parse({
    q: get("q"),
    status: get("status"),
    payment: get("payment"),
    country: get("country"),
    from: get("from"),
    to: get("to"),
    needsReview: nr === undefined ? undefined : nr === "1" || nr === true,
    cursor: num(get("cursor")),
    limit: num(get("limit")),
  });
}

function buildWhere(brandId: number, orderPrefix: string, f: OrderFilter): { where: string; params: (string | number)[] } {
  const where = ["o.brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (f.status) (where.push("o.fulfillment_status = ?"), params.push(f.status));
  if (f.payment) (where.push("o.payment_status = ?"), params.push(f.payment));
  if (f.country) (where.push("o.ship_country = ?"), params.push(f.country));
  if (f.needsReview !== undefined) (where.push("o.needs_review = ?"), params.push(f.needsReview ? 1 : 0));
  if (f.from) (where.push("o.created_at >= ?"), params.push(`${f.from} 00:00:00`));
  if (f.to) (where.push("o.created_at < ?"), params.push(`${addDays(f.to, 1)} 00:00:00`));
  if (f.cursor !== undefined) (where.push("o.number < ?"), params.push(f.cursor));
  if (f.q) {
    const q = f.q;
    const stripped = orderPrefix && q.toUpperCase().startsWith(orderPrefix.toUpperCase()) ? q.slice(orderPrefix.length) : q;
    if (q.includes("@")) {
      // Prefix range on the expression index (brand_id, lower(customer_email)).
      const prefix = q.toLowerCase();
      where.push("lower(o.customer_email) >= ? AND lower(o.customer_email) < ?");
      params.push(prefix, `${prefix}\u{10FFFF}`);
    } else if (/^\d{1,9}$/.test(stripped.trim().replace(/^#/, ""))) {
      where.push("o.number = ?");
      params.push(Number(stripped.trim().replace(/^#/, "")));
    } else {
      where.push("o.customer_name LIKE ? ESCAPE '\\'");
      params.push(`%${likeEscape(q)}%`);
    }
  }
  return { where: where.join(" AND "), params };
}

export async function searchOrders(env: Env, rawInput: unknown): Promise<{ orders: OrderRow[]; nextCursor: number | null }> {
  const f = FilterSchema.parse(rawInput ?? {});
  const brandId = getBrandId(env);
  const brand = await loadBrand(env);
  const { where, params } = buildWhere(brandId, brand.order_prefix, f);
  const rows = (await env.DB.prepare(`SELECT ${ORDER_COLUMNS} FROM orders o WHERE ${where} ORDER BY o.number DESC LIMIT ?`).bind(...params, f.limit + 1).all<RawOrder>()).results;
  const page = rows.slice(0, f.limit);
  return { orders: page.map((r) => toRow(r, brand.order_prefix)), nextCursor: rows.length > f.limit ? page[page.length - 1]!.number : null };
}

export async function orderCounts(env: Env) {
  const brandId = getBrandId(env);
  const rows = (
    await env.DB.prepare("SELECT fulfillment_status AS f, payment_status AS p, needs_review AS r, COUNT(*) AS n FROM orders WHERE brand_id = ? GROUP BY fulfillment_status, payment_status, needs_review")
      .bind(brandId)
      .all<{ f: string; p: string; r: number; n: number }>()
  ).results;
  const byFulfillment: Record<string, number> = Object.fromEntries(FULFILLMENT_STATES.map((s) => [s, 0]));
  const byPayment: Record<string, number> = Object.fromEntries(PAYMENT_STATES.map((s) => [s, 0]));
  let total = 0;
  let needsReview = 0;
  for (const r of rows) {
    total += r.n;
    byFulfillment[r.f] = (byFulfillment[r.f] ?? 0) + r.n;
    byPayment[r.p] = (byPayment[r.p] ?? 0) + r.n;
    if (r.r === 1) needsReview += r.n;
  }
  return { total, byFulfillment, byPayment, needsReview, refunded: (byPayment["refunded"] ?? 0) + (byPayment["partially_refunded"] ?? 0) };
}

// ---------------------------------------------------------------------------------------------------------------------
// CSV export of the current filter

/** Minor units to a plain decimal string using the currency's own number of decimals (2 when unknown). */
export function minorToDecimal(minor: number, currency: string): string {
  let digits = 2;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    digits = 2;
  }
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  if (digits === 0) return `${sign}${abs}`;
  const base = 10 ** digits;
  return `${sign}${Math.floor(abs / base)}.${String(abs % base).padStart(digits, "0")}`;
}

export async function exportOrdersCsv(env: Env, rawInput: unknown, actor: string): Promise<{ csv: string; rows: number; truncated: boolean }> {
  const f = FilterSchema.parse({ ...(rawInput as object), cursor: undefined, limit: undefined });
  const brandId = getBrandId(env);
  const brand = await loadBrand(env);
  const { where, params } = buildWhere(brandId, brand.order_prefix, f);
  const rows = (await env.DB.prepare(`SELECT ${ORDER_COLUMNS} FROM orders o WHERE ${where} ORDER BY o.number DESC LIMIT ?`).bind(...params, MAX_ORDER_EXPORT_ROWS + 1).all<RawOrder>()).results;
  const page = rows.slice(0, MAX_ORDER_EXPORT_ROWS);
  const headers = ["Order", "Date", "Name", "Email", "Country", "Currency", "Total", "Total (minor units)", "Refunded (minor units)", "Payment", "Fulfilment", "Needs review", "Tracking number", "Tracking carrier", "Subtotal (minor units)", "Discount code", "Discount (minor units)", "Gift card (minor units)", "Put back on gift card (minor units)"];
  const body = page.map((r) => [
    `${brand.order_prefix}${r.number}`,
    r.created_at,
    r.customer_name,
    r.customer_email,
    r.ship_country,
    r.currency,
    minorToDecimal(r.total_minor, r.currency),
    String(r.total_minor),
    String(r.refunded_minor),
    r.payment_status,
    r.fulfillment_status,
    r.needs_review === 1 ? "yes" : "no",
    r.tracking_number ?? "",
    r.tracking_carrier ?? "",
    String(r.subtotal_minor ?? ""),
    r.discount_code ?? "",
    String(r.discount_minor ?? 0),
    String(r.gift_card_minor ?? 0),
    String(r.gift_card_refunded_minor ?? 0),
  ]);
  await auditStatement(env, actor, "orders.csv_export", "orders", null, { rows: page.length, filter: { ...f, cursor: undefined, limit: undefined } }).run();
  return { csv: toCsv(headers, body), rows: page.length, truncated: rows.length > MAX_ORDER_EXPORT_ROWS };
}

// ---------------------------------------------------------------------------------------------------------------------
// Internal notes (order_events of type 'note')

const NoteSchema = z.object({ actor: Actor, orderId: z.string().min(1).max(120), note: z.string().trim().min(1).max(1000) }).strict();

export interface OrderNote {
  id: string;
  message: string;
  actor: string;
  createdAt: string;
}

async function assertOrder(env: Env, orderId: string): Promise<void> {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM orders WHERE brand_id = ? AND id = ?").bind(getBrandId(env), orderId).first();
  if (!row) throw notFound("order");
}

export async function listOrderNotes(env: Env, orderId: string): Promise<{ notes: OrderNote[] }> {
  await assertOrder(env, orderId);
  const rows = (
    await env.DB.prepare("SELECT id, message, actor, created_at FROM order_events WHERE order_id = ? AND brand_id = ? AND type = 'note' ORDER BY created_at DESC, rowid DESC LIMIT 200")
      .bind(orderId, getBrandId(env))
      .all<{ id: string; message: string; actor: string; created_at: string }>()
  ).results;
  return { notes: rows.map((r) => ({ id: r.id, message: r.message, actor: r.actor, createdAt: r.created_at })) };
}

export async function addOrderNote(env: Env, rawInput: unknown): Promise<{ note: OrderNote }> {
  const input = NoteSchema.parse(rawInput);
  const brandId = getBrandId(env);
  await assertOrder(env, input.orderId);
  const id = newId("oev");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'note', ?, ?)").bind(id, input.orderId, brandId, input.note, input.actor),
    auditStatement(env, input.actor, "order.note", "orders", input.orderId, { length: input.note.length }),
  ]);
  const row = await env.DB.prepare("SELECT created_at FROM order_events WHERE id = ?").bind(id).first<{ created_at: string }>();
  return { note: { id, message: input.note, actor: input.actor, createdAt: row?.created_at ?? "" } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Customers

export interface CustomerRow {
  email: string;
  name: string;
  orderCount: number;
  firstOrderAt: string;
  lastOrderAt: string;
  lastOrderNumber: number;
  lastOrderReference: string;
  shipCountry: string;
  totals: { currency: string; orders: number; spentMinor: number; refundedMinor: number }[];
  /** Their customer account, or null. */
  account: AccountView | null;
}

const CustomerListSchema = z.object({
  q: z.string().trim().max(120).optional(),
  cursor: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

async function customerDetails(env: Env, brandId: number, prefix: string, groups: { email: string; n: number; first_at: string; last_at: string; last_number: number }[]): Promise<CustomerRow[]> {
  if (groups.length === 0) return [];
  const emails = groups.map((g) => g.email);
  const numbers = groups.map((g) => g.last_number);
  const [accounts, tot, latest] = await Promise.all([
    accountsByEmail(env, emails),
    env.DB.prepare(
      `SELECT lower(customer_email) AS email, currency, COUNT(*) AS orders, SUM(total_minor) AS spent, SUM(refunded_minor) AS refunded FROM orders WHERE brand_id = ? AND lower(customer_email) IN (${placeholders(emails.length)}) GROUP BY lower(customer_email), currency`,
    )
      .bind(brandId, ...emails)
      .all<{ email: string; currency: string; orders: number; spent: number; refunded: number }>(),
    env.DB.prepare(`SELECT number, customer_name, ship_country FROM orders WHERE brand_id = ? AND number IN (${placeholders(numbers.length)})`)
      .bind(brandId, ...numbers)
      .all<{ number: number; customer_name: string; ship_country: string }>(),
  ]);
  const latestBy = new Map(latest.results.map((r) => [r.number, r]));
  return groups.map((g) => ({
    email: g.email,
    name: latestBy.get(g.last_number)?.customer_name ?? "",
    orderCount: g.n,
    firstOrderAt: g.first_at,
    lastOrderAt: g.last_at,
    lastOrderNumber: g.last_number,
    lastOrderReference: `${prefix}${g.last_number}`,
    shipCountry: latestBy.get(g.last_number)?.ship_country ?? "",
    totals: tot.results.filter((t) => t.email === g.email).map((t) => ({ currency: t.currency, orders: t.orders, spentMinor: t.spent, refundedMinor: t.refunded })),
    account: accounts.get(g.email) ?? null,
  }));
}

export async function listCustomers(env: Env, rawInput: unknown): Promise<{ customers: CustomerRow[]; nextCursor: number | null }> {
  const input = CustomerListSchema.parse(rawInput ?? {});
  const brandId = getBrandId(env);
  const brand = await loadBrand(env);
  const where = ["brand_id = ?", "customer_email != ''"];
  const params: (string | number)[] = [brandId];
  if (input.q) {
    where.push("(lower(customer_email) LIKE ? ESCAPE '\\' OR customer_name LIKE ? ESCAPE '\\')");
    params.push(`${likeEscape(input.q.toLowerCase())}%`, `%${likeEscape(input.q)}%`);
  }
  const having = input.cursor !== undefined ? "HAVING MAX(number) < ?" : "";
  if (input.cursor !== undefined) params.push(input.cursor);
  const groups = (
    await env.DB.prepare(
      `SELECT lower(customer_email) AS email, COUNT(*) AS n, MIN(created_at) AS first_at, MAX(created_at) AS last_at, MAX(number) AS last_number FROM orders WHERE ${where.join(" AND ")} GROUP BY lower(customer_email) ${having} ORDER BY last_number DESC LIMIT ?`,
    )
      .bind(...params, input.limit + 1)
      .all<{ email: string; n: number; first_at: string; last_at: string; last_number: number }>()
  ).results;
  const page = groups.slice(0, input.limit);
  const customers = await customerDetails(env, brandId, brand.order_prefix, page);
  return { customers, nextCursor: groups.length > input.limit ? page[page.length - 1]!.last_number : null };
}

const CustomerDetailSchema = z.object({
  email: z.email().max(254),
  cursor: z.number().int().positive().optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export async function getCustomer(env: Env, rawInput: unknown) {
  const input = CustomerDetailSchema.parse(rawInput ?? {});
  const email = input.email.toLowerCase();
  const brandId = getBrandId(env);
  const brand = await loadBrand(env);
  const summary = (
    await env.DB.prepare("SELECT lower(customer_email) AS email, COUNT(*) AS n, MIN(created_at) AS first_at, MAX(created_at) AS last_at, MAX(number) AS last_number FROM orders WHERE brand_id = ? AND lower(customer_email) = ? GROUP BY lower(customer_email)")
      .bind(brandId, email)
      .all<{ email: string; n: number; first_at: string; last_at: string; last_number: number }>()
  ).results;
  if (summary.length === 0) {
    // An account without an order yet.
    const account = (await accountsByEmail(env, [email])).get(email);
    if (!account) throw notFound("customer");
    return { customer: { email, name: account.name, orderCount: 0, firstOrderAt: null, lastOrderAt: null, lastOrderNumber: null, lastOrderReference: null, shipCountry: "", totals: [], account, phone: null, address: null }, orders: [], nextCursor: null };
  }
  const [customer] = await customerDetails(env, brandId, brand.order_prefix, summary);
  const latest = await env.DB.prepare(
    "SELECT customer_phone, ship_line1, ship_line2, ship_city, ship_state, ship_postal_code, ship_country FROM orders WHERE brand_id = ? AND number = ?",
  )
    .bind(brandId, summary[0]!.last_number)
    .first<{ customer_phone: string | null; ship_line1: string; ship_line2: string | null; ship_city: string; ship_state: string | null; ship_postal_code: string; ship_country: string }>();
  const where = ["o.brand_id = ?", "lower(o.customer_email) = ?"];
  const params: (string | number)[] = [brandId, email];
  if (input.cursor !== undefined) (where.push("o.number < ?"), params.push(input.cursor));
  const rows = (await env.DB.prepare(`SELECT ${ORDER_COLUMNS} FROM orders o WHERE ${where.join(" AND ")} ORDER BY o.number DESC LIMIT ?`).bind(...params, input.limit + 1).all<RawOrder>()).results;
  const page = rows.slice(0, input.limit);
  return {
    customer: {
      ...customer!,
      phone: latest?.customer_phone ?? null,
      address: latest
        ? { line1: latest.ship_line1, line2: latest.ship_line2, city: latest.ship_city, state: latest.ship_state, postalCode: latest.ship_postal_code, country: latest.ship_country }
        : null,
    },
    orders: page.map((r) => toRow(r, brand.order_prefix)),
    nextCursor: rows.length > input.limit ? page[page.length - 1]!.number : null,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Global search (Cmd+K): orders, customers, pages. Products are searched through the catalogue list.

export async function globalSearch(env: Env, rawQ: string) {
  const q = rawQ.trim();
  if (q.length < 2) throw new ServiceError("invalid_input", "type at least 2 characters", 400);
  const brandId = getBrandId(env);
  const [orders, customers, pages] = await Promise.all([
    searchOrders(env, { q, limit: 5 }),
    listCustomers(env, { q, limit: 5 }),
    env.DB.prepare("SELECT id, slug, title FROM pages WHERE brand_id = ? AND (title LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\') ORDER BY slug LIMIT 5")
      .bind(brandId, `%${likeEscape(q)}%`, `%${likeEscape(q)}%`)
      .all<{ id: string; slug: string; title: string }>(),
  ]);
  return { orders: orders.orders, customers: customers.customers, pages: pages.results };
}
