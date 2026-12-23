import { EXPORT_MAX_ROWS } from "../../analytics/export.ts";
import { exportAnalytics, getAnalyticsBreakdown, getAnalyticsFunnel, getAnalyticsRealtime, getAnalyticsSession, getAnalyticsSummary, listAnalyticsSessions } from "../../services/analytics.ts";
import { type AdminRequest, type AdminRoute } from "../router.ts";

// Analytics admin routes (docs/api-admin-analytics.md). All GET, readable by every staff member. Thin: the query string goes to the
// service, which validates it with zod; nothing is decided here.

/** Query string to a plain object (last value wins); empty values are dropped so "?country=" means "no filter". */
function params(r: AdminRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of r.url.searchParams) if (v !== "") out[k] = v;
  return out;
}

const bg = (r: AdminRequest) => (p: Promise<unknown>): void => r.waitUntil(p);

export const analyticsRoutes: AdminRoute[] = [
  { method: "GET", path: "/api/admin/analytics/summary", handler: (r) => getAnalyticsSummary(r.env, params(r), { waitUntil: bg(r) }) },
  { method: "GET", path: "/api/admin/analytics/breakdown", handler: (r) => getAnalyticsBreakdown(r.env, params(r)) },
  { method: "GET", path: "/api/admin/analytics/funnel", handler: (r) => getAnalyticsFunnel(r.env, params(r)) },
  { method: "GET", path: "/api/admin/analytics/realtime", handler: (r) => getAnalyticsRealtime(r.env) },
  { method: "GET", path: "/api/admin/analytics/sessions", handler: (r) => listAnalyticsSessions(r.env, params(r)) },
  { method: "GET", path: "/api/admin/analytics/sessions/:id", handler: (r) => getAnalyticsSession(r.env, r.params["id"]!) },
  {
    method: "GET",
    path: "/api/admin/analytics/export",
    async handler(r) {
      const out = await exportAnalytics(r.env, params(r), { actor: r.user.email });
      const headers: Record<string, string> = {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${out.filename}"`,
        "cache-control": "no-store",
      };
      // Present only when the report was cut: the value is the row cap.
      if (out.truncated) headers["x-export-truncated"] = String(EXPORT_MAX_ROWS);
      if (out.sampled) headers["x-analytics-sampled"] = "1";
      return new Response(out.csv, { status: 200, headers });
    },
  },
];
