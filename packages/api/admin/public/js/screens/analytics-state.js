// Shared state for every Analytics screen: date range, comparison, granularity, filters, currency.
// It lives in the URL hash (`#/analytics/audience?from=2026-11-01&to=2026-11-30&country=NZ`) so a view can be bookmarked, shared and
// survives a reload, and so the browser's Back button steps through drill-downs. Dates are store-local (YYYY-MM-DD).
import { current, setQuery } from "../lib/router.js";

export const FILTER_KEYS = ["country", "region", "device", "browser", "os", "channel", "source", "campaign", "landing"];
export const FILTER_LABELS = { country: "Country", region: "Region", device: "Device", browser: "Browser", os: "Operating system", channel: "Channel", source: "Source", campaign: "Campaign", landing: "Landing page" };
export const PRESETS = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "7d", label: "Last 7 days" },
  { id: "30d", label: "Last 30 days" },
  { id: "90d", label: "Last 90 days" },
  { id: "12m", label: "Last 12 months" },
];
export const COMPARE_LABELS = { none: "No comparison", previous: "Previous period", year: "Same period last year" };

const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const parse = (s) => new Date(`${s}T00:00:00Z`);
export const addDays = (s, n) => ymd(new Date(parse(s).getTime() + n * 86400000));
export const daysBetween = (from, to) => Math.round((parse(to) - parse(from)) / 86400000) + 1;
export const isYmd = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !Number.isNaN(parse(s).getTime());

/** Today's date in the store's time zone (IANA name from /analytics/summary), falling back to the browser's. */
export function todayIn(timeZone) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || undefined, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return ymd(new Date());
  }
}

/** Resolves a preset to { from, to } for the given "today". */
export function presetRange(id, today) {
  switch (id) {
    case "today": return { from: today, to: today };
    case "yesterday": { const y = addDays(today, -1); return { from: y, to: y }; }
    case "7d": return { from: addDays(today, -6), to: today };
    case "90d": return { from: addDays(today, -89), to: today };
    case "12m": return { from: addDays(today, -364), to: today };
    default: return { from: addDays(today, -29), to: today };
  }
}
/** Which preset (if any) matches the range. */
export function presetOf(from, to, today) {
  return PRESETS.find((p) => { const r = presetRange(p.id, today); return r.from === from && r.to === to; })?.id || null;
}

let tz = "";
/** Set once the first summary response arrives. */
export function setTimezone(name) { tz = name || ""; }
export const timezone = () => tz;

/** Reads the current state from the URL, applying defaults (last 30 days, no comparison, automatic granularity). */
export function readState() {
  const { query } = current();
  const today = todayIn(tz);
  let from = query.get("from");
  let to = query.get("to");
  if (!isYmd(from) || !isYmd(to) || from > to) ({ from, to } = presetRange("30d", today));
  const compare = ["none", "previous", "year"].includes(query.get("compare")) ? query.get("compare") : "none";
  const granularity = ["hour", "day", "week", "month"].includes(query.get("by")) ? query.get("by") : null;
  const filters = {};
  for (const k of FILTER_KEYS) if (query.has(k)) filters[k] = query.get(k);
  return { from, to, compare, granularity, currency: query.get("currency") || null, filters, metric: query.get("metric") || "sessions", sort: query.get("sort") || "", dir: query.get("dir") === "asc" ? "asc" : "desc", q: query.get("q") || "" };
}

const listeners = new Set();
/** Calls `fn(state)` whenever the state changes through `update`. Returns an unsubscribe function. */
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/**
 * Changes part of the state: `update({ from, to })`, `update({ filters: { country: "NZ" } })` (null removes a filter),
 * `update({ compare: "previous" })`. Writes the URL without a history entry and notifies subscribers.
 */
export function update(patch) {
  const s = readState();
  const p = {};
  for (const k of ["from", "to", "compare", "currency", "metric", "sort", "dir", "q"]) if (k in patch) p[k] = patch[k];
  if ("granularity" in patch) p.by = patch.granularity;
  if (patch.filters) for (const [k, v] of Object.entries(patch.filters)) p[k] = v;
  if (patch.clearFilters) for (const k of FILTER_KEYS) p[k] = null;
  if (p.compare === "none") p.compare = null;
  if (p.dir === "desc") p.dir = null;
  setQuery(p);
  const next = readState();
  for (const fn of listeners) fn(next, s);
  return next;
}

/** Query string for an analytics API call from a state object (and optional extras such as dim, sort, limit). */
export function apiParams(state, extra = {}) {
  const q = { from: state.from, to: state.to, compare: state.compare, by: state.granularity, currency: state.currency, ...state.filters, ...extra };
  return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== "none"));
}

/** Compare label for a KPI delta, e.g. "vs previous 30 days". */
export function compareText(state) {
  if (state.compare === "none") return "";
  if (state.compare === "year") return "vs same period last year";
  const n = daysBetween(state.from, state.to);
  return n === 1 ? "vs the day before" : `vs previous ${n} days`;
}
