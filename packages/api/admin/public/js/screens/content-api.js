// ADAPTER for the content blocks endpoints (docs/api-admin-operations.md, "Content blocks").
//   GET /api/admin/content/:key -> { key, value, isDefault, invalidStored, updatedAt, updatedBy, defaultValue }
//   PUT /api/admin/content/:key { value } -> { key, value (normalised), warnings: [string], contentVersion }
//   400 invalid_input { issues: ["value.items: ..."] }; 422 unconfirmed_claims { problems: ["value.items.0"] }
import { api } from "../lib/api.js";

/** The effective block. `invalidStored` means the saved row no longer validates and the default is shown instead. */
export async function getBlockFull(key) {
  return api.get(`/api/admin/content/${encodeURIComponent(key)}`);
}
export async function getBlock(key) {
  return (await getBlockFull(key)).value;
}
/** Saves a block. Returns { value, warnings }. */
export async function putBlockFull(key, value) {
  const r = await api.put(`/api/admin/content/${encodeURIComponent(key)}`, { value });
  return { value: r.value, warnings: r.warnings || [] };
}
export async function putBlock(key, value) {
  return (await putBlockFull(key, value)).value;
}
/** Turns an ApiError into readable problem lines for the problems box. */
export function errorLines(err) {
  if (!err) return ["Couldn't save."];
  if (err.code === "unconfirmed_claims") {
    const where = Array.isArray(err.body && err.body.problems) ? err.body.problems : [];
    return [`Contains unconfirmed claims ([CONFIRM or [TODO)${where.length ? ` at ${where.join(", ")}` : ""}. Replace them with confirmed text first.`];
  }
  if (Array.isArray(err.issues) && err.issues.length) return err.issues.map((i) => (typeof i === "string" ? i : `${(i.path || []).join(".")}: ${i.message}`));
  return [err.message || "Couldn't save."];
}
/** Shows server warnings (for example a product that is not active) after a successful save. */
export function warningsText(warnings) {
  return warnings && warnings.length ? ` Note: ${warnings.slice(0, 3).join("; ")}.` : "";
}
