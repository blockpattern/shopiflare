import { z } from "zod";
import { type ExportOutput, EXPORT_REPORTS, exportReport } from "../analytics/export.ts";
import {
  MAX_SESSIONS_PER_PAGE, type StoreContext, breakdownQuery, daysBetween, funnelQuery, isValidDay, listSessionsQuery, loadStoreContext, realtimeQuery, sessionDetailQuery, sortsFor, summaryQuery,
} from "../analytics/query.ts";
import { rollupPending } from "../analytics/rollup.ts";
import { type AnalyticsQuery, BREAKDOWN_DIMS, type BreakdownDim, type BreakdownResponse, COMPARES, FILTER_DIMS, type FilterDim, type FunnelResponse, GRANULARITIES, LIMITS, type RealtimeResponse, type SessionDetail, type SessionListItem, type SummaryResponse } from "../analytics/types.ts";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { addDays, auditStatement } from "./audit.ts";

// Analytics read services (docs/api-admin-analytics.md). Thin: validate the query string with zod, load the store's time zone, call the
// SQL in packages/api/src/analytics/query.ts, and start the lazy roll-up in the background. Routes (admin/routes/analytics.ts) only wrap these.
// Everything here is read-only except the audit row of an export, so every staff member (not only owners) can use it.

export interface ReadOptions {
  /** Injected clock for tests; defaults to Date.now(). */
  now?: number;
  /** Schedules background work after the response (Workers `ctx.waitUntil`). Without it the roll-up is not started. */
  waitUntil?: (p: Promise<unknown>) => void;
}

const invalid = (message: string): ServiceError => new ServiceError("invalid_input", message, 400, { issues: [message] });

const Ymd = z.string().refine(isValidDay, "must be a valid date as YYYY-MM-DD");
// '(none)' is how a blank dimension value ('' in rows) is written in a URL, because the UI drops empty query values.
const FilterValue = z.string().min(1).max(300).transform((v) => (v === "(none)" ? "" : v));
const filterShape = Object.fromEntries(FILTER_DIMS.map((d) => [d, FilterValue.optional()])) as Record<FilterDim, z.ZodOptional<typeof FilterValue>>;

const BaseSchema = z.object({
  from: Ymd.optional(),
  to: Ymd.optional(),
  compare: z.enum(COMPARES).default("none"),
  by: z.enum(GRANULARITIES).optional(),
  currency: z.string().regex(/^[A-Za-z]{3}$/, "must be a 3-letter currency code").transform((c) => c.toUpperCase()).optional(),
  ...filterShape,
});

/** Query string values (strings) to the shared query. Unknown parameters are ignored; empty values count as absent. */
export function parseQuery(raw: Record<string, unknown>, today: string): AnalyticsQuery {
  const d = BaseSchema.parse(raw);
  const to = d.to ?? today;
  const from = d.from ?? addDays(to, -29);
  if (from > to) throw invalid("from must not be after to");
  if (daysBetween(from, to) > LIMITS.maxRangeDays) throw invalid(`the range is limited to ${LIMITS.maxRangeDays} days`);
  const filters: Partial<Record<FilterDim, string>> = {};
  for (const dim of FILTER_DIMS) {
    const v = d[dim];
    if (v !== undefined) filters[dim] = v;
  }
  return { from, to, compare: d.compare, granularity: d.by ?? null, currency: d.currency ?? null, filters };
}

const Num = (min: number, max: number, fallback: number) => z.coerce.number().int().min(min).max(max).default(fallback);
const BreakdownSchema = z.object({
  dim: z.enum(BREAKDOWN_DIMS),
  sort: z.string().max(40).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  limit: Num(1, 100, 25),
  offset: Num(0, 100_000, 0),
  q: z.string().max(100).optional(),
  page: z.string().max(300).optional(),
});

function breakdownParams(raw: Record<string, unknown>, forcedDim?: BreakdownDim) {
  const d = BreakdownSchema.parse(forcedDim ? { ...raw, dim: forcedDim } : raw);
  if (d.sort !== undefined && !sortsFor(d.dim).includes(d.sort)) throw invalid(`sort must be one of: ${sortsFor(d.dim).join(", ")}`);
  return { dim: d.dim as BreakdownDim, sort: d.sort ?? null, dir: d.dir ?? null, limit: d.limit, offset: d.offset, search: d.q?.trim() ? d.q.trim() : null, pagePrefix: d.page ?? null };
}

async function setup(env: Env, raw: Record<string, unknown>, opts: ReadOptions): Promise<{ ctx: StoreContext; query: AnalyticsQuery }> {
  const ctx = await loadStoreContext(env, opts.now ?? Date.now());
  return { ctx, query: parseQuery(raw, ctx.today) };
}

export async function getAnalyticsSummary(env: Env, raw: Record<string, unknown>, opts: ReadOptions = {}): Promise<SummaryResponse> {
  const { ctx, query } = await setup(env, raw, opts);
  const out = await summaryQuery(env, query, ctx);
  // Lazy roll-up (plan section 5): after the response, never failing the request.
  opts.waitUntil?.(rollupPending(env, { today: ctx.today, timezone: ctx.timezone, nowMs: ctx.nowMs }).catch((err) => console.error("analytics rollup failed", err)));
  return out;
}

export async function getAnalyticsBreakdown(env: Env, raw: Record<string, unknown>, opts: ReadOptions = {}): Promise<BreakdownResponse> {
  const { ctx, query } = await setup(env, raw, opts);
  return breakdownQuery(env, query, ctx, breakdownParams(raw));
}

export async function getAnalyticsFunnel(env: Env, raw: Record<string, unknown>, opts: ReadOptions = {}): Promise<FunnelResponse> {
  const { ctx, query } = await setup(env, raw, opts);
  return funnelQuery(env, query, ctx);
}

export async function getAnalyticsRealtime(env: Env, opts: ReadOptions = {}): Promise<RealtimeResponse> {
  return realtimeQuery(env, await loadStoreContext(env, opts.now ?? Date.now()));
}

const SessionsSchema = z.object({ limit: Num(1, MAX_SESSIONS_PER_PAGE, 25), cursor: z.string().max(500).optional() });

export async function listAnalyticsSessions(env: Env, raw: Record<string, unknown>, opts: ReadOptions = {}): Promise<{ sessions: SessionListItem[]; nextCursor: string | null }> {
  const { query } = await setup(env, raw, opts);
  const p = SessionsSchema.parse(raw);
  return listSessionsQuery(env, query, p.limit, p.cursor);
}

export async function getAnalyticsSession(env: Env, id: string): Promise<SessionDetail> {
  const parsed = z.string().min(1).max(120).safeParse(id);
  if (!parsed.success) throw invalid("invalid visit id");
  return sessionDetailQuery(env, parsed.data);
}

const ExportSchema = z.object({ report: z.enum(EXPORT_REPORTS), format: z.enum(["csv"]).default("csv"), dim: z.enum(BREAKDOWN_DIMS).optional() });

/** CSV export of one report with the current filters. Audited (who exported what), like the order exports. */
export async function exportAnalytics(env: Env, raw: Record<string, unknown>, opts: ReadOptions & { actor: string }): Promise<ExportOutput> {
  const { ctx, query } = await setup(env, raw, opts);
  const e = ExportSchema.parse(raw);
  if (e.report === "pages" && e.dim !== undefined && e.dim !== "page" && e.dim !== "exit") throw invalid("report=pages takes dim=page or dim=exit");
  if (e.report === "breakdown" && e.dim === undefined) throw invalid("dim is required for report=breakdown");
  const dim = e.report === "breakdown" || e.report === "pages" ? e.dim : undefined;
  const bp = e.report === "breakdown" || e.report === "pages" ? breakdownParams(raw, e.report === "pages" ? (dim === "exit" ? "exit" : "page") : (dim as BreakdownDim)) : null;
  const out = await exportReport(env, { report: e.report, query, dim: bp?.dim ?? null, sort: bp?.sort ?? null, dir: bp?.dir ?? null, search: bp?.search ?? null, pagePrefix: bp?.pagePrefix ?? null }, ctx);
  await auditStatement(env, opts.actor, "analytics.export", "analytics", null, { report: e.report, dim: bp?.dim ?? null, from: query.from, to: query.to, filters: query.filters, rows: out.rows, truncated: out.truncated }).run();
  return out;
}
