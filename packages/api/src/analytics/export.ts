import type { Env } from "../env.ts";
import { toCsv } from "../exports/csv.ts";
import { minorToDecimal } from "../services/customers-orders.ts";
import { type BreakdownParams, type StoreContext, breakdownQuery, funnelQuery, isPageDim, listSessionsQuery, summaryQuery } from "./query.ts";
import type { AnalyticsQuery, BreakdownDim, BreakdownRow, SeriesPoint } from "./types.ts";

// CSV for the analytics reports. Rendering rules (docs/api-admin-analytics.md): UTF-8 with a BOM so Excel opens it correctly, no header
// comment (the first line is the column header), percentages as numbers 0.00 to 100.00 with a "(%)" header suffix, durations in seconds,
// money as a plain decimal in the report currency (never a symbol), blank for "not available" (a rate with no sessions, visitors that
// the filters make unavailable). Cell escaping and spreadsheet-formula neutralising are done by exports/csv.ts for every cell.

export const EXPORT_MAX_ROWS = 50_000;
export const EXPORT_REPORTS = ["summary", "breakdown", "pages", "sessions", "funnel"] as const;
export type ExportReport = (typeof EXPORT_REPORTS)[number];

export interface ExportInput {
  report: ExportReport;
  query: AnalyticsQuery;
  /** breakdown: any dimension; pages: page (default) or exit. */
  dim: BreakdownDim | null;
  sort: string | null;
  dir: "asc" | "desc" | null;
  search: string | null;
  pagePrefix: string | null;
}

export interface ExportOutput {
  /** Starts with the UTF-8 byte order mark. */
  csv: string;
  filename: string;
  rows: number;
  /** True when the report had more than EXPORT_MAX_ROWS rows and the file holds the first EXPORT_MAX_ROWS. */
  truncated: boolean;
  sampled: boolean;
}

export const BOM = "﻿";

/** A rate 0..1 as "0.00".."100.00"; blank when there is none. */
export const pct = (rate: number | null): string => (rate === null ? "" : (rate * 100).toFixed(2));
/** Milliseconds as seconds with one decimal. */
export const secs = (ms: number | null): string => (ms === null ? "" : (ms / 1000).toFixed(1));
const int = (n: number | null): string => (n === null || n === undefined ? "" : String(Math.round(n)));
const dec2 = (n: number | null): string => (n === null ? "" : n.toFixed(2));

const NAMES: Record<BreakdownDim, string> = {
  country: "Country", region: "Region", device: "Device", browser: "Browser", os: "Operating system", channel: "Channel", source: "Source", campaign: "Campaign",
  landing: "Landing page", page: "Page", exit: "Exit page",
};
// ASCII file name parts (the file name must be safe in a Content-Disposition header without encoding).
const SLUGS: Record<BreakdownDim, string> = {
  country: "countries", region: "regions", device: "devices", browser: "browsers", os: "operating-systems", channel: "channels", source: "sources", campaign: "campaigns",
  landing: "landing-pages", page: "pages", exit: "exit-pages",
};

function filenameFor(slug: string, q: AnalyticsQuery): string {
  return `analytics-${slug}-${q.from}_to_${q.to}.csv`;
}

function summaryTable(series: SeriesPoint[], previous: SeriesPoint[] | null, currency: string): { headers: string[]; rows: string[][] } {
  const headers = [
    "Period", "Visitors", "Sessions", "Page views", "Bounce rate (%)", "Avg. time on site (s)", "Pages per session", "Add to cart rate (%)", "Checkout rate (%)",
    "Conversion rate (%)", "Orders", `Revenue (${currency})`,
  ];
  if (previous) headers.push("Previous period", "Previous visitors", "Previous sessions", "Previous conversion rate (%)", "Previous orders", `Previous revenue (${currency})`);
  const rows = series.map((p, i) => {
    const row = [
      p.t, int(p.visitors), int(p.sessions), int(p.pageviews), pct(p.bounceRate), secs(p.avgDurationMs), dec2(p.pagesPerSession), pct(p.cartRate), pct(p.checkoutRate),
      pct(p.conversionRate), int(p.orders), minorToDecimal(p.revenueMinor, currency),
    ];
    const b = previous?.[i];
    if (previous) row.push(b ? b.t : "", b ? int(b.visitors) : "", b ? int(b.sessions) : "", b ? pct(b.conversionRate) : "", b ? int(b.orders) : "", b ? minorToDecimal(b.revenueMinor, currency) : "");
    return row;
  });
  return { headers, rows };
}

function breakdownTable(dim: BreakdownDim, rows: BreakdownRow[], currency: string): { headers: string[]; rows: string[][] } {
  if (isPageDim(dim)) {
    return {
      headers: [NAMES[dim], "Views", "Sessions", "Entrances", "Exits", "Exit rate (%)", "Share of sessions (%)"],
      rows: rows.map((r) => [r.label, int(r.views ?? 0), int(r.sessions), int(r.entrances ?? 0), int(r.exits ?? 0), pct(r.exitRate ?? null), pct(r.share)]),
    };
  }
  return {
    headers: [NAMES[dim], "Key", "Sessions", "Visitors", "Page views", "Bounce rate (%)", "Avg. time on site (s)", "Conversion rate (%)", "Orders", `Revenue (${currency})`, "Share of sessions (%)"],
    rows: rows.map((r) => [
      r.label, r.key, int(r.sessions), int(r.visitors), int(r.pageviews), pct(r.bounceRate), secs(r.avgDurationMs), pct(r.conversionRate), int(r.orders),
      minorToDecimal(r.revenueMinor, currency), pct(r.share),
    ]),
  };
}

const withBom = (headers: string[], rows: string[][]): string => BOM + toCsv(headers, rows);

export async function exportReport(env: Env, input: ExportInput, ctx: StoreContext): Promise<ExportOutput> {
  const { query: q } = input;
  const currency = q.currency ?? ctx.defaultCurrency;

  if (input.report === "summary") {
    const s = await summaryQuery(env, q, ctx);
    const t = summaryTable(s.series, s.previousSeries, s.currency);
    return { csv: withBom(t.headers, t.rows), filename: filenameFor("summary", q), rows: t.rows.length, truncated: false, sampled: s.sampled };
  }

  if (input.report === "funnel") {
    const f = await funnelQuery(env, q, ctx);
    const headers = ["Step", "Sessions", "Step rate (%)", "Share of all sessions (%)", "Previous period sessions"];
    const rows = f.steps.map((s) => [s.label, int(s.count), pct(s.rate), pct(s.overall), int(s.previousCount)]);
    return { csv: withBom(headers, rows), filename: filenameFor("funnel", q), rows: rows.length, truncated: false, sampled: f.sampled };
  }

  if (input.report === "sessions") {
    const list = await listSessionsQuery(env, q, EXPORT_MAX_ROWS, undefined);
    const headers = [
      "Session ID", "Started (UTC)", "Country", "Region", "Device", "Browser", "Operating system", "Channel", "Source", "Page views", "Time on site (s)", "Entry page", "Exit page",
      "Order ID", "Revenue", "Revenue currency",
    ];
    const rows = list.sessions.map((s) => [
      s.id, new Date(s.startedAt).toISOString(), s.country, s.region, s.device, s.browser, s.os, s.channel, s.source, int(s.pageviews), secs(s.durationMs), s.entryPath, s.exitPath,
      s.orderId ?? "", s.currency ? minorToDecimal(s.revenueMinor, s.currency) : "", s.currency ?? "",
    ]);
    // Raw visits carry no `sampled` marker per row; the flag comes from the summary logic and is not needed for a visit list.
    return { csv: withBom(headers, rows), filename: filenameFor("sessions", q), rows: rows.length, truncated: list.nextCursor !== null, sampled: false };
  }

  // breakdown / pages
  const dim: BreakdownDim = input.report === "pages" ? (input.dim === "exit" ? "exit" : "page") : (input.dim ?? "country");
  const params: BreakdownParams = { dim, sort: input.sort, dir: input.dir, limit: EXPORT_MAX_ROWS, offset: 0, search: input.search, pagePrefix: input.pagePrefix, withCompare: false };
  const b = await breakdownQuery(env, q, ctx, params);
  const t = breakdownTable(dim, b.rows, currency);
  return { csv: withBom(t.headers, t.rows), filename: filenameFor(SLUGS[dim], q), rows: t.rows.length, truncated: b.total > b.rows.length, sampled: b.sampled };
}
