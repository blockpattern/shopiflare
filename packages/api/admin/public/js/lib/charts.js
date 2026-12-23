// Hand-built SVG/HTML chart primitives for the Analytics screens. No library, no bundler, no hex colours: every colour is a CSS custom
// property (--ch-1..6 categorical series, --ch-cmp comparison, plus the admin's own --line/--bd/--mu/--surf/--g-fg/--r-fg tokens),
// so light and dark themes switch without redrawing. Styles for every class used here (`ch-*`) are in css-src/34-analytics.css.
//
// ── Public API (all nodes are built with h()/textContent: data never reaches innerHTML) ─────────────────────────────────────────
//
// Formatting (pure, unit-tested; null/NaN always render as NA, an em dash)
//   NA                                         "—"
//   formatCount(n, {compact})                  12345 -> "12,345"; compact -> "12k", "1.2M"
//   compactNumber(n)                           1234 -> "1.2k", 12500 -> "13k", 999999 -> "1M"
//   formatPercent(ratio, {digits=1, trim})     0.4231 -> "42.3%"; trim drops a trailing ".0" (axis ticks)
//   formatShare(ratio)                         0.0421 -> "4.2%", 0.42 -> "42%", 0.0004 -> "<1%"
//   formatDuration(ms, {short})                92000 -> "1m 32s"; short (axis) drops zero units: 120000 -> "2m"
//   formatMoney(minor, {symbol, compact})      integer minor units; compact -> "A$1.2k"
//   formatMetric(metric, value, {symbol, compact})  by METRICS[metric].kind
//   METRICS                                    { id: { label, kind: count|rate|duration|money|decimal, invert? } }
// Axis maths
//   niceTicks(min, max, {count=5, steps, integer, minStep}) -> { min, max, step, ticks[] }
//   durationTicks(maxMs, {count}) -> same shape, steps on 1/2/5/10/15/30 s, 1/2/5/10/15/30 min, 1/2/6/12/24 h
//   metricTicks(metric, maxValue, {count}) -> the right tick set for a metric kind
// Geometry
//   linePath(points, {round}) / areaPath(points, baseY) / runsOf(points)   points: {x, y|null}[]; a null y BREAKS the line
// Dates (store-local bucket strings from the API: "YYYY-MM-DD" or "YYYY-MM-DDTHH")
//   formatBucket(t, granularity, "axis"|"long"), formatDay(ymd, {year, weekday}), formatRange(from, to)
// Deltas
//   deltaInfo(current, previous, {invert, rate}) -> { dir: up|down|flat|none, good: true|false|null, text, label }
//   deltaBadge(current, previous, {invert, rate, format, compareText}) -> <span> (arrow icon + signed value; colour never alone)
// Charts
//   lineChart(opts) / areaChart(opts) -> <figure class="ch"> with legend, plot, "View as table" toggle
//        opts = { series: [{ key, label, values: (number|null)[], dates?: string[], color?: "var(--ch-1)", dashed?, area? }],
//                 dates: string[]            x labels for series[0] (a comparison series may carry its own `dates`)
//                 granularity, metric (a METRICS id) | format(v, {compact}), symbol (money), height = 320,
//                 compare: true             series[1] is series[0]'s previous period: tooltip shows the delta,
//                 invert                    (for the delta colour: bounce rate, where down is good),
//                 title, summary            text alternative (auto-written when summary is omitted),
//                 table: true (default)     render the "View as table" toggle, valueLabel }
//   sparkline({ values, width=96, height=32, color, label }) -> <svg>
//   barList({ rows: [{ key, label, value, share?, previous? }], format, onSelect(row), ariaLabel, valueLabel,
//             color, empty }) -> <div class="ch-bars"> ranked horizontal bars; rows are buttons when onSelect is given
//   stackedBar({ parts: [{ key, label, value, color }], format, onSelect(part), ariaLabel }) -> thin segmented bar + legend list
//   DEVICE_COLORS                              fixed colour per device so filters never repaint survivors
//   tableToggle(chartNode, tableNode, {label}) wraps any chart with an accessible "View as table" switch
//   skeletonChart(height) -> a quiet loading placeholder with the chart's footprint
import { h } from "./h.js";
import { money, number } from "./format.js";

export const NA = "—";
const SVG_NS = "http://www.w3.org/2000/svg";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// ───────────────────────────── number formatting ─────────────────────────────

export function compactNumber(n) {
  if (!isNum(n)) return NA;
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a < 1000) return sign + String(Math.round(a) >= 1000 ? "1k" : Math.round(a));
  const units = [[1e3, "k"], [1e6, "M"], [1e9, "B"]];
  let i = units.length - 1;
  while (i > 0 && a < units[i][0]) i--;
  let v = a / units[i][0];
  let t = v < 10 ? Math.round(v * 10) / 10 : Math.round(v);
  // 999,999 rounds to "1000k": promote to the next unit instead of printing it.
  if (t >= 1000 && i < units.length - 1) { i++; t = 1; }
  return `${sign}${t}${units[i][1]}`;
}

export function formatCount(n, { compact = false } = {}) {
  if (!isNum(n)) return NA;
  return compact ? compactNumber(n) : number(Math.round(n));
}

export function formatPercent(ratio, { digits = 1, trim = false } = {}) {
  if (!isNum(ratio)) return NA;
  let s = (ratio * 100).toFixed(digits);
  if (trim && s.includes(".")) s = s.replace(/\.?0+$/, "");
  return `${s}%`;
}

/** Share of a whole for ranked lists: one decimal under 10%, none above, "<1%" for a sliver that is not zero. */
export function formatShare(ratio) {
  if (!isNum(ratio)) return NA;
  if (ratio <= 0) return "0%";
  if (ratio < 0.001) return "<0.1%";
  const p = ratio * 100;
  return p < 10 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`;
}

export function formatDuration(ms, { short = false } = {}) {
  if (!isNum(ms)) return NA;
  const total = Math.round(ms / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  if (total < 60) return `${total}s`;
  if (total < 3600) {
    const m = Math.floor(total / 60), s = total % 60;
    return short && s === 0 ? `${m}m` : `${m}m ${pad(s)}s`;
  }
  const hh = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60);
  return short && m === 0 ? `${hh}h` : `${hh}h ${pad(m)}m`;
}

/** Integer minor units. The compact form is for axis ticks only; it divides for display, nothing is stored from it. */
export function formatMoney(minor, { symbol = "$", compact = false } = {}) {
  if (!isNum(minor)) return NA;
  if (!compact) return money(Math.round(minor), symbol);
  const major = minor / 100;
  if (Math.abs(major) >= 1000) return symbol + compactNumber(major);
  return symbol + (Number.isInteger(major) ? String(major) : major.toFixed(2));
}

export const METRICS = {
  visitors: { label: "Visitors", kind: "count" },
  sessions: { label: "Sessions", kind: "count" },
  pageviews: { label: "Page views", kind: "count" },
  orders: { label: "Orders", kind: "count" },
  bounceRate: { label: "Bounce rate", kind: "rate", invert: true },
  conversionRate: { label: "Conversion rate", kind: "rate" },
  cartRate: { label: "Add-to-cart rate", kind: "rate" },
  checkoutRate: { label: "Checkout rate", kind: "rate" },
  avgDurationMs: { label: "Avg. time on site", kind: "duration" },
  pagesPerSession: { label: "Pages per session", kind: "decimal" },
  revenueMinor: { label: "Revenue", kind: "money" },
};

export function formatMetric(metric, value, { symbol = "$", compact = false } = {}) {
  const kind = (METRICS[metric] || {}).kind || "count";
  if (!isNum(value)) return NA;
  switch (kind) {
    case "rate": return formatPercent(value, { digits: compact ? 0 : 1, trim: compact });
    case "duration": return formatDuration(value, { short: compact });
    case "money": return formatMoney(value, { symbol, compact });
    case "decimal": return compact ? String(Math.round(value * 10) / 10) : value.toFixed(2);
    default: return formatCount(value, { compact });
  }
}

// ───────────────────────────── axis maths ─────────────────────────────

const pow10 = (n) => 10 ** Math.floor(Math.log10(n));
const clean = (n) => Number(n.toFixed(10)); // 0.1 + 0.2 style noise would show up in tick labels

/**
 * "Nice" axis: ticks at 1/2/5 x 10^k (or the supplied `steps`, relative to the power of ten) covering [min, max].
 * `integer` never lets the step drop below 1 (counts); `minStep` is an absolute floor (money: 100 minor units).
 */
export function niceTicks(min, max, { count = 5, steps = [1, 2, 5, 10], integer = false, minStep = 0 } = {}) {
  if (!isNum(min) || !isNum(max)) { min = 0; max = 1; }
  if (max < min) [min, max] = [max, min];
  if (max === min) max = min === 0 ? 1 : min + Math.abs(min) * 0.1;
  // Smallest 1/2/5 step that needs no more than `count` intervals: ~5 gridlines, never a lone tick pair or a crowded axis.
  const range = max - min;
  const base = pow10(range / Math.max(1, count));
  const candidates = [base / 10, base, base * 10].flatMap((d) => steps.map((s) => s * d)).sort((x, y) => x - y);
  let step = candidates.find((c) => Math.ceil(range / c - 1e-9) <= count) ?? base * 10;
  if (integer) step = Math.max(step, 1);
  if (minStep) step = Math.max(step, minStep);
  const lo = clean(Math.floor(min / step) * step);
  const hi = clean(Math.ceil(max / step) * step);
  const ticks = [];
  for (let v = lo; v <= hi + step / 1e6; v = clean(v + step)) ticks.push(v);
  return { min: lo, max: hi, step, ticks };
}

const DURATION_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600, 43200, 86400].map((s) => s * 1000);
export function durationTicks(maxMs, { count = 5 } = {}) {
  const max = isNum(maxMs) && maxMs > 0 ? maxMs : 60000;
  const last = DURATION_STEPS[DURATION_STEPS.length - 1];
  const step = DURATION_STEPS.find((s) => Math.ceil(max / s - 1e-9) <= count) ?? last * Math.ceil(max / last / count);
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= hi; v += step) ticks.push(v);
  return { min: 0, max: hi, step, ticks };
}

/** Tick set for a metric. Rates are capped at 100%; money moves in whole major units; counts in whole numbers. */
export function metricTicks(metric, maxValue, { count = 5 } = {}) {
  const kind = (METRICS[metric] || {}).kind || "count";
  const max = isNum(maxValue) && maxValue > 0 ? maxValue : 0;
  if (kind === "duration") return durationTicks(max, { count });
  if (kind === "rate") {
    const t = niceTicks(0, max || 0.1, { count, steps: [1, 2, 5, 10] });
    return t.max > 1 ? { ...t, max: 1, ticks: t.ticks.filter((v) => v <= 1 + 1e-9) } : t;
  }
  if (kind === "money") return niceTicks(0, max || 10000, { count, minStep: 100 });
  if (kind === "decimal") return niceTicks(0, max || 1, { count });
  return niceTicks(0, max || 4, { count, integer: true });
}

// ───────────────────────────── path geometry ─────────────────────────────

/** Splits points into runs of consecutive non-null values: a null breaks the line (a gap is not a zero). */
export function runsOf(points) {
  const runs = [];
  let cur = null;
  for (const p of points) {
    if (p && isNum(p.y) && isNum(p.x)) { (cur ||= []).push(p); } else if (cur) { runs.push(cur); cur = null; }
  }
  if (cur) runs.push(cur);
  return runs;
}
const r2 = (n, k = 2) => String(Number(n.toFixed(k)));
/** Polyline path. One "M" per run; a one-point run becomes a zero-length segment so the round cap still draws a dot. */
export function linePath(points, { round = 2 } = {}) {
  return runsOf(points).map((run) => {
    const [first, ...rest] = run;
    if (!rest.length) return `M${r2(first.x, round)} ${r2(first.y, round)}L${r2(first.x, round)} ${r2(first.y, round)}`;
    return `M${r2(first.x, round)} ${r2(first.y, round)}` + rest.map((p) => `L${r2(p.x, round)} ${r2(p.y, round)}`).join("");
  }).join("");
}
/** Closed area under each run (runs of one point have no area). */
export function areaPath(points, baseY, { round = 2 } = {}) {
  return runsOf(points).filter((run) => run.length > 1).map((run) => {
    const a = run[0], b = run[run.length - 1];
    return `M${r2(a.x, round)} ${r2(baseY, round)}` + run.map((p) => `L${r2(p.x, round)} ${r2(p.y, round)}`).join("") + `L${r2(b.x, round)} ${r2(baseY, round)}Z`;
  }).join("");
}

// ───────────────────────────── dates ─────────────────────────────

/** "2026-11-14" or "2026-11-14T09" -> { y, m, d, hh|null, dow }. Calendar maths only (store-local dates have no zone). */
export function parseBucket(t) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}))?/.exec(String(t || ""));
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  return { y, m: mo, d, hh: m[4] === undefined ? null : +m[4], dow: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() };
}
const hour12 = (hh) => `${hh % 12 === 0 ? 12 : hh % 12} ${hh < 12 ? "am" : "pm"}`;
/** formatDay("2026-11-14", { year: true, weekday: true }) -> "Sat 14 Nov 2026" */
export function formatDay(ymd, { year = false, weekday = false } = {}) {
  const p = parseBucket(ymd);
  if (!p) return String(ymd || NA);
  return `${weekday ? WEEKDAYS[p.dow] + " " : ""}${p.d} ${MONTHS[p.m - 1]}${year ? " " + p.y : ""}`;
}
export function formatRange(from, to) {
  const a = parseBucket(from), b = parseBucket(to);
  if (!a || !b) return "";
  if (from === to) return formatDay(from, { year: true });
  if (a.y === b.y) return `${formatDay(from)} – ${formatDay(to, { year: true })}`;
  return `${formatDay(from, { year: true })} – ${formatDay(to, { year: true })}`;
}
/** Bucket label. style "axis" is short, "long" is for tooltips and tables. */
export function formatBucket(t, granularity, style = "axis") {
  const p = parseBucket(t);
  if (!p) return String(t ?? "");
  const g = p.hh !== null ? "hour" : granularity || "day";
  if (g === "hour") return style === "axis" ? (p.hh === 0 ? formatDay(t.slice(0, 10)) : hour12(p.hh)) : `${formatDay(t.slice(0, 10), { weekday: true })}, ${hour12(p.hh)}`;
  if (g === "month") return style === "axis" ? (p.m === 1 ? `${MONTHS[0]} ${p.y}` : MONTHS[p.m - 1]) : `${MONTHS_LONG[p.m - 1]} ${p.y}`;
  if (g === "week") return style === "axis" ? formatDay(t) : `Week of ${formatDay(t, { weekday: true, year: true })}`;
  return style === "axis" ? formatDay(t) : formatDay(t, { weekday: true, year: true });
}

// ───────────────────────────── deltas ─────────────────────────────

/**
 * Change from `previous` to `current`. Counts, durations and money use the relative change; rates (`rate: true`) use percentage
 * points, because "2.0% -> 2.5%" is +0.5 pts, not "+25%". `invert` flips which direction is good (bounce rate: down is good).
 * dir "none" = nothing to compare (either side null). From zero to something is "New" (a percentage of zero does not exist).
 */
export function deltaInfo(current, previous, { invert = false, rate = false } = {}) {
  if (!isNum(current) || !isNum(previous)) return { dir: "none", good: null, text: NA, label: "No comparison available" };
  const diff = current - previous;
  let text;
  let dir;
  if (rate) {
    const pts = Math.round(diff * 1000) / 10; // points to one decimal, from integers
    dir = pts > 0 ? "up" : pts < 0 ? "down" : "flat";
    text = `${pts > 0 ? "+" : pts < 0 ? "−" : ""}${Math.abs(pts).toFixed(1)} pts`;
  } else if (previous === 0) {
    dir = current === 0 ? "flat" : current > 0 ? "up" : "down";
    text = current === 0 ? "0%" : "New";
  } else {
    const pct = (diff / Math.abs(previous)) * 100;
    const shown = Math.abs(pct) < 100 ? Math.abs(pct).toFixed(1) : number(Math.round(Math.abs(pct)));
    dir = Number(shown.replace(/,/g, "")) === 0 ? "flat" : pct > 0 ? "up" : "down";
    text = `${dir === "up" ? "+" : dir === "down" ? "−" : ""}${shown}%`;
  }
  const good = dir === "flat" ? null : (dir === "up") !== invert;
  const word = dir === "flat" ? "No change" : `${dir === "up" ? "Up" : "Down"} ${text.replace(/^[+−]/, "")}`;
  return { dir, good, text, label: good === null ? word : `${word}, ${good ? "an improvement" : "a decline"}` };
}

const ARROWS = {
  up: '<path d="M12 19V6M6.5 11.5L12 6l5.5 5.5"/>',
  down: '<path d="M12 5v13M6.5 12.5L12 18l5.5-5.5"/>',
  flat: '<path d="M6 12h12"/>',
};
const GLYPHS = {
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M10 10v10"/>',
  chart: '<path d="M3 17l5-6 4 3 6-8"/><path d="M3 21h18"/>',
};
/** Tiny stroke glyph from the static path literals in this file (never from data). */
function glyph(markup, size, width = 2) {
  const s = svgEl("svg", { width: size, height: size, viewBox: "0 0 24 24", fill: "none", "stroke-width": width, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", focusable: "false" });
  s.style.stroke = "currentColor";
  s.innerHTML = markup;
  return s;
}
const arrow = (dir, size) => glyph(ARROWS[dir] || "", size, 2.4);

/** Arrow + signed value. Colour (ok/danger) is reinforced by the arrow, the sign and a screen-reader word, never alone. */
export function deltaBadge(current, previous, { invert = false, rate = false, format, compareText = "" } = {}) {
  const d = deltaInfo(current, previous, { invert, rate });
  const tone = d.good === null ? "n" : d.good ? "g" : "r";
  const title = d.dir === "none" ? d.label : `${format ? `${format(previous)} → ${format(current)}. ` : ""}${d.label}${compareText ? ` ${compareText}` : ""}`;
  return h("span", { class: `ch-delta ${tone}`, "data-dir": d.dir, title },
    d.dir === "none" ? null : arrow(d.dir, 14),
    h("span", { class: "ch-delta-t", "aria-hidden": "true" }, d.text),
    h("span", { class: "sr" }, d.label));
}

// ───────────────────────────── svg helpers ─────────────────────────────

function svgEl(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "style") Object.assign(el.style, v);
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) if (c) el.append(c);
  return el;
}

// ───────────────────────────── describing a series (text alternative) ─────────────────────────────

/** "Ranges from 120 on 2 Dec to 812 on 14 Nov; most recent 640 on 8 Dec." Pure. */
export function describeSeries(values, dates, fmt, granularity = "day") {
  let lo = -1, hi = -1, last = -1;
  values.forEach((v, i) => { if (!isNum(v)) return; last = i; if (lo < 0 || v < values[lo]) lo = i; if (hi < 0 || v > values[hi]) hi = i; });
  if (last < 0) return "No data for this period.";
  const when = (i) => formatBucket(dates[i], granularity, "axis");
  if (lo === hi) return `${fmt(values[hi])} on ${when(hi)}.`;
  return `Ranges from ${fmt(values[lo])} on ${when(lo)} to ${fmt(values[hi])} on ${when(hi)}; most recent ${fmt(values[last])} on ${when(last)}.`;
}

// ───────────────────────────── table toggle ─────────────────────────────

/** Wraps a chart and its table twin; the button swaps them. Both stay in the DOM so the chart keeps its size observers. */
export function tableToggle(chartNode, tableNode, { label = "chart" } = {}) {
  tableNode.hidden = true;
  const text = h("span", null, "View as table");
  const btn = h("button", { type: "button", class: "b s ch-toggle", "aria-pressed": "false", "aria-label": `Show the ${label} as a table` }, glyph(GLYPHS.table, 15, 1.8), text);
  btn.addEventListener("click", () => {
    const on = btn.getAttribute("aria-pressed") !== "true";
    btn.setAttribute("aria-pressed", String(on));
    text.textContent = on ? "View as chart" : "View as table";
    btn.firstChild.replaceWith(glyph(on ? GLYPHS.chart : GLYPHS.table, 15, 1.8));
    chartNode.hidden = on; // a hidden chart measures 0px; its ResizeObserver redraws it when it comes back
    tableNode.hidden = !on;
    btn.setAttribute("aria-label", on ? `Show the ${label} as a chart` : `Show the ${label} as a table`);
  });
  return { button: btn, chart: chartNode, table: tableNode };
}

function dataTable({ caption, columns, rows }) {
  return h("div", { class: "ch-table" },
    h("div", { class: "ch-tbw", tabindex: "0", role: "region", "aria-label": caption },
      h("table", { class: "ch-tbl" },
        h("caption", { class: "sr" }, caption),
        h("thead", null, h("tr", null, columns.map((c, i) => h("th", { scope: "col", class: i ? "r" : "" }, c)))),
        h("tbody", null, rows.map((r) => h("tr", null, r.map((c, i) => (i ? h("td", { class: "r" }, c) : h("th", { scope: "row" }, c)))))))));
}

// ───────────────────────────── line / area chart ─────────────────────────────

const SERIES_COLORS = ["var(--ch-1)", "var(--ch-cmp)", "var(--ch-2)", "var(--ch-3)", "var(--ch-4)", "var(--ch-5)"];

export function lineChart(opts) {
  const series = (opts.series || []).map((s, i) => ({ color: SERIES_COLORS[i] || "var(--ch-cmp)", ...s }));
  const dates = opts.dates || [];
  const n = dates.length;
  const gran = opts.granularity || "day";
  const metric = opts.metric;
  const symbol = opts.symbol || "$";
  const fmt = opts.format || ((v, o) => formatMetric(metric, v, { symbol, compact: !!(o && o.compact) }));
  const kind = (METRICS[metric] || {}).kind || "count";
  const invert = opts.invert ?? !!(METRICS[metric] || {}).invert;
  const hasCompare = !!opts.compare && series.length > 1;
  const baseHeight = opts.height || 320;

  if (!series.length || !n || series.every((s) => s.values.every((v) => !isNum(v)))) {
    return h("figure", { class: "ch ch-empty" }, h("p", { class: "mu" }, opts.emptyText || "No data for this period."));
  }
  const plot = h("div", { class: "ch-plot", tabindex: "0", role: "img" });
  const live = h("div", { class: "sr", "aria-live": "polite", role: "status" });
  const summary = opts.summary || [opts.title, describeSeries(series[0] ? series[0].values : [], dates, (v) => fmt(v), gran)].filter(Boolean).join(". ");
  plot.setAttribute("aria-label", `${summary} Use the left and right arrow keys to read each point.`);

  const legend = series.length > 1 && h("ul", { class: "ch-legend", "aria-label": "Series" },
    series.map((s) => h("li", null, h("span", { class: `ch-key${s.dashed ? " dashed" : ""}`, style: `--k:${s.color}` }), h("span", null, s.label))));

  const tip = h("div", { class: "ch-tip", hidden: true, "aria-hidden": "true" });
  plot.append(tip);

  let svg = null;
  let layout = null;
  let active = -1;
  let lastW = 0;

  function computeLayout(W) {
    const H = W < 520 ? Math.min(baseHeight, 260) : baseHeight;
    const all = series.flatMap((s) => s.values).filter(isNum);
    const dataMax = Math.max(0, ...all);
    const dataMin = Math.min(0, ...all);
    const count = H < 280 ? 4 : 5;
    const ticks = dataMin < 0 ? niceTicks(dataMin, dataMax, { count }) : metric ? metricTicks(metric, dataMax, { count }) : niceTicks(0, dataMax || 1, { count });
    const labels = ticks.ticks.map((v) => fmt(v, { compact: true }));
    const left = Math.ceil(Math.max(...labels.map((l) => l.length)) * 8) + 14;
    const m = { t: 14, r: 14, b: 34, l: left };
    const pw = Math.max(40, W - m.l - m.r);
    const ph = H - m.t - m.b;
    // Inner padding so the first and last points (and their dots) never sit on the axis line.
    const pad = n > 1 ? 10 : 0;
    const x = (i) => m.l + (n === 1 ? pw / 2 : pad + (i * (pw - pad * 2)) / (n - 1));
    const y = (v) => m.t + ph - ((v - ticks.min) / (ticks.max - ticks.min || 1)) * ph;
    return { W, H, m, pw, ph, x, y, ticks, labels };
  }

  function xLabelIndexes(L) {
    const sample = formatBucket(dates[Math.floor(n / 2)], gran, "axis");
    const est = Math.max(44, sample.length * 7.4 + 22);
    const maxLabels = Math.max(2, Math.floor(L.pw / est));
    const step = Math.max(1, Math.ceil(n / maxLabels));
    const out = [];
    for (let i = 0; i < n; i += step) out.push(i);
    return out;
  }

  function draw(W) {
    layout = computeLayout(W);
    const { H, m, pw, ph, x, y, ticks, labels } = layout;
    const next = svgEl("svg", { class: "ch-svg", width: W, height: H, viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true", focusable: "false" });
    // grid + y labels
    ticks.ticks.forEach((tv, i) => {
      const yy = y(tv);
      next.append(svgEl("line", { class: tv === 0 ? "ch-axis" : "ch-grid", x1: m.l, x2: m.l + pw, y1: yy, y2: yy }));
      next.append(svgEl("text", { class: "ch-tick", x: m.l - 10, y: yy + 4.5, "text-anchor": "end" }, labels[i]));
    });
    // x labels
    let lastEnd = -Infinity;
    for (const i of xLabelIndexes(layout)) {
      const text = formatBucket(dates[i], gran, "axis");
      const w = text.length * 7;
      let anchor = "middle";
      let xx = x(i);
      if (xx - w / 2 < m.l - 4) anchor = "start";
      else if (xx + w / 2 > W - 2) anchor = "end";
      const start = anchor === "middle" ? xx - w / 2 : anchor === "start" ? xx : xx - w;
      if (start < lastEnd + 10) continue;
      lastEnd = start + w;
      next.append(svgEl("text", { class: "ch-tick", x: xx, y: H - 10, "text-anchor": anchor }, text));
    }
    // series: comparison first so the primary line sits on top
    const order = series.map((s, i) => i).reverse();
    for (const si of order) {
      const s = series[si];
      const pts = s.values.map((v, i) => ({ x: x(i), y: isNum(v) ? y(v) : null }));
      if ((s.area ?? (opts.area && si === 0)) && !s.dashed) next.append(svgEl("path", { class: "ch-area", d: areaPath(pts, y(Math.max(0, ticks.min))), style: { fill: s.color } }));
      next.append(svgEl("path", { class: `ch-line${s.dashed ? " dashed" : ""}`, d: linePath(pts), style: { stroke: s.color } }));
    }
    // crosshair layer (kept last so it paints over the lines)
    const cross = svgEl("g", { class: "ch-cross", style: { display: "none" } },
      svgEl("line", { class: "ch-cross-l", y1: m.t, y2: m.t + ph }),
      series.map((s) => svgEl("circle", { class: "ch-dot", r: 5, style: { fill: s.color } })));
    next.append(cross);
    if (svg) svg.replaceWith(next); else plot.prepend(next);
    svg = next;
    if (active >= 0) show(active);
  }

  function tipRows(i) {
    const rows = series.map((s) => {
      const v = s.values[i];
      const d = s.dates ? s.dates[i] : dates[i];
      return h("div", { class: "ch-tip-r" },
        h("span", { class: `ch-key${s.dashed ? " dashed" : ""}`, style: `--k:${s.color}` }),
        h("span", { class: "ch-tip-v num" }, isNum(v) ? fmt(v) : NA),
        h("span", { class: "ch-tip-l" }, s.dashed && d ? `${s.label}, ${formatBucket(d, gran, "axis")}` : s.label));
    });
    if (hasCompare && isNum(series[0].values[i]) && isNum(series[1].values[i])) {
      rows.push(h("div", { class: "ch-tip-r ch-tip-d2" }, deltaBadge(series[0].values[i], series[1].values[i], { invert, rate: kind === "rate" }), h("span", { class: "ch-tip-l" }, "vs comparison")));
    }
    return rows;
  }

  function announce(i) {
    const parts = series.map((s) => `${s.label} ${isNum(s.values[i]) ? fmt(s.values[i]) : "no data"}`);
    live.textContent = `${formatBucket(dates[i], gran, "long")}: ${parts.join("; ")}`;
  }

  function show(i, { speak = false } = {}) {
    if (!layout || !svg) return;
    i = Math.max(0, Math.min(n - 1, i));
    active = i;
    const { m, x, y } = layout;
    const g = svg.querySelector(".ch-cross");
    g.style.display = "";
    const xx = x(i);
    const line = g.querySelector("line");
    line.setAttribute("x1", xx);
    line.setAttribute("x2", xx);
    g.querySelectorAll("circle").forEach((c, si) => {
      const v = series[si].values[i];
      c.style.display = isNum(v) ? "" : "none";
      if (isNum(v)) { c.setAttribute("cx", xx); c.setAttribute("cy", y(v)); }
    });
    tip.hidden = false;
    tip.replaceChildren(h("div", { class: "ch-tip-h" }, formatBucket(dates[i], gran, "long")), ...tipRows(i));
    const tw = tip.offsetWidth;
    const room = layout.W - xx;
    // Right of the crosshair when there is room, else left; always inside the plot. Pinned near the top so a finger never covers it.
    let left = room > tw + 22 ? xx + 14 : xx - tw - 14;
    left = Math.max(m.l, Math.min(layout.W - tw - 4, left));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${m.t + 6}px`;
    if (speak) announce(i);
  }
  function hide() {
    active = -1;
    tip.hidden = true;
    const g = svg && svg.querySelector(".ch-cross");
    if (g) g.style.display = "none";
  }
  const indexAt = (clientX) => {
    const r = (svg || plot).getBoundingClientRect();
    const px = clientX - r.left;
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) { const d = Math.abs(layout.x(i) - px); if (d < bd) { bd = d; best = i; } }
    return best;
  };
  plot.addEventListener("pointermove", (e) => show(indexAt(e.clientX)));
  plot.addEventListener("pointerdown", (e) => show(indexAt(e.clientX)));
  plot.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
  plot.addEventListener("blur", hide);
  plot.addEventListener("focus", () => { if (plot.matches(":focus-visible")) show(n - 1, { speak: true }); });
  plot.addEventListener("keydown", (e) => {
    const cur = active < 0 ? n - 1 : active;
    const jump = { ArrowLeft: cur - 1, ArrowRight: cur + 1, Home: 0, End: n - 1, PageDown: cur - 7, PageUp: cur + 7 }[e.key];
    if (e.key === "Escape") { hide(); return; }
    if (jump === undefined) return;
    e.preventDefault();
    show(jump, { speak: true });
  });

  draw(plot.clientWidth || 720);
  lastW = plot.clientWidth || 720;
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      const w = Math.floor(plot.clientWidth);
      if (w > 0 && w !== lastW) { lastW = w; draw(w); }
    }).observe(plot);
  }

  // Table twin
  const columns = ["Date", ...series.map((s) => s.label)];
  if (hasCompare) columns.push("Change");
  const rows = dates.map((t, i) => [
    formatBucket(t, gran, "long"),
    ...series.map((s) => (isNum(s.values[i]) ? fmt(s.values[i]) : NA)),
    ...(hasCompare ? [deltaInfo(series[0].values[i], series[1].values[i], { invert, rate: kind === "rate" }).text] : []),
  ]);
  const table = dataTable({ caption: `${opts.title || "Chart"}, one row per ${gran}`, columns, rows });

  const chartWrap = h("div", { class: "ch-body" }, plot, live);
  const tg = opts.table !== false ? tableToggle(chartWrap, table, { label: (opts.title || "chart").toLowerCase() }) : null;
  if (!tg) table.hidden = true;
  return h("figure", { class: "ch" }, legend, chartWrap, table, tg && h("div", { class: "ch-foot" }, tg.button));
}

export const areaChart = (opts) => lineChart({ ...opts, area: true });

// ───────────────────────────── sparkline ─────────────────────────────

export function sparkline({ values = [], width = 96, height = 32, color = "var(--ch-cmp)", label } = {}) {
  const pad = 5;
  const nums = values.filter(isNum);
  const lo = nums.length ? Math.min(...nums) : 0;
  const hi = nums.length ? Math.max(...nums) : 1;
  const span = hi - lo;
  const n = values.length;
  const x = (i) => pad + (n <= 1 ? (width - pad * 2) / 2 : (i * (width - pad * 2)) / (n - 1));
  // A flat series sits on the middle line instead of being stretched into noise.
  const y = (v) => (span === 0 ? height / 2 : height - pad - ((v - lo) / span) * (height - pad * 2));
  const pts = values.map((v, i) => ({ x: x(i), y: isNum(v) ? y(v) : null }));
  const lastIdx = (() => { for (let i = n - 1; i >= 0; i--) if (isNum(values[i])) return i; return -1; })();
  return svgEl("svg", { class: "ch-spark", width, height, viewBox: `0 0 ${width} ${height}`, role: label ? "img" : undefined, "aria-label": label, "aria-hidden": label ? undefined : "true", focusable: "false" },
    svgEl("path", { class: "ch-spark-l", d: linePath(pts), style: { stroke: color } }),
    lastIdx >= 0 && svgEl("circle", { class: "ch-spark-d", cx: x(lastIdx), cy: y(values[lastIdx]), r: 3.5, style: { fill: color } }));
}

// ───────────────────────────── ranked bars ─────────────────────────────

export function barList({ rows = [], format = (v) => formatCount(v), onSelect, ariaLabel, valueLabel = "Sessions", color = "var(--ch-1)", empty = "No data for this period.", selected } = {}) {
  if (!rows.length) return h("p", { class: "ch-bars-empty mu" }, empty);
  const max = Math.max(1, ...rows.map((r) => r.value || 0));
  const anyPrev = rows.some((r) => r.previous !== undefined && r.previous !== null);
  const items = rows.map((r) => {
    const pct = Math.max(0, Math.min(100, ((r.value || 0) / max) * 100));
    const inner = [
      h("span", { class: "ch-bl", title: r.label }, r.label),
      h("span", { class: "ch-bv num" }, format(r.value)),
      isNum(r.share) ? h("span", { class: "ch-bs num" }, formatShare(r.share)) : h("span", { class: "ch-bs" }),
      anyPrev && h("span", { class: "ch-bd" }, isNum(r.previous) ? deltaBadge(r.value, r.previous) : null),
      h("span", { class: "ch-bt", "aria-hidden": "true" }, h("span", { class: "ch-bf", style: { width: `${pct}%`, background: color } })),
    ];
    const desc = `${r.label}: ${format(r.value)} ${valueLabel.toLowerCase()}${isNum(r.share) ? `, ${formatShare(r.share)}` : ""}`;
    const row = onSelect
      ? h("button", { type: "button", class: "ch-row", "aria-label": `${desc}. Filter by this value.`, "aria-pressed": selected !== undefined ? String(selected === r.key) : undefined, onclick: () => onSelect(r) }, inner)
      : h("div", { class: "ch-row", role: "group", "aria-label": desc }, inner);
    return h("li", { class: `ch-li${anyPrev ? " has-d" : ""}` }, row);
  });
  return h("ul", { class: "ch-bars", "aria-label": ariaLabel }, items);
}

// ───────────────────────────── stacked (segmented) bar ─────────────────────────────

/** Fixed colour per device: a filter that removes one never repaints the others. */
export const DEVICE_COLORS = { desktop: "var(--ch-1)", mobile: "var(--ch-2)", tablet: "var(--ch-3)" };

export function stackedBar({ parts = [], format = (v) => formatCount(v), onSelect, ariaLabel = "Share of sessions" } = {}) {
  const total = parts.reduce((a, p) => a + (p.value || 0), 0);
  if (!total) return h("p", { class: "ch-bars-empty mu" }, "No data for this period.");
  const shares = parts.map((p) => (p.value || 0) / total);
  const summary = `${ariaLabel}: ` + parts.map((p, i) => `${p.label} ${formatShare(shares[i])}`).join(", ");
  const bar = h("div", { class: "ch-seg", role: "img", "aria-label": summary },
    parts.map((p, i) => (p.value > 0 ? h("span", { class: "ch-seg-p", title: `${p.label}: ${format(p.value)} (${formatShare(shares[i])})`, style: { flexGrow: String(p.value), background: p.color } }) : null)));
  const list = h("ul", { class: "ch-seg-list" }, parts.map((p, i) => {
    const inner = [h("span", { class: "ch-sw", style: { background: p.color }, "aria-hidden": "true" }), h("span", { class: "ch-bl" }, p.label), h("span", { class: "ch-bv num" }, format(p.value)), h("span", { class: "ch-bs num" }, formatShare(shares[i]))];
    return h("li", { class: "ch-li" }, onSelect
      ? h("button", { type: "button", class: "ch-row ch-row-seg", "aria-label": `${p.label}: ${format(p.value)}, ${formatShare(shares[i])}. Filter by this value.`, onclick: () => onSelect(p) }, inner)
      : h("div", { class: "ch-row ch-row-seg" }, inner));
  }));
  return h("div", { class: "ch-segw" }, bar, list);
}

// ───────────────────────────── skeleton ─────────────────────────────

/** Loading placeholder with the footprint of a chart: gridlines and a pale baseline, no spinner. */
export function skeletonChart(height = 320) {
  return h("div", { class: "ch-skel", style: { height: `${height}px` }, "aria-hidden": "true" },
    [0, 1, 2, 3, 4].map((i) => h("span", { class: "ch-skel-g", style: { top: `${(i / 4) * 100}%` } })),
    h("span", { class: "ch-skel-l" }));
}
