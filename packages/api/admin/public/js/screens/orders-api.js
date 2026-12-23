// API adapters for the orders screens: ONE function per endpoint, following docs/api-admin-operations.md and
// packages/api/src/admin/routes/orders.ts. When a contract changes, this file is the only place to follow it.
// Screens never call fetch/api directly. Nothing store-specific lives here: prefix, symbols and names come from API data.
import { api, ApiError } from "../lib/api.js";
import { state } from "../lib/state.js";
import { normalizeCustomer, normalizeEvent, normalizeItem, normalizeOrder, prefixFromReference, sinceDate, tabToQuery } from "./orders-model.js";
import { normalizeDashboard } from "./dashboard-model.js";

// ---- order prefix ("PFX-1007" style), learned from `reference` fields or settings ----
let prefix = "";
export const getOrderPrefix = () => prefix;
export function learnPrefixFrom(rows) {
  for (const r of rows || []) {
    const p = prefixFromReference(r.reference || r.lastOrderReference, r.number ?? r.lastOrderNumber);
    if (p) { prefix = p; return; }
  }
}
let prefixAsked = false;
/** Fallback for deep links to one order (the base detail route has no `reference`): GET /api/admin/settings -> brand.orderPrefix. */
export async function ensurePrefix() {
  if (prefix || prefixAsked) return prefix;
  prefixAsked = true;
  try {
    const s = await api.get("/api/admin/settings");
    if (s && s.brand && typeof s.brand.orderPrefix === "string") prefix = s.brand.orderPrefix;
  } catch { /* the reference falls back to "#number" */ }
  return prefix;
}
/** Symbols by currency code from the public store config ({ USD: "$" ... }). */
export const currencySymbols = () => Object.fromEntries(((state.store && state.store.currencies) || []).map((c) => [c.currency, c.symbol]));

// ---- orders ----

/** Query string params shared by order-search and order-export. */
function filterParams({ tab = "all", q = "", payment = "", country = "", sinceDays = 0 } = {}) {
  const tq = tabToQuery(tab);
  return { q: q.trim(), status: tq.status, needsReview: tq.needsReview, payment: payment || tq.payment, country, from: sinceDate(sinceDays) };
}

/** GET /api/admin/order-search -> { orders: [canonical row], nextCursor } */
export async function fetchOrders(filters = {}, { cursor = null, limit = 50 } = {}) {
  const res = await api.get("/api/admin/order-search", { ...filterParams(filters), cursor, limit });
  const orders = (res.orders || []).map(normalizeOrder);
  learnPrefixFrom(orders);
  return { orders, nextCursor: res.nextCursor ?? null };
}

/** GET /api/admin/order-counts -> { total, byFulfillment, byPayment, needsReview, refunded }. Never throws: tabs just show no counts. */
export async function fetchOrderCounts() {
  try { return await api.get("/api/admin/order-counts"); } catch { return null; }
}

/** GET /api/admin/orders/:id -> { order, items, events } (base route, raw columns, normalised here). */
export async function fetchOrder(id) {
  const res = await api.get(`/api/admin/orders/${encodeURIComponent(id)}`);
  await ensurePrefix();
  return { order: normalizeOrder(res.order), items: (res.items || []).map(normalizeItem), events: (res.events || []).map(normalizeEvent), files: res.files || null, giftCards: res.giftCards || null };
}

/** POST /api/admin/orders/:id/transition { to, trackingNumber?, trackingCarrier?, note?, allowBackward? }. The server drops allowBackward for staff. */
export const transitionOrder = (id, body) => api.post(`/api/admin/orders/${encodeURIComponent(id)}/transition`, body);

/** POST /api/admin/orders/:id/resolve-review { note } */
export const resolveReview = (id, note) => api.post(`/api/admin/orders/${encodeURIComponent(id)}/resolve-review`, { note });

/** GET /api/admin/orders/:id/notes -> [{ id, message, actor, createdAt }] newest first. Never throws (notes are a nice-to-have). */
export async function fetchNotes(id) {
  try { return (await api.get(`/api/admin/orders/${encodeURIComponent(id)}/notes`)).notes || []; } catch { return []; }
}
/** POST /api/admin/orders/:id/notes { note } -> { note } */
export async function addNote(id, note) {
  return (await api.post(`/api/admin/orders/${encodeURIComponent(id)}/notes`, { note })).note;
}

/** POST /api/admin/orders/:id/resend-confirmation -> { email: { id, status: "sent" | "queued" | "failed", error? } }. 409 email_not_configured until RESEND_API_KEY and EMAIL_FROM are set. */
export async function resendConfirmation(id) {
  return (await api.post(`/api/admin/orders/${encodeURIComponent(id)}/resend-confirmation`, {})).email;
}

/** POST /api/admin/orders/:id/files/allow -> { files, missing }: a fresh set of downloads and days for every file. */
export const allowDownloads = (id) => api.post(`/api/admin/orders/${encodeURIComponent(id)}/files/allow`, {});
/** POST /api/admin/orders/:id/files/send -> { files, missing, email: { status, error? } | null }. Adds files put on the product since, then sends the email with the links. `email` is null when email is not set up. */
export const sendFiles = (id) => api.post(`/api/admin/orders/${encodeURIComponent(id)}/files/send`, {});

/** GET /api/admin/orders/:id/refunds -> { totalMinor, refundedMinor, refundableMinor, canRefund, cannotRefundReason, refunds[] } (owner only in the UI; a 403 is returned as null). */
export async function fetchRefunds(id) {
  try { return await api.get(`/api/admin/orders/${encodeURIComponent(id)}/refunds`); } catch (e) { if (e.status === 403) return null; throw e; }
}
/** POST /api/admin/orders/:id/refunds { amountMinor?, reason, note? } (owner) -> { refund, order } */
export const createRefund = (id, body) => api.post(`/api/admin/orders/${encodeURIComponent(id)}/refunds`, body);

/** POST /api/admin/orders/:id/gift-card-refund { amountMinor?, note? } (owner) -> { amountMinor, order }: puts the gift card part of the order back on the card. */
export const refundToGiftCard = (id, body) => api.post(`/api/admin/orders/${encodeURIComponent(id)}/gift-card-refund`, body);
/** PATCH /api/admin/gift-cards/:id { active, reason? } (owner) */
export const switchGiftCard = (id, body) => api.patch(`/api/admin/gift-cards/${encodeURIComponent(id)}`, body);

/**
 * GET /api/admin/order-export?<same filters as the list> -> a CSV file (500 rows at most; `X-Export-Truncated: 1` when more matched).
 * Returns { truncated }.
 */
export async function exportOrdersCsv(filters) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(filterParams(filters))) if (v) p.set(k, v);
  const res = await fetch(`/api/admin/order-export${p.toString() ? "?" + p : ""}`, { credentials: "same-origin", headers: { accept: "text/csv" } });
  if (!res.ok) {
    let body = null;
    try { body = await res.json(); } catch { /* not JSON */ }
    throw new ApiError(res.status, body);
  }
  download(`orders-${stamp()}.csv`, await res.text());
  return { truncated: res.headers.get("x-export-truncated") === "1" };
}

export const stamp = () => new Date().toISOString().slice(0, 10);
/** Saves text as a file through a temporary link. */
export function download(filename, text, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- badges ----

/** GET /api/admin/badges -> { reviewCount, inboxCount }, handed to the shell. Errors are ignored: a badge must never break a screen. */
export async function refreshBadges() {
  try {
    const b = await api.get("/api/admin/badges");
    window.dispatchEvent(new CustomEvent("admin:badges", { detail: b }));
    return b;
  } catch { return null; }
}

// ---- dashboard ----

/** GET /api/admin/dashboard -> normalised model (dashboard-model.js). */
export async function fetchDashboard() {
  const res = await api.get("/api/admin/dashboard");
  const dash = normalizeDashboard(res);
  learnPrefixFrom(dash.recent);
  return dash;
}

// ---- customers ----

/** GET /api/admin/customers?q=&cursor=&limit= -> { customers, nextCursor } (cursor = last order number of the page). */
export async function fetchCustomers({ q = "", cursor = null } = {}) {
  const res = await api.get("/api/admin/customers", { q: q.trim(), cursor, limit: 50 });
  const customers = (res.customers || []).map(normalizeCustomer);
  learnPrefixFrom(customers);
  return { customers, nextCursor: res.nextCursor ?? null };
}

/** GET /api/admin/customer?email=&cursor= -> { customer, orders, nextCursor } */
export async function fetchCustomer(email, { cursor = null } = {}) {
  const res = await api.get("/api/admin/customer", { email, cursor, limit: 50 });
  const orders = (res.orders || []).map(normalizeOrder);
  learnPrefixFrom(orders);
  return { customer: normalizeCustomer(res.customer || {}), orders, nextCursor: res.nextCursor ?? null };
}
