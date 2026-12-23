// Pure, DOM-free helpers for the orders screens (dashboard, orders, order detail, fulfilment, customers).
// Everything here is unit tested in packages/api/admin/test/orders-model.test.ts. No store name, currency or country is hard-coded:
// symbols, the order prefix and country names come from API data or from the platform (Intl).
import { money, parseMoney, parseTs } from "../lib/format.js";

// ---------- API shapes ----------
// The list/search routes answer camelCase rows; the base detail route (GET /orders/:id) answers raw snake_case columns.
// Everything the screens use goes through these so both spellings end up identical.

const pickKey = (o, camel, snake) => (o[camel] !== undefined ? o[camel] : o[snake]);

export function normalizeOrder(o) {
  const v = (camel, snake) => pickKey(o, camel, snake);
  return {
    id: o.id,
    number: o.number,
    reference: o.reference || "",
    customerName: v("customerName", "customer_name") ?? "",
    customerEmail: v("customerEmail", "customer_email") ?? "",
    customerPhone: v("customerPhone", "customer_phone") ?? "",
    shipLine1: v("shipLine1", "ship_line1") ?? "",
    shipLine2: v("shipLine2", "ship_line2") ?? "",
    shipCity: v("shipCity", "ship_city") ?? "",
    shipState: v("shipState", "ship_state") ?? "",
    shipPostalCode: v("shipPostalCode", "ship_postal_code") ?? "",
    shipCountry: v("shipCountry", "ship_country") ?? "",
    currency: o.currency ?? "",
    subtotalMinor: v("subtotalMinor", "subtotal_minor") ?? null,
    totalMinor: v("totalMinor", "total_minor") ?? 0,
    discountMinor: v("discountMinor", "discount_minor") ?? 0,
    giftCardMinor: v("giftCardMinor", "gift_card_minor") ?? 0,
    giftCardRefundedMinor: v("giftCardRefundedMinor", "gift_card_refunded_minor") ?? 0,
    discountCode: v("discountCode", "discount_code") ?? "",
    refundedMinor: v("refundedMinor", "refunded_minor") ?? 0,
    paymentStatus: v("paymentStatus", "payment_status") ?? "paid",
    fulfillmentStatus: v("fulfillmentStatus", "fulfillment_status") ?? "unfulfilled",
    needsReview: !!v("needsReview", "needs_review"),
    itemCount: v("itemCount", "item_count") ?? null,
    createdAt: v("createdAt", "created_at") ?? "",
    updatedAt: v("updatedAt", "updated_at") ?? "",
    shippedAt: v("shippedAt", "shipped_at") ?? "",
    trackingNumber: v("trackingNumber", "tracking_number") ?? "",
    trackingCarrier: v("trackingCarrier", "tracking_carrier") ?? "",
    note: o.note ?? "",
    stripePaymentIntentId: v("stripePaymentIntentId", "stripe_payment_intent_id") ?? "",
    /** False: the order has only files, so nothing is posted. */
    requiresShipping: v("requiresShipping", "requires_shipping") === undefined ? true : !!v("requiresShipping", "requires_shipping"),
    exportBatch: normalizeExportBatch(o.exportBatch),
  };
}
/** { id, kind, fileName, createdAt } of the file the order was sent in, or null (old API, or never sent). */
export function normalizeExportBatch(b) {
  if (!b || typeof b !== "object" || !b.id) return null;
  return { id: String(b.id), kind: b.kind || "", fileName: b.fileName ?? b.file_name ?? "", createdAt: b.createdAt ?? b.created_at ?? "" };
}
/** The item's CURRENT primary supplier source (supplier name and link, supplier SKU, DSers product id and state), or null when none is linked. */
export function normalizeSupplier(s) {
  if (!s || typeof s !== "object") return null;
  return {
    sourceId: s.sourceId ?? s.source_id ?? "",
    supplierName: s.supplierName ?? s.supplier_name ?? "",
    supplierKind: s.supplierKind ?? s.supplier_kind ?? "",
    supplierUrl: s.supplierUrl ?? s.supplier_url ?? "",
    supplierSku: s.supplierSku ?? s.supplier_sku ?? "",
    dsersProductId: s.dsersProductId ?? s.dsers_product_id ?? "",
    dsersState: s.dsersState ?? s.dsers_state ?? "",
  };
}
export function normalizeItem(i) {
  const v = (camel, snake) => pickKey(i, camel, snake);
  return {
    id: i.id,
    productTitle: v("productTitle", "product_title") ?? "",
    variantTitle: v("variantTitle", "variant_title") ?? "",
    sku: i.sku ?? "",
    supplierSku: v("supplierSku", "supplier_sku") ?? "",
    // The supplier SKU recorded when the order was placed. A newer API names it supplierSkuAtPurchase; the base route's snapshot column is the same value.
    supplierSkuAtPurchase: v("supplierSkuAtPurchase", "supplier_sku_at_purchase") ?? v("supplierSku", "supplier_sku") ?? "",
    productId: v("productId", "product_id") ?? "",
    supplier: normalizeSupplier(i.supplier),
    requiresShipping: v("requiresShipping", "requires_shipping") === undefined ? true : !!v("requiresShipping", "requires_shipping"),
    giftCard: !!v("giftCard", "gift_card"),
    quantity: i.quantity ?? 1,
    stockTaken: v("stockTaken", "stock_taken") ?? 0, // off the stock count, and how many of those came back
    stockReturned: v("stockReturned", "stock_returned") ?? 0,
    unitPriceMinor: v("unitPriceMinor", "unit_price_minor") ?? 0,
    unitCostUsdMinor: v("unitCostUsdMinor", "unit_cost_usd_minor") ?? null,
  };
}
export function normalizeEvent(e) {
  return { type: e.type || "", message: e.message || "", actor: e.actor || "", createdAt: pickKey(e, "createdAt", "created_at") || "" };
}
/** "PFX-1007" + 1007 -> "PFX-". Lets the screens learn the prefix from any row without a settings call. */
export function prefixFromReference(reference, number) {
  const r = String(reference || "");
  const n = String(number ?? "");
  return n && r.endsWith(n) && r.length > n.length ? r.slice(0, r.length - n.length) : "";
}

// ---------- files ----------

const FILE_STATES = { refunded: "Closed: refunded", cancelled: "Closed: cancelled", disputed: "On hold: disputed", expired: "Time is up", used_up: "None left" };
/** Why a file of an order cannot be downloaded now, or null while it can. */
export const fileClosed = (f) => FILE_STATES[f.state] || null;
/** "2 of 5 downloads used, until 21 Jan 2027". */
export function fileUse(f, date) {
  const used = f.limit === null ? `${f.used} ${f.used === 1 ? "download" : "downloads"}` : `${f.used} of ${f.limit} downloads used`;
  return f.expiresAt ? `${used}, until ${date(f.expiresAt)}` : used;
}

// ---------- statuses ----------

/** Happy path in order. `cancelled` sits outside it (mirrors packages/api/src/services/orders-admin.ts). */
export const FULFILMENT_STEPS = ["unfulfilled", "exported", "ordered", "shipped", "delivered"];
export const FULFILMENT_STATES = [...FULFILMENT_STEPS, "cancelled"];

export const FULFILMENT_LABELS = {
  unfulfilled: "Unfulfilled",
  exported: "Sent to supplier",
  ordered: "Ordered",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
// Colour is never the only signal: every badge also carries its text label.
const FULFILMENT_TONES = { unfulfilled: "y", exported: "bl", ordered: "k", shipped: "g", delivered: "g", cancelled: "r" };

export const PAYMENT_LABELS = { paid: "Paid", partially_refunded: "Partially refunded", refunded: "Refunded", disputed: "Disputed" };
const PAYMENT_TONES = { paid: "g", partially_refunded: "y", refunded: "r", disputed: "r" };

const titleCase = (s) => String(s || "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function fulfilmentBadge(status) {
  return { label: FULFILMENT_LABELS[status] || titleCase(status) || "Unknown", tone: FULFILMENT_TONES[status] ?? "" };
}
export function paymentBadge(status) {
  return { label: PAYMENT_LABELS[status] || titleCase(status) || "Unknown", tone: PAYMENT_TONES[status] ?? "" };
}
/** "PFX-1007" style reference. With no prefix known it falls back to "#1007". */
export function orderRef(prefix, number) {
  if (number === null || number === undefined || number === "") return "";
  return prefix ? `${prefix}${number}` : `#${number}`;
}

// ---------- state machine (client mirror of isAllowedTransition; the server stays the authority) ----------

export function isAllowedTransition(from, to, allowBackward) {
  if (from === to) return false;
  const rank = (s) => FULFILMENT_STEPS.indexOf(s);
  if (to === "cancelled") return from !== "delivered" || allowBackward;
  if (from === "cancelled") return allowBackward;
  if (rank(from) < 0 || rank(to) < 0) return false;
  return rank(to) > rank(from) || allowBackward;
}

const ACTION_LABELS = { exported: "Mark as sent to supplier", ordered: "Mark as ordered", shipped: "Mark as shipped", delivered: "Mark as delivered" };

/**
 * What the staff member may do next.
 *  forward:  every later step (staff and owners). First one is the primary action.
 *  backward: earlier steps, owners only, always needs a confirmation.
 *  cancel:   anything that is not delivered or cancelled; the order is not refunded by cancelling.
 *  reopen:   a cancelled order back to Unfulfilled, owners only.
 * `needsTracking` is true when the move needs a tracking number first (to shipped, none stored yet).
 */
export function transitionOptions(status, { owner = false, hasTracking = false } = {}) {
  const idx = FULFILMENT_STEPS.indexOf(status);
  const out = { forward: [], backward: [], cancel: null, reopen: null };
  if (status === "cancelled") {
    if (owner) out.reopen = { to: "unfulfilled", label: "Reopen as Unfulfilled" };
    return out;
  }
  if (idx < 0) return out;
  FULFILMENT_STEPS.slice(idx + 1).forEach((to, i) => {
    out.forward.push({ to, label: ACTION_LABELS[to], primary: i === 0, needsTracking: to === "shipped" && !hasTracking });
  });
  if (owner) {
    FULFILMENT_STEPS.slice(0, idx).reverse().forEach((to) => out.backward.push({ to, label: `Move back to ${FULFILMENT_LABELS[to]}` }));
  }
  if (status !== "delivered" || owner) out.cancel = { to: "cancelled", label: "Cancel order" };
  return out;
}

/** Lower-case phrase for "Marked as ...": "ordered", "shipped", "sent to supplier". */
export const statusPhrase = (status) => (status === "exported" ? "sent to supplier" : String(FULFILMENT_LABELS[status] || status).toLowerCase());

/** Stepper model for the order detail screen. */
export function stepperSteps(status) {
  const idx = FULFILMENT_STEPS.indexOf(status);
  return FULFILMENT_STEPS.map((id, i) => ({
    id,
    label: FULFILMENT_LABELS[id],
    state: status === "cancelled" ? "todo" : i < idx ? "done" : i === idx ? "current" : "todo",
  }));
}

// ---------- addresses ----------

let regionNames = null;
export function countryName(code) {
  if (!code) return "";
  try {
    regionNames ||= new Intl.DisplayNames(["en"], { type: "region" });
    return regionNames.of(String(code).toUpperCase()) || code;
  } catch {
    return code;
  }
}
export function addressLines(o) {
  const cityLine = [o.shipCity, o.shipState, o.shipPostalCode].filter(Boolean).join(" ");
  return [o.customerName, o.shipLine1, o.shipLine2, cityLine, countryName(o.shipCountry)].filter((l) => l && String(l).trim());
}
export const addressText = (o) => addressLines(o).join("\n");

// ---------- money ----------

/** Currency symbol lookup: `symbols` = { USD: "$" ... } from the store config; falls back to "CODE ". */
export function symbolFor(symbols, code) {
  return (symbols && symbols[code]) || (code ? `${code} ` : "");
}
export const moneyIn = (minor, currency, symbols) => money(minor, symbolFor(symbols, currency));
export const remainingRefundable = (o) => Math.max(0, (o.totalMinor || 0) - (o.refundedMinor || 0));
export const canRefund = (o) => o.paymentStatus !== "refunded" && remainingRefundable(o) > 0;

/** Parses the refund amount typed by an owner. Never floats. */
export function validateRefund(text, remainingMinor) {
  const minor = parseMoney(text);
  if (minor === null) return { ok: false, error: "Enter an amount like 25.00" };
  if (minor <= 0) return { ok: false, error: "The amount must be more than zero" };
  if (minor > remainingMinor) return { ok: false, error: "That is more than the remaining refundable amount" };
  return { ok: true, minor };
}

/** Two amounts typed for one refund: what goes back through the payment provider, and what goes back on the gift card. Empty counts as nothing. */
export function validateSplitRefund(cardText, giftText, cardLeft, giftLeft) {
  const one = (text, left) => (String(text || "").trim() === "" || parseMoney(text) === 0 ? { ok: true, minor: 0 } : validateRefund(text, left));
  const card = one(cardText, cardLeft);
  const gift = one(giftText, giftLeft);
  if (!card.ok) return { ok: false, error: `Card payment: ${card.error.toLowerCase()}` };
  if (!gift.ok) return { ok: false, error: `Gift card: ${gift.error.toLowerCase()}` };
  if (card.minor + gift.minor === 0) return { ok: false, error: "Enter an amount to refund" };
  return { ok: true, card: card.minor, gift: gift.minor };
}

/** Real margin only when cost and price share a currency; otherwise null (no exchange-rate guessing). */
export function itemMarginPct(item, orderCurrency) {
  if (orderCurrency !== "USD" || item.unitCostUsdMinor === null || item.unitCostUsdMinor === undefined || !item.unitPriceMinor) return null;
  return Math.round(((item.unitPriceMinor - item.unitCostUsdMinor) / item.unitPriceMinor) * 100);
}

// ---------- dates ----------

const pad = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Today 14:02", "Yesterday", "24 Nov", "24 Nov 2025" (other years), as in the Orders board. Local time. */
export function listDate(ts, now = new Date()) {
  const d = parseTs(ts);
  if (!d) return "–";
  const sod = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((sod(now) - sod(d)) / 86400000);
  if (days === 0) return `Today ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (days === 1) return "Yesterday";
  const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === now.getFullYear() ? base : `${base} ${d.getFullYear()}`;
}

// ---------- order list helpers ----------

export const STATUS_TABS = [
  { id: "all", label: "All" },
  { id: "unfulfilled", label: "Unfulfilled" },
  { id: "exported", label: FULFILMENT_LABELS.exported },
  { id: "ordered", label: "Ordered" },
  { id: "shipped", label: "Shipped" },
  { id: "delivered", label: "Delivered" },
  { id: "cancelled", label: "Cancelled" },
  { id: "review", label: "Needs review" },
  { id: "refunded", label: "Refunded" },
];

/** Tab id -> params for GET /api/admin/order-search. */
export function tabToQuery(tab) {
  if (tab === "review") return { status: "", needsReview: "1" };
  if (tab === "refunded") return { status: "", payment: "refunded" };
  if (FULFILMENT_STATES.includes(tab)) return { status: tab };
  return { status: "" };
}
/** Count shown on a tab, from GET /order-counts ({ total, byFulfillment, byPayment, needsReview }). null = unknown (no number shown). */
export function tabCount(counts, tab) {
  if (!counts) return null;
  if (tab === "all") return counts.total ?? null;
  if (tab === "review") return counts.needsReview ?? null;
  if (tab === "refunded") return counts.byPayment ? counts.byPayment.refunded ?? null : null;
  return counts.byFulfillment ? counts.byFulfillment[tab] ?? 0 : null;
}
/** "Last 30 days" etc. -> YYYY-MM-DD (UTC) for the `from` filter, or "" for any date. */
export function sinceDate(days, now = new Date()) {
  if (!days) return "";
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (days - 1))).toISOString().slice(0, 10);
}

/** Rows that "Mark as ordered" can be applied to in bulk (never orders waiting on a human review). */
export const bulkOrderable = (o) => !o.needsReview && (o.fulfillmentStatus === "unfulfilled" || o.fulfillmentStatus === "exported");

// ---------- CSV (client side; mirrors packages/api/src/exports/csv.ts formula-injection protection) ----------

const NUMBERISH = /^[+-]?[0-9][0-9 ().-]*$/;
export function neutraliseCell(value) {
  const v = String(value ?? "");
  if (v === "") return v;
  const first = v[0];
  if (first === "=" || first === "@" || first === "\t" || first === "\r") return `'${v}`;
  if ((first === "+" || first === "-") && !NUMBERISH.test(v)) return `'${v}`;
  return v;
}
export function escapeCsvCell(value) {
  const safe = neutraliseCell(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
export function toCsv(headers, rows) {
  return [headers, ...rows].map((r) => r.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
}
const minorText = (m) => (m === null || m === undefined ? "" : `${Math.floor(m / 100)}.${String(m % 100).padStart(2, "0")}`);
/** CSV of orders already loaded in the browser (the queue export, and the fallback when the server export is unavailable). */
export function ordersToCsv(orders, prefix = "") {
  const headers = ["Order", "Date", "Name", "Email", "Country", "Currency", "Total", "Payment", "Fulfilment", "Needs review", "Tracking number", "Tracking carrier"];
  const rows = orders.map((o) => [
    o.reference || orderRef(prefix, o.number), o.createdAt || "", o.customerName || "", o.customerEmail || "", o.shipCountry || "", o.currency || "",
    minorText(o.totalMinor), o.paymentStatus || "", o.fulfillmentStatus || "", o.needsReview ? "yes" : "no", o.trackingNumber || "", o.trackingCarrier || "",
  ]);
  return toCsv(headers, rows);
}

// ---------- timeline ----------

/** Dot colour for an order_events row. Text is always shown too. */
export function eventTone(type) {
  if (/cancel|refund|dispute|fail/.test(type || "")) return "#DC2626";
  if (/review|flag|oversold/.test(type || "") && !/resolved/.test(type)) return "#D97706";
  if (/ship|deliver|paid|payment|created|resolved|ordered|exported/.test(type || "")) return "#16A34A";
  return "#A1A1AA";
}
/** The API returns newest first; the board reads oldest first. */
export const timelineOrder = (events) => [...events].reverse();

/** Pulls the human reason out of the note the checkout flow writes ("Needs review: a; b"). Returns "" if the note is something else. */
export function reviewReason(order) {
  const m = /^Needs review:\s*(.*)$/s.exec(order.note || "");
  return m ? m[1].trim() : "";
}
export const isSystemNote = (note) => /^Needs review:/.test(note || "");

// ---------- tracking ----------

export const CARRIER_SUGGESTIONS = ["DHL", "FedEx", "UPS", "USPS", "Royal Mail", "Canada Post", "Australia Post", "NZ Post", "Other"];

/** Validates the tracking form; carrier is optional, the number is required for "shipped". */
export function validateTracking({ number, carrier }) {
  const n = String(number || "").trim();
  if (!n) return { ok: false, error: "Enter the tracking number" };
  if (n.length > 100) return { ok: false, error: "The tracking number is too long (100 characters at most)" };
  const c = String(carrier || "").trim();
  if (c.length > 100) return { ok: false, error: "The carrier name is too long (100 characters at most)" };
  return { ok: true, trackingNumber: n, trackingCarrier: c || undefined };
}

// ---------- fulfilment queue ----------

export const QUEUE_COLUMNS = [
  { id: "unfulfilled", title: "To send", hint: "Paid orders waiting to go to your supplier." },
  { id: "exported", title: FULFILMENT_LABELS.exported, hint: "Your supplier has them. Mark them as ordered once they are placed and paid for." },
  { id: "ordered", title: "Ordered", hint: "Placed with the supplier. Add tracking when it ships." },
  { id: "shipped", title: "Shipped", hint: "On its way to the customer." },
];

/** The same four steps for a store that orders by hand or through a plain list. */
export const HAND_STEPS = [
  ["Place the order", "Order the items from your supplier. Download the list as a CSV if that helps."],
  ["Mark as ordered", "Do this once the order is placed, so the queue shows what is left."],
  ["Add tracking", "Enter the carrier and number when it ships. The customer gets an email."],
  ["Mark as delivered", "Optional: closes the order."],
];
/** The four steps of the DSers flow. */
export const FLOW_STEPS = [
  ["Check and send", "Check the orders and send them to DSers in a file."],
  ["Order in DSers", "Upload the file in DSers, place the orders and pay the supplier there."],
  ["Mark as ordered", "Do this once the orders are placed, so the queue shows what is left."],
  ["Add tracking", "Import the tracking file, or enter the carrier and number when it ships."],
];

/** Splits loaded orders into the queue columns; needs-review orders are held apart and never offered for a move. */
export function buildQueue(orders) {
  const review = orders.filter((o) => o.needsReview && o.fulfillmentStatus !== "cancelled" && o.fulfillmentStatus !== "delivered");
  const rest = orders.filter((o) => !review.includes(o));
  const byStatus = Object.fromEntries(QUEUE_COLUMNS.map((c) => [c.id, rest.filter((o) => o.fulfillmentStatus === c.id)]));
  return { review, byStatus };
}

// ---------- supplier (order detail) ----------

/** True when the supplier SKU on the linked source is no longer the one recorded when the order was placed. */
export function supplierSkuChanged(item) {
  const now = item && item.supplier ? item.supplier.supplierSku || "" : null;
  const then = (item && item.supplierSkuAtPurchase) || "";
  return now !== null && then !== "" && now !== then;
}
/** "Sent to supplier in import_orders.xlsx, 10 Dec 2026". `formatDate` renders the timestamp. */
export function exportBatchText(batch, formatDate = (t) => String(t)) {
  if (!batch) return "";
  return ["Sent to supplier", batch.fileName ? ` in ${batch.fileName}` : "", batch.createdAt ? `, ${formatDate(batch.createdAt)}` : ""].join("");
}
/** Order-level hint about the DSers step, or null. `to` is a hash route. `hasSupplier`: false for a store that places its orders by hand,
 *  null when that could not be found out (the Fulfilment page then says so). */
export function dsersNextStep(order, hasSupplier = true) {
  if (!order || order.fulfillmentStatus !== "unfulfilled" || hasSupplier === false) return null;
  return { label: "Check and send to DSers", to: "#/orders/fulfilment" };
}

// ---------- customers ----------

/** GET /customers rows: { email, name, orderCount, firstOrderAt, lastOrderAt, lastOrderNumber, lastOrderReference, shipCountry, totals: [{currency, orders, spentMinor, refundedMinor}] } */
export function normalizeCustomer(c) {
  return {
    email: c.email || "",
    name: c.name || "",
    phone: c.phone || "",
    orderCount: Number(c.orderCount ?? 0),
    firstOrderAt: c.firstOrderAt || "",
    lastOrderAt: c.lastOrderAt || "",
    lastOrderNumber: c.lastOrderNumber ?? null,
    lastOrderReference: c.lastOrderReference || "",
    shipCountry: c.shipCountry || "",
    totals: Array.isArray(c.totals) ? c.totals : [],
    address: c.address || null,
    account: c.account || null,
  };
}
/** One line per currency ("$300.00 · NZ$40.00"): money is never added across currencies. */
export function spentText(totals, symbols) {
  if (!totals.length) return "–";
  return totals.map((t) => moneyIn(Math.max(0, (t.spentMinor || 0) - (t.refundedMinor || 0)), t.currency, symbols)).join(" · ");
}
export function initials(name, email) {
  const src = (name || String(email || "").split("@")[0] || "?").trim();
  const parts = src.split(/[\s@._-]+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
