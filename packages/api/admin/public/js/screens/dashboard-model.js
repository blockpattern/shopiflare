// Pure helpers for the dashboard: normalise the API payload, per-currency KPIs, deltas, sparkline and bar-chart geometry,
// and the plain-text alternative for the chart. No DOM, no store-specific values.
import { pageById } from "../registry.js";
import { money } from "../lib/format.js";

import { normalizeOrder } from "./orders-model.js";

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** A period arrives as an array with one entry per currency that had sales. Returns { USD: { orders, revenueMinor } }. */
export function normalizePeriod(raw) {
  const out = {};
  for (const r of Array.isArray(raw) ? raw : []) {
    if (!r || !r.currency) continue;
    const cur = (out[r.currency] ||= { orders: 0, revenueMinor: 0 });
    cur.orders += num(r.orders);
    cur.revenueMinor += num(r.revenueMinor);
  }
  return out;
}

export function normalizeSeries(raw) {
  return (Array.isArray(raw) ? raw : [])
    .map((r) => ({ day: String(r.day || "").slice(0, 10), currency: r.currency || "", orders: num(r.orders), revenueMinor: num(r.revenueMinor) }))
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.day) && r.currency);
}

/** Setup checklist: status ok | warn | todo. `area` names the admin section to open. */
export function normalizeSetup(raw) {
  const items = Array.isArray(raw && raw.items) ? raw.items : [];
  return {
    complete: !!(raw && raw.complete),
    items: items.map((c) => ({ key: String(c.key || ""), label: String(c.label || ""), status: ["ok", "warn", "todo"].includes(c.status) ? c.status : "todo", detail: String(c.detail || ""), area: c.area || "" })),
  };
}

export function normalizeWebhook(raw) {
  if (!raw) return null;
  const le = raw.lastEvent || null;
  return {
    secretConfigured: !!raw.secretConfigured,
    lastEvent: le ? { id: le.id || "", type: le.type || "", processedAt: le.processedAt || "" } : null,
    windowSize: num(raw.recent && raw.recent.windowSize),
    byType: (raw.recent && raw.recent.byType) || {},
  };
}

/** DSers to-do numbers (docs/notes/dsers-surfacing-plan.md). `null` while the API does not send the block, so older payloads keep working. */
export function normalizeDsers(raw) {
  if (!raw || typeof raw !== "object") return null;
  return { variantsToSend: num(raw.variantsToSend), ordersToSend: num(raw.ordersToSend), ordersAwaitingOrder: num(raw.ordersAwaitingOrder), productsNeedingAttention: num(raw.productsNeedingAttention), ...(raw.supplierName === undefined ? {} : { supplierName: raw.supplierName }) };
}

export function normalizeDashboard(raw) {
  const r = raw || {};
  const p = r.periods || {};
  const periods = { today: normalizePeriod(p.today), days7: normalizePeriod(p.last7), days30: normalizePeriod(p.last30), prev30: normalizePeriod(p.previous30) };
  const series = normalizeSeries(r.series);
  const currencies = [...new Set([...(Array.isArray(r.currencies) ? r.currencies : []), ...Object.values(periods).flatMap((x) => Object.keys(x)), ...series.map((s) => s.currency)])].sort();
  return {
    today: /^\d{4}-\d{2}-\d{2}$/.test(r.today || "") ? r.today : new Date().toISOString().slice(0, 10),
    periods,
    series,
    coverageDays: 30,
    currencies,
    needsReview: num(r.needsReviewCount),
    unfulfilled: num(r.unfulfilledCount),
    inboxNew: num(r.inboxNewCount),
    recent: (Array.isArray(r.recentOrders) ? r.recentOrders : []).map(normalizeOrder),
    attention: (Array.isArray(r.attention) ? r.attention : []).map((a) => ({ key: String(a.key || ""), label: String(a.label || ""), count: num(a.count), area: a.area || "" })),
    webhook: normalizeWebhook(r.webhook),
    setup: normalizeSetup(r.setup),
    dsers: normalizeDsers(r.dsers),
  };
}

// ---------- dates (UTC days, as daily_stats stores them) ----------

export const utcDay = (d) => d.toISOString().slice(0, 10);
export function lastDays(n, now = new Date()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) out.push(utcDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i))));
  return out;
}
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const shortDay = (day) => `${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

// ---------- KPIs ----------

export const PERIODS = [
  { id: "today", label: "Today", days: 1, previous: "yesterday", select: "Today" },
  { id: "days7", label: "7 days", days: 7, previous: "previous 7 days", select: "Last 7 days" },
  { id: "days30", label: "30 days", days: 30, previous: "previous 30 days", select: "Last 30 days" },
];

export function periodStats(dash, periodId, currency) {
  const p = (dash.periods[periodId] || {})[currency] || { orders: 0, revenueMinor: 0 };
  const aovMinor = p.orders > 0 ? Math.round(p.revenueMinor / p.orders) : null;
  return { orders: p.orders, revenueMinor: p.revenueMinor, aovMinor };
}

/** Daily rows for one currency over the last `days` days, zero-filled. */
export function dailySeries(dash, currency, days, now = new Date()) {
  const byDay = new Map();
  for (const s of dash.series) if (s.currency === currency) byDay.set(s.day, { orders: s.orders, revenueMinor: s.revenueMinor });
  return lastDays(days, now).map((day) => ({ day, ...(byDay.get(day) || { orders: 0, revenueMinor: 0 }) }));
}

/**
 * Percentage change against the window before it. 30 days uses the API's `previous30`; today and 7 days compare inside the
 * 30-day series (so they need 2x the days covered). null when there is nothing earlier to compare with (no fake trend).
 */
export function kpiDelta(dash, periodId, currency, field, now = new Date(`${dash.today}T00:00:00Z`)) {
  let cur;
  let prev;
  if (periodId === "days30") {
    cur = (dash.periods.days30[currency] || {})[field === "revenueMinor" ? "revenueMinor" : "orders"] || 0;
    prev = (dash.periods.prev30[currency] || {})[field === "revenueMinor" ? "revenueMinor" : "orders"] || 0;
  } else {
    const days = periodId === "today" ? 1 : 7;
    if (dash.coverageDays < days * 2) return null;
    const rows = dailySeries(dash, currency, days * 2, now);
    const sum = (a) => a.reduce((t, r) => t + r[field], 0);
    cur = sum(rows.slice(days));
    prev = sum(rows.slice(0, days));
  }
  if (prev === 0) return null;
  const pct = Math.round(((cur - prev) / prev) * 100);
  return { pct, dir: pct > 0 ? "up" : pct < 0 ? "down" : "flat", cur, prev };
}

// ---------- chart geometry ----------

/** A tidy axis maximum (1, 2, 2.5, 5 x 10^n) in minor units so four gridlines fall on round amounts. */
export function niceMax(maxMinor) {
  if (maxMinor <= 0) return 400;
  const target = maxMinor / 4;
  const pow = 10 ** Math.floor(Math.log10(target));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= target) || pow * 10;
  return Math.max(1, Math.round(step * 4));
}

/** Bar geometry for the 30-day chart in a 920x256 viewBox that mirrors the board (plot width 860, baseline y=230). */
export function barGeometry(rows, { plotW = 860, baseY = 230, topY = 10 } = {}) {
  const maxMinor = niceMax(Math.max(0, ...rows.map((r) => r.revenueMinor)));
  const slot = plotW / rows.length;
  const barW = Math.min(20.7, slot * 0.72);
  const bars = rows.map((r, i) => {
    const hgt = (r.revenueMinor / maxMinor) * (baseY - topY);
    return { x: +(i * slot + (slot - barW) / 2).toFixed(1), y: +(baseY - hgt).toFixed(1), w: +barW.toFixed(1), h: +hgt.toFixed(1), day: r.day };
  });
  const ticks = [0, 1, 2, 3, 4].map((i) => ({ y: baseY - (i / 4) * (baseY - topY), minor: Math.round((maxMinor / 4) * i) }));
  return { bars, ticks, maxMinor };
}

/** Accessible text alternative for the revenue chart. */
export function chartSummary(rows, currencyLabel, fmt = (m) => money(m, "")) {
  if (!rows.length) return "No sales data.";
  const total = rows.reduce((t, r) => t + r.revenueMinor, 0);
  const orders = rows.reduce((t, r) => t + r.orders, 0);
  if (total === 0) return `Daily revenue in ${currencyLabel} for the last ${rows.length} days: no sales yet.`;
  const peak = rows.reduce((a, b) => (b.revenueMinor > a.revenueMinor ? b : a));
  const active = rows.filter((r) => r.orders > 0).length;
  return `Daily revenue in ${currencyLabel} for the last ${rows.length} days: ${fmt(total)} from ${orders} ${orders === 1 ? "order" : "orders"} over ${active} ${active === 1 ? "day" : "days"} with sales. Best day ${shortDay(peak.day)} with ${fmt(peak.revenueMinor)}.`;
}

// ---------- webhook health ----------

/** Plain-language state of the payment webhook. Failed deliveries are not stored by the server, so "ok" only means events were processed. */
export function webhookState(w, now = Date.now()) {
  if (!w) return { state: "none", label: "Unknown", tone: "" };
  if (!w.secretConfigured) return { state: "missing", label: "Signing secret missing", tone: "r" };
  if (!w.lastEvent || !w.lastEvent.processedAt) return { state: "none", label: "No events received yet", tone: "y" };
  const t = Date.parse(w.lastEvent.processedAt.replace(" ", "T") + (/[zZ]|[+-]\d\d:?\d\d$/.test(w.lastEvent.processedAt) ? "" : "Z"));
  if (Number.isNaN(t)) return { state: "none", label: "Unknown", tone: "" };
  return (now - t) / 86400000 > 30 ? { state: "stale", label: "Quiet for over a month", tone: "y" } : { state: "ok", label: "Receiving events", tone: "g" };
}

/**
 * The "Needs attention" rows: the API's own list plus the DSers to-dos, zero items hidden. Orders waiting to go to DSers say what
 * "Orders to fulfil" says (they are the unfulfilled orders that are not held for review), so when the DSers block is present and has
 * some, that one row replaces "Orders to fulfil" instead of listing the same orders twice. If every unfulfilled order is held for
 * review, "Orders to fulfil" stays so nothing disappears. Without the `dsers` block the list is exactly what the API sent.
 */
export function attentionItems(dash) {
  const d = dash.dsers;
  const api = dash.attention.map((a) => ({ ...a }));
  if (!d || d.supplierName === null) return api; // no supplier of that kind: its to-dos would never go away
  const row = (key, label, count, area, href) => (count > 0 ? [{ key, label, count, area, href }] : []);
  const isOrderRow = (a) => a.key === "orders_to_fulfil" || a.key === "orders_need_review";
  const toSend = row("dsers_orders_to_send", "Orders to send to your supplier", d.ordersToSend, "orders", "#/orders/fulfilment");
  const orderRows = api.filter(isOrderRow).filter((a) => !(a.key === "orders_to_fulfil" && toSend.length));
  return [
    ...toSend,
    ...orderRows,
    ...row("dsers_orders_waiting", "Orders sent to your supplier, waiting to be ordered", d.ordersAwaitingOrder, "orders", "#/orders/fulfilment?tab=exported"),
    ...row("dsers_variants_to_send", "Variants to send to DSers", d.variantsToSend, "products", "#/products/suppliers/links?part=products"),
    ...row("dsers_products_attention", "Products needing DSers details", d.productsNeedingAttention, "products", "#/products?dsers=attention"),
    ...api.filter((a) => !isOrderRow(a)),
  ];
}

/** Where an `area` from the API leads in this app. */
export const AREA_LINKS = { orders: "#/orders", pricing: "#/settings/markets?at=currencies-and-exchange-rates", products: "#/products?tab=attention", content: "#/store/design", settings: "#/settings/store", inbox: "#/customers/messages" };
/** Specific targets by attention key; falls back to the area. */
export function attentionHref(a) {
  if (a.href) return a.href;
  if (a.key === "orders_to_fulfil") return "#/orders/fulfilment";
  if (a.key === "stock_low") return "#/products/inventory?show=low";
  if (a.key === "orders_need_review") return "#/orders?tab=review";
  return AREA_LINKS[a.area] || "";
}
/** Where each setup checklist item is fixed: [page id in registry.js, query]. Items without a place are set up outside the admin. */
const SETUP_PLACES = { stripe_keys: ["settings.checkout", "at=stripe"], access: ["settings.status"], owner: ["settings.staff"], media: ["settings.status"], rates: ["settings.markets", "at=currencies-and-exchange-rates"], markets: ["settings.markets"], policy_copy: ["store.policies"], unconfirmed_products: ["products.all", "tab=attention"] };
export function setupPlace(item) {
  const [id, q] = SETUP_PLACES[item.key] || [];
  const page = id && pageById(id);
  return page ? { href: `#${page.path}${q ? `?${q}` : ""}`, label: page.label } : null;
}
export const AREA_NAMES = { orders: "Orders", pricing: "Settings", products: "Products", content: "Online store", settings: "Settings", inbox: "Customers" };
