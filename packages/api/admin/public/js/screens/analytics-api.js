// Fetchers for /api/admin/analytics/*. Shapes are in packages/api/src/analytics/types.ts. All take a state from analytics-state.js.
import { api } from "../lib/api.js";
import { apiParams } from "./analytics-state.js";

const base = "/api/admin/analytics";
export const fetchSummary = (state) => api.get(`${base}/summary`, apiParams(state));
export const fetchBreakdown = (state, dim, extra = {}) => api.get(`${base}/breakdown`, apiParams(state, { dim, sort: state.sort || undefined, dir: state.sort ? state.dir : undefined, ...extra }));
export const fetchFunnel = (state) => api.get(`${base}/funnel`, apiParams(state));
export const fetchRealtime = () => api.get(`${base}/realtime`);
export const fetchSessions = (state, extra = {}) => api.get(`${base}/sessions`, apiParams(state, extra));
export const fetchSession = (id) => api.get(`${base}/sessions/${encodeURIComponent(id)}`);

/**
 * Downloads a CSV. `report` is summary | breakdown | pages | sessions | funnel; extras add dim, sort, dir. Uses fetch (not api.get) because
 * the response is text, then saves it with the filename the server suggests.
 */
export async function downloadCsv(state, report, extra = {}) {
  const qs = new URLSearchParams({ report, format: "csv", ...apiParams(state, extra) });
  const res = await fetch(`${base}/export?${qs}`, { headers: { accept: "text/csv", "x-shopiflare": "1" }, credentials: "same-origin" });
  if (!res.ok) { let m = `Export failed (HTTP ${res.status})`; try { m = (await res.json()).message || m; } catch { /* keep */ } throw new Error(m); }
  const name = /filename="?([^";]+)"?/.exec(res.headers.get("content-disposition") || "")?.[1] || `analytics-${report}.csv`;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return name;
}
