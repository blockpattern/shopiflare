import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { addDays, likeEscape } from "../services/audit.ts";
import { decodeCursor, encodeCursor } from "../services/products-common.ts";
import {
  PAGE_FACT_COLUMNS, PAGE_FACT_WHERE_REPEATS, SESSION_AGGREGATES, SESSION_FACT_COLUMNS, VISITOR_FACT_COLUMNS, pageFactsSelect, sessionFactsSelect, visitorFactsSelect,
} from "./rollup.ts";
import {
  type AnalyticsQuery, type BreakdownDim, type BreakdownResponse, type BreakdownRow, FILTER_DIMS, type FilterDim, type FunnelResponse, type Granularity, LIMITS,
  type RealtimeResponse, type SeriesPoint, type SessionDetail, type SessionListItem, type SummaryResponse, type Totals,
} from "./types.ts";

// The read side of analytics (docs/api-admin-analytics.md). One rule runs through this file: a day that has been rolled up is read from
// `an_daily_*`, a day that has not is aggregated LIVE from `an_sessions` with the very same SELECT text (rollup.ts), and each day is
// taken from exactly one of the two (`day IN / NOT IN an_rollups`). All aggregations of one request go through ONE `env.DB.batch`,
// which is one consistent snapshot, so a roll-up that completes while a request runs cannot make a day count twice or not at all.
//
// D1 Free: 50 queries per invocation. Per request: 1 (store context) + one batch of at most ~12 statements. Every statement is
// bound with parameters, starts from `brand_id` and a `day` range (index `idx_an_sessions_day`, or the primary keys of the roll-ups).

type Param = string | number;

export interface StoreContext {
  timezone: string;
  /** True while the store still has the 'UTC' default (the UI nudges the owner to set the time zone). */
  timezoneIsDefault: boolean;
  /** Today in the store's time zone, 'YYYY-MM-DD'. */
  today: string;
  defaultCurrency: string;
  nowMs: number;
}

// ------------------------------------------------------------------------------------------------------------------------------- dates

const pad2 = (n: number): string => String(n).padStart(2, "0");
const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

export function daysBetween(from: string, to: string): number {
  return Math.round((dayMs(to) - dayMs(from)) / 86_400_000) + 1;
}

export function isValidDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(dayMs(day))) return false;
  return new Date(dayMs(day)).toISOString().slice(0, 10) === day; // rejects 30 February, which Date would roll over to March
}

/** Monday of the week containing `day` (weeks start on Monday). */
export function mondayOf(day: string): string {
  const dow = new Date(dayMs(day)).getUTCDay(); // 0 = Sunday
  return addDays(day, -((dow + 6) % 7));
}

const monthStart = (day: string): string => `${day.slice(0, 7)}-01`;

/** The same calendar date one year earlier; 29 February maps to 28 February. */
export function yearEarlier(day: string): string {
  const y = Number(day.slice(0, 4)) - 1;
  const m = Number(day.slice(5, 7));
  const d = Number(day.slice(8, 10));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad2(m)}-${pad2(Math.min(d, last))}`;
}

/** Store-local date of an instant. An unknown zone falls back to UTC (the setting is validated when saved, this only guards a bad row). */
export function localDate(timezone: string, ms: number): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
  } catch {
    return new Date(ms).toISOString().slice(0, 10);
  }
}

export async function loadStoreContext(env: Env, nowMs: number = Date.now()): Promise<StoreContext> {
  const row = await env.DB.prepare("SELECT timezone, default_currency FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ timezone: string | null; default_currency: string }>();
  if (!row) throw new ServiceError("brand_not_found", "brand not found", 500);
  const timezone = row.timezone || "UTC";
  return { timezone, timezoneIsDefault: timezone === "UTC", today: localDate(timezone, nowMs), defaultCurrency: row.default_currency, nowMs };
}

export function comparisonRange(compare: "none" | "previous" | "year", from: string, to: string): { from: string; to: string } | null {
  if (compare === "none") return null;
  const n = daysBetween(from, to);
  // Both comparisons have exactly as many days as the range so that every bucket of the series has a partner (aligned by index).
  if (compare === "previous") return { from: addDays(from, -n), to: addDays(from, -1) };
  const f = yearEarlier(from);
  return { from: f, to: addDays(f, n - 1) };
}

const invalid = (message: string): ServiceError => new ServiceError("invalid_input", message, 400, { issues: [message] });

// ------------------------------------------------------------------------------------------------------------------------------- SQL pieces

class Q {
  sql = "";
  params: Param[] = [];
  add(sql: string, ...params: Param[]): this {
    this.sql += sql;
    this.params.push(...params);
    return this;
  }
}

interface Range {
  from: string;
  to: string;
}

const ROLLED = "SELECT day FROM an_rollups WHERE brand_id = ? AND day BETWEEN ? AND ?";

/** CTE `name` with one row per (day, all dimensions, currency): rolled-up days from the table, the others computed live. */
function sessionFactsCte(brandId: number, r: Range, name: string): { sql: string; params: Param[] } {
  const p = [brandId, r.from, r.to];
  return {
    sql:
      `${name} AS (SELECT ${SESSION_FACT_COLUMNS} FROM an_daily_sessions WHERE brand_id = ? AND day BETWEEN ? AND ? AND day IN (${ROLLED}) ` +
      `UNION ALL SELECT ${SESSION_FACT_COLUMNS} FROM (${sessionFactsSelect(`brand_id = ? AND day BETWEEN ? AND ? AND day NOT IN (${ROLLED})`)}))`,
    params: [...p, ...p, ...p, ...p],
  };
}

function visitorFactsCte(brandId: number, r: Range, name: string): { sql: string; params: Param[] } {
  const p = [brandId, r.from, r.to];
  return {
    sql:
      `${name} AS (SELECT ${VISITOR_FACT_COLUMNS} FROM an_daily_visitors WHERE brand_id = ? AND day BETWEEN ? AND ? AND day IN (${ROLLED}) ` +
      `UNION ALL SELECT ${VISITOR_FACT_COLUMNS} FROM (${visitorFactsSelect(`brand_id = ? AND day BETWEEN ? AND ? AND day NOT IN (${ROLLED})`)}))`,
    params: [...p, ...p, ...p, ...p],
  };
}

function pageFactsCte(brandId: number, r: Range, name: string): { sql: string; params: Param[] } {
  const p = [brandId, r.from, r.to];
  const where = `s.brand_id = ? AND s.day BETWEEN ? AND ? AND s.day NOT IN (${ROLLED})`;
  const live: Param[] = Array.from({ length: PAGE_FACT_WHERE_REPEATS }, () => [...p, ...p]).flat();
  return {
    sql:
      `${name} AS (SELECT ${PAGE_FACT_COLUMNS} FROM an_daily_pages WHERE brand_id = ? AND day BETWEEN ? AND ? AND day IN (${ROLLED}) ` +
      `UNION ALL SELECT ${PAGE_FACT_COLUMNS} FROM (${pageFactsSelect(where)}))`,
    params: [...p, ...p, ...live],
  };
}

/** Dimensions fixed for a visitor and therefore available in `an_daily_visitors`. */
export const VISITOR_DIMS = ["country", "device", "browser", "os"] as const;
const isVisitorDim = (d: string): boolean => (VISITOR_DIMS as readonly string[]).includes(d);

/** Visitors are reported only when every active filter is a visitor dimension (none at all is fine). */
export function visitorsAvailable(filters: Partial<Record<FilterDim, string>>): boolean {
  return Object.keys(filters).every((k) => isVisitorDim(k));
}

type Filters = Partial<Record<FilterDim, string>>;

/** Equality filters on the roll-up / fact columns (blank is ''). */
function factsFilter(filters: Filters, only?: readonly string[]): { sql: string; params: Param[] } {
  const parts: string[] = [];
  const params: Param[] = [];
  for (const dim of FILTER_DIMS) {
    const v = filters[dim];
    if (v === undefined || (only && !only.includes(dim))) continue;
    parts.push(`${dim} = ?`);
    params.push(v);
  }
  return { sql: parts.length ? parts.join(" AND ") : "1 = 1", params };
}

/** The same filters written against raw `an_sessions` columns (blank dimension = NULL there). */
const RAW_EXPR: Record<FilterDim, string> = {
  country: "COALESCE(country, '')", region: "COALESCE(region, '')", device: "COALESCE(device, '')", browser: "COALESCE(browser, '')", os: "COALESCE(os, '')",
  channel: "COALESCE(channel, '')", source: "COALESCE(source, '')", campaign: "COALESCE(campaign, '')", landing: "entry_path",
};
function rawFilter(filters: Filters, only?: readonly string[]): { sql: string; params: Param[] } {
  const parts: string[] = [];
  const params: Param[] = [];
  for (const dim of FILTER_DIMS) {
    const v = filters[dim];
    if (v === undefined || (only && !only.includes(dim))) continue;
    parts.push(`${RAW_EXPR[dim]} = ?`);
    params.push(v);
  }
  return { sql: parts.length ? parts.join(" AND ") : "1 = 1", params };
}

const FACT_SUMS =
  "SUM(sessions) AS sessions, SUM(bounces) AS bounces, SUM(pageviews) AS pageviews, SUM(engaged_ms) AS engaged_ms, SUM(product_sessions) AS product_sessions, " +
  "SUM(cart_sessions) AS cart_sessions, SUM(checkout_sessions) AS checkout_sessions, SUM(orders) AS orders";

interface FactRow {
  day: string;
  hour?: number;
  currency: string;
  sessions: number;
  bounces: number;
  pageviews: number;
  engaged_ms: number;
  product_sessions: number;
  cart_sessions: number;
  checkout_sessions: number;
  orders: number;
  revenue_minor: number;
}

const revenueSum = "SUM(CASE WHEN currency = ? THEN revenue_minor ELSE 0 END) AS revenue_minor";

// ------------------------------------------------------------------------------------------------------------------------------- aggregation in JS

interface Acc {
  sessions: number;
  bounces: number;
  pageviews: number;
  engaged: number;
  product: number;
  cart: number;
  checkout: number;
  orders: number;
  revenue: number;
}
const emptyAcc = (): Acc => ({ sessions: 0, bounces: 0, pageviews: 0, engaged: 0, product: 0, cart: 0, checkout: 0, orders: 0, revenue: 0 });

function addFact(acc: Acc, r: FactRow, currency: string): void {
  acc.sessions += r.sessions ?? 0;
  acc.bounces += r.bounces ?? 0;
  acc.pageviews += r.pageviews ?? 0;
  acc.engaged += r.engaged_ms ?? 0;
  acc.product += r.product_sessions ?? 0;
  acc.cart += r.cart_sessions ?? 0;
  acc.checkout += r.checkout_sessions ?? 0;
  acc.orders += r.orders ?? 0;
  // Revenue is reported in one currency; sessions and orders of every currency are counted.
  if (r.currency === currency) acc.revenue += r.revenue_minor ?? 0;
}

const rate = (n: number, d: number): number | null => (d > 0 ? n / d : null);

function totalsFrom(a: Acc, visitors: number | null): Totals {
  return {
    visitors,
    sessions: a.sessions,
    pageviews: a.pageviews,
    bounceRate: rate(a.bounces, a.sessions),
    avgDurationMs: a.sessions > 0 ? Math.round(a.engaged / a.sessions) : null,
    pagesPerSession: rate(a.pageviews, a.sessions),
    cartRate: rate(a.cart, a.sessions),
    checkoutRate: rate(a.checkout, a.sessions),
    conversionRate: rate(a.orders, a.sessions),
    orders: a.orders,
    revenueMinor: a.revenue,
  };
}

// ------------------------------------------------------------------------------------------------------------------------------- statements

function dayFactsStmt(env: Env, brandId: number, r: Range, filters: Filters, currency: string): D1PreparedStatement {
  const cte = sessionFactsCte(brandId, r, "f");
  const w = factsFilter(filters);
  return env.DB.prepare(`WITH ${cte.sql} SELECT day, currency, ${FACT_SUMS}, SUM(revenue_minor) AS revenue_minor FROM f WHERE ${w.sql} GROUP BY day, currency`).bind(...cte.params, ...w.params);
}

function dayVisitorsStmt(env: Env, brandId: number, r: Range, filters: Filters): D1PreparedStatement {
  const cte = visitorFactsCte(brandId, r, "v");
  const w = factsFilter(filters, VISITOR_DIMS);
  return env.DB.prepare(`WITH ${cte.sql} SELECT day, SUM(visitors) AS visitors FROM v WHERE ${w.sql} GROUP BY day`).bind(...cte.params, ...w.params);
}

/** Hourly facts come from raw sessions only (the roll-ups are daily). */
function hourFactsStmt(env: Env, brandId: number, r: Range, filters: Filters): D1PreparedStatement {
  const w = rawFilter(filters);
  return env.DB.prepare(`SELECT day, hour, COALESCE(currency, '') AS currency, ${SESSION_AGGREGATES} FROM an_sessions WHERE brand_id = ? AND day BETWEEN ? AND ? AND ${w.sql} GROUP BY 1, 2, 3`).bind(
    brandId, r.from, r.to, ...w.params,
  );
}

function hourVisitorsStmt(env: Env, brandId: number, r: Range, filters: Filters): D1PreparedStatement {
  const w = rawFilter(filters, VISITOR_DIMS);
  return env.DB.prepare(
    `SELECT day, hour, SUM(w) AS visitors FROM (SELECT day, hour, visitor_hash, MAX(weight) AS w FROM an_sessions WHERE brand_id = ? AND day BETWEEN ? AND ? AND ${w.sql} GROUP BY 1, 2, 3) GROUP BY 1, 2`,
  ).bind(brandId, r.from, r.to, ...w.params);
}

function totalsStmt(env: Env, brandId: number, r: Range, filters: Filters, currency: string): D1PreparedStatement {
  const cte = sessionFactsCte(brandId, r, "f");
  const w = factsFilter(filters);
  return env.DB.prepare(`WITH ${cte.sql} SELECT ${FACT_SUMS}, ${revenueSum} FROM f WHERE ${w.sql}`).bind(...cte.params, currency, ...w.params);
}

function totalVisitorsStmt(env: Env, brandId: number, r: Range, filters: Filters): D1PreparedStatement {
  const cte = visitorFactsCte(brandId, r, "v");
  const w = factsFilter(filters, VISITOR_DIMS);
  return env.DB.prepare(`WITH ${cte.sql} SELECT SUM(visitors) AS visitors FROM v WHERE ${w.sql}`).bind(...cte.params, ...w.params);
}

/**
 * Sampling flag: true when any visit in the range was admitted by sampling (weight > 1), so the counts are estimates. Exact in both paths:
 * days not rolled up are checked on the raw visits (at most two days), rolled-up days through the marker the roll-up leaves in
 * `an_rollups.sampled`, which the roll-up sets from the day's raw visits (see rollup.ts).
 */
function sampledStmt(env: Env, brandId: number, r: Range): D1PreparedStatement {
  return env.DB.prepare(
    "SELECT CASE WHEN EXISTS (SELECT 1 FROM an_sessions WHERE brand_id = ? AND day BETWEEN ? AND ? AND weight > 1 AND day NOT IN (SELECT day FROM an_rollups WHERE brand_id = ? AND day BETWEEN ? AND ?)) " +
      "OR EXISTS (SELECT 1 FROM an_rollups WHERE brand_id = ? AND day BETWEEN ? AND ? AND sampled = 1) THEN 1 ELSE 0 END AS sampled",
  ).bind(brandId, r.from, r.to, brandId, r.from, r.to, brandId, r.from, r.to);
}

type Result<T> = { results: T[] };
const rowsOf = <T>(out: unknown[], i: number): T[] => (out[i] as Result<T>).results;

// ------------------------------------------------------------------------------------------------------------------------------- summary

const HOUR_MAX_DAYS = 3;

export function resolveGranularity(requested: Granularity | null, days: number, from: string, ctx: StoreContext): Granularity {
  const rawFloor = addDays(ctx.today, -LIMITS.rawRetentionDays);
  if (requested === "hour") {
    if (days > HOUR_MAX_DAYS) throw invalid(`by=hour is only available for ranges of up to ${HOUR_MAX_DAYS} days`);
    if (from < rawFloor) throw invalid(`by=hour is only available for the last ${LIMITS.rawRetentionDays} days (raw visits are kept that long)`);
    return "hour";
  }
  if (requested) return requested;
  if (days <= 2 && from >= rawFloor) return "hour";
  if (days <= 92) return "day";
  if (days <= 365) return "week";
  return "month";
}

const keyOfDay = (day: string, g: Exclude<Granularity, "hour">): string => (g === "day" ? day : g === "week" ? mondayOf(day) : monthStart(day));

interface Bucket {
  acc: Acc;
  visitors: number;
  t: string; // the partner's bucket start for previous series
}

export async function summaryQuery(env: Env, q: AnalyticsQuery, ctx: StoreContext): Promise<SummaryResponse> {
  const brandId = getBrandId(env);
  const days = daysBetween(q.from, q.to);
  const gran = resolveGranularity(q.granularity, days, q.from, ctx);
  const currency = q.currency ?? ctx.defaultCurrency;
  const main: Range = { from: q.from, to: q.to };
  const prev = comparisonRange(q.compare, q.from, q.to);
  const vOk = visitorsAvailable(q.filters);
  const rawFloor = addDays(ctx.today, -LIMITS.rawRetentionDays);

  const stmts: D1PreparedStatement[] = [];
  const at: Record<string, number> = {};
  const add = (name: string, st: D1PreparedStatement): void => {
    at[name] = stmts.length;
    stmts.push(st);
  };
  add("main", dayFactsStmt(env, brandId, main, q.filters, currency));
  if (vOk) add("mainV", dayVisitorsStmt(env, brandId, main, q.filters));
  if (prev) {
    add("prev", dayFactsStmt(env, brandId, prev, q.filters, currency));
    if (vOk) add("prevV", dayVisitorsStmt(env, brandId, prev, q.filters));
  }
  const prevHourly = gran === "hour" && prev !== null && prev.from >= rawFloor;
  if (gran === "hour") {
    add("mainH", hourFactsStmt(env, brandId, main, q.filters));
    if (vOk) add("mainHV", hourVisitorsStmt(env, brandId, main, q.filters));
    if (prevHourly && prev) {
      add("prevH", hourFactsStmt(env, brandId, prev, q.filters));
      if (vOk) add("prevHV", hourVisitorsStmt(env, brandId, prev, q.filters));
    }
  }
  add("sampled", sampledStmt(env, brandId, main));
  add("enabled", env.DB.prepare("SELECT currency FROM brand_currencies WHERE brand_id = ? AND enabled = 1").bind(brandId));
  const out = await env.DB.batch(stmts);
  const get = <T>(name: string): T[] => rowsOf<T>(out, at[name]!);

  // Totals: the sum of the per-day rows (so totals and series cannot disagree).
  const sumAcc = (rows: FactRow[]): Acc => {
    const acc = emptyAcc();
    for (const r of rows) addFact(acc, r, currency);
    return acc;
  };
  const sumVisitors = (rows: { visitors: number }[]): number => rows.reduce((n, r) => n + (r.visitors ?? 0), 0);
  const mainRows = get<FactRow>("main");
  const totals = totalsFrom(sumAcc(mainRows), vOk ? sumVisitors(get("mainV")) : null);
  const previous = prev ? totalsFrom(sumAcc(get<FactRow>("prev")), vOk ? sumVisitors(get("prevV")) : null) : null;

  // Series. Buckets are the distinct bucket keys of the range's days (a partial first or last week or month is one bucket).
  const buckets = new Map<string, Bucket>();
  const prevBuckets = new Map<string, Bucket>();
  const hh = (h: number): string => pad2(h);
  if (gran === "hour") {
    for (let i = 0; i < days; i++) {
      const day = addDays(q.from, i);
      const pday = prev ? addDays(prev.from, i) : "";
      for (let h = 0; h < 24; h++) {
        buckets.set(`${day}T${hh(h)}`, { acc: emptyAcc(), visitors: 0, t: `${day}T${hh(h)}` });
        if (prevHourly) prevBuckets.set(`${day}T${hh(h)}`, { acc: emptyAcc(), visitors: 0, t: `${pday}T${hh(h)}` });
      }
    }
    for (const r of get<FactRow>("mainH")) addFact(buckets.get(`${r.day}T${hh(r.hour ?? 0)}`)?.acc ?? emptyAcc(), r, currency);
    if (vOk) for (const r of get<{ day: string; hour: number; visitors: number }>("mainHV")) { const b = buckets.get(`${r.day}T${hh(r.hour)}`); if (b) b.visitors += r.visitors; }
    if (prevHourly && prev) {
      const toMain = (pday: string): string => addDays(q.from, daysBetween(prev.from, pday) - 1);
      for (const r of get<FactRow>("prevH")) addFact(prevBuckets.get(`${toMain(r.day)}T${hh(r.hour ?? 0)}`)?.acc ?? emptyAcc(), r, currency);
      if (vOk) for (const r of get<{ day: string; hour: number; visitors: number }>("prevHV")) { const b = prevBuckets.get(`${toMain(r.day)}T${hh(r.hour)}`); if (b) b.visitors += r.visitors; }
    }
  } else {
    const dayToKey = new Map<string, string>(); // previous day -> the key of its partner bucket
    for (let i = 0; i < days; i++) {
      const day = addDays(q.from, i);
      const key = keyOfDay(day, gran);
      if (!buckets.has(key)) {
        buckets.set(key, { acc: emptyAcc(), visitors: 0, t: key });
        if (prev) prevBuckets.set(key, { acc: emptyAcc(), visitors: 0, t: addDays(prev.from, i) });
      }
      if (prev) dayToKey.set(addDays(prev.from, i), key);
    }
    for (const r of mainRows) addFact(buckets.get(keyOfDay(r.day, gran))?.acc ?? emptyAcc(), r, currency);
    if (vOk) for (const r of get<{ day: string; visitors: number }>("mainV")) { const b = buckets.get(keyOfDay(r.day, gran)); if (b) b.visitors += r.visitors; }
    if (prev) {
      for (const r of get<FactRow>("prev")) addFact(prevBuckets.get(dayToKey.get(r.day) ?? "")?.acc ?? emptyAcc(), r, currency);
      if (vOk) for (const r of get<{ day: string; visitors: number }>("prevV")) { const b = prevBuckets.get(dayToKey.get(r.day) ?? ""); if (b) b.visitors += r.visitors; }
    }
  }
  const point = (key: string, b: Bucket): SeriesPoint => ({ t: key, ...totalsFrom(b.acc, vOk ? b.visitors : null) });
  const series = [...buckets].map(([key, b]) => point(key, b));
  const previousSeries = prev && (gran !== "hour" || prevHourly) ? [...prevBuckets].map(([, b]) => point(b.t, b)) : null;

  const revenueCurrencies = mainRows.filter((r) => r.currency !== "" && (r.revenue_minor ?? 0) > 0).map((r) => r.currency);
  const enabled = get<{ currency: string }>("enabled").map((r) => r.currency);
  return {
    range: { from: q.from, to: q.to, days },
    compare: prev,
    timezone: ctx.timezone,
    timezoneIsDefault: ctx.timezoneIsDefault,
    currency,
    currencies: [...new Set([...revenueCurrencies, ...enabled, ctx.defaultCurrency])].sort(),
    granularity: gran,
    sampled: get<{ sampled: number }>("sampled")[0]?.sampled === 1,
    totals,
    previous,
    series,
    previousSeries,
  };
}

// ------------------------------------------------------------------------------------------------------------------------------- labels

const CHANNEL_LABELS: Record<string, string> = { direct: "Direct", organic_search: "Organic search", paid: "Paid", social: "Social", email: "Email", referral: "Referral", other: "Other" };
const DEVICE_LABELS: Record<string, string> = { desktop: "Desktop", mobile: "Mobile", tablet: "Tablet" };

let regionNames: Intl.DisplayNames | null | undefined;
const countryNameCache = new Map<string, string>();
let lookups = 0;
/** Number of real Intl.DisplayNames lookups since the last reset (cache hits do not count). Tests use it to prove how little name work is done. */
export const countryNameLookups = (): number => lookups;
export function resetCountryNameCache(): void {
  countryNameCache.clear();
  lookups = 0;
}

/** English name of an ISO 3166-1 alpha-2 code, cached per isolate. Only ever called for codes that are in a result (never for the whole alphabet). */
export function countryName(code: string): string {
  const hit = countryNameCache.get(code);
  if (hit !== undefined) return hit;
  let name = code;
  try {
    regionNames ??= new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
    lookups++;
    name = regionNames.of(code) ?? code;
  } catch {
    regionNames = null;
  }
  countryNameCache.set(code, name);
  return name;
}

export function labelFor(dim: BreakdownDim, key: string): string {
  if (key === "") return "(none)";
  if (dim === "country") return countryName(key);
  if (dim === "channel") return CHANNEL_LABELS[key] ?? key;
  if (dim === "device") return DEVICE_LABELS[key] ?? key;
  return key;
}

/**
 * key -> name as JSON for `json_each`, used only when a search or a label sort has to work on names inside SQL. Channel and device maps are
 * tiny constants; country names are resolved for `codes` only (the distinct codes of the range), never for every possible code.
 */
function labelMapJson(dim: BreakdownDim, codes: string[] | null): string | null {
  if (dim === "channel") return JSON.stringify(CHANNEL_LABELS);
  if (dim === "device") return JSON.stringify(DEVICE_LABELS);
  if (dim !== "country" || !codes) return null;
  const map: Record<string, string> = {};
  for (const code of codes) if (code !== "") map[code] = countryName(code);
  return JSON.stringify(map);
}

// ------------------------------------------------------------------------------------------------------------------------------- breakdown

export const SESSION_SORTS = ["label", "sessions", "share", "visitors", "pageviews", "bounceRate", "avgDurationMs", "conversionRate", "orders", "revenueMinor"] as const;
export const PAGE_SORTS = ["label", "views", "sessions", "entrances", "exits", "exitRate", "share"] as const;
export const isPageDim = (d: BreakdownDim): boolean => d === "page" || d === "exit";
export const sortsFor = (d: BreakdownDim): readonly string[] => (isPageDim(d) ? PAGE_SORTS : SESSION_SORTS);

export interface BreakdownParams {
  dim: BreakdownDim;
  sort: string | null;
  dir: "asc" | "desc" | null;
  limit: number;
  offset: number;
  search: string | null;
  /** Path prefix (page and exit only). */
  pagePrefix: string | null;
  /** Compare is skipped for exports. */
  withCompare?: boolean;
}

export async function breakdownQuery(env: Env, q: AnalyticsQuery, ctx: StoreContext, p: BreakdownParams): Promise<BreakdownResponse> {
  const brandId = getBrandId(env);
  const currency = q.currency ?? ctx.defaultCurrency;
  const main: Range = { from: q.from, to: q.to };
  const prev = p.withCompare === false ? null : comparisonRange(q.compare, q.from, q.to);
  const page = isPageDim(p.dim);
  if (page && Object.keys(q.filters).length > 0) {
    // The page roll-up has no session dimensions, so a page report cannot honour a session filter. Saying so beats quietly ignoring it.
    throw new ServiceError("filters_not_supported", `the ${p.dim} report cannot be filtered by ${Object.keys(q.filters).join(", ")}: page figures are not stored per session dimension`, 400, { unsupported: Object.keys(q.filters) });
  }
  if (!page && p.pagePrefix) throw invalid("page is only valid with dim=page or dim=exit");

  const vOk = !page && isVisitorDim(p.dim) && visitorsAvailable(q.filters); // visitors per row
  const totalVOk = page || visitorsAvailable(q.filters); // visitors in the totals (pages are never filtered, so always)
  const allowed = sortsFor(p.dim);
  const requestedSort = p.sort && allowed.includes(p.sort) ? p.sort : null;
  const sortKey = requestedSort && !(requestedSort === "visitors" && !vOk) ? requestedSort : p.dim === "page" ? "views" : p.dim === "exit" ? "exits" : "sessions";
  const effSort = sortKey === "share" ? "sessions" : sortKey; // share is sessions / a constant: the same order
  const dir = p.dir ?? (sortKey === "label" ? "asc" : "desc");
  const needsLabelSql = Boolean(p.search) || sortKey === "label";
  let codes: string[] | null = null;
  if (needsLabelSql && p.dim === "country") {
    // One extra query (only for a country name search or sort): the distinct codes present, so names are resolved for those alone.
    const cf = sessionFactsCte(brandId, main, "f");
    const cw = factsFilter(q.filters);
    const found = await env.DB.prepare(`WITH ${cf.sql} SELECT country AS k FROM f WHERE ${cw.sql} GROUP BY country`).bind(...cf.params, ...cw.params).all<{ k: string }>();
    codes = found.results.map((r) => r.k);
  }
  const mapJson = needsLabelSql ? labelMapJson(p.dim, codes) : null;
  const search = p.search ? `%${likeEscape(p.search.toLowerCase())}%` : null;

  const stmts: D1PreparedStatement[] = [];
  const at: Record<string, number> = {};
  const add = (name: string, st: D1PreparedStatement): void => {
    at[name] = stmts.length;
    stmts.push(st);
  };

  const labelExpr = (k: string): Q => {
    const b = new Q();
    if (mapJson) return b.add(`CASE WHEN ${k} = '' THEN '(none)' ELSE COALESCE((SELECT j.value FROM json_each(?) j WHERE j.key = ${k}), ${k}) END`, mapJson);
    return b.add(`CASE WHEN ${k} = '' THEN '(none)' ELSE ${k} END`);
  };
  const searchWhere = (b: Q, label: string, k: string): void => {
    if (search) b.add(` WHERE (LOWER(${label}) LIKE ? ESCAPE '\\' OR LOWER(${k}) LIKE ? ESCAPE '\\')`, search, search);
  };

  if (!page) {
    const dim = p.dim;
    const w = factsFilter(q.filters);
    const aggregate = (cteName: string): Q =>
      new Q().add(`SELECT ${dim} AS k, SUM(sessions) AS sessions, SUM(bounces) AS bounces, SUM(pageviews) AS pageviews, SUM(engaged_ms) AS engaged_ms, SUM(orders) AS orders, ${revenueSum} FROM ${cteName} WHERE ${w.sql} GROUP BY ${dim}`, currency, ...w.params);

    const f = sessionFactsCte(brandId, main, "f");
    const b = new Q();
    b.add(`WITH ${f.sql}`, ...f.params);
    if (vOk) { const v = visitorFactsCte(brandId, main, "v"); b.add(`, ${v.sql}`, ...v.params); }
    if (prev) { const pf = sessionFactsCte(brandId, prev, "pf"); b.add(`, ${pf.sql}`, ...pf.params); }
    b.add(" SELECT r.k AS k, r.label AS label, r.sessions AS sessions, r.bounces AS bounces, r.pageviews AS pageviews, r.engaged_ms AS engaged_ms, r.orders AS orders, r.revenue_minor AS revenue_minor, r.visitors AS visitors, r.p_sessions AS p_sessions, r.p_orders AS p_orders, r.p_revenue AS p_revenue FROM (");
    b.add("SELECT a.k AS k, ");
    const label = labelExpr("a.k");
    b.add(`${label.sql} AS label`, ...label.params);
    b.add(", a.sessions AS sessions, a.bounces AS bounces, a.pageviews AS pageviews, a.engaged_ms AS engaged_ms, a.orders AS orders, a.revenue_minor AS revenue_minor, ");
    b.add(vOk ? "vv.visitors AS visitors, " : "NULL AS visitors, ");
    b.add(prev ? "pp.sessions AS p_sessions, pp.orders AS p_orders, pp.revenue_minor AS p_revenue " : "NULL AS p_sessions, NULL AS p_orders, NULL AS p_revenue ");
    const agg = aggregate("f");
    b.add(`FROM (${agg.sql}) a `, ...agg.params);
    if (vOk) {
      const vf = factsFilter(q.filters, VISITOR_DIMS);
      b.add(`LEFT JOIN (SELECT ${dim} AS k, SUM(visitors) AS visitors FROM v WHERE ${vf.sql} GROUP BY ${dim}) vv ON vv.k = a.k `, ...vf.params);
    }
    if (prev) {
      const pagg = aggregate("pf");
      b.add(`LEFT JOIN (${pagg.sql}) pp ON pp.k = a.k `, ...pagg.params);
    }
    b.add(") r");
    searchWhere(b, "r.label", "r.k");
    const order: Record<string, string> = {
      label: "r.label COLLATE NOCASE", sessions: "r.sessions", visitors: "COALESCE(r.visitors, 0)", pageviews: "r.pageviews",
      bounceRate: "(1.0 * r.bounces / r.sessions)", avgDurationMs: "(1.0 * r.engaged_ms / r.sessions)", conversionRate: "(1.0 * r.orders / r.sessions)", orders: "r.orders", revenueMinor: "r.revenue_minor",
    };
    b.add(` ORDER BY ${order[effSort]} ${dir.toUpperCase()}, r.k ASC LIMIT ? OFFSET ?`, p.limit, p.offset);
    add("rows", env.DB.prepare(b.sql).bind(...b.params));

    // Distinct rows before paging (same search).
    const c = new Q();
    const f2 = sessionFactsCte(brandId, main, "f");
    c.add(`WITH ${f2.sql} SELECT COUNT(*) AS n FROM (SELECT a.k AS k, `, ...f2.params);
    const l2 = labelExpr("a.k");
    c.add(`${l2.sql} AS label FROM (SELECT ${dim} AS k FROM f WHERE ${w.sql} GROUP BY ${dim}) a) r`, ...l2.params, ...w.params);
    searchWhere(c, "r.label", "r.k");
    add("count", env.DB.prepare(c.sql).bind(...c.params));
    add("totals", totalsStmt(env, brandId, main, q.filters, currency));
    if (totalVOk) add("totalV", totalVisitorsStmt(env, brandId, main, q.filters));
    add("sampled", sampledStmt(env, brandId, main));
    const out = await env.DB.batch(stmts);

    const totals = totalsFrom(accFromTotalsRow(rowsOf<Record<string, number | null>>(out, at["totals"]!)[0] ?? {}), totalVOk ? (rowsOf<{ visitors: number | null }>(out, at["totalV"]!)[0]?.visitors ?? 0) : null);
    const rows: BreakdownRow[] = rowsOf<Record<string, any>>(out, at["rows"]!).map((r) => {
      const acc: Acc = { ...emptyAcc(), sessions: r.sessions, bounces: r.bounces, pageviews: r.pageviews, engaged: r.engaged_ms, orders: r.orders, revenue: r.revenue_minor };
      const tt = totalsFrom(acc, vOk ? (r.visitors ?? 0) : null);
      return {
        key: r.k,
        label: labelFor(dim, r.k),
        sessions: tt.sessions,
        visitors: vOk ? (r.visitors ?? 0) : null,
        pageviews: tt.pageviews,
        bounceRate: tt.bounceRate,
        avgDurationMs: tt.avgDurationMs,
        conversionRate: tt.conversionRate,
        orders: tt.orders,
        revenueMinor: tt.revenueMinor,
        share: totals.sessions > 0 ? tt.sessions / totals.sessions : 0,
        previous: prev ? { sessions: r.p_sessions ?? 0, conversionRate: rate(r.p_orders ?? 0, r.p_sessions ?? 0), revenueMinor: r.p_revenue ?? 0 } : null,
      };
    });
    return {
      dim, sort: effSort, dir, rows,
      total: rowsOf<{ n: number }>(out, at["count"]!)[0]?.n ?? 0,
      totals, currency,
      sampled: rowsOf<{ sampled: number }>(out, at["sampled"]!)[0]?.sampled === 1,
    };
  }

  // Page and exit reports: the page roll-up (an_daily_pages) plus the live pages of days not rolled up.
  const pf = pageFactsCte(brandId, main, "p");
  const b = new Q();
  b.add(`WITH ${pf.sql}`, ...pf.params);
  if (prev) { const pp = pageFactsCte(brandId, prev, "pp"); b.add(`, ${pp.sql}`, ...pp.params); }
  b.add(" SELECT r.k AS k, r.label AS label, r.views AS views, r.sessions AS sessions, r.entrances AS entrances, r.exits AS exits, r.p_sessions AS p_sessions FROM (SELECT a.k AS k, ");
  const label = labelExpr("a.k");
  b.add(`${label.sql} AS label`, ...label.params);
  b.add(", a.views AS views, a.sessions AS sessions, a.entrances AS entrances, a.exits AS exits, ");
  b.add(prev ? "pq.sessions AS p_sessions " : "NULL AS p_sessions ");
  const prefix = p.pagePrefix ? `${likeEscape(p.pagePrefix)}%` : null;
  const pageAgg = (cte: string): Q => {
    const x = new Q();
    x.add(`SELECT path AS k, SUM(views) AS views, SUM(sessions) AS sessions, SUM(entrances) AS entrances, SUM(exits) AS exits FROM ${cte} WHERE 1 = 1`);
    if (prefix) x.add(" AND path LIKE ? ESCAPE '\\'", prefix);
    x.add(` GROUP BY path${p.dim === "exit" ? " HAVING SUM(exits) > 0" : ""}`);
    return x;
  };
  const a1 = pageAgg("p");
  b.add(`FROM (${a1.sql}) a `, ...a1.params);
  if (prev) { const a2 = pageAgg("pp"); b.add(`LEFT JOIN (${a2.sql}) pq ON pq.k = a.k `, ...a2.params); }
  b.add(") r");
  searchWhere(b, "r.label", "r.k");
  const exitRate = "(CASE WHEN r.views > 0 THEN 1.0 * r.exits / r.views END)";
  const order: Record<string, string> = {
    label: "r.label COLLATE NOCASE", views: "r.views", sessions: "r.sessions", entrances: "r.entrances", exits: "r.exits", exitRate: "", share: "r.sessions",
  };
  const orderBy = effSort === "exitRate" ? `${exitRate} IS NULL, ${exitRate} ${dir.toUpperCase()}` : `${order[effSort]} ${dir.toUpperCase()}`;
  b.add(` ORDER BY ${orderBy}, r.k ASC LIMIT ? OFFSET ?`, p.limit, p.offset);
  add("rows", env.DB.prepare(b.sql).bind(...b.params));

  const c = new Q();
  const pf2 = pageFactsCte(brandId, main, "p");
  c.add(`WITH ${pf2.sql} SELECT COUNT(*) AS n FROM (SELECT a.k AS k, `, ...pf2.params);
  const l2 = labelExpr("a.k");
  c.add(`${l2.sql} AS label FROM (SELECT path AS k FROM p WHERE 1 = 1`, ...l2.params);
  if (prefix) c.add(" AND path LIKE ? ESCAPE '\\'", prefix);
  c.add(` GROUP BY path${p.dim === "exit" ? " HAVING SUM(exits) > 0" : ""}) a) r`);
  searchWhere(c, "r.label", "r.k");
  add("count", env.DB.prepare(c.sql).bind(...c.params));
  add("totals", totalsStmt(env, brandId, main, {}, currency));
  add("totalV", totalVisitorsStmt(env, brandId, main, {}));
  add("sampled", sampledStmt(env, brandId, main));
  const out = await env.DB.batch(stmts);
  const totals = totalsFrom(accFromTotalsRow(rowsOf<Record<string, number | null>>(out, at["totals"]!)[0] ?? {}), rowsOf<{ visitors: number | null }>(out, at["totalV"]!)[0]?.visitors ?? 0);
  const rows: BreakdownRow[] = rowsOf<Record<string, any>>(out, at["rows"]!).map((r) => {
    const exitShare = p.dim === "exit" ? r.exits : r.sessions;
    return {
      key: r.k,
      label: labelFor(p.dim, r.k),
      sessions: r.sessions,
      visitors: null,
      pageviews: r.views,
      bounceRate: null,
      avgDurationMs: null,
      conversionRate: null,
      orders: 0,
      revenueMinor: 0,
      share: totals.sessions > 0 ? exitShare / totals.sessions : 0,
      previous: prev ? { sessions: r.p_sessions ?? 0, conversionRate: null, revenueMinor: 0 } : null,
      views: r.views,
      entrances: r.entrances,
      exits: r.exits,
      // Exits divided by views of the page (the usual definition). Clamped at 1: the stored journey is capped, so a page that is the
      // exit of a very long visit can have an exit without a counted view.
      exitRate: r.views > 0 ? Math.min(1, r.exits / r.views) : null,
    };
  });
  return {
    dim: p.dim, sort: effSort, dir, rows,
    total: rowsOf<{ n: number }>(out, at["count"]!)[0]?.n ?? 0,
    totals, currency,
    sampled: rowsOf<{ sampled: number }>(out, at["sampled"]!)[0]?.sampled === 1,
  };
}

function accFromTotalsRow(t: Record<string, number | null>): Acc {
  return {
    sessions: t["sessions"] ?? 0, bounces: t["bounces"] ?? 0, pageviews: t["pageviews"] ?? 0, engaged: t["engaged_ms"] ?? 0, product: t["product_sessions"] ?? 0,
    cart: t["cart_sessions"] ?? 0, checkout: t["checkout_sessions"] ?? 0, orders: t["orders"] ?? 0, revenue: t["revenue_minor"] ?? 0,
  };
}

// ------------------------------------------------------------------------------------------------------------------------------- funnel

const FUNNEL_LABELS = { sessions: "Sessions", product: "Viewed a product", cart: "Added to cart", checkout: "Started checkout", order: "Ordered" } as const;

export async function funnelQuery(env: Env, q: AnalyticsQuery, ctx: StoreContext): Promise<FunnelResponse> {
  const brandId = getBrandId(env);
  const currency = q.currency ?? ctx.defaultCurrency;
  const main: Range = { from: q.from, to: q.to };
  const prev = comparisonRange(q.compare, q.from, q.to);
  const stmts = [totalsStmt(env, brandId, main, q.filters, currency)];
  if (prev) stmts.push(totalsStmt(env, brandId, prev, q.filters, currency));
  stmts.push(sampledStmt(env, brandId, main));
  const out = await env.DB.batch(stmts);
  const cur = accFromTotalsRow((rowsOf<Record<string, number | null>>(out, 0)[0]) ?? {});
  const before = prev ? accFromTotalsRow(rowsOf<Record<string, number | null>>(out, 1)[0] ?? {}) : null;
  const counts = (a: Acc): number[] => [a.sessions, a.product, a.cart, a.checkout, a.orders];
  const ids = ["sessions", "product", "cart", "checkout", "order"] as const;
  const c = counts(cur);
  const pc = before ? counts(before) : null;
  // The steps are independent flags on a visit, not forced to nest: an order can exist on a visit that never recorded an add to cart
  // (for example "buy now"), so a step's rate can exceed 1. The numbers are shown as stored.
  return {
    steps: ids.map((id, i) => ({
      id,
      label: FUNNEL_LABELS[id],
      count: c[i]!,
      rate: i === 0 ? (c[0]! > 0 ? 1 : null) : rate(c[i]!, c[i - 1]!),
      overall: rate(c[i]!, c[0]!),
      previousCount: pc ? pc[i]! : null,
    })),
    sampled: rowsOf<{ sampled: number }>(out, out.length - 1)[0]?.sampled === 1,
  };
}

// ------------------------------------------------------------------------------------------------------------------------------- realtime

const REALTIME_ACTIVE_MINUTES = 5;
const REALTIME_CHART_MINUTES = 30;
const REALTIME_MAX_ROWS = 2000;

/**
 * Last 5 minutes (active) and 30 minutes (chart) from raw sessions. Only the store-local days that can hold activity of the last 30
 * minutes are read (today, and yesterday for half an hour after midnight). There is no index on `last_seen_at`, so a poll reads the
 * sessions of today so far: the UI must not poll faster than every 30 s and only while the tab is visible.
 * Counts are weighted like every other count (a sampled visit stands for `weight` visits); the `activeSessions` list shows stored visits.
 */
export async function realtimeQuery(env: Env, ctx: StoreContext): Promise<RealtimeResponse> {
  const brandId = getBrandId(env);
  const now = ctx.nowMs;
  const windowStart = now - REALTIME_CHART_MINUTES * 60_000;
  const activeStart = now - REALTIME_ACTIVE_MINUTES * 60_000;
  const firstDay = localDate(ctx.timezone, windowStart);
  const out = await env.DB.batch([
    env.DB.prepare(
      "SELECT id, visitor_hash, COALESCE(country, '') AS country, COALESCE(device, '') AS device, exit_path, last_seen_at, weight FROM an_sessions WHERE brand_id = ? AND day >= ? AND last_seen_at >= ? ORDER BY last_seen_at DESC LIMIT ?",
    ).bind(brandId, firstDay, activeStart, REALTIME_MAX_ROWS),
    env.DB.prepare(
      "SELECT CAST((? - CASE WHEN j.type = 'object' THEN json_extract(j.value, '$.t') END) / 60000 AS INTEGER) AS m, SUM(s.weight) AS views FROM an_sessions s, json_each(CASE WHEN json_valid(s.pages_json) THEN s.pages_json ELSE '[]' END) j " +
        "WHERE s.brand_id = ? AND s.day >= ? AND s.last_seen_at >= ? AND typeof(CASE WHEN j.type = 'object' THEN json_extract(j.value, '$.t') END) IN ('integer', 'real') " +
        "AND CASE WHEN j.type = 'object' THEN json_extract(j.value, '$.t') END >= ? AND CASE WHEN j.type = 'object' THEN json_extract(j.value, '$.t') END <= ? GROUP BY 1",
    ).bind(now, brandId, firstDay, windowStart, windowStart, now),
  ]);
  const active = rowsOf<{ id: string; visitor_hash: string; country: string; device: string; exit_path: string; last_seen_at: number; weight: number }>(out, 0);
  const byVisitor = new Map<string, { w: number; country: string; path: string }>();
  for (const r of active) if (!byVisitor.has(r.visitor_hash)) byVisitor.set(r.visitor_hash, { w: r.weight, country: r.country, path: r.exit_path }); // newest session of each visitor
  const tally = (pick: (v: { country: string; path: string }) => string): { key: string; n: number }[] => {
    const m = new Map<string, number>();
    for (const v of byVisitor.values()) m.set(pick(v), (m.get(pick(v)) ?? 0) + v.w);
    return [...m].map(([key, n]) => ({ key, n })).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key)).slice(0, 10);
  };
  const minutes = new Map<number, number>();
  for (const r of rowsOf<{ m: number; views: number }>(out, 1)) minutes.set(Math.max(0, r.m), (minutes.get(Math.max(0, r.m)) ?? 0) + r.views);
  const perMinute = Array.from({ length: REALTIME_CHART_MINUTES }, (_, i) => REALTIME_CHART_MINUTES - 1 - i).map((m) => ({ minutesAgo: m, pageviews: minutes.get(m) ?? 0 }));
  let activeVisitors = 0;
  for (const v of byVisitor.values()) activeVisitors += v.w;
  return {
    windowMinutes: REALTIME_ACTIVE_MINUTES,
    activeVisitors,
    activeSessions: active.slice(0, 25).map((r) => ({ id: r.id, country: r.country, device: r.device, path: r.exit_path, secondsAgo: Math.max(0, Math.floor((now - r.last_seen_at) / 1000)) })),
    perMinute,
    topPages: tally((v) => v.path).map((x) => ({ path: x.key, visitors: x.n })),
    topCountries: tally((v) => v.country).map((x) => ({ country: x.key, visitors: x.n })),
  };
}

// ------------------------------------------------------------------------------------------------------------------------------- sessions

interface SessionRow {
  id: string;
  day: string;
  started_at: number;
  country: string;
  region: string;
  device: string;
  browser: string;
  os: string;
  channel: string;
  source: string;
  pageviews: number;
  engaged_ms: number;
  entry_path: string;
  exit_path: string;
  order_id: string | null;
  revenue_minor: number;
  currency: string | null;
}

const SESSION_COLUMNS =
  "id, day, started_at, COALESCE(country, '') AS country, COALESCE(region, '') AS region, COALESCE(device, '') AS device, COALESCE(browser, '') AS browser, COALESCE(os, '') AS os, " +
  "COALESCE(channel, '') AS channel, COALESCE(source, '') AS source, pageviews, engaged_ms, entry_path, exit_path, order_id, revenue_minor, currency";

function toListItem(r: SessionRow): SessionListItem {
  return {
    id: r.id, startedAt: r.started_at, country: r.country, region: r.region, device: r.device, browser: r.browser, os: r.os, channel: r.channel, source: r.source,
    pageviews: r.pageviews, durationMs: r.engaged_ms, entryPath: r.entry_path, exitPath: r.exit_path, orderId: r.order_id, revenueMinor: r.revenue_minor, currency: r.currency,
  };
}

export const MAX_SESSIONS_PER_PAGE = 50;

/**
 * Raw visits, newest first, with the report's filters, paged by a keyset cursor. The order is (day, started_at, id) descending, which is
 * the order of started_at (a visit's day is derived from it) but lets the `idx_an_sessions_day` index drive the scan; the cursor carries all three.
 * Only visits still stored are listed (raw visits are deleted after LIMITS.rawRetentionDays).
 */
export async function listSessionsQuery(env: Env, q: AnalyticsQuery, limit: number, cursor: string | undefined): Promise<{ sessions: SessionListItem[]; nextCursor: string | null }> {
  const brandId = getBrandId(env);
  const w = rawFilter(q.filters);
  const c = decodeCursor(cursor);
  if (c && !(c.length === 3 && typeof c[0] === "string" && typeof c[1] === "number" && typeof c[2] === "string")) throw new ServiceError("invalid_cursor", "invalid cursor", 400);
  const b = new Q();
  b.add(`SELECT ${SESSION_COLUMNS} FROM an_sessions WHERE brand_id = ? AND day >= ? AND day <= ? AND ${w.sql}`, brandId, q.from, c ? (c[0] as string) < q.to ? (c[0] as string) : q.to : q.to, ...w.params);
  if (c) b.add(" AND (day < ? OR (day = ? AND (started_at < ? OR (started_at = ? AND id < ?))))", c[0] as string, c[0] as string, c[1] as number, c[1] as number, c[2] as string);
  b.add(" ORDER BY day DESC, started_at DESC, id DESC LIMIT ?", limit + 1);
  const rows = (await env.DB.prepare(b.sql).bind(...b.params).all<SessionRow>()).results;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { sessions: page.map(toListItem), nextCursor: rows.length > limit && last ? encodeCursor([last.day, last.started_at, last.id]) : null };
}

export async function sessionDetailQuery(env: Env, id: string): Promise<SessionDetail> {
  const row = await env.DB.prepare(
    `SELECT ${SESSION_COLUMNS}, COALESCE(screen, '') AS screen, COALESCE(language, '') AS language, COALESCE(campaign, '') AS campaign, COALESCE(medium, '') AS medium, ` +
      "COALESCE(referrer_host, '') AS referrer_host, pages_json, cart_added, checkout_started FROM an_sessions WHERE brand_id = ? AND id = ?",
  )
    .bind(getBrandId(env), id)
    .first<SessionRow & { screen: string; language: string; campaign: string; medium: string; referrer_host: string; pages_json: string; cart_added: number; checkout_started: number }>();
  if (!row) throw new ServiceError("not_found", "visit not found (raw visits are kept for 180 days)", 404);
  let pages: { path: string; t: number }[] = [];
  try {
    const parsed: unknown = JSON.parse(row.pages_json);
    if (Array.isArray(parsed)) pages = parsed.filter((x): x is { p: string; t: number } => typeof x?.p === "string" && typeof x?.t === "number").map((x) => ({ path: x.p, t: x.t }));
  } catch {
    pages = [];
  }
  return { ...toListItem(row), screen: row.screen, language: row.language, campaign: row.campaign, medium: row.medium, referrerHost: row.referrer_host, pages, cartAdded: row.cart_added === 1, checkoutStarted: row.checkout_started === 1 };
}
