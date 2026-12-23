// Analytics section shell + Overview. Routes: #/analytics and #/analytics/<tab> (acquisition, audience, behaviour, technology, funnel, live).
// All filter state lives in the URL hash (analytics-state.js); this screen re-renders the active tab when it changes and ignores the
// results of any request that has since been superseded. Overview is built here; the other tabs come from analytics-reports.js
// (written by the reports agent) and are loaded defensively, so this page works whether or not that module exists yet.
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { current, navigate, route } from "../lib/router.js";
import { currencySymbol } from "../lib/state.js";
import { badge, button, errorBox, statTile, tabs } from "../lib/ui.js";
import { DEVICE_COLORS, METRICS, areaChart, barList, deltaBadge, formatMetric, formatRange, skeletonChart, sparkline, stackedBar } from "../lib/charts.js";
import { FILTER_LABELS, compareText, daysBetween, presetRange, readState, setTimezone, subscribe, todayIn, update } from "./analytics-state.js";
import { fetchBreakdown, fetchSummary } from "./analytics-api.js";
import { filterBar, filterValue } from "./analytics-bar.js";

export const TABS = [
  { id: "overview", label: "Overview" },
  { id: "acquisition", label: "Acquisition" },
  { id: "audience", label: "Audience" },
  { id: "behaviour", label: "Behaviour" },
  { id: "technology", label: "Technology" },
  { id: "funnel", label: "Funnel" },
  { id: "live", label: "Live" },
];

/** The six headline figures. `help` is the plain-language definition from docs/notes/analytics-plan.md section 2. */
export const KPIS = [
  { id: "visitors", help: "People who visited, counted per day and added up over the range. A person is only recognised within one day, so someone who comes back on another day counts again." },
  { id: "sessions", help: "A visit. A new one starts after 30 minutes with no activity, or at the store's local midnight." },
  { id: "bounceRate", help: "Visits with one page view and no add to cart, checkout or order, divided by all visits. Lower is better." },
  { id: "avgDurationMs", help: "Time the page was visible, per visit. Pages report it when they are hidden or closed." },
  { id: "conversionRate", help: "Visits that ended in an order, divided by all visits. Orders whose visit cannot be linked are not counted here (the Dashboard shows every order)." },
  { id: "revenueMinor", help: "Order totals attributed to visits, in one currency at a time." },
];
const KPI_IDS = KPIS.map((k) => k.id);
export const validMetric = (m) => (KPI_IDS.includes(m) ? m : "sessions");

/** Filters under which a per-visitor count is not defined (the visitor is only known by day, not by source or landing page). */
const NON_VISITOR_FILTERS = ["region", "channel", "source", "campaign", "landing"];

/** Why a KPI has no value, for the tooltip and the visible note. Pure. */
export function nullReason(metric, state, totals) {
  if (metric === "visitors") {
    const f = NON_VISITOR_FILTERS.filter((k) => state.filters[k] !== undefined).map((k) => FILTER_LABELS[k].toLowerCase());
    if (f.length) return `Visitors can't be counted while a ${f.join(" or ")} filter is on. Visits can.`;
  }
  if (totals && totals.sessions === 0) return "No visits in this period, so there is nothing to average.";
  return "Not available for this period.";
}

/** The part of the state that decides what the API returns. A change in anything else (the chosen metric, table sort) needs no refetch. */
export const dataKey = (s) => JSON.stringify([s.from, s.to, s.compare, s.granularity, s.currency, s.filters]);

/** Link to a tab that carries the date range and filters across but drops per-table state (sort, search). */
export function tabHref(tab, query) {
  const q = new URLSearchParams(query);
  for (const k of ["sort", "dir", "q"]) q.delete(k);
  const s = q.toString();
  return `#/analytics${tab === "overview" ? "" : "/" + tab}${s ? "?" + s : ""}`;
}
const hrefFor = (tab) => tabHref(tab, current().query);

// ───────────────────────────── small helpers ─────────────────────────────

/** Replaces a container's children and gives keyboard focus back to the same control (by data-fid or id) afterwards. */
function swap(container, ...nodes) {
  const a = document.activeElement;
  let fid = null, id = null, sel = null;
  if (a && container.contains(a) && a !== container) {
    const f = a.closest("[data-fid]");
    fid = f && f.dataset.fid;
    id = a.id || null;
    if (id && "selectionStart" in a) { try { sel = [a.selectionStart, a.selectionEnd]; } catch { /* not a text input */ } }
  }
  clear(container).append(...nodes.filter(Boolean));
  const target = (fid && container.querySelector(`[data-fid="${CSS.escape(fid)}"]`)) || (id && container.querySelector(`#${CSS.escape(id)}`));
  if (target) { target.focus({ preventScroll: true }); if (sel && "setSelectionRange" in target) { try { target.setSelectionRange(...sel); } catch { /* ignore */ } } }
}

const DISMISS_KEY = "an-tz-dismissed";
const tzDismissed = () => { try { return sessionStorage.getItem(DISMISS_KEY) === "1"; } catch { return false; } };

function noticesNode(summary, rerenderNotices) {
  if (!summary) return null;
  const out = [];
  if (summary.timezoneIsDefault && !tzDismissed()) {
    out.push(h("div", { class: "an-note-b tz", role: "note" },
      icon("alert", 18),
      h("p", null, "Your store is using UTC for day boundaries. ", h("a", { href: "#/settings" }, "Set your time zone in Settings"), " so days match your trading day."),
      h("button", { type: "button", class: "an-x", "aria-label": "Dismiss for this session", onclick: () => { try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* private mode: dismiss lasts until reload */ } rerenderNotices(); } }, icon("close", 16))));
  }
  if (summary.sampled) {
    out.push(h("div", { class: "an-note-b sampled", role: "note" }, badge("Sampled", "y"),
      h("p", null, "Counts here are estimates: at least one day in this period had more visits than the free-tier storage budget allows, so only a share of visitors were stored and the totals are scaled up to match.")));
  }
  return out.length ? out : null;
}

// ───────────────────────────── overview ─────────────────────────────

const LISTS = [
  { id: "channels", dim: "channel", title: "Top channels", tab: "acquisition", filter: "channel" },
  { id: "countries", dim: "country", title: "Top countries", tab: "audience", filter: "country" },
  { id: "pages", dim: "page", title: "Top pages", tab: "behaviour", valueLabel: "Views" },
  { id: "devices", dim: "device", title: "Devices", tab: "technology", filter: "device" },
];

async function fetchOverview(st) {
  const listState = { ...st, sort: "", dir: "desc", q: "" }; // the table sort belongs to the other tabs, not to these lists
  const filtered = Object.keys(st.filters).length > 0;
  // The page roll-up has no session dimensions: the API answers 400 filters_not_supported for page reports under a filter, so the
  // Top pages list is fetched without them and says so.
  const one = (l) => fetchBreakdown(l.dim === "page" && filtered ? { ...listState, filters: {} } : listState, l.dim, { limit: 8 }).then((r) => (l.dim === "page" && filtered ? { ...r, ignoredFilters: true } : r)).catch((error) => ({ error }));
  const [summary, ...lists] = await Promise.all([fetchSummary(st), ...LISTS.map(one)]);
  return { summary, lists: Object.fromEntries(LISTS.map((l, i) => [l.id, lists[i]])) };
}

const GRAN = [{ id: "hour", label: "Hour" }, { id: "day", label: "Day" }, { id: "week", label: "Week" }, { id: "month", label: "Month" }];
/** Which granularities make sense for a range of `days` days; the one in use is always allowed. */
export function granularityAllowed(id, days, active) {
  if (id === active) return true;
  if (id === "hour") return days <= 3; // the API refuses hourly buckets for more than 3 days. Week and month limits below are UI-only (the API accepts any).
  if (id === "week") return days >= 7;
  if (id === "month") return days >= 28;
  return true;
}

function kpiCell(k, { summary, st, metric }) {
  const m = METRICS[k.id];
  const symbol = currencySymbol(summary.currency);
  const value = summary.totals[k.id];
  const prev = summary.previous ? summary.previous[k.id] : null;
  const on = metric === k.id;
  const fmt = (v) => formatMetric(k.id, v, { symbol });
  const reason = value === null || value === undefined ? nullReason(k.id, st, summary.totals) : null;
  const helpId = `an-help-${k.id}`;
  const foot = reason
    ? [h("span", { class: "mu" }, reason)]
    : summary.previous ? [deltaBadge(value, prev, { invert: !!m.invert, rate: m.kind === "rate", format: fmt, compareText: compareText(st) }), h("span", { class: "mu" }, compareText(st))] : [];
  foot.push(h("span", { class: "sr", id: helpId }, k.help));
  return statTile({
    label: m.label, value: reason ? "—" : fmt(value), valueTitle: reason || undefined, foot,
    spark: sparkline({ values: summary.series.map((p) => p[k.id]), color: on ? "var(--ch-1)" : "var(--t4)" }),
    selected: on, onClick: () => update({ metric: k.id }), attrs: { "aria-describedby": helpId, "data-fid": `kpi-${k.id}` },
  });
}

function granularitySwitch(summary, st) {
  const active = summary.granularity;
  return h("div", { class: "seg", role: "group", "aria-label": "Group the chart by" }, GRAN.map((g) => {
    const ok = granularityAllowed(g.id, summary.range.days, active);
    return h("button", { type: "button", "aria-pressed": String(g.id === active), disabled: !ok, title: ok ? undefined : g.id === "hour" ? "Hourly view needs a range of 3 days or less" : g.id === "week" ? "Weekly view needs at least 7 days" : "Monthly view needs at least 28 days", "data-fid": `gran-${g.id}`, onclick: () => update({ granularity: g.id }) }, g.label);
  }));
}

function chartPanel(summary, st, metric) {
  const m = METRICS[metric];
  const symbol = currencySymbol(summary.currency);
  const series = [{ key: "cur", label: m.label, values: summary.series.map((p) => p[metric]) }];
  if (summary.previousSeries) {
    series.push({
      key: "prev", dashed: true, color: "var(--ch-cmp)",
      label: st.compare === "year" ? "Same period last year" : "Previous period",
      values: summary.series.map((_, i) => (summary.previousSeries[i] ? summary.previousSeries[i][metric] : null)),
      dates: summary.series.map((_, i) => (summary.previousSeries[i] ? summary.previousSeries[i].t : null)),
    });
  }
  const sub = `${formatRange(summary.range.from, summary.range.to)}, by ${summary.granularity}${metric === "revenueMinor" ? `, in ${summary.currency}` : ""}`;
  return h("section", { class: "pn an-chart", "aria-label": `${m.label} over time` },
    h("div", { class: "an-chart-h" },
      h("div", null, h("h2", { class: "an-h2" }, m.label), h("p", { class: "an-sub" }, sub)),
      granularitySwitch(summary, st)),
    areaChart({ series, dates: summary.series.map((p) => p.t), granularity: summary.granularity, metric, symbol, compare: !!summary.previousSeries, title: `${m.label} over time`, height: 320, emptyText: nullReason(metric, st, summary.totals) }));
}

function listPanel(def, res, summary, st) {
  const head = [h("div", { class: "an-list-h" }, h("h2", { class: "an-h2" }, def.title), h("a", { class: "an-link", href: hrefFor(def.tab) }, "View all", h("span", { class: "sr" }, ` ${def.title.toLowerCase()}`))), res.ignoredFilters && h("p", { class: "an-cap" }, "Pages ignore filters")];
  if (res.error) return h("section", { class: "pn an-card an-list" }, ...head, errorBox(res.error));
  const total = res.totals ? (def.id === "pages" ? res.totals.pageviews : res.totals.sessions) : 0;
  let body;
  if (def.id === "devices") {
    body = stackedBar({
      parts: res.rows.map((r) => ({ key: r.key, label: r.label, value: r.sessions, color: DEVICE_COLORS[r.key] || "var(--ch-cmp)" })),
      onSelect: (p) => update({ filters: { device: filterValue(p.key) } }), ariaLabel: "Share of sessions by device",
    });
  } else {
    const rows = res.rows.map((r) => {
      const value = def.id === "pages" ? (r.views ?? r.pageviews) : r.sessions;
      return { key: r.key, label: r.label, value, share: total ? value / total : r.share, previous: def.id === "pages" ? null : r.previous ? r.previous.sessions : null };
    });
    body = barList({
      rows, valueLabel: def.valueLabel || "Sessions", ariaLabel: def.title,
      // A page is not a session filter (filters are session-level), so a page row opens the Behaviour tab searched for that path.
      onSelect: def.filter ? (r) => update({ filters: { [def.filter]: filterValue(r.key) } }) : (r) => { const q = new URLSearchParams(current().query); q.set("q", r.key); navigate(`/analytics/${def.tab}?${q}`); },
    });
  }
  return h("section", { class: "pn an-card an-list", "aria-label": def.title }, ...head, body);
}

function emptyNode(summary, st) {
  const filtered = Object.keys(st.filters).length > 0;
  const days = daysBetween(st.from, st.to);
  const today = todayIn(summary.timezone);
  return h("section", { class: "pn an-empty" },
    h("h2", { class: "an-h2" }, filtered ? "No visits match these filters" : "No visits recorded in this period"),
    h("p", { class: "an-empty-p" }, filtered ? "Nothing was recorded for this combination in the selected dates. Remove a filter or widen the range." : `${formatRange(st.from, st.to)} has no recorded visits yet.`),
    h("div", { class: "an-empty-a" },
      filtered && button("Clear filters", { onClick: () => update({ clearFilters: true }) }),
      days < 90 && button("Show the last 90 days", { onClick: () => { const r = presetRange("90d", today); update({ from: r.from, to: r.to }); } })),
    !filtered && h("div", { class: "an-howto" },
      h("h3", { class: "an-h3" }, "Check that tracking works"),
      h("ol", null,
        h("li", null, "Open your storefront in a browser with Do Not Track and Global Privacy Control switched off. Visits that send either signal are not recorded."),
        h("li", null, "Wait about a minute, then open the ", h("a", { href: hrefFor("live") }, "Live tab"), ". Your visit should appear as an active visitor."),
        h("li", null, "Your own visits do not count if you have ever opened ", h("code", null, "/?analytics=ignore"), " in that browser. Open ", h("code", null, "/?analytics=track"), " there to count them again."))));
}

function overviewNode(data, st) {
  const { summary, lists } = data;
  if (summary.totals.sessions === 0 && summary.totals.pageviews === 0) return emptyNode(summary, st);
  const metric = validMetric(st.metric);
  return h("div", { class: "an-overview" },
    h("div", { class: "kpis k3", role: "group", "aria-label": "Key figures. Choose one to chart it." }, KPIS.map((k) => kpiCell(k, { summary, st, metric }))),
    chartPanel(summary, st, metric),
    h("div", { class: "an-lists" }, LISTS.map((l) => listPanel(l, lists[l.id], summary, st))),
    h("p", { class: "an-foot mu" }, `Days follow the ${summary.timezone} time zone. Visitors are counted per day: the same person on two days counts twice.`));
}

function skeleton() {
  const bars = (n) => Array.from({ length: n }, (_, i) => h("div", { class: "an-sk-row" }, h("span", { class: "an-sk", style: { width: `${70 - i * 9}%` } }), h("span", { class: "an-sk short" })));
  return h("div", { class: "an-overview", "aria-busy": "true" },
    h("span", { class: "sr", role: "status" }, "Loading analytics"),
    h("div", { class: "kpis k3", "aria-hidden": "true" }, KPIS.map(() => h("div", { class: "pn kpi-c" }, h("span", { class: "an-sk sm" }), h("span", { class: "an-sk lg" }), h("span", { class: "an-sk sm short" })))),
    h("section", { class: "pn an-chart", "aria-hidden": "true" }, h("div", { class: "an-chart-h" }, h("span", { class: "an-sk lg" })), skeletonChart(320)),
    h("div", { class: "an-lists", "aria-hidden": "true" }, LISTS.map(() => h("section", { class: "pn an-card an-list" }, h("span", { class: "an-sk sm" }), bars(5)))));
}

// ───────────────────────────── reports (other tabs) ─────────────────────────────

let reportsModule;
/** Loads the reports module once. Resolves to null when the file is not there (yet) so the shell still works. */
function loadReports() {
  reportsModule ||= import("./analytics-reports.js").catch(() => null);
  return reportsModule;
}
function soon(tab) {
  const label = TABS.find((t) => t.id === tab).label;
  return h("section", { class: "an-empty" }, h("h2", { class: "an-h2" }, `${label} is coming up`), h("p", { class: "an-empty-p" }, "This report is not available in this build yet. The Overview already has the headline numbers, channels, countries, pages and devices for the same dates and filters."), h("a", { class: "b", href: hrefFor("overview") }, "Back to Overview"));
}

// ───────────────────────────── the shell ─────────────────────────────

function shell(ctx, tab) {
  ctx.setTitle("Analytics");
  const sub = h("p", { class: "mu pg-sub" }, "Visits, sales and where they come from.");
  const tabsNav = h("div");
  const barHost = h("div", { class: "an-bar-host" });
  const notices = h("div", { class: "an-notices" });
  const body = h("div", { class: "an-body" });
  const root = h("div", { class: `an an-tab-${tab}` }, sub, tabsNav, barHost, notices, body);

  let st = readState();
  let summary = null;
  let cache = null; // the overview's last data, so choosing another metric repaints without a request
  let token = 0;
  let barKey = "";
  let tzReloaded = false;

  const paintTabs = () => {
    clear(tabsNav).append(tabs(TABS.map((t) => ({ id: t.id, label: t.label })), tab, (id) => { location.hash = tabHref(id, current().query); }, { label: "Analytics sections" }));
  };
  const paintBar = () => {
    if (tab === "live") { clear(barHost); return; }
    const key = JSON.stringify([st, summary && [summary.currencies, summary.currency, summary.timezone], tab]);
    if (key === barKey) return; // rebuilding would close a popover the user is typing in
    barKey = key;
    swap(barHost, filterBar(st, { summary, tab }));
  };
  const paintNotices = () => { swap(notices, ...(noticesNode(summary, paintNotices) || [])); };
  const gotSummary = (s) => {
    summary = s;
    setTimezone(s.timezone);
    paintNotices();
    paintBar();
    // The first request used the browser's idea of "today" when the URL had no dates; if the store's time zone moves it, redo once.
    const now = readState();
    if (!tzReloaded && (now.from !== st.from || now.to !== st.to)) { tzReloaded = true; load(); }
  };
  const stale = (on) => { body.classList.toggle("is-stale", on); on ? body.setAttribute("aria-busy", "true") : body.removeAttribute("aria-busy"); };

  async function load() {
    const my = ++token;
    st = readState();
    paintTabs();
    paintBar();
    const hasContent = body.childElementCount > 0 && !body.querySelector(".an-load");
    if (hasContent) stale(true); else swap(body, tab === "overview" ? skeleton() : h("div", { class: "an-load", role: "status" }, "Loading…"));
    let node;
    try {
      if (tab === "overview") {
        cache = await fetchOverview(st);
        if (my !== token) return;
        gotSummary(cache.summary);
        if (my !== token) return;
        node = overviewNode(cache, st);
      } else {
        const mod = await loadReports();
        if (my !== token) return;
        if (tab !== "live") fetchSummary(st).then((s) => { if (my === token) gotSummary(s); }).catch(() => { /* the tab shows its own errors */ });
        node = mod && mod.reportTab ? await mod.reportTab(tab, st, { rerender: () => root.isConnected && load() }) : soon(tab);
      }
    } catch (err) {
      if (my !== token) return;
      node = errorBox(err, () => load());
    }
    if (my !== token || !root.isConnected) return;
    stale(false);
    swap(body, node);
  }

  const off = subscribe((next, prev) => {
    if (!root.isConnected) { off(); return; }
    st = next;
    if (tab === "overview" && dataKey(next) === dataKey(prev)) {
      // Only the chosen metric (or table state) changed: repaint from the data in hand.
      paintTabs();
      paintBar();
      if (cache && next.metric !== prev.metric) swap(body, overviewNode(cache, next));
      return;
    }
    load();
  });

  paintTabs();
  load();
  return root;
}

route("/analytics", (ctx) => shell(ctx, "overview"));
route("/analytics/:tab", (ctx) => shell(ctx, TABS.some((t) => t.id === ctx.params.tab) ? ctx.params.tab : "overview"));
