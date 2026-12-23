// Pure, DOM-free logic for the DSers order screens: Orders (send / sent), Tracking and History.
// Unit tested in packages/api/admin/test/dsers-orders-model.test.ts, dsers-tracking-model.test.ts and dsers-history-model.test.ts.
// Shapes come from packages/api/src/dsers/types.ts. Nothing here touches the network or the DOM, except `loadSheetLib` / `makeFile`,
// which take the spreadsheet library as a parameter so tests can pass a fake.

// ------------------------------------------------------------------ shared: chunking, limits, numbers

/** Ids per request. The API caps at 90 (D1 allows 100 bound parameters); mark-ordered and tracking-apply cap at 40. */
export const CHECK_CHUNK = 90;
export const EXPORT_CAP = 90;
export const RELEASE_CHUNK = 90;
export const MARK_CHUNK = 40;
export const TRACKING_PREVIEW_CHUNK = 500;
export const TRACKING_APPLY_CHUNK = 40;

export function chunk(items, size) {
  const n = Math.max(1, Math.floor(size) || 1);
  const out = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
  return out;
}

export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// ------------------------------------------------------------------ the first 15 columns DSers receives (display only)

// Copied from ORDER_HEADERS in packages/api/src/dsers/templates.ts (first 15 of 24; the rest are optional country-specific IDs). The admin
// bundle may not import from core/api, so a test compares this list with that file's text.
export const ORDER_HEADER_NAMES = [
  "Order_number", "Date", "Country(Short Name of Country)", "Product_id", "Sku", "Product_count", "Order_memo", "Contact_person",
  "Mobile_no", "Email(Optional)", "Address", "Address2", "Province", "City", "ZIP",
];

/** [{ header, value, empty }] for the "What DSers will receive" table. */
export function previewRows(check) {
  const cells = (check && Array.isArray(check.preview) ? check.preview : null);
  if (!cells) return [];
  return ORDER_HEADER_NAMES.map((header, i) => {
    const value = cells[i] === undefined || cells[i] === null ? "" : String(cells[i]);
    return { header, value, empty: value === "" };
  });
}

// ------------------------------------------------------------------ order list helpers

/** Orders the "To send" list shows: unfulfilled, not waiting on a review, and not refunded or disputed (money already went back). */
export function isSendable(o) {
  return !!o && o.fulfillmentStatus === "unfulfilled" && !o.needsReview && o.paymentStatus !== "refunded" && o.paymentStatus !== "disputed";
}
/** Refunded or disputed: nothing should be bought for it any more, also when it already went out in a file. */
export const moneyBack = (o) => !!o && (o.paymentStatus === "refunded" || o.paymentStatus === "disputed");
/** What the To send list drops, so the screen can say so instead of hiding it. */
export function heldBack(orders) {
  let review = 0;
  let refunded = 0;
  for (const o of orders) {
    if (o.fulfillmentStatus !== "unfulfilled") continue;
    if (o.needsReview) review++;
    else if (o.paymentStatus === "refunded" || o.paymentStatus === "disputed") refunded++;
  }
  return { review, refunded };
}

/** Merge a page of orders into a list without duplicates (a reload can overlap a "Load more" page). */
export function mergeOrders(existing, incoming) {
  const seen = new Set(existing.map((o) => o.id));
  return [...existing, ...incoming.filter((o) => !seen.has(o.id))];
}

// ------------------------------------------------------------------ selection (immutable Set reducer)

/** actions: toggle { id, on? } | all { ids } | none | only { ids } | prune { ids } (keep only ids still listed). Always returns a new Set. */
export function selectionReducer(state, action) {
  const next = new Set(state);
  switch (action.type) {
    case "toggle": {
      const on = action.on === undefined ? !next.has(action.id) : !!action.on;
      if (on) next.add(action.id);
      else next.delete(action.id);
      return next;
    }
    case "all":
      for (const id of action.ids) next.add(id);
      return next;
    case "none":
      return new Set();
    case "only":
      return new Set(action.ids);
    case "prune": {
      const keep = new Set(action.ids);
      for (const id of next) if (!keep.has(id)) next.delete(id);
      return next;
    }
    default:
      return next;
  }
}

/** State of the "select all on this page" checkbox. */
export function selectAllState(ids, selected) {
  const n = ids.filter((id) => selected.has(id)).length;
  return { checked: ids.length > 0 && n === ids.length, indeterminate: n > 0 && n < ids.length, count: n };
}

// ------------------------------------------------------------------ check results

export const STATUS_META = {
  ok: { label: "OK", tone: "g", icon: "check" },
  warning: { label: "Needs a look", tone: "y", icon: "alert" },
  blocked: { label: "Blocked", tone: "r", icon: "close" },
};
export const statusMeta = (status) => STATUS_META[status] || { label: "Not checked", tone: "", icon: null };

const FIELD_ORDER = ["line1", "line2", "city", "state", "postalCode", "country", "phone"];
const fieldRank = (i) => {
  if (!i.field) return 98;
  const at = FIELD_ORDER.indexOf(i.field);
  return at < 0 ? 99 : at;
};
const stableSort = (list, cmp) => list.map((x, idx) => ({ x, idx })).sort((a, b) => cmp(a.x, b.x) || a.idx - b.idx).map((o) => o.x);

/** { blocks, warns, infos }, each in address reading order (street to country, then phone, then item problems). */
export function groupIssues(issues) {
  const g = { blocks: [], warns: [], infos: [] };
  for (const i of issues || []) {
    if (i.severity === "block") g.blocks.push(i);
    else if (i.severity === "warn") g.warns.push(i);
    else g.infos.push(i);
  }
  const cmp = (a, b) => fieldRank(a) - fieldRank(b);
  return { blocks: stableSort(g.blocks, cmp), warns: stableSort(g.warns, cmp), infos: stableSort(g.infos, cmp) };
}

/** One plain sentence under the status badge. */
export function checkHeadline(check) {
  const g = groupIssues(check.issues);
  if (check.status === "blocked") {
    const n = g.blocks.length;
    return n > 0 ? `${plural(n, "problem")} to fix before this order can be sent. It stays behind until then.` : "This order cannot be sent yet. It stays behind.";
  }
  if (check.status === "warning") {
    const n = g.warns.length;
    return n > 0 ? `${plural(n, "thing")} worth a look. The order will still be sent.` : "Worth a look. The order will still be sent.";
  }
  return g.infos.length > 0 ? "Ready to send. A note is shown below." : "Ready to send.";
}

export function summarizeChecks(checks) {
  const s = { total: 0, ok: 0, warning: 0, blocked: 0, sendable: 0 };
  for (const c of checks) {
    s.total++;
    if (c.status === "ok") s.ok++;
    else if (c.status === "warning") s.warning++;
    else s.blocked++;
  }
  s.sendable = s.ok + s.warning;
  return s;
}

/** "3 ready · 1 needs a look · 2 blocked" style line for the action bar. Empty parts are left out. */
export function summaryLine(s, unchecked = 0) {
  const parts = [];
  if (s.ok) parts.push(`${s.ok} OK`);
  if (s.warning) parts.push(`${s.warning} to look at`);
  if (s.blocked) parts.push(`${s.blocked} blocked`);
  if (unchecked) parts.push(`${unchecked} not checked yet`);
  return parts.join(" · ");
}

/** For the selected ids: which go, which stay behind. `checks` is a Map orderId -> OrderCheck. */
export function splitSelection(selectedIds, checks) {
  const send = [];
  const blocked = [];
  const unchecked = [];
  for (const id of selectedIds) {
    const c = checks.get(id);
    if (!c) unchecked.push(id);
    else if (c.status === "blocked") blocked.push(id);
    else send.push(id);
  }
  return { send, blocked, unchecked };
}

/** One file holds at most `cap` orders (the API takes 90 ids per request and records one batch per request). */
export function planSend(sendIds, cap = EXPORT_CAP) {
  return { now: sendIds.slice(0, cap), later: sendIds.slice(cap) };
}

/** Text of the primary button. */
export function sendLabel(n) {
  return n === 1 ? "Send 1 order to DSers" : `Send ${n} orders to DSers`;
}

// ------------------------------------------------------------------ what the owner can do about an issue

// Issue codes that are fixed somewhere other than the shipping address. Only codes the contract lists.
const PRODUCT_CODES = new Set(["item_not_in_dsers", "item_not_mapped", "item_sku_changed", "item_no_supplier_sku"]);
const ORDER_CODES = new Set(["needs_review", "not_unfulfilled", "no_items", "variant_missing"]);

/** Fix-form fields: key = the ShippingEdit property, orderKey = the same value on the normalised order from orders-model.js. */
export const FIX_FIELDS = {
  phone: { key: "phone", orderKey: "customerPhone", label: "Phone number", nullable: true, inputmode: "tel", autocomplete: "tel", hint: "A number the courier can call. Include the country code if you know it." },
  line1: { key: "line1", orderKey: "shipLine1", label: "Address line 1", nullable: false, hint: "Street number and name." },
  line2: { key: "line2", orderKey: "shipLine2", label: "Address line 2", nullable: true, hint: "Unit, suite or apartment. Leave empty if there is none." },
  city: { key: "city", orderKey: "shipCity", label: "City or suburb", nullable: false },
  state: { key: "state", orderKey: "shipState", label: "State or province", nullable: true, hint: "Use the full name where you can." },
  postalCode: { key: "postalCode", orderKey: "shipPostalCode", label: "Postcode or ZIP", nullable: false },
  country: { key: "country", orderKey: "shipCountry", label: "Country", nullable: false, hint: "Two-letter country code, for example US, NZ or GB." },
};

/** What the FIX control for an issue is: { kind: "fix", field } | { kind: "products" } | { kind: "order" } | { kind: "none" }. */
export function issueAction(issue) {
  if (!issue) return { kind: "none" };
  if (PRODUCT_CODES.has(issue.code)) return { kind: "products" };
  if (ORDER_CODES.has(issue.code)) return { kind: "order" };
  if (issue.severity === "block" && issue.field && FIX_FIELDS[issue.field]) return { kind: "fix", field: issue.field };
  return { kind: "none" };
}

/** Current value of a fix field on a normalised order (orders-model.js normalizeOrder). */
export function prefillValue(order, field) {
  const def = FIX_FIELDS[field];
  if (!def || !order) return "";
  const v = order[def.orderKey];
  return v === undefined || v === null ? "" : String(v);
}

/** Validate and shape a fix: { ok: true, body: { [field]: value } } or { ok: false, error }. A fix always needs a value (it is fixing a block). */
export function buildShippingEdit(field, raw) {
  const def = FIX_FIELDS[field];
  if (!def) return { ok: false, error: "That field cannot be edited here." };
  let value = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (value === "") return { ok: false, error: `Enter the ${def.label.toLowerCase()}.` };
  if (field === "country" && /^[a-z]{2}$/i.test(value)) value = value.toUpperCase();
  if (field === "country" && !/^[A-Z]{2}$/.test(value)) return { ok: false, error: "Use the two-letter country code, for example US, NZ or GB." };
  if (field === "phone" && value.replace(/\D/g, "").length < 5) return { ok: false, error: "That does not look like a phone number. Use digits, with the country code if you know it." };
  if (value.length > 200) return { ok: false, error: "That is too long." };
  return { ok: true, body: { [def.key]: value } };
}

/** The preview text of a warning's `willSend`, or "" when nothing differs. */
export const willSendText = (issue) => (issue && issue.willSend ? String(issue.willSend) : "");

// ------------------------------------------------------------------ export result and errors

/** One line per blocked order from `details: [{ orderId, ref, issues }]`: "PFX-1: message. message." (blocking issues first, else all). */
export function detailReasons(details) {
  const out = [];
  for (const d of Array.isArray(details) ? details : []) {
    if (typeof d === "string") { out.push(d); continue; }
    if (!d) continue;
    const list = Array.isArray(d.issues) ? d.issues : [];
    const blocks = list.filter((i) => i && i.severity === "block");
    const msgs = (blocks.length ? blocks : list).map((i) => (i && i.message ? String(i.message) : "")).filter(Boolean);
    const ref = d.ref || d.orderId || "";
    if (msgs.length) out.push(ref ? `${ref}: ${msgs.join(" ")}` : msgs.join(" "));
    else if (d.message) out.push(ref ? `${ref}: ${d.message}` : String(d.message));
  }
  return out;
}

/**
 * Plain reasons from a failed export. `nothing_to_export` answers 400 (or 409 when someone else sent the orders first) with
 * `details: [{ orderId, ref, issues }]` at the top level of the body; `reasons` / `issues` arrays of strings or { message } are tolerated too.
 */
export function exportFailure(err) {
  const body = (err && err.body) || {};
  let reasons = detailReasons(body.details);
  if (!reasons.length) {
    const raw = Array.isArray(body.reasons) ? body.reasons : Array.isArray(body.issues) ? body.issues : [];
    reasons = raw.map((r) => (typeof r === "string" ? r : r && r.message ? String(r.message) : "")).filter(Boolean);
  }
  const nothing = !!err && err.code === "nothing_to_export";
  // No answer, or a server error: the orders may have been marked as sent all the same, so do not claim they were not.
  const unsure = !nothing && (!err || !err.status || err.status >= 500);
  return {
    nothing,
    raced: nothing && err.status === 409,
    unsure,
    title: nothing ? "Nothing was sent" : unsure ? "We could not confirm the send" : "The orders were not sent",
    message: `${((err && err.message) || "Something went wrong").replace(/\.$/, "")}.${unsure ? " Look in Sent to supplier and Supplier files before you send again." : ""}`,
    reasons,
  };
}

/**
 * Result of release / mark-ordered: `{ changed, skipped: [{ orderId, ref, reason }] }`. `skipped` becomes "ref: reason" lines.
 * Older guesses (errors[], updated/marked/released/count) are still read; with none of them everything counts as done.
 */
export function bulkOutcome(res, requested) {
  const line = (e) => (typeof e === "string" ? e : e && e.reason ? (e.ref ? `${e.ref}: ${e.reason}` : String(e.reason)) : e && e.message ? String(e.message) : "");
  const list = res && Array.isArray(res.skipped) ? res.skipped : res && Array.isArray(res.errors) ? res.errors : [];
  const errors = list.map(line).filter(Boolean);
  const counted = res ? [res.changed, res.updated, res.marked, res.released, res.count].find((x) => typeof x === "number") : undefined;
  const done = counted !== undefined ? counted : Math.max(0, requested - list.length);
  return { done, errors };
}

export function sentToDsersSteps() {
  return [
    "In DSers open Store connections, then CSV, then Order, and upload the file.",
    "Open Orders in DSers, place the order and pay there.",
    "Come back here and mark the orders as ordered.",
  ];
}

// ------------------------------------------------------------------ files

export const FORMAT_KEY = "dsers-file-format";
export const FILE_FORMATS = [
  { id: "xlsx", label: ".xlsx (Excel)", note: "Recommended. Keeps phone numbers and long codes as text." },
  { id: "csv", label: ".csv", note: "Plain text. Excel may reformat long numbers when you open it." },
];
export const isFormat = (f) => f === "xlsx" || f === "csv";

/** Remembered choice, default xlsx. `storage` is injectable for tests; localStorage can throw (private mode), so it is always wrapped. */
export function readFormat(storage) {
  try {
    const s = storage || globalThis.localStorage;
    const v = s && s.getItem(FORMAT_KEY);
    return isFormat(v) ? v : "xlsx";
  } catch {
    return "xlsx";
  }
}
export function writeFormat(format, storage) {
  if (!isFormat(format)) return;
  try {
    const s = storage || globalThis.localStorage;
    if (s) s.setItem(FORMAT_KEY, format);
  } catch { /* not remembered: fine */ }
}

/** The spreadsheet library is loaded on demand (and by a path built at run time, so a missing file only fails when someone sends a file). */
export async function loadSheetLib(importer, needs = ["writeXlsx", "writeCsv", "saveBlob"]) {
  const load = importer || ((p) => import(/* @vite-ignore */ p));
  try {
    const lib = await load("../lib/sheet.js");
    if (!lib || needs.some((n) => typeof lib[n] !== "function")) throw new Error("incomplete");
    return lib;
  } catch {
    throw new Error("The spreadsheet tools could not be loaded. Reload the admin and try again.");
  }
}

export function sheetNameFor(payload) {
  return payload && payload.kind === "dsers_products" ? "import_products" : "import_orders";
}

/** DsersFilePayload -> { blob, fileName }. */
export async function makeFile(payload, format, lib) {
  const fmt = isFormat(format) ? format : "xlsx";
  const sheet = lib || (await loadSheetLib());
  const blob = fmt === "xlsx"
    ? await sheet.writeXlsx({ sheetName: sheetNameFor(payload), headers: payload.headers, rows: payload.rows })
    : await sheet.writeCsv({ headers: payload.headers, rows: payload.rows, bom: true });
  return { blob, fileName: `${payload.fileBase}.${fmt}` };
}

// ------------------------------------------------------------------ tracking: column detection

/** 0 -> "A", 25 -> "Z", 26 -> "AA": the column letter a spreadsheet shows. */
export function columnLetter(i) {
  let n = Math.floor(i) + 1;
  let out = "";
  while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
}

/** Lower case, accents folded, every run of non-alphanumerics becomes one space. */
export function normText(s) {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
const compact = (s) => normText(s).replace(/ /g, "");

// DSers does not document its tracking export (docs/notes/dsers-plan.md), so these are the header spellings seen in similar exports. Order = priority.
export const REF_CANDIDATES = ["order_number", "ordernumber", "order number", "order no", "store order number", "order id", "orderid", "order", "reference"];
export const TRACKING_CANDIDATES = ["tracking number", "trackingnumber", "tracking no", "tracking", "tracking code", "waybill"];
export const CARRIER_CANDIDATES = ["carrier", "shipping carrier", "logistics", "logistics company", "shipping company", "shipping method", "courier"];

// A longer header may still be the right one ("Tracking Number (Optional)"), unless it is clearly about something else.
const NOT_IT = /\b(date|time|status|url|link|count|email|phone|name|amount|price|total|supplier|aliexpress|ali)\b/;
const FUZZY_SKIP = new Set(["order", "reference", "tracking", "carrier", "courier", "logistics"]);
const hasPhrase = (header, phrase) => ` ${normText(header)} `.includes(` ${normText(phrase)} `);

function findHeader(headers, candidates, used) {
  const keys = headers.map(compact);
  for (const c of candidates) {
    const k = compact(c);
    const at = keys.findIndex((h, i) => h === k && !used.has(i));
    if (at >= 0) return at;
  }
  // Second pass: the candidate appears as whole words inside a longer header, e.g. "Tracking Number (Optional)".
  for (const c of candidates) {
    if (FUZZY_SKIP.has(c)) continue;
    const at = headers.findIndex((h, i) => !used.has(i) && hasPhrase(h, c) && !NOT_IT.test(normText(h)));
    if (at >= 0) return at;
  }
  return -1;
}

/** { orderRef, tracking, carrier } column indexes (-1 = not found). One column is never used for two roles. */
export function detectTrackingColumns(headers) {
  const hs = (headers || []).map((x) => String(x ?? ""));
  const used = new Set();
  const take = (candidates) => {
    const i = findHeader(hs, candidates, used);
    if (i >= 0) used.add(i);
    return i;
  };
  const tracking = take(TRACKING_CANDIDATES);
  const orderRef = take(REF_CANDIDATES);
  const carrier = take(CARRIER_CANDIDATES);
  return { orderRef, tracking, carrier };
}

/** null when the choice can be used, else the sentence that says what to change. */
export function validateColumns(cols, headerCount) {
  const ok = (i) => Number.isInteger(i) && i >= 0 && i < headerCount;
  if (!ok(cols.orderRef)) return "Choose the column that holds the order number.";
  if (!ok(cols.tracking)) return "Choose the column that holds the tracking number.";
  if (cols.orderRef === cols.tracking) return "The order number and the tracking number need different columns.";
  if (ok(cols.carrier) && (cols.carrier === cols.orderRef || cols.carrier === cols.tracking)) return "The carrier needs its own column, or choose none.";
  return null;
}

/** Role label for a column header cell in the 5-row preview (text, so colour is never the only signal). */
export function columnRoles(cols) {
  const m = new Map();
  if (cols.orderRef >= 0) m.set(cols.orderRef, "Order");
  if (cols.tracking >= 0) m.set(cols.tracking, "Tracking");
  if (cols.carrier >= 0) m.set(cols.carrier, "Carrier");
  return m;
}

const cell = (row, i) => (i >= 0 && row && row[i] !== undefined && row[i] !== null ? String(row[i]).trim() : "");

/** Excel turns long numbers into "1.23E+15" when a file is saved as CSV; the digits are gone for good. */
export function suspectTracking(value) {
  return /^\d+(\.\d+)?e\+?\d+$/i.test(String(value || "").trim()) ? "Looks like a number that Excel shortened (for example 1.23E+15). Export the file again with this column as text." : "";
}

/** Sheet rows -> TrackingRowIn[]. `index` is the 0-based data row (row number in the file = index + 2). Blank and repeated rows are counted, not sent. */
export function buildTrackingRows(rows, cols) {
  const out = [];
  const seen = new Set();
  let blank = 0;
  let duplicates = 0;
  (rows || []).forEach((r, index) => {
    const orderRef = cell(r, cols.orderRef);
    const tracking = cell(r, cols.tracking);
    const carrier = cell(r, cols.carrier);
    if (!orderRef && !tracking) { blank++; return; }
    const key = [orderRef.toLowerCase(), tracking, carrier.toLowerCase()].join("\u0001");
    if (seen.has(key)) { duplicates++; return; }
    seen.add(key);
    out.push({ index, orderRef, tracking, carrier });
  });
  return { rows: out, blank, duplicates };
}

/** How many data rows have both an order and a tracking value (for "n rows found"). */
export function countUsableRows(rows, cols) {
  let n = 0;
  for (const r of rows || []) if (cell(r, cols.orderRef) && cell(r, cols.tracking)) n++;
  return n;
}

// ------------------------------------------------------------------ tracking: preview groups and apply items

export const TRACKING_GROUPS = [
  { id: "ship", actions: ["ship"], title: "Will be marked shipped", hint: "The tracking number is saved and the order moves to Shipped.", tone: "g", selectable: true, open: true },
  { id: "update", actions: ["update_tracking"], title: "Tracking will be updated", hint: "These orders already have tracking. The number from your file replaces it.", tone: "bl", selectable: true, open: true },
  { id: "same", actions: ["skip_same"], title: "Already up to date", hint: "The order already has this tracking number. Nothing to do.", tone: "", selectable: false, open: false },
  { id: "status", actions: ["skip_status"], title: "Skipped because of the order's status", hint: "The order is at a stage that cannot take tracking from a file.", tone: "y", selectable: false, open: false },
  { id: "nomatch", actions: ["no_match"], title: "No matching order", hint: "No order has this reference. Check the order column you chose, and that the order belongs to this store.", tone: "y", selectable: false, open: true },
  { id: "ambiguous", actions: ["ambiguous"], title: "More than one possible order", hint: "The reference fits several orders, so nothing is applied for these rows.", tone: "y", selectable: false, open: true },
  { id: "invalid", actions: ["invalid"], title: "Rows we could not use", hint: "These rows are missing an order number or a tracking number.", tone: "r", selectable: false, open: true },
];

/** Non-empty groups in display order: [{ ...group, rows }]. Rows inside a group keep their file order. Unknown actions land in `invalid`. */
export function groupTrackingPreview(rows) {
  const by = new Map(TRACKING_GROUPS.map((g) => [g.id, []]));
  for (const r of rows || []) {
    const g = TRACKING_GROUPS.find((x) => x.actions.includes(r.action)) || TRACKING_GROUPS[TRACKING_GROUPS.length - 1];
    by.get(g.id).push(r);
  }
  for (const list of by.values()) list.sort((a, b) => a.index - b.index);
  return TRACKING_GROUPS.map((g) => ({ ...g, rows: by.get(g.id) })).filter((g) => g.rows.length > 0);
}

/** Merge the answers of several preview calls (chunks of 500) into one list ordered by file row. */
export function mergePreviewRows(responses) {
  const all = [];
  for (const res of responses) for (const r of (res && res.rows) || []) all.push(r);
  return all.sort((a, b) => a.index - b.index);
}

/** Row indexes ticked by default: everything that would ship or update and has an order. */
export function defaultTrackingSelection(rows) {
  return new Set((rows || []).filter((r) => (r.action === "ship" || r.action === "update_tracking") && r.orderId).map((r) => r.index));
}

/** TrackingApplyItem[] for the ticked rows, one per order (the first row wins when a file repeats an order with a different number). */
export function buildApplyItems(rows, selectedIdx) {
  const items = [];
  const seen = new Set();
  let repeated = 0;
  for (const r of rows || []) {
    if (!selectedIdx.has(r.index)) continue;
    if ((r.action !== "ship" && r.action !== "update_tracking") || !r.orderId) continue;
    if (seen.has(r.orderId)) { repeated++; continue; }
    seen.add(r.orderId);
    items.push({ orderId: r.orderId, tracking: r.in.tracking, carrier: r.in.carrier || "" });
  }
  return { items, repeated };
}

/** How many ticked rows would ship and how many only update. */
export function applyCounts(rows, selectedIdx) {
  let ship = 0;
  let update = 0;
  const seen = new Set();
  for (const r of rows || []) {
    if (!selectedIdx.has(r.index) || !r.orderId || seen.has(r.orderId)) continue;
    if (r.action === "ship") { ship++; seen.add(r.orderId); }
    else if (r.action === "update_tracking") { update++; seen.add(r.orderId); }
  }
  return { ship, update, total: ship + update };
}

export function applyLabel(c) {
  if (c.total === 0) return "Mark orders shipped";
  if (c.update === 0) return c.ship === 1 ? "Mark 1 order shipped" : `Mark ${c.ship} orders shipped`;
  if (c.ship === 0) return c.update === 1 ? "Update tracking on 1 order" : `Update tracking on ${c.update} orders`;
  return `Mark ${c.ship} shipped and update ${c.update}`;
}

export function mergeApplyResponses(responses) {
  const t = { shipped: 0, updated: 0, skipped: 0, errors: [] };
  for (const r of responses) {
    if (!r) continue;
    t.shipped += r.shipped || 0;
    t.updated += r.updated || 0;
    t.skipped += r.skipped || 0;
    for (const e of r.errors || []) t.errors.push(e);
  }
  return t;
}

export function applySummary(t) {
  const parts = [];
  if (t.shipped) parts.push(`${plural(t.shipped, "order")} marked shipped`);
  if (t.updated) parts.push(`tracking updated on ${plural(t.updated, "order")}`);
  if (t.skipped) parts.push(`${plural(t.skipped, "order")} skipped`);
  if (!parts.length) parts.push("No orders were changed");
  const head = parts.join(", ");
  return head.charAt(0).toUpperCase() + head.slice(1) + ".";
}

// ------------------------------------------------------------------ history

export const HISTORY_FILTERS = [
  { id: "all", label: "All", kind: undefined },
  { id: "orders", label: "Orders", kind: "dsers_orders" },
  { id: "products", label: "Products", kind: "dsers_products" },
];
export const historyKind = (filterId) => (HISTORY_FILTERS.find((f) => f.id === filterId) || HISTORY_FILTERS[0]).kind;
export const batchKindLabel = (kind) => (kind === "dsers_orders" ? "Orders" : kind === "dsers_products" ? "Products" : "File");
export function batchCountLabel(b) {
  const n = Number(b.count) || 0;
  return b.kind === "dsers_orders" ? plural(n, "order") : plural(n, "variant");
}
/** "3 still waiting" for an orders batch that still has orders in Sent to DSers; "" otherwise. */
export function stillWaitingLabel(b) {
  return b.kind === "dsers_orders" && typeof b.stillExported === "number" && b.stillExported > 0 ? `${b.stillExported} still waiting` : "";
}
/** Merge a "Load more" page, ignoring batches already listed. */
export function mergeBatches(existing, incoming) {
  const seen = new Set(existing.map((b) => b.id));
  return [...existing, ...incoming.filter((b) => !seen.has(b.id))];
}
