// Small data-viz pieces used by the report tabs and the drill-down drawer: trend line, stacked mix bar, ranked list, per-minute bars and
// the funnel. They are hand-built DOM/SVG (no library, no innerHTML) and take their colours only from CSS tokens (css-src/35-analytics-reports.css).
//
// This file is deliberately the only place that draws charts for the reports. The UI Core agent owns lib/charts.js for the Overview; keeping
// these separate means a change there cannot break a report tab. Colour rules follow the dataviz skill: one accent for single-series marks,
// categorical hues in a fixed slot order assigned by entity (never by rank), a 2px surface gap between touching segments, text never in the
// series colour, and a table alternative for every chart.
import { h } from "../lib/h.js";
import { number } from "../lib/format.js";
import { areaChart } from "../lib/charts.js";
import { currencySymbol } from "../lib/state.js";
import { deltaNode, deltaOf, fmtPct } from "./analytics-table.js";

const SVGNS = "http://www.w3.org/2000/svg";
/** Namespaced element builder for SVG (h() only makes HTML elements). Attributes are set as strings, never as markup. */
export function s(tag, attrs, ...children) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

// ---------------------------------------------------------------------------------------------------------------- pure helpers

/**
 * Axis scale with clean tick values. `unit` is the size of one "whole" (100 for money in minor units) so ticks land on round currency amounts.
 * `integer` keeps the step a whole number for counts (a step of 0.5 visitors makes no sense).
 */
export function niceScale(maxValue, { ticks = 4, unit = 1, integer = true } = {}) {
  const max = Math.max(0, Number(maxValue) || 0) / unit;
  if (max === 0) return { max: ticks * unit, step: unit, ticks: Array.from({ length: ticks + 1 }, (_, i) => i * unit) };
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((c) => c >= raw) || 10 * mag;
  if (integer && step < 1) step = 1;
  const top = step * Math.ceil(max / step - 1e-9);
  const n = Math.round(top / step);
  return { max: top * unit, step: step * unit, ticks: Array.from({ length: n + 1 }, (_, i) => i * step * unit) };
}

/** Metrics the drill-down can plot, with their labels (the chart itself formats values by metric id). */
export const METRICS = {
  sessions: { label: "Sessions" },
  pageviews: { label: "Page views" },
  orders: { label: "Orders" },
  revenueMinor: { label: "Revenue" },
};

// ---------------------------------------------------------------------------------------------------------------- trend line

/**
 * Trend of one metric (with the previous period dashed when present). A thin adapter over the Overview's areaChart so the drill-down looks
 * and behaves exactly like the Overview chart (crosshair tooltip, arrow keys, "View as table"); only the series wiring lives here.
 */
export function trendChart({ series, previousSeries, metric = "sessions", currency = "", granularity = "day", height = 200, label = "", compareLabel = "Previous period" }) {
  const lines = [{ key: "cur", label: label || (METRICS[metric] || {}).label || metric, values: series.map((p) => p[metric]) }];
  if (previousSeries && previousSeries.length) {
    lines.push({ key: "prev", dashed: true, color: "var(--ch-cmp)", label: compareLabel, values: series.map((_, i) => (previousSeries[i] ? previousSeries[i][metric] : null)), dates: series.map((_, i) => (previousSeries[i] ? previousSeries[i].t : null)) });
  }
  return areaChart({ series: lines, dates: series.map((p) => p.t), granularity, metric, symbol: currencySymbol(currency), compare: lines.length > 1, title: `${lines[0].label} over time`, height });
}

// ---------------------------------------------------------------------------------------------------------------- stacked mix bar

/** Fixed colour slots by entity (the dataviz rule: colour follows the entity, never its rank, so a filter cannot repaint survivors). */
export const CHANNEL_SLOT = { organic_search: 1, direct: 2, referral: 3, paid: 4, social: 5, email: 6, other: 0 };
export const DEVICE_SLOT = { desktop: 1, mobile: 2, tablet: 3 };

/**
 * Segmented bar + legend. `items` = [{ key, label, value, share, slot }]; the legend is the interactive and textual part (real buttons that
 * apply a filter), the bar is the picture. Segments are laid out in the order given: pass them in slot order so adjacent hues stay the
 * validated pairs.
 */
export function mixBar({ items, title, unit = "sessions", onPick, activeKey }) {
  const total = items.reduce((a, i) => a + i.value, 0);
  const aria = `${title}: ${items.map((i) => `${i.label} ${fmtPct(i.share)}`).join(", ")}`;
  const bar = h("div", { class: "mix-bar", role: "img", "aria-label": aria });
  for (const it of items) {
    bar.append(h("span", { class: `mix-seg c${it.slot}`, style: { flexGrow: String(Math.max(it.value, total * 0.004)) }, title: `${it.label}: ${fmtPct(it.share)} (${number(it.value)} ${unit})` }));
  }
  const list = h("ul", { class: "mix-key" }, items.map((it) => {
    const body = [h("i", { class: `mix-sw c${it.slot}`, "aria-hidden": "true" }), h("span", { class: "mix-name" }, it.label), h("span", { class: "mix-pct" }, fmtPct(it.share)), h("span", { class: "mix-n mu" }, `${number(it.value)} ${unit}`)];
    return h("li", { class: activeKey !== undefined && String(activeKey) === String(it.key) ? "on" : "" }, onPick
      ? h("button", { type: "button", class: "mix-item", title: `Filter by ${it.label}`, onclick: () => onPick(it) }, body)
      : h("div", { class: "mix-item" }, body));
  }));
  return h("figure", { class: "mix" }, bar, list);
}

// ---------------------------------------------------------------------------------------------------------------- ranked list

/** Compact "name ... bar ... value" list for the Live tab (top pages, top countries). Not interactive: purely a ranked read-out. */
export function rankList({ items, empty = "Nothing yet" }) {
  if (!items.length) return h("p", { class: "mu ar-pad" }, empty);
  const max = Math.max(...items.map((i) => i.value), 1);
  return h("ol", { class: "rk" }, items.map((it) => h("li", { class: "rk-i" },
    h("span", { class: "rk-name", title: it.label }, it.label),
    h("span", { class: "rk-track", "aria-hidden": "true" }, h("i", { style: { width: `${((it.value / max) * 100).toFixed(1)}%` } })),
    h("span", { class: "rk-v" }, number(it.value)))));
}

// ---------------------------------------------------------------------------------------------------------------- per-minute bars (Live)

/**
 * Pure: 30 columns, oldest first, from the API's sparse `perMinute` ({minutesAgo, pageviews}). Missing minutes are zero (the API may omit them).
 */
export function minuteSeries(perMinute, minutes = 30) {
  const byAgo = new Map((perMinute || []).map((m) => [m.minutesAgo, m.pageviews]));
  const cols = Array.from({ length: minutes }, (_, i) => { const ago = minutes - 1 - i; return { minutesAgo: ago, pageviews: byAgo.get(ago) || 0 }; });
  const total = cols.reduce((a, c) => a + c.pageviews, 0);
  const peak = cols.reduce((a, c) => Math.max(a, c.pageviews), 0);
  return { cols, total, peak };
}
export const minuteTitle = (c) => `${number(c.pageviews)} page ${c.pageviews === 1 ? "view" : "views"}, ${c.minutesAgo === 0 ? "this minute" : `${c.minutesAgo} min ago`}`;

export function minuteBars(perMinute, { table = false, onToggle } = {}) {
  const { cols, total, peak } = minuteSeries(perMinute);
  const scale = niceScale(peak, { ticks: 3, integer: true });
  const summary = total ? `${number(total)} page ${total === 1 ? "view" : "views"} in the last 30 minutes, busiest minute ${number(peak)}.` : "No page views in the last 30 minutes.";
  const plot = h("div", { class: "lm-plot", role: "img", "aria-label": summary },
    scale.ticks.slice(1).map((tv) => h("span", { class: "lm-grid", style: { bottom: `${(tv / scale.max) * 100}%` } }, h("b", null, number(tv)))),
    h("div", { class: "lm-cols" }, cols.map((c) => h("span", { class: "lm-col", title: minuteTitle(c) }, h("i", { class: c.pageviews ? "" : "z", style: { height: c.pageviews ? `${Math.max(3, (c.pageviews / scale.max) * 100)}%` : undefined } })))));
  const body = cols.slice().reverse().map((c) => h("tr", null, h("th", { scope: "row" }, c.minutesAgo === 0 ? "This minute" : `${c.minutesAgo} min ago`), h("td", { class: "r" }, number(c.pageviews))));
  const tbl = h("div", { class: "lm-table", hidden: !table }, h("div", { class: "rt-scroll rt-mini" }, h("table", { class: "rt-tb" }, h("caption", { class: "sr" }, "Page views per minute, last 30 minutes"), h("thead", null, h("tr", null, h("th", { scope: "col" }, "Minute"), h("th", { scope: "col", class: "r" }, "Page views"))), h("tbody", null, body))));
  const toggle = h("button", { type: "button", class: "tr-toggle", "aria-pressed": "false", onclick: () => {
    const on = toggle.getAttribute("aria-pressed") !== "true";
    toggle.setAttribute("aria-pressed", String(on));
    toggle.textContent = on ? "View as chart" : "View as table";
    tbl.hidden = !on; plot.hidden = on; axis.hidden = on;
    if (onToggle) onToggle(on);
  } }, table ? "View as chart" : "View as table");
  if (table) toggle.setAttribute("aria-pressed", "true");
  const axis = h("div", { class: "lm-axis" }, h("span", null, "30 min ago"), h("span", null, "15"), h("span", null, "Now"));
  plot.hidden = table; axis.hidden = table;
  return h("div", { class: "lm" }, h("p", { class: "lm-sum" }, summary), plot, axis, tbl, h("div", { class: "tr-foot" }, h("span", { class: "mu" }, "Each bar is one minute"), toggle));
}

// ---------------------------------------------------------------------------------------------------------------- funnel

/**
 * Pure: turns the API steps into everything the funnel draws. Rates the API sends are used as-is; missing ones are derived from the counts,
 * so the visual and the numbers can never disagree.
 */
export function funnelModel(res) {
  const steps = (res && res.steps) || [];
  const first = steps[0]?.count || 0;
  const rows = steps.map((st, i) => {
    const prev = i ? steps[i - 1].count : null;
    const rate = i === 0 ? 1 : st.rate ?? (prev > 0 ? st.count / prev : null);
    const overall = st.overall ?? (first > 0 ? st.count / first : null);
    const dropCount = i === 0 ? null : Math.max(0, prev - st.count);
    return {
      id: st.id, label: st.label, count: st.count, rate, overall,
      widthPct: first > 0 ? Math.min(100, (st.count / first) * 100) : 0,
      dropCount,
      dropRate: i === 0 || rate === null ? null : Math.max(0, 1 - rate),
      // Steps are independent flags on a visit (an order can exist without a tracked cart event), so a step can exceed the one before it.
      exceeds: i > 0 && st.count > prev,
      previousCount: st.previousCount ?? null,
      countDelta: deltaOf("relative", st.count, st.previousCount ?? null),
    };
  });
  const last = rows[rows.length - 1] || null;
  const prevFirst = steps[0]?.previousCount ?? null;
  const prevLast = steps[steps.length - 1]?.previousCount ?? null;
  const previousOverall = prevFirst > 0 && prevLast !== null ? prevLast / prevFirst : null;
  let biggest = null;
  for (const r of rows.slice(1)) if (r.dropCount > 0 && (!biggest || r.dropRate > biggest.dropRate)) biggest = r;
  const overall = last ? last.overall : null;
  return { rows, first, overall, previousOverall, overallDelta: deltaOf("points", overall, previousOverall), biggest, empty: first === 0 };
}
/** Words for the gap between two steps, e.g. "61.8% leave here (7,712 sessions)". */
export function dropoffText(r) {
  if (r.dropCount === null) return "";
  if (r.exceeds) return "More than the step before: some visits skip a tracked step";
  if (r.dropCount === 0) return "No drop-off";
  return `${fmtPct(r.dropRate)} leave here (${number(r.dropCount)} ${r.dropCount === 1 ? "session" : "sessions"})`;
}

export function funnelChart(model, { versus }) {
  const list = h("ol", { class: "fn" });
  model.rows.forEach((r, i) => {
    if (i > 0) {
      list.append(h("li", { class: "fn-gap", "aria-hidden": "true" },
        h("span", { class: "fn-cont" }, r.rate === null ? DASH_TEXT : `${fmtPct(r.rate)} continue`),
        h("span", { class: "fn-drop" }, dropoffText(r))));
    }
    list.append(h("li", { class: "fn-step" },
      h("div", { class: "fn-top" },
        h("span", { class: "fn-label" }, r.label),
        h("span", { class: "fn-count" }, number(r.count)),
        h("span", { class: "fn-dl" }, deltaNode(r.countDelta, versus))),
      h("div", { class: "fn-track", "aria-hidden": "true" }, h("i", { style: { width: `${Math.max(r.count > 0 ? 0.6 : 0, r.widthPct).toFixed(1)}%` } })),
      h("p", { class: "fn-sub mu" }, i === 0 ? "All sessions in this period" : `${fmtPct(r.overall)} of all sessions`),
      // The gap rows are aria-hidden (decorative); this is the spoken version of the same numbers.
      h("p", { class: "sr" }, `${r.label}: ${number(r.count)} sessions${i ? `, ${r.rate === null ? "" : `${fmtPct(r.rate)} of the previous step, `}${dropoffText(r)}` : ""}, ${fmtPct(r.overall)} of all sessions.`)));
  });
  return list;
}
const DASH_TEXT = "–";

/** The same numbers as a table, for people who prefer rows or use assistive tech. */
export function funnelTable(model, versus) {
  return h("div", { class: "rt-scroll rt-mini" }, h("table", { class: "rt-tb" },
    h("caption", { class: "sr" }, "Funnel steps"),
    h("thead", null, h("tr", null, ["Step", "Sessions", "Of previous step", "Dropped off", "Of all sessions", "Previous period"].map((l, i) => h("th", { scope: "col", class: i ? "r" : "" }, l)))),
    h("tbody", null, model.rows.map((r) => h("tr", null,
      h("th", { scope: "row" }, r.label),
      h("td", { class: "r" }, number(r.count)),
      h("td", { class: "r" }, r.rate === null ? DASH_TEXT : fmtPct(r.rate)),
      h("td", { class: "r" }, r.dropCount === null ? DASH_TEXT : number(r.dropCount)),
      h("td", { class: "r" }, fmtPct(r.overall)),
      h("td", { class: "r" }, r.previousCount === null ? DASH_TEXT : number(r.previousCount)))))));
}

