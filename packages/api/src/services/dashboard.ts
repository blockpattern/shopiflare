import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { orderSummary } from "../dsers/orders.ts";
import { lowStockCount } from "./stock.ts";
import { productsNeedingAttention, variantSummary } from "../dsers/products.ts";
import { type BrandRow, addDays, loadBrand, parseCountries } from "./audit.ts";

// Dashboard (spec v2 6.2): KPIs from `daily_stats` (never a scan of `orders` for totals), counts that use indexes,
// recent orders, webhook health and a setup checklist. Totals are GROSS order totals in each order's own currency
// (no conversion, no refunds subtracted) on UTC days.

export const STRIPE_WEBHOOK_EVENTS = ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "charge.refunded", "charge.dispute.created", "refund.failed", "checkout.session.expired"];
const RATE_STALE_DAYS = 14;
const MARKERED_PRODUCT_COLUMNS = ["title", "subtitle", "description_html", "specs_json", "highlights_json", "delivery_note", "seo_title", "seo_description", "tags"];

interface StatRow {
  day: string;
  currency: string;
  orders: number;
  revenue_minor: number;
}

export interface PeriodTotal {
  currency: string;
  orders: number;
  revenueMinor: number;
  avgOrderMinor: number;
}

function totals(rows: StatRow[], from: string, to: string): PeriodTotal[] {
  const by = new Map<string, { orders: number; revenue: number }>();
  for (const r of rows) {
    if (r.day < from || r.day > to) continue;
    const t = by.get(r.currency) ?? { orders: 0, revenue: 0 };
    t.orders += r.orders;
    t.revenue += r.revenue_minor;
    by.set(r.currency, t);
  }
  return [...by.entries()]
    .map(([currency, t]) => ({ currency, orders: t.orders, revenueMinor: t.revenue, avgOrderMinor: t.orders > 0 ? Math.round(t.revenue / t.orders) : 0 }))
    .sort((a, b) => a.currency.localeCompare(b.currency));
}

export interface SetupItem {
  key: string;
  label: string;
  status: "ok" | "todo" | "warn";
  detail: string;
  area: "settings" | "pricing" | "products" | "content" | "orders" | "inbox";
}

export function stripeKeyMode(key: string | undefined): "test" | "live" | "unknown" {
  if (!key) return "unknown";
  if (/^(sk|rk)_test_/.test(key)) return "test";
  if (/^(sk|rk)_live_/.test(key)) return "live";
  return "unknown";
}

function markerWhere(): { sql: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  for (const col of MARKERED_PRODUCT_COLUMNS) {
    parts.push(`${col} LIKE ?`, `${col} LIKE ?`);
    params.push("%[CONFIRM%", "%[TODO%");
  }
  return { sql: parts.join(" OR "), params };
}

export async function sidebarBadges(env: Env): Promise<{ reviewCount: number; inboxCount: number }> {
  const brandId = getBrandId(env);
  const row = await env.DB.prepare(
    "SELECT (SELECT COUNT(*) FROM orders WHERE brand_id = ? AND needs_review = 1) AS review, (SELECT COUNT(*) FROM contact_messages WHERE brand_id = ? AND status = 'new') AS inbox",
  )
    .bind(brandId, brandId)
    .first<{ review: number; inbox: number }>();
  return { reviewCount: row?.review ?? 0, inboxCount: row?.inbox ?? 0 };
}

/** Everything the setup checklist reads from the database. The dashboard already has these in hand; the onboarding guide loads them with `loadSetupInputs`. */
export interface SetupInputs {
  brand: Pick<BrandRow, "name" | "support_email" | "legal_name" | "allowed_countries" | "default_currency">;
  currencies: { currency: string; enabled: number }[];
  /** Enabled currencies whose rate is older than RATE_STALE_DAYS. */
  staleCount: number;
  /** `content_blocks.updated_by` of the policy copy: undefined when no row exists (the built-in wording is live), null when saved without an actor. */
  policyUpdatedBy: string | null | undefined;
  draftMarkers: number;
  activeMarkers: number;
  owners: number;
}

// The queries behind the checklist. Shared so the dashboard and the onboarding guide can never disagree about what "done" means.
const staleRatesQuery = (env: Env, brandId: number): D1PreparedStatement =>
  env.DB.prepare(`SELECT COUNT(*) AS n FROM brand_currencies WHERE brand_id = ? AND enabled = 1 AND rate_micro != 1000000 AND rate_updated_at < datetime('now', '-${RATE_STALE_DAYS} days')`).bind(brandId);
const policyQuery = (env: Env, brandId: number): D1PreparedStatement => env.DB.prepare("SELECT updated_by FROM content_blocks WHERE brand_id = ? AND key = 'policy_copy'").bind(brandId);
const ownersQuery = (env: Env, brandId: number): D1PreparedStatement => env.DB.prepare("SELECT COUNT(*) AS n FROM staff WHERE brand_id = ? AND role = 'owner'").bind(brandId);
function markeredQuery(env: Env, brandId: number): D1PreparedStatement {
  const mw = markerWhere();
  return env.DB.prepare(
    "SELECT status, COUNT(*) AS n FROM products WHERE brand_id = ? AND status != 'archived' AND (" +
      `${mw.sql} OR id IN (SELECT product_id FROM product_content WHERE brand_id = ? AND (title LIKE '%[CONFIRM%' OR title LIKE '%[TODO%' OR body_html LIKE '%[CONFIRM%' OR body_html LIKE '%[TODO%'))` +
      ") GROUP BY status",
  ).bind(brandId, ...mw.params, brandId);
}
const markerCounts = (rows: { status: string; n: number }[]): { draftMarkers: number; activeMarkers: number } => ({
  draftMarkers: rows.find((r) => r.status === "draft")?.n ?? 0,
  activeMarkers: rows.find((r) => r.status === "active")?.n ?? 0,
});

/** Loads the checklist inputs: brand, currencies, stale rates, policy row, marker counts and owners (6 queries, none of them a table scan except the marker check, which the dashboard runs too). */
export async function loadSetupInputs(env: Env): Promise<SetupInputs> {
  const brandId = getBrandId(env);
  const [brand, currencies, stale, policy, markered, owners] = await Promise.all([
    loadBrand(env),
    env.DB.prepare("SELECT currency, enabled FROM brand_currencies WHERE brand_id = ?").bind(brandId).all<{ currency: string; enabled: number }>(),
    staleRatesQuery(env, brandId).first<{ n: number }>(),
    policyQuery(env, brandId).first<{ updated_by: string | null }>(),
    markeredQuery(env, brandId).all<{ status: string; n: number }>(),
    ownersQuery(env, brandId).first<{ n: number }>(),
  ]);
  return { brand, currencies: currencies.results, staleCount: stale?.n ?? 0, policyUpdatedBy: policy ? policy.updated_by : undefined, ...markerCounts(markered.results), owners: owners?.n ?? 0 };
}

/** The setup checklist (the same list the dashboard shows). Statuses: ok, warn (works but check it), todo (must be done before launch). */
export function buildSetupItems(env: Env, i: SetupInputs): SetupItem[] {
  const keyMode = stripeKeyMode(env.STRIPE_SECRET_KEY);
  const setup: SetupItem[] = [];
  const hasKeys = Boolean(env.STRIPE_SECRET_KEY) && Boolean(env.STRIPE_WEBHOOK_SECRET);
  setup.push({
    key: "stripe_keys",
    label: "Stripe keys",
    status: hasKeys ? (keyMode === "live" ? "ok" : "warn") : "todo",
    detail: !env.STRIPE_SECRET_KEY ? "STRIPE_SECRET_KEY is not set." : !env.STRIPE_WEBHOOK_SECRET ? "STRIPE_WEBHOOK_SECRET is not set." : keyMode === "live" ? "Live keys are set." : keyMode === "test" ? "Test keys are set: switch to live keys before launch." : "Keys are set (mode could not be detected).",
    area: "settings",
  });
  const accessOk = Boolean(env.ADMIN_HOSTNAME && env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUD) && env.ENVIRONMENT !== "development";
  setup.push({
    key: "access",
    label: "Admin protected by Cloudflare Access",
    status: accessOk ? "ok" : "todo",
    detail: accessOk ? "Access team domain and audience are configured." : "Access is not fully configured (or the development bypass is on).",
    area: "settings",
  });
  setup.push({
    key: "owner",
    label: "Owner account",
    status: i.owners > 0 ? "ok" : "todo",
    detail: `${i.owners} owner${i.owners === 1 ? "" : "s"} in the staff list.`,
    area: "settings",
  });
  setup.push({
    key: "media",
    label: "Media storage (R2)",
    status: env.MEDIA ? "ok" : "todo",
    detail: env.MEDIA ? "The MEDIA bucket is bound." : "The MEDIA bucket is not bound: image uploads answer 503 and backups cannot be written to R2.",
    area: "settings",
  });
  const enabled = i.currencies.filter((c) => c.enabled === 1);
  setup.push({
    key: "rates",
    label: "Currencies and exchange rates",
    status: enabled.length === 0 ? "todo" : i.staleCount > 0 ? "warn" : "ok",
    detail:
      enabled.length === 0
        ? "No currency is enabled."
        : i.staleCount > 0
          ? `${i.staleCount} enabled currenc${i.staleCount === 1 ? "y has" : "ies have"} a rate older than ${RATE_STALE_DAYS} days: enter a real rate and apply prices.`
          : `${enabled.length} enabled: ${enabled.map((c) => c.currency).join(", ")}. ${i.currencies.length - enabled.length} disabled.`,
    area: "pricing",
  });
  const countries = parseCountries(i.brand.allowed_countries);
  const defaultEnabled = enabled.some((c) => c.currency === i.brand.default_currency);
  setup.push({
    key: "markets",
    label: "Markets",
    status: countries.length > 0 && defaultEnabled ? "ok" : "todo",
    detail: countries.length === 0 ? "No shipping countries are allowed." : !defaultEnabled ? `The default currency ${i.brand.default_currency} is not enabled.` : `Ships to ${countries.join(", ")}; default currency ${i.brand.default_currency}.`,
    area: "settings",
  });
  setup.push({
    key: "policy_copy",
    label: "Policy copy reviewed",
    status: i.policyUpdatedBy ? "ok" : "todo",
    detail: i.policyUpdatedBy ? `Last saved by ${i.policyUpdatedBy}.` : "Nobody has saved the delivery, warranty and returns wording yet: write it, check it is true for your suppliers, and save it.",
    area: "content",
  });
  setup.push({
    key: "unconfirmed_products",
    label: "Products without [CONFIRM markers",
    status: i.activeMarkers > 0 ? "warn" : i.draftMarkers > 0 ? "todo" : "ok",
    detail: (i.draftMarkers + i.activeMarkers) === 0 ? "No product text contains a [CONFIRM or [TODO marker." : `${i.draftMarkers} draft and ${i.activeMarkers} active product${(i.draftMarkers + i.activeMarkers) === 1 ? "" : "s"} still contain a [CONFIRM or [TODO marker.`,
    area: "products",
  });
  return setup;
}

export async function getSetupChecklist(env: Env): Promise<{ complete: boolean; items: SetupItem[] }> {
  const items = buildSetupItems(env, await loadSetupInputs(env));
  return { complete: items.every((s) => s.status === "ok"), items };
}

export async function getDashboard(env: Env) {
  const brandId = getBrandId(env);
  const [brand, todayRow] = await Promise.all([loadBrand(env), env.DB.prepare("SELECT date('now') AS today").first<{ today: string }>()]);
  const today = todayRow!.today;
  const d6 = addDays(today, -6);
  const d29 = addDays(today, -29);
  const d30 = addDays(today, -30);
  const d59 = addDays(today, -59);

  const [stats, counts, recent, lastEvent, recentEvents, currencies, staleRates, policyRow, markered, owners, dsersVariants, dsersOrders, dsersProducts, lowStock] = await Promise.all([
    env.DB.prepare("SELECT day, currency, orders, revenue_minor FROM daily_stats WHERE brand_id = ? AND day >= ? ORDER BY day").bind(brandId, d59).all<StatRow>(),
    env.DB.prepare(
      "SELECT (SELECT COUNT(*) FROM orders WHERE brand_id = ? AND needs_review = 1) AS review, " +
        "(SELECT COUNT(*) FROM orders WHERE brand_id = ? AND fulfillment_status = 'unfulfilled') AS unfulfilled, " +
        "(SELECT COUNT(*) FROM contact_messages WHERE brand_id = ? AND status = 'new') AS inbox, " +
        "(SELECT name FROM suppliers WHERE brand_id = ? AND kind = 'dsers' AND active = 1 ORDER BY rowid LIMIT 1) AS file_supplier",
    )
      .bind(brandId, brandId, brandId, brandId)
      .first<{ review: number; unfulfilled: number; inbox: number; file_supplier: string | null }>(),
    env.DB.prepare(
      "SELECT id, number, customer_name, ship_country, currency, total_minor, payment_status, fulfillment_status, needs_review, created_at FROM orders WHERE brand_id = ? ORDER BY number DESC LIMIT 10",
    )
      .bind(brandId)
      .all<{ id: string; number: number; customer_name: string; ship_country: string; currency: string; total_minor: number; payment_status: string; fulfillment_status: string; needs_review: number; created_at: string }>(),
    env.DB.prepare("SELECT event_id, event_type, processed_at FROM webhook_events ORDER BY rowid DESC LIMIT 1").first<{ event_id: string; event_type: string; processed_at: string }>(),
    env.DB.prepare("SELECT event_type FROM webhook_events ORDER BY rowid DESC LIMIT 50").all<{ event_type: string }>(),
    env.DB.prepare("SELECT currency, rate_micro, rate_updated_at, enabled FROM brand_currencies WHERE brand_id = ?").bind(brandId).all<{ currency: string; rate_micro: number; rate_updated_at: string; enabled: number }>(),
    staleRatesQuery(env, brandId).first<{ n: number }>(),
    policyQuery(env, brandId).first<{ updated_by: string | null }>(),
    markeredQuery(env, brandId).all<{ status: string; n: number }>(),
    ownersQuery(env, brandId).first<{ n: number }>(),
    variantSummary(env),
    orderSummary(env),
    productsNeedingAttention(env),
    lowStockCount(env),
  ]);

  const rows = stats.results;
  const periods = {
    today: totals(rows, today, today),
    last7: totals(rows, d6, today),
    last30: totals(rows, d29, today),
    previous30: totals(rows, d59, d30),
  };
  const series = rows.filter((r) => r.day >= d29).map((r) => ({ day: r.day, currency: r.currency, orders: r.orders, revenueMinor: r.revenue_minor }));
  const currencyList = [...new Set([...rows.map((r) => r.currency), ...currencies.results.filter((c) => c.enabled === 1).map((c) => c.currency)])].sort();

  const reviewCount = counts?.review ?? 0;
  const unfulfilledCount = counts?.unfulfilled ?? 0;
  const inboxNewCount = counts?.inbox ?? 0;
  const { draftMarkers, activeMarkers } = markerCounts(markered.results);
  const markerTotal = markered.results.reduce((a, r) => a + r.n, 0);
  const staleCount = staleRates?.n ?? 0;

  const attention = [
    { key: "orders_to_fulfil", label: "Orders to fulfil", count: unfulfilledCount, area: "orders" },
    { key: "orders_need_review", label: "Orders need review", count: reviewCount, area: "orders" },
    { key: "rates_stale", label: `Exchange rates older than ${RATE_STALE_DAYS} days`, count: staleCount, area: "pricing" },
    { key: "unconfirmed_products", label: "Products with unconfirmed claims", count: markerTotal, area: "products" },
    { key: "stock_low", label: "Low or sold out", count: lowStock, area: "products" },
    { key: "inbox_new", label: "New messages", count: inboxNewCount, area: "inbox" },
  ].filter((a) => a.count > 0);

  const byType: Record<string, number> = {};
  for (const e of recentEvents.results) byType[e.event_type] = (byType[e.event_type] ?? 0) + 1;

  const setup = buildSetupItems(env, {
    brand,
    currencies: currencies.results,
    staleCount,
    policyUpdatedBy: policyRow ? policyRow.updated_by : undefined,
    draftMarkers,
    activeMarkers,
    owners: owners?.n ?? 0,
  });

  return {
    today,
    currencies: currencyList,
    periods,
    series,
    needsReviewCount: reviewCount,
    unfulfilledCount,
    inboxNewCount,
    recentOrders: recent.results.map((o) => ({
      id: o.id,
      number: o.number,
      reference: `${brand.order_prefix}${o.number}`,
      customerName: o.customer_name,
      shipCountry: o.ship_country,
      currency: o.currency,
      totalMinor: o.total_minor,
      paymentStatus: o.payment_status,
      fulfillmentStatus: o.fulfillment_status,
      needsReview: o.needs_review === 1,
      createdAt: o.created_at,
    })),
    attention,
    // DSers to-do numbers (docs/notes/dsers-surfacing-plan.md), from the same rules as the DSers screen: variantsToSend = unsent + changed,
    // ordersToSend = unfulfilled and not needing review, ordersAwaitingOrder = sent to DSers (exported) and not yet marked ordered.
    // supplierName is null when the store has no such supplier: then none of these numbers is a to-do.
    dsers: {
      supplierName: counts?.file_supplier ?? null,
      variantsToSend: dsersVariants.unsent + dsersVariants.changed,
      ordersToSend: dsersOrders.toSend,
      ordersAwaitingOrder: dsersOrders.exported,
      productsNeedingAttention: dsersProducts,
    },
    webhook: {
      secretConfigured: Boolean(env.STRIPE_WEBHOOK_SECRET),
      lastEvent: lastEvent ? { id: lastEvent.event_id, type: lastEvent.event_type, processedAt: lastEvent.processed_at } : null,
      recent: { windowSize: 50, byType },
    },
    setup: { complete: setup.every((s) => s.status === "ok"), items: setup },
  };
}
