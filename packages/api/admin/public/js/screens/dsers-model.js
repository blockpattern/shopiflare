// Pure logic for the DSers hub (products side): labels and tones, file column detection, filters, import review state, apply decisions,
// the import stepper reducer and the Overview checklist. No DOM, no network: everything here is unit-tested (packages/api/admin/test/dsers-model.test.ts).
// Shapes come from packages/api/src/dsers/types.ts.

// ───────────────────────────── small helpers ─────────────────────────────

/** Same behaviour as sheet.js normHeader: NFKC, lower case, everything that is not a letter or digit removed. */
export const norm = (text) => String(text ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Splits an array into slices of at most `size`. */
export function chunk(items, size) {
  const out = [];
  const n = Math.max(1, Math.floor(size) || 1);
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

/** "https://www.aliexpress.com/item/1005.html" -> "aliexpress.com". null when it is not an http(s) link. */
export function hostOf(url) {
  const u = parseHttp(url);
  return u ? u.hostname.replace(/^www\./i, "") : null;
}
/** The url when it is a safe http(s) link (never javascript: and friends), else null. */
export function safeHttpUrl(url) {
  const u = parseHttp(url);
  return u ? u.href : null;
}
function parseHttp(url) {
  const s = String(url ?? "").trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u : null;
  } catch { return null; }
}

export const percent = (score) => `${Math.round(Math.max(0, Math.min(1, Number(score) || 0)) * 100)}%`;
export const rowNumber = (index) => index + 2; // file row as the owner sees it in a spreadsheet: row 1 is the header

// ───────────────────────────── variant states ─────────────────────────────

/** label is always shown as text; tone maps to the .bd badge classes (g green, y amber, bl blue, "" neutral). */
export const STATE_META = {
  no_source: { label: "Not linked", tone: "", help: "No supplier is linked to this variant yet. Link one in the product editor." },
  unsent: { label: "To send", tone: "y", help: "Not sent to DSers yet." },
  changed: { label: "Changed since sent", tone: "y", help: "Something DSers needs (SKU, supplier link or supplier SKU) changed after it was sent. Send it again." },
  sent: { label: "Sent, not mapped", tone: "bl", help: "Uploaded to DSers. Click Map in DSers My Products, then tick Mapped here." },
  mapped: { label: "Mapped", tone: "g", help: "Mapped in DSers. Orders for this variant can go to DSers." },
};
export function stateInfo(state) {
  const m = STATE_META[state];
  if (m) return { state, ...m };
  const label = String(state || "Unknown").replace(/_/g, " ");
  return { state: String(state || ""), label: label.charAt(0).toUpperCase() + label.slice(1), tone: "", help: "" };
}

/** State when the backend has not sent one yet (editor views before the API lands). */
export function deriveState({ hasSource, sentAt, mappedAt, state } = {}) {
  if (state && STATE_META[state]) return state;
  if (!hasSource) return "no_source";
  if (mappedAt) return "mapped";
  if (sentAt) return "sent";
  return "unsent";
}

/** Chips on the Products tab. `param` is the `state` query sent to GET /variants (undefined = all). */
export const VARIANT_FILTERS = [
  { id: "all", label: "All", param: undefined, count: (s) => s.variants.total },
  { id: "no_source", label: "Not linked", param: "no_source", count: (s) => s.variants.noSource },
  { id: "unsent", label: "To send", param: "unsent", count: (s) => s.variants.unsent },
  { id: "changed", label: "Changed", param: "changed", count: (s) => s.variants.changed },
  { id: "sent", label: "Sent", param: "sent", count: (s) => s.variants.sent },
  { id: "mapped", label: "Mapped", param: "mapped", count: (s) => s.variants.mapped },
  { id: "incomplete", label: "Incomplete", param: "incomplete", count: (s) => s.variants.incomplete },
];
export const FILTER_IDS = VARIANT_FILTERS.map((f) => f.id);
export const normFilter = (id) => (FILTER_IDS.includes(id) ? id : "all");
export const filterParam = (id) => (VARIANT_FILTERS.find((f) => f.id === id) || VARIANT_FILTERS[0]).param;
/** { all: 120, no_source: 3, ... } or null when there is no summary yet. */
export function filterCounts(summary) {
  if (!summary || !summary.variants) return null;
  return Object.fromEntries(VARIANT_FILTERS.map((f) => [f.id, Number(f.count(summary)) || 0]));
}
/** Variants the main button sends: never sent, or changed since. */
export const exportableCount = (summary) => (summary && summary.variants ? (summary.variants.unsent || 0) + (summary.variants.changed || 0) : 0);

const MISSING_TEXT = { supplierUrl: "supplier link", supplierSku: "supplier SKU" };
/** ["supplierUrl","supplierSku"] -> "No supplier link or supplier SKU" (null when nothing is missing). */
export function missingText(missing) {
  const names = (missing || []).map((m) => MISSING_TEXT[m]).filter(Boolean);
  return names.length ? `No ${names.join(" or ")}` : null;
}

// ───────────────────────────── export (send products) ─────────────────────────────

export const MAX_EXPORT_IDS = 90; // API limit for variantIds
/** Request body for POST /products/export. Selected ids win over the scope. */
export function exportBody(selectedIds) {
  const ids = [...(selectedIds || [])];
  return ids.length ? { variantIds: ids } : { scope: "unsent_or_changed" };
}
export const exportFileName = (fileBase, format) => `${fileBase}.${format === "csv" ? "csv" : "xlsx"}`;
/** Plain wording for the pre-flight and the result. */
export function exportPlan({ selected = 0, summary = null } = {}) {
  const count = selected > 0 ? selected : exportableCount(summary);
  return {
    count,
    selected: selected > 0,
    scopeText: selected > 0 ? `the ${count} variant${count === 1 ? "" : "s"} you selected` : `${count} variant${count === 1 ? "" : "s"} that ${count === 1 ? "has" : "have"} not been sent yet or changed since`,
  };
}

// ───────────────────────────── import: column detection ─────────────────────────────

const EXACT = {
  productId: ["productid", "handle", "id", "producthandle", "productcode", "productslug", "slug"],
  sku: ["sku", "skuyourproductsku", "yourproductsku", "variantsku", "yoursku", "ourproductsku"],
  supplierUrl: ["supplierurl", "url", "link", "aliexpress", "aliexpressurl", "aliexpresslink", "supplierlink", "producturl", "sourceurl", "supplierproducturl"],
  supplierSku: ["skusuppliersku", "suppliersku", "supplieritemsku", "supplieritem", "suppliervariantsku", "aliexpresssku"],
};
const LOOSE = {
  supplierSku: (n) => n.includes("supplier") && n.includes("sku"),
  sku: (n) => n.includes("sku") && !n.includes("supplier") && !n.includes("aliexpress"),
  supplierUrl: (n) => /url|link|aliexpress/.test(n) && !n.includes("sku"),
  productId: (n) => /productid|handle/.test(n),
};
export const IMPORT_FIELDS = [
  { key: "productId", label: "Product ID", help: "The product_id DSers should use. Optional.", required: false },
  { key: "sku", label: "SKU", help: "Your SKU. Rows are matched to your variants by this.", required: true },
  { key: "supplierUrl", label: "Supplier link", help: "The AliExpress (or other supplier) product link. Optional.", required: false },
  { key: "supplierSku", label: "Supplier SKU", help: "The supplier's own variant code. Optional.", required: false },
];
const norm2 = (header) => norm(header).replace(/optional$/, "");

/**
 * Finds which column holds what. Works on the real DSers template ("product_id", "SKU（your product SKU）", "Supplier_url（Optional）",
 * "SKU（Supplier SKU）（Optional）") and on common spreadsheet exports. Returns column indexes, -1 when not found; a column is used once.
 */
export function detectColumns(headers) {
  const names = (headers || []).map(norm2);
  const out = { productId: -1, sku: -1, supplierUrl: -1, supplierSku: -1 };
  const taken = new Set();
  const take = (key, test) => {
    if (out[key] !== -1) return;
    const i = names.findIndex((n, idx) => n && !taken.has(idx) && test(n));
    if (i !== -1) { out[key] = i; taken.add(i); }
  };
  for (const key of ["productId", "sku", "supplierSku", "supplierUrl"]) take(key, (n) => EXACT[key].includes(n));
  for (const key of ["supplierSku", "sku", "supplierUrl", "productId"]) take(key, LOOSE[key]);
  return out;
}

/** { ok, errors: string[] } Plain-language problems with the chosen columns. */
export function validateMapping(mapping, columnCount) {
  const errors = [];
  const m = mapping || {};
  const has = (k) => Number.isInteger(m[k]) && m[k] >= 0 && m[k] < columnCount;
  if (!has("sku")) errors.push("Choose the column that holds your SKU. Without it, rows cannot be matched to your products.");
  if (!["productId", "supplierUrl", "supplierSku"].some(has)) errors.push("Choose at least one more column to import: product ID, supplier link or supplier SKU.");
  const used = IMPORT_FIELDS.filter((f) => has(f.key)).map((f) => ({ f, col: m[f.key] }));
  const seen = new Map();
  for (const u of used) {
    if (seen.has(u.col)) errors.push(`${seen.get(u.col).label} and ${u.f.label} use the same column. Pick a different column for one of them.`);
    else seen.set(u.col, u.f);
  }
  return { ok: errors.length === 0, errors };
}

/** Column letter like a spreadsheet: 0 -> A, 26 -> AA. */
export function columnLetter(i) {
  let n = i, s = "";
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}

/** The first `n` rows as the values we would read ({productId, sku, supplierUrl, supplierSku}). */
export function previewMapped(rows, mapping, n = 5) {
  return (rows || []).slice(0, n).map((r) => readRow(r, mapping));
}
function readRow(r, mapping) {
  const get = (k) => (Number.isInteger(mapping[k]) && mapping[k] >= 0 ? String(r[mapping[k]] ?? "").trim() : "");
  return { productId: get("productId"), sku: get("sku"), supplierUrl: get("supplierUrl"), supplierSku: get("supplierSku") };
}

// ───────────────────────────── import: rows -> preview request ─────────────────────────────

/**
 * Reads every file row with the mapping. Returns:
 *  - send: ImportRowIn[] for POST /products/import/preview (blank rows, rows without a SKU and repeated SKUs are NOT sent)
 *  - local: preview rows we already know the answer for (no SKU -> none, repeated SKU -> duplicate), same shape as ImportPreviewRow
 *  - blank: number of completely empty rows that were ignored
 * A repeated SKU (same text) keeps its first row; later rows are skipped and say which row they repeat.
 */
export function buildImportRows(rows, mapping) {
  const send = [], local = [];
  const firstBySku = new Map();
  let blank = 0;
  (rows || []).forEach((r, index) => {
    const v = readRow(r, mapping);
    if (!v.sku && !v.productId && !v.supplierUrl && !v.supplierSku) { blank++; return; }
    const inRow = { index, ...v };
    if (!v.sku) { local.push(localRow(inRow, "none", "This row has no SKU, so it cannot be matched to a product.")); return; }
    if (firstBySku.has(v.sku)) { local.push(localRow(inRow, "duplicate", `Same SKU as row ${rowNumber(firstBySku.get(v.sku))}. Only the first one is used.`)); return; }
    firstBySku.set(v.sku, index);
    send.push(inRow);
  });
  return { send, local, blank };
}
const localRow = (inRow, match, note) => ({ index: inRow.index, in: inRow, match, candidates: [], changes: [], conflicts: false, note, local: true });

/** Joins local rows with the server's answers (one response per chunk). Rows come back ordered by file position. */
export function mergePreview(local, responses) {
  const rows = [...(local || [])];
  for (const r of responses || []) rows.push(...(r.rows || []));
  rows.sort((a, b) => a.index - b.index);
  // notInFile is only meaningful when the server saw the whole file in one go.
  const notInFile = responses && responses.length === 1 && Number.isFinite(responses[0].notInFile) ? responses[0].notInFile : null;
  return { rows, notInFile };
}

// ───────────────────────────── import: review groups ─────────────────────────────

export const PREVIEW_CHUNK = 500;
export const APPLY_CHUNK = 90;
export const GROUP_PAGE = 100;

/** exact = ticked by default; conflicts = exact match whose target already holds a different value; unchanged = nothing to do. */
export function groupPreview(rows) {
  const g = { exact: [], suggested: [], conflicts: [], none: [], duplicate: [], unchanged: [] };
  for (const r of rows || []) {
    if (r.match === "exact") (r.conflicts ? g.conflicts : r.changes && r.changes.length ? g.exact : g.unchanged).push(r);
    else if (r.match === "suggested") g.suggested.push(r);
    else if (r.match === "duplicate") g.duplicate.push(r);
    else g.none.push(r);
  }
  return g;
}

/** What the owner has decided per row index: { variantId, on, overwrite }. Exact rows start ticked; everything else starts off. */
export function initialSelections(rows) {
  const sel = {};
  for (const r of rows || []) {
    const best = r.candidates && r.candidates[0];
    if (r.match === "exact" && best) sel[r.index] = { variantId: best.variantId, on: !r.conflicts && !!(r.changes && r.changes.length), overwrite: false };
    else if (r.match === "suggested") sel[r.index] = { variantId: "", on: false, overwrite: false };
  }
  return sel;
}

/** A field counts as a conflict when the variant already holds a different, non-empty value. */
export const isConflictChange = (c) => c.current !== null && c.current !== undefined && String(c.current).trim() !== "" && String(c.current) !== String(c.incoming);

export const CHANGE_LABELS = { supplierUrl: "Supplier link", supplierSku: "Supplier SKU", dsersProductId: "DSers product ID" };

/**
 * ImportDecision[] for POST /products/import/apply.
 * Exact rows: sent when ticked. Rows with conflicts: sent only when "Overwrite" is ticked (then overwrite = true), otherwise left alone.
 * Suggested rows: sent when a candidate is chosen; if it is the best candidate and the best candidate has conflicts, the same overwrite rule applies.
 */
export function buildDecisions(rows, selections) {
  const out = [];
  for (const r of rows || []) {
    const s = selections && selections[r.index];
    if (!s) continue;
    const best = r.candidates && r.candidates[0];
    let variantId = "", overwrite = false;
    if (r.match === "exact" && best) {
      if (r.conflicts) { if (!s.overwrite) continue; overwrite = true; } else if (!s.on) continue;
      variantId = best.variantId;
    } else if (r.match === "suggested") {
      if (!s.variantId || !(r.candidates || []).some((c) => c.variantId === s.variantId)) continue;
      variantId = s.variantId;
      if (best && s.variantId === best.variantId && r.conflicts) { if (!s.overwrite) continue; overwrite = true; }
    } else continue;
    out.push({ index: r.index, variantId, sku: r.in.sku || "", productId: r.in.productId || "", supplierUrl: r.in.supplierUrl || "", supplierSku: r.in.supplierSku || "", overwrite });
  }
  return out;
}

/** Numbers for the sticky summary bar. */
export function summariseSelection(rows, selections) {
  const g = groupPreview(rows);
  const decisions = buildDecisions(rows, selections);
  const chosen = new Set(decisions.map((d) => d.index));
  return {
    apply: decisions.length,
    exact: g.exact.length,
    exactOn: g.exact.filter((r) => chosen.has(r.index)).length,
    suggested: g.suggested.length,
    suggestedChosen: g.suggested.filter((r) => chosen.has(r.index)).length,
    suggestedWaiting: g.suggested.filter((r) => !chosen.has(r.index)).length,
    conflicts: g.conflicts.length,
    conflictsOverwrite: g.conflicts.filter((r) => chosen.has(r.index)).length,
    none: g.none.length,
    duplicate: g.duplicate.length,
    unchanged: g.unchanged.length,
  };
}

/** Sums the answers of several apply chunks. `failed` = [{ indexes: number[], message }] for chunks whose request itself failed. */
export function mergeApplyResults(results, failed = []) {
  const out = { applied: 0, createdSources: 0, updatedSources: 0, unchanged: 0, errors: [] };
  for (const r of results || []) {
    out.applied += r.applied || 0;
    out.createdSources += r.createdSources || 0;
    out.updatedSources += r.updatedSources || 0;
    out.unchanged += r.unchanged || 0;
    out.errors.push(...(r.errors || []));
  }
  for (const f of failed) for (const index of f.indexes) out.errors.push({ index, message: f.message });
  out.errors.sort((a, b) => a.index - b.index);
  return out;
}

// ───────────────────────────── import: stepper state ─────────────────────────────

export const IMPORT_STEPS = [{ id: "file", label: "File" }, { id: "columns", label: "Columns" }, { id: "review", label: "Review" }];
/** Which of the three labelled steps is current ("applying" and "done" belong to Review). */
export const stepIndex = (step) => (step === "file" ? 0 : step === "columns" ? 1 : 2);

export const initialImportState = () => ({ step: "file", file: null, mapping: null, rows: null, notInFile: null, blank: 0, selections: {}, error: null, progress: null, result: null });

export function importReducer(state, action) {
  switch (action.type) {
    case "file_loaded": {
      const file = action.file;
      return { ...initialImportState(), step: "columns", file, mapping: detectColumns(file.headers) };
    }
    case "file_error": return { ...state, error: action.message };
    case "reset": return initialImportState();
    case "set_mapping": return { ...state, error: null, mapping: { ...state.mapping, [action.field]: action.col } };
    case "review_started": return { ...state, step: "review", error: null, rows: null, selections: {}, progress: { done: 0, total: action.total }, result: null };
    case "review_progress": return { ...state, progress: { done: action.done, total: state.progress ? state.progress.total : action.total ?? action.done } };
    case "review_loaded": return { ...state, rows: action.rows, notInFile: action.notInFile ?? null, blank: action.blank || 0, selections: initialSelections(action.rows), progress: null };
    case "review_failed": return { ...state, step: "columns", progress: null, error: action.message };
    case "back": return state.step === "review" ? { ...state, step: "columns", error: null, progress: null } : state.step === "columns" ? { ...state, step: "file", error: null } : state;
    case "toggle_row": return { ...state, selections: patchSel(state.selections, action.index, { on: !!action.on }) };
    case "choose_candidate": return { ...state, selections: patchSel(state.selections, action.index, { variantId: action.variantId || "", overwrite: false }) };
    case "set_overwrite": return { ...state, selections: patchSel(state.selections, action.index, { overwrite: !!action.on }) };
    case "set_group": {
      const g = groupPreview(state.rows || []);
      const rows = action.group === "conflicts" ? g.conflicts : g.exact;
      const sel = { ...state.selections };
      for (const r of rows) sel[r.index] = { ...(sel[r.index] || { variantId: r.candidates[0] ? r.candidates[0].variantId : "" }), [action.group === "conflicts" ? "overwrite" : "on"]: !!action.on };
      return { ...state, selections: sel };
    }
    case "apply_started": return { ...state, step: "applying", error: null, progress: { done: 0, total: action.total }, result: null };
    case "apply_progress": return { ...state, progress: { done: action.done, total: state.progress ? state.progress.total : action.total ?? action.done } };
    case "apply_done": return { ...state, step: "done", progress: null, result: action.result };
    default: return state;
  }
}
const patchSel = (sel, index, patch) => ({ ...sel, [index]: { variantId: "", on: false, overwrite: false, ...(sel[index] || {}), ...patch } });

/** Can the owner move on from this step? */
export function canContinue(state) {
  if (state.step === "columns") return !!state.file && validateMapping(state.mapping, state.file.headers.length).ok;
  return false;
}

// ───────────────────────────── overview: checklist ─────────────────────────────

/**
 * The four "How it works" steps with live completion. `summary` = GET /summary (DsersSummary).
 * Every step has a plain progress detail so the tick is never the only signal.
 */
export function checklistSteps(summary) {
  const v = (summary && summary.variants) || { total: 0, noSource: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 };
  const o = (summary && summary.orders) || { toSend: 0, needsReview: 0, exported: 0, ordered: 0, shippedLast30Days: 0 };
  const linked = Math.max(0, v.total - v.noSource);
  const waitingTracking = (o.exported || 0) + (o.ordered || 0);
  const ordersWaiting = (o.toSend || 0) + (o.needsReview || 0);
  const ordersEver = (o.exported || 0) + (o.ordered || 0) + (o.shippedLast30Days || 0);
  return [
    {
      id: "link", n: 1, title: "Link products to AliExpress and DSers",
      body: "In each product, open a variant's options and choose your DSers supplier, then add the AliExpress link and supplier SKU.",
      done: v.total > 0 && v.noSource === 0,
      detail: v.total === 0 ? "No variants yet." : v.noSource === 0 ? `All ${v.total} variants are linked.` : `${linked} of ${v.total} variants linked. ${v.noSource} still to link.`,
      tab: "products", filter: "no_source", cta: v.noSource ? "Show not linked" : "Open products",
    },
    {
      id: "send", n: 2, title: "Send products to DSers, then map them in DSers",
      body: "Download the products file, upload it in DSers, click Map on each product in My Products, then tick Mapped here.",
      done: linked > 0 && v.unsent === 0 && v.changed === 0 && v.sent === 0,
      detail: linked === 0 ? "Nothing to send until products are linked." : `${v.mapped} of ${linked} mapped.${v.unsent + v.changed ? ` ${v.unsent + v.changed} to send.` : ""}${v.sent ? ` ${v.sent} sent, waiting to be mapped.` : ""}`,
      tab: "products", filter: v.unsent + v.changed > 0 ? "unsent" : v.sent > 0 ? "sent" : "all", cta: v.unsent + v.changed ? "Show to send" : v.sent ? "Show sent" : "Open products",
    },
    {
      id: "orders", n: 3, title: "Send paid orders to DSers",
      body: "Check each order, download the orders file, upload it in DSers, place the orders and pay for them in DSers.",
      done: ordersWaiting === 0 && ordersEver > 0,
      detail: ordersWaiting ? `${ordersWaiting} ${ordersWaiting === 1 ? "order is" : "orders are"} waiting to be sent.` : ordersEver ? "No orders waiting." : "No orders sent yet.",
      tab: "orders", view: "toSend", cta: ordersWaiting ? "Show orders to send" : "Open orders",
    },
    {
      id: "tracking", n: 4, title: "Bring tracking back",
      body: "Export tracking from DSers, import the file here, and the orders become Shipped.",
      done: waitingTracking === 0 && (o.shippedLast30Days || 0) > 0,
      detail: waitingTracking ? `${waitingTracking} ${waitingTracking === 1 ? "order is" : "orders are"} waiting for tracking.` : o.shippedLast30Days ? `${o.shippedLast30Days} shipped in the last 30 days.` : "Nothing waiting for tracking.",
      tab: "tracking", cta: "Import tracking",
    },
  ];
}

/** The honest list on the Overview. */
export const NOT_AUTOMATIC = [
  "Tracking comes back by file. DSers does not send it to this store: export it from DSers and import the file under Tracking.",
  "DSers payment is separate. Uploading an order file does not pay the supplier: you place and pay for the orders in DSers.",
  "If you refund or cancel an order after sending it, nothing tells DSers. Cancel it in DSers yourself.",
  "Supplier prices and stock are not synced. A change on AliExpress needs a file or a hand edit here.",
];

/** Tab definitions for the hub, in order. */
export const HUB_TABS = [
  { id: "overview", label: "Overview" },
  { id: "products", label: "Products" },
  { id: "orders", label: "Orders" },
  { id: "tracking", label: "Tracking" },
  { id: "history", label: "History" },
];
export const normTab = (id) => (HUB_TABS.some((t) => t.id === id) ? id : "overview");

/** The one short line under the page title: "3 variants, 2 sent" (sent = ever sent to DSers, whether mapped yet or not). "" until the summary has loaded. */
export function hubSubtitle(summary) {
  if (!summary || !summary.variants) return "";
  const v = summary.variants;
  const total = Number(v.total) || 0;
  const sent = (Number(v.sent) || 0) + (Number(v.mapped) || 0) + (Number(v.changed) || 0);
  return `${total} ${total === 1 ? "variant" : "variants"}, ${sent} sent`;
}

// ───────────────────────────── product editor helpers ─────────────────────────────

/** The four ticks shown per variant source in the product editor. */
export function variantChecklist(src) {
  const s = src || {};
  return [
    { id: "link", label: "Supplier link added", done: !!String(s.supplierUrl || "").trim() },
    { id: "sku", label: "Supplier SKU added", done: !!String(s.supplierSku || "").trim() },
    { id: "sent", label: "Sent to DSers", done: !!s.dsersSentAt },
    { id: "mapped", label: "Mapped in DSers", done: !!s.dsersMappedAt },
  ];
}
/** true when editing a SKU would break the DSers mapping (the variant was sent and the SKU now differs from the saved one). */
export const skuBreaksMapping = (sentAt, savedSku, currentSku) => !!sentAt && String(savedSku ?? "").trim() !== "" && String(savedSku).trim() !== String(currentSku ?? "").trim();
