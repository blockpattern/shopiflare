// Reusable report table for the Analytics reports (Acquisition, Audience, Behaviour, Technology, Live, drill-down lists).
//
//   const t = reportTable({ caption, description, columns, rows, total, sort, dir, onSort, onRowClick, onDrill, onLoadMore,
//                           search, onSearch, exportReport: { state, report, dim }, emptyText, emptyHint, loading, activeKey });
//   container.append(t);          // t is the root element
//   t.update({ rows, total, loading, sort, dir });   // re-renders in place; focus (sort buttons, "Show more", search) survives
//
// Everything above the DOM code (formatters, delta maths, sort toggling, column sets) is pure so it can be unit tested without a browser
// (packages/api/admin/test/analytics-reports-table.test.ts).
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { number, money } from "../lib/format.js";
import { currencySymbol } from "../lib/state.js";
import { asyncClick, button, debounce, toast } from "../lib/ui.js";
import { apiParams } from "./analytics-state.js";

// ---------------------------------------------------------------------------------------------------------------- export

/** Rows the server puts in one CSV before cutting it (the X-Export-Truncated header carries the real number). */
export const truncatedNote = (cap) => `The file holds the first ${number(cap)} rows. Narrow the dates or filters to export the rest.`;

/**
 * Downloads a report as CSV and resolves to { name, truncated }, where `truncated` is the server's row cap when the file was cut
 * (X-Export-Truncated), else null. Kept here, next to the buttons that use it, because analytics-api.js's downloadCsv only returns the name.
 */
export async function exportCsv(state, report, extra = {}) {
  const qs = new URLSearchParams({ report, format: "csv", ...apiParams(state, extra) });
  const res = await fetch(`/api/admin/analytics/export?${qs}`, { headers: { accept: "text/csv", "x-shopiflare": "1" }, credentials: "same-origin" });
  if (!res.ok) { let m = `Export failed (HTTP ${res.status})`; try { m = (await res.json()).message || m; } catch { /* keep the generic text */ } throw new Error(m); }
  const name = /filename="?([^";]+)"?/.exec(res.headers.get("content-disposition") || "")?.[1] || `analytics-${report}.csv`;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  const cut = res.headers.get("x-export-truncated");
  return { name, truncated: cut ? Number(cut) || null : null };
}
/** The toast text for a finished export. */
export const exportToast = ({ name, truncated }) => (truncated ? `Exported ${name}. ${truncatedNote(truncated)}` : `Exported ${name}`);

// ---------------------------------------------------------------------------------------------------------------- formatters

export const DASH = "–";
export const fmtInt = (n) => (n === null || n === undefined ? DASH : number(Math.round(n)));
/** Rate 0..1 -> "42.3%". One decimal everywhere so columns line up and small rates stay readable. */
export const fmtPct = (r, digits = 1) => (r === null || r === undefined ? DASH : `${(r * 100).toFixed(digits)}%`);
/** Engaged time in ms -> "48s", "2m 05s", "1h 12m". */
export function fmtDuration(ms) {
  if (ms === null || ms === undefined) return DASH;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}
export const fmtMoney = (minor, currency) => (minor === null || minor === undefined ? DASH : money(minor, currencySymbol(currency)));

// ---------------------------------------------------------------------------------------------------------------- comparison deltas

/**
 * Change versus the comparison period. `kind` is "relative" (counts and money: percent change) or "points" (rates: percentage points,
 * because "conversion up 20%" is ambiguous between 2.0 -> 2.4 % and 2.0 -> 22 %). Returns null when there is nothing honest to say.
 * `dir` drives colour AND the arrow AND the sign, so colour is never the only channel.
 */
export function deltaOf(kind, current, previous) {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  if (kind === "points") {
    const pts = (current - previous) * 100;
    if (Math.abs(pts) < 0.05) return { dir: "flat", text: "0.0 pts", value: 0 };
    return { dir: pts > 0 ? "up" : "down", text: `${pts > 0 ? "+" : "−"}${Math.abs(pts).toFixed(1)} pts`, value: pts };
  }
  if (previous === 0) return current === 0 ? null : { dir: "new", text: "New", value: null };
  const pct = ((current - previous) / previous) * 100;
  if (Math.abs(pct) < 0.05) return { dir: "flat", text: "0.0%", value: 0 };
  const abs = Math.abs(pct);
  return { dir: pct > 0 ? "up" : "down", text: `${pct > 0 ? "+" : "−"}${abs >= 1000 ? number(Math.round(abs)) : abs.toFixed(1)}%`, value: pct };
}
const DELTA_WORD = { up: "up", down: "down", flat: "unchanged", new: "new" };
/** Small delta element: CSS triangle (aria-hidden) + sign + text, with a spoken version for screen readers. */
export function deltaNode(d, versus = "vs the previous period") {
  if (!d) return null;
  return h("span", { class: `rt-delta ${d.dir}` },
    d.dir === "up" || d.dir === "down" ? h("i", { class: "rt-tri", "aria-hidden": "true" }) : null,
    h("span", { "aria-hidden": "true" }, d.text),
    h("span", { class: "sr" }, `${DELTA_WORD[d.dir]}${d.dir === "up" || d.dir === "down" ? ` ${d.text.replace(/^[+−]/, "")}` : ""} ${versus}`));
}

// ---------------------------------------------------------------------------------------------------------------- sorting

/** Click on a column header: same column flips direction; a new column starts descending for numbers (biggest first) and ascending for text. */
export function nextSort(current, key, numeric) {
  if (current && current.sort === key) return { sort: key, dir: current.dir === "desc" ? "asc" : "desc" };
  return { sort: key, dir: numeric ? "desc" : "asc" };
}
export const ariaSort = (col, sort, dir) => (col.sortKey && col.sortKey === sort ? (dir === "asc" ? "ascending" : "descending") : "none");

// ---------------------------------------------------------------------------------------------------------------- column sets

/** Dimensions whose visitors can be added up exactly (fixed per visitor and stored per visitor). Region is not one of them. */
export const VISITOR_DIMS = new Set(["country", "device", "browser", "os"]);
/** Filters that make visitors impossible to add up (the daily visitor table has no such columns). */
export const NON_VISITOR_FILTERS = ["region", "channel", "source", "campaign", "landing"];
const FILTER_WORDS = { region: "region", channel: "channel", source: "source", campaign: "campaign", landing: "landing page" };
/** Why a visitors figure is missing, in words for a tooltip. */
export function visitorsReason(dim, filters = {}) {
  if (!VISITOR_DIMS.has(dim)) return "Visitors are only counted for country, device, browser and operating system, because a visitor is recognised for one day only.";
  const on = NON_VISITOR_FILTERS.filter((k) => filters[k] !== undefined && filters[k] !== "");
  if (on.length) return `Not available while filtering by ${on.map((k) => FILTER_WORDS[k]).join(" or ")}: visitors cannot be added up for that combination.`;
  return "Not available for this selection.";
}

const NAME_LABEL = { country: "Country", region: "Region", device: "Device", browser: "Browser", os: "Operating system", channel: "Channel", source: "Source", campaign: "Campaign", landing: "Landing page", page: "Page", exit: "Exit page" };
const PATH_DIMS = new Set(["landing", "page", "exit"]);
const TIPS = {
  sessions: "A visit. A new one starts after 30 minutes with no activity or at the store's midnight.",
  visitors: "Distinct visitors per day, added up over the range. One person on two days counts twice.",
  bounceRate: "Visits with one page view and no add to cart, checkout or order, divided by visits.",
  avgDurationMs: "Time the page was visible, per visit.",
  conversionRate: "Visits with an attributed order, divided by visits.",
  revenueMinor: "Order totals attributed to these visits.",
  views: "Page views of this page.",
  entrances: "Visits that started on this page.",
  exits: "Visits that ended on this page.",
  exitRate: "Exits divided by views of this page.",
};
const col = (key, label, o = {}) => ({ key, label, sortKey: key, numeric: true, align: "right", tip: TIPS[key], ...o });

/**
 * Columns for a breakdown dimension. `opts.visitors` shows the visitors column (only meaningful when the API returns it),
 * `opts.compact` is the short set used for device, browser and OS, `opts.firstLabel` overrides the name header.
 */
export function breakdownColumns(dim, opts = {}) {
  const name = { key: "label", label: opts.firstLabel || NAME_LABEL[dim] || "Name", sortKey: "label", numeric: false, align: "left", type: "name", path: PATH_DIMS.has(dim) };
  if (dim === "page") {
    return [name, col("views", "Views", { type: "bar" }), col("sessions", "Sessions", { delta: "relative", tip: "Sessions that saw this page." }), col("entrances", "Entrances"), col("exits", "Exits"), col("exitRate", "Exit rate", { type: "pct" })];
  }
  if (dim === "exit") {
    return [name, col("exits", "Exits", { type: "bar" }), col("exitRate", "Exit rate", { type: "pct" }), col("views", "Views"), col("sessions", "Sessions", { delta: "relative", tip: "Sessions that saw this page." })];
  }
  if (opts.compact) {
    return [name, col("sessions", "Sessions", { type: "bar", delta: "relative" }), col("share", "Share", { type: "pct", tip: "Share of all sessions in the range." }), col("conversionRate", "Conv. rate", { type: "pct", delta: "points" })];
  }
  return [
    name,
    col("sessions", "Sessions", { type: "bar", delta: "relative" }),
    opts.visitors ? col("visitors", "Visitors") : null,
    col("bounceRate", "Bounce rate", { type: "pct" }),
    col("avgDurationMs", "Avg. time", { type: "dur" }),
    col("conversionRate", "Conv. rate", { type: "pct", delta: "points" }),
    col("orders", "Orders"),
    col("revenueMinor", "Revenue", { type: "money", delta: "relative" }),
  ].filter(Boolean);
}
/** Whether the visitors column is worth showing: the API sends null for dimensions that are not fixed per visitor. */
export const hasVisitors = (rows) => rows.some((r) => r.visitors !== null && r.visitors !== undefined);

/** Text for a cell (also used by tests and as the title/aria text). */
export function cellText(c, row, currency) {
  const v = row[c.key];
  switch (c.type) {
    case "pct": return fmtPct(v);
    case "dur": return fmtDuration(v);
    case "money": return fmtMoney(v, currency);
    case "name": return row.label === "" || row.label === undefined || row.label === null ? "(none)" : String(row.label);
    default: return fmtInt(v);
  }
}
/** Length of the in-cell bar, 0..1, relative to the largest value in view (so the top row is always a full bar). */
export function barRatio(c, row, rows) {
  const max = rows.reduce((m, r) => Math.max(m, Number(r[c.key]) || 0), 0);
  return max > 0 ? Math.min(1, (Number(row[c.key]) || 0) / max) : 0;
}

/** "Showing 25 of 140" (or "140 rows" when everything is in view). */
export function pagingText(shown, total) {
  if (!total) return "";
  return `Showing ${number(shown)} of ${number(total)}`;
}

// ---------------------------------------------------------------------------------------------------------------- DOM

const SVG = "http://www.w3.org/2000/svg";
/** Sort direction indicator: a small arrow, always occupying the same width so headers do not shift when sorting changes. */
function sortArrow() {
  const s = document.createElementNS(SVG, "svg");
  for (const [k, v] of Object.entries({ width: 14, height: 14, viewBox: "0 0 14 14", fill: "none", stroke: "currentColor", "stroke-width": 1.6, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "rt-arrow" })) s.setAttribute(k, v);
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", "M7 2.5v9M3.2 8l3.8 3.8L10.8 8");
  s.append(p);
  return s;
}

let uid = 0;

export function reportTable(initial) {
  const id = `rt${++uid}`;
  let p = { columns: [], rows: [], total: 0, sort: "", dir: "desc", loading: false, ...initial };
  let headSig = "";
  const q = { value: p.search || "" };

  const title = h("h2", { class: "rt-title", id: `${id}-t` }, p.caption || "");
  const desc = h("p", { class: "rt-desc mu" }, p.description || "");
  const notice = h("p", { class: "rt-notice", role: "note" }, p.notice || "");
  let searchEl = null;
  let exportBtn = null;
  const tools = h("div", { class: "bar rt-tools" });
  if (p.onSearch) {
    const fire = debounce((v) => { q.value = v; p.onSearch(v); }, 300);
    searchEl = h("input", { class: "in rt-search", type: "search", id: `${id}-q`, placeholder: p.searchPlaceholder || "Search", "aria-label": `Search ${String(p.caption || "rows").toLowerCase()}`, autocomplete: "off", value: q.value, oninput: (e) => fire(e.target.value) });
    tools.append(searchEl);
  }
  if (p.toolbar) tools.append(p.toolbar);
  if (p.exportReport) {
    exportBtn = button("Export CSV", { icon: "download", ariaLabel: `Export ${p.caption || "table"} as CSV`, onClick: asyncClick(async () => {
      const { state, report, dim, extra } = p.exportReport;
      const out = await exportCsv(state, report, { ...(dim ? { dim } : {}), ...(p.sort ? { sort: p.sort, dir: p.dir } : {}), ...(q.value ? { q: q.value } : {}), ...extra });
      toast(exportToast(out));
    }) });
    tools.append(exportBtn);
  }

  const caption = h("caption", { class: "sr" }, p.caption || "");
  const thead = h("thead");
  const tbody = h("tbody");
  const table = h("table", { class: "rt-tb", "aria-labelledby": `${id}-t`, "aria-busy": "false" }, caption, thead, tbody);
  const scroll = h("div", { class: "rt-scroll", tabindex: "-1" }, table);
  const wrap = h("div", { class: "rt-wrap" }, scroll);
  const empty = h("div", { class: "rt-empty", hidden: true });
  const count = h("span", { class: "rt-count mu", "aria-live": "polite" });
  const moreBtn = h("button", { class: "b", type: "button", onclick: async (e) => {
    const b = e.currentTarget;
    if (b.disabled || !p.onLoadMore) return;
    b.disabled = true;
    try { await p.onLoadMore(); } catch (err) { toast(err.message || "Couldn't load more rows", "error"); } finally { b.disabled = false; }
  } }, "Show more");
  const foot = h("div", { class: "rt-foot" }, count, moreBtn);
  const root = h("section", { class: `rt${p.compact ? " compact" : ""}`, "aria-labelledby": `${id}-t` },
    h("header", { class: "rt-head" }, h("div", { class: "rt-ttl" }, title, desc, notice), tools),
    wrap, empty, foot);

  // ---- header (rebuilt only when the column set changes, so a focused sort button keeps focus while its direction flips)
  function renderHead() {
    const hadFocus = thead.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    thead.replaceChildren();
    const tr = h("tr");
    p.columns.forEach((c, i) => {
      const sortable = Boolean(p.onSort && c.sortKey);
      const th = h("th", { scope: "col", class: `${c.align === "right" ? "r" : ""}${i === 0 ? " rt-first" : ""}`.trim(), "aria-sort": sortable ? ariaSort(c, p.sort, p.dir) : undefined, dataset: { key: c.sortKey || c.key } });
      if (sortable) {
        th.append(h("button", { type: "button", class: "rt-sort", title: c.tip, dataset: { key: c.sortKey }, onclick: () => p.onSort(nextSort({ sort: p.sort, dir: p.dir }, c.sortKey, c.numeric)) }, h("span", null, c.label), sortArrow()));
      } else th.append(h("span", { class: "rt-hd", title: c.tip }, c.label));
      tr.append(th);
    });
    if (p.onDrill) tr.append(h("th", { scope: "col", class: "rt-act-h" }, h("span", { class: "sr" }, "Actions")));
    thead.append(tr);
    if (hadFocus) thead.querySelector(`button[data-key="${CSS.escape(hadFocus)}"]`)?.focus();
  }
  function paintSort() {
    thead.querySelectorAll("th").forEach((th, i) => {
      const c = p.columns[i];
      if (!c || !c.sortKey || !p.onSort) return;
      const s = ariaSort(c, p.sort, p.dir);
      th.setAttribute("aria-sort", s);
      th.classList.toggle("on", s !== "none");
      th.classList.toggle("asc", s === "ascending");
    });
  }

  // ---- cells
  function cell(c, row, i) {
    const cur = p.currency || "";
    const td = h("td", { class: `${c.align === "right" ? "r" : ""}${i === 0 ? " rt-first" : ""}`.trim() });
    if (c.render) { td.append(c.render(row)); return td; }
    if (c.type === "name") {
      const text = cellText(c, row);
      const clickable = p.onRowClick && !row.noClick;
      const inner = clickable
        ? h("button", { type: "button", class: "rt-link", title: p.rowTitle ? p.rowTitle(row) : `Filter by ${text}`, onclick: (e) => { e.stopPropagation(); p.onRowClick(row); } }, h("span", { class: `rt-label${c.path ? " path" : ""}` }, text))
        : h("span", { class: `rt-label${c.path ? " path" : ""}`, title: text }, text);
      td.append(inner);
      return td;
    }
    if (c.key === "visitors" && (row.visitors === null || row.visitors === undefined)) {
      td.append(h("span", { class: "rt-val rt-na", title: p.visitorsReason || "Not available" }, h("span", { "aria-hidden": "true" }, DASH), h("span", { class: "sr" }, `Not available. ${p.visitorsReason || ""}`)));
      return td;
    }
    const text = cellText(c, row, cur);
    const d = c.delta && row.previous ? deltaOf(c.delta, row[c.key], row.previous[c.key]) : null;
    if (c.type === "bar") {
      const ratio = barRatio(c, row, p.rows);
      td.append(h("div", { class: "rt-barcell" },
        h("span", { class: "rt-track", "aria-hidden": "true", title: row.share !== undefined && c.key === "sessions" ? `${fmtPct(row.share)} of sessions` : undefined }, h("i", { style: { width: `${(ratio * 100).toFixed(1)}%` } })),
        h("span", { class: "rt-val" }, text)));
    } else td.append(h("span", { class: "rt-val" }, text));
    if (d) td.append(h("div", { class: "rt-d" }, deltaNode(d, p.versus || "vs the previous period")));
    return td;
  }
  function renderBody() {
    tbody.replaceChildren();
    if (p.loading && !p.rows.length) {
      for (let r = 0; r < (p.skeletonRows || 6); r++) {
        const tr = h("tr", { class: "rt-skel", "aria-hidden": "true" });
        p.columns.forEach((c, i) => tr.append(h("td", { class: `${c.align === "right" ? "r" : ""}${i === 0 ? " rt-first" : ""}`.trim() }, h("span", { class: "rt-sk", style: { width: i === 0 ? `${52 + ((r * 17) % 36)}%` : "56%" } }))));
        tbody.append(tr);
      }
      return;
    }
    for (const row of p.rows) {
      const active = p.activeKey !== undefined && p.activeKey !== null && String(row.key) === String(p.activeKey);
      const tr = h("tr", { class: `${p.onRowClick ? "click" : ""}${active ? " active" : ""}`.trim(),
        onclick: p.onRowClick ? (e) => { if (!e.target.closest("button,a,input,select,label")) p.onRowClick(row); } : undefined });
      p.columns.forEach((c, i) => tr.append(cell(c, row, i)));
      if (p.onDrill) {
        tr.append(h("td", { class: "rt-act" }, h("button", { type: "button", class: "rt-visits", "aria-label": `View visits for ${cellText({ type: "name" }, row)}`, onclick: (e) => { e.stopPropagation(); p.onDrill(row); } }, p.compact ? "Visits" : "View visits")));
      }
      tbody.append(tr);
    }
  }

  // ---- footer + states
  function paintState() {
    const hasRows = p.rows.length > 0;
    const showSkeleton = p.loading && !hasRows;
    table.setAttribute("aria-busy", String(Boolean(p.loading)));
    root.classList.toggle("is-loading", Boolean(p.loading) && hasRows);
    // After a failed load the owner shows an error box instead; an "empty" message there would claim there was no traffic.
    const showEmpty = !hasRows && !p.loading && !p.failed;
    wrap.hidden = showEmpty || Boolean(p.failed && !hasRows);
    root.classList.toggle("is-failed", Boolean(p.failed && !hasRows));
    empty.hidden = !showEmpty;
    foot.hidden = !hasRows;
    if (p.failed && !hasRows) { empty.hidden = true; }
    if (showEmpty) {
      empty.replaceChildren();
      const searching = Boolean(q.value);
      empty.append(
        h("strong", null, searching ? `No rows match “${q.value}”` : p.emptyText || "No data for this period"),
        p.emptyHint && !searching ? h("p", { class: "mu" }, p.emptyHint) : searching ? h("p", { class: "mu" }, "Check the spelling or clear the search.") : null);
    }
    count.textContent = pagingText(p.rows.length, p.total || p.rows.length);
    const more = Boolean(p.onLoadMore) && p.rows.length < (p.total || 0);
    moreBtn.hidden = !more;
    if (showSkeleton) wrap.hidden = false;
  }

  function update(next = {}) {
    p = { ...p, ...next };
    title.textContent = p.caption || "";
    desc.textContent = p.description || "";
    desc.hidden = !p.description;
    notice.textContent = p.notice || "";
    notice.hidden = !p.notice;
    caption.textContent = p.caption || "";
    const sig = p.columns.map((c) => c.key).join("|") + (p.onSort ? "s" : "") + (p.onDrill ? "d" : "");
    if (sig !== headSig) { headSig = sig; renderHead(); }
    paintSort();
    renderBody();
    paintState();
    if (searchEl && next.search !== undefined && document.activeElement !== searchEl) searchEl.value = next.search;
  }
  root.update = update;
  update({});
  return root;
}
