// The report tabs of Analytics: Acquisition, Audience, Behaviour, Technology, Funnel and Live.
//
//   const node = await reportTab("acquisition", state, { rerender });
//
// `state` is the shared URL state (analytics-state.js). Every table here is a breakdown with its own sort, search and paging held locally, so
// three tables on one tab do not fight over the single `sort` in the URL. Clicking a row applies that segment as a filter (the chip shows in
// the shared bar and every report narrows); "View visits" opens the drill-down drawer. Funnel and Live are bespoke.
import { h } from "../lib/h.js";
import { number } from "../lib/format.js";
import { current } from "../lib/router.js";
import { asyncClick, badge, button, emptyState, errorBox, spinner, toast } from "../lib/ui.js";
import { fetchBreakdown, fetchFunnel, fetchRealtime } from "./analytics-api.js";
import { fromFilterValue, openDrill, openSession, toFilterValue } from "./analytics-drill.js";
import { FILTER_KEYS, compareText, update } from "./analytics-state.js";
import { DASH, VISITOR_DIMS, breakdownColumns, deltaNode, exportCsv, exportToast, fmtPct, reportTable, visitorsReason } from "./analytics-table.js";
import { CHANNEL_SLOT, DEVICE_SLOT, dropoffText, funnelChart, funnelModel, funnelTable, minuteBars, mixBar, rankList } from "./analytics-viz.js";
import { countryName } from "./orders-model.js";

const PAGE_SIZE = 25;
const PAGE_DIMS = new Set(["page", "exit"]);
export const TRACKING_HINT = "To check tracking, open your store in a private window and view a page or two, then look at the Live tab: your visit should appear within a minute. Visits are not counted when Do Not Track or Global Privacy Control is on, or in a browser where /?analytics=ignore was opened.";

// ---------------------------------------------------------------------------------------------------------------- pure logic

/** Which export report the API expects for a breakdown dimension (page-level dimensions come from the page roll-up). VERIFY with docs/api-admin-analytics.md. */
export const exportReportFor = (dim) => (PAGE_DIMS.has(dim) ? "pages" : "breakdown");
/** Whether a click on a row of this dimension can become a filter (page and exit pages are not session filters in the API contract). */
export const isFilterDim = (dim) => FILTER_KEYS.includes(dim);

/** Segments for the mix bar in fixed slot order, so adjacent hues are always the validated pairs and a colour always means the same entity. */
export function mixItems(rows, slots) {
  const slotOf = (k) => (k in slots ? slots[k] : 0);
  return rows.filter((r) => r.sessions > 0).map((r) => ({ key: r.key, label: r.label || "(none)", value: r.sessions, share: r.share, slot: slotOf(r.key) }))
    .sort((a, b) => (a.slot || 99) - (b.slot || 99) || b.value - a.value);
}

/** "12s ago", "5m ago", "1h ago" for the live list; `seconds` already includes time since the data was fetched. */
export function liveAgo(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}
/** Rows for the active-sessions table. `fetchedAt` lets the list keep ageing between polls without another request. */
export function liveRows(res, fetchedAt) {
  return (res.activeSessions || []).map((s) => ({ key: s.id, id: s.id, label: s.path || "/", country: s.country, device: s.device, secondsAgo: s.secondsAgo, fetchedAt }));
}

/**
 * Poll loop with an injectable clock so its lifecycle can be tested. Rules: runs `run` immediately on start, then every `intervalMs` after
 * the previous run finishes (never overlapping); does nothing while paused; when `canRun()` is false (tab hidden) it goes idle without a
 * pending timer and `wake()` resumes it; `stop()` clears everything for good.
 */
export function createPoller({ run, intervalMs = 30000, canRun = () => true, timers = { setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t) } }) {
  let timer = null;
  let stopped = true, paused = false, idle = false, busy = false;
  const clearTimer = () => { if (timer !== null) { timers.clearTimeout(timer); timer = null; } };
  const schedule = () => { clearTimer(); if (!stopped && !paused) timer = timers.setTimeout(tick, intervalMs); };
  async function tick() {
    timer = null;
    if (stopped || paused || busy) return;
    if (!canRun()) { idle = true; return; }
    idle = false;
    busy = true;
    try { await run(); } catch { /* run() reports its own errors; the loop keeps going */ } finally { busy = false; }
    schedule();
  }
  return {
    start() { if (!stopped) return; stopped = false; paused = false; return tick(); },
    stop() { stopped = true; idle = false; clearTimer(); },
    pause() { paused = true; clearTimer(); },
    resume() { if (stopped || !paused) return; paused = false; return tick(); },
    refresh() { if (stopped || busy) return; clearTimer(); return tick(); },
    /** Call when the tab becomes visible again. */
    wake() { if (!stopped && !paused && idle) return tick(); },
    get status() { return stopped ? "stopped" : paused ? "paused" : idle ? "idle" : "running"; },
    get pending() { return timer !== null; },
  };
}

// ---------------------------------------------------------------------------------------------------------------- shared pieces

const applyFilter = (dim, key) => update({ filters: { [dim]: toFilterValue(key) } });
/** Page and exit reports come from a roll-up that has no session columns: the API refuses them with filters, so they are fetched without. */
const hasFilters = (state) => Object.values(state.filters || {}).some((v) => v !== undefined && v !== "");

/** A breakdown table wired to the API: own sort, search and "Show more", errors with retry, rows apply a filter, "View visits" opens the drawer. */
function breakdownTable(state, o) {
  const dim = o.dim;
  const v = { sort: o.sort || "sessions", dir: o.dir || "desc", q: "", rows: [], total: 0, token: 0 };
  const filterable = isFilterDim(dim);
  const unfiltered = PAGE_DIMS.has(dim);
  // What this table sends to the API: page reports never carry the session filters.
  const qstate = unfiltered ? { ...state, filters: {} } : state;
  const errSlot = h("div", { class: "rt-err" });
  const cols = () => breakdownColumns(dim, { visitors: VISITOR_DIMS.has(dim) && !o.compact, compact: o.compact, firstLabel: o.firstLabel });
  const tbl = reportTable({
    caption: o.caption,
    description: o.description,
    columns: cols(),
    sort: v.sort,
    dir: v.dir,
    loading: true,
    versus: compareText(state) || "vs the previous period",
    visitorsReason: visitorsReason(dim, state.filters),
    notice: unfiltered && hasFilters(state) ? "Page reports ignore filters." : "",
    searchPlaceholder: o.searchPlaceholder || "Search",
    onSearch: o.search === false || o.compact ? undefined : (val) => { v.q = val.trim(); load(false); },
    onSort: (s) => { v.sort = s.sort; v.dir = s.dir; tbl.update({ sort: v.sort, dir: v.dir }); load(false); },
    onRowClick: filterable ? (row) => applyFilter(dim, row.key) : undefined,
    rowTitle: (row) => `Filter every report by ${row.label || "(none)"}`,
    onDrill: filterable ? (row) => openDrill({ dim, key: row.key, label: row.label }, state) : undefined,
    onLoadMore: () => load(true),
    activeKey: filterable && state.filters[dim] !== undefined ? fromFilterValue(state.filters[dim]) : undefined,
    exportReport: { state: qstate, report: exportReportFor(dim), dim },
    compact: o.compact,
    toolbar: o.toolbar,
    emptyText: o.emptyText,
    emptyHint: o.hint,
  });
  async function load(append) {
    const my = ++v.token;
    tbl.update({ loading: true, failed: false });
    errSlot.replaceChildren();
    try {
      const res = await fetchBreakdown(qstate, dim, { sort: v.sort, dir: v.dir, limit: PAGE_SIZE, offset: append ? v.rows.length : 0, ...(v.q ? { q: v.q } : {}) });
      if (my !== v.token) return;
      v.rows = append ? [...v.rows, ...res.rows] : res.rows;
      v.total = res.total;
      // The server may fall back to another sort (e.g. visitors when they are not available): show what it actually used.
      if (res.sort) { v.sort = res.sort; v.dir = res.dir || v.dir; }
      tbl.update({ rows: v.rows, total: res.total, currency: res.currency, columns: cols(), loading: false, failed: false, sort: v.sort, dir: v.dir });
      if (o.onData) o.onData(res, !append && !v.q && v.sort === (o.sort || "sessions") && v.dir === (o.dir || "desc"));
    } catch (err) {
      if (my !== v.token) return;
      tbl.update({ loading: false, failed: !append });
      if (append) throw err; // the table's own "Show more" handler reports it as a toast and keeps the rows
      errSlot.replaceChildren(errorBox(err, () => load(false)));
    }
  }
  load(false);
  return h("div", { class: "ar-block" }, errSlot, tbl);
}

/** A titled panel that holds a mix bar; filled once the first (default-sorted) table response arrives. */
function mixPanel({ title, description, slots, unit, state, dim }) {
  const body = h("div", { class: "mix-host" }, h("div", { class: "mix-skel", "aria-hidden": "true" }));
  const el = h("section", { class: "pn ar-mix", "aria-label": title }, h("div", { class: "ar-ph" }, h("h2", { class: "rt-title" }, title), description && h("p", { class: "rt-desc mu" }, description)), body);
  el.paint = (res) => {
    const items = mixItems(res.rows, slots);
    body.replaceChildren(items.length
      ? mixBar({ items, title, unit, activeKey: state.filters[dim] === undefined ? undefined : fromFilterValue(state.filters[dim]), onPick: (it) => applyFilter(dim, it.key) })
      : h("p", { class: "mu ar-pad" }, "No sessions in this period."));
  };
  return el;
}

// ---------------------------------------------------------------------------------------------------------------- tabs

function acquisitionTab(state) {
  const mix = mixPanel({ title: "Channel mix", description: "Share of sessions by how people arrived. Select a channel to filter every report.", slots: CHANNEL_SLOT, unit: "sessions", state, dim: "channel" });
  return [
    mix,
    breakdownTable(state, { dim: "channel", caption: "Channels", description: "Direct, search, social, email, paid and referral traffic.", search: false, hint: TRACKING_HINT, emptyText: "No sessions in this period", onData: (res, isDefault) => isDefault && mix.paint(res) }),
    breakdownTable(state, { dim: "source", caption: "Sources", description: "The site or app that sent the visit: a search engine, a social network, another website.", searchPlaceholder: "Search sources", emptyText: "No sources in this period" }),
    breakdownTable(state, { dim: "campaign", caption: "Campaigns", description: "Visits from links tagged with utm_campaign.", searchPlaceholder: "Search campaigns", emptyText: "No tagged campaigns in this period", hint: "Add utm_source, utm_medium and utm_campaign to the links you share, and campaigns will appear here." }),
  ];
}

function audienceTab(state) {
  const regionsHost = h("div", { class: "ar-block" });
  const country = state.filters.country;
  let regionsOn = Boolean(country);
  let regionsBuilt = false;
  const buildRegions = () => {
    if (regionsBuilt) return;
    regionsBuilt = true;
    regionsHost.append(breakdownTable(state, { dim: "region", caption: country ? `Regions in ${countryName(country)}` : "Regions", description: "States, provinces and counties, as reported by the visitor's network.", searchPlaceholder: "Search regions", emptyText: "No regions in this period" }));
  };
  let toggle = null;
  if (!country) {
    toggle = h("button", { type: "button", class: "b", "aria-pressed": "false", onclick: () => {
      regionsOn = !regionsOn;
      toggle.setAttribute("aria-pressed", String(regionsOn));
      toggle.textContent = regionsOn ? "Hide regions" : "Show regions";
      regionsHost.hidden = !regionsOn;
      if (regionsOn) buildRegions();
    } }, "Show regions");
  }
  regionsHost.hidden = !regionsOn;
  if (regionsOn) buildRegions();
  return [
    breakdownTable(state, { dim: "country", caption: "Countries", description: "Where visits came from. Visitors are counted per day, so one person on two days counts twice.", searchPlaceholder: "Search countries", toolbar: toggle, hint: TRACKING_HINT, emptyText: "No visits in this period" }),
    regionsHost,
  ];
}

function behaviourTab(state) {
  return [
    breakdownTable(state, { dim: "page", sort: "views", caption: "Top pages", description: "Every page viewed, with how often visits started or ended there.", searchPlaceholder: "Search pages", hint: TRACKING_HINT, emptyText: "No page views in this period" }),
    breakdownTable(state, { dim: "landing", caption: "Landing pages", description: "The first page of a visit, with how well those visits held attention and converted.", searchPlaceholder: "Search landing pages", emptyText: "No landing pages in this period" }),
    breakdownTable(state, { dim: "exit", sort: "exits", caption: "Exit pages", description: "The last page of a visit. A high exit rate on a checkout page is worth a look; on a thank-you page it is expected.", searchPlaceholder: "Search exit pages", emptyText: "No exits in this period" }),
  ];
}

function technologyTab(state) {
  const mix = mixPanel({ title: "Device split", description: "Share of sessions by device type. Select one to filter every report.", slots: DEVICE_SLOT, unit: "sessions", state, dim: "device" });
  const compact = (dim, caption, description) => breakdownTable(state, { dim, compact: true, caption, description, search: false, emptyText: `No ${caption.toLowerCase()} in this period`, onData: dim === "device" ? (res, isDefault) => isDefault && mix.paint(res) : undefined });
  return [
    mix,
    // two columns of tables (not a grid) so the short device table and the OS table stack beside the tall browser table without a gap
    h("div", { class: "ar-cols" },
      h("div", { class: "ar-col" }, compact("device", "Devices", "Desktop, mobile and tablet."), compact("os", "Operating systems", "Windows, macOS, iOS, Android and so on.")),
      h("div", { class: "ar-col" }, compact("browser", "Browsers", "From the browser's own name."))),
  ];
}

// ---- funnel

function funnelTab(state) {
  const host = h("div", { class: "ar-block" }, h("div", { class: "ar-load" }, spinner("Loading the funnel…")));
  const versus = compareText(state) || "vs the previous period";
  async function load() {
    host.replaceChildren(h("div", { class: "ar-load" }, spinner("Loading the funnel…")));
    let res;
    try { res = await fetchFunnel(state); } catch (err) { host.replaceChildren(errorBox(err, load)); return; }
    const m = funnelModel(res);
    if (m.empty) {
      host.replaceChildren(h("section", { class: "pn ar-fn" }, h("div", { class: "ar-ph" }, h("h2", { class: "rt-title" }, "Funnel")), emptyState("No sessions in this period", TRACKING_HINT)));
      return;
    }
    const last = m.rows[m.rows.length - 1];
    const chart = funnelChart(m, { versus });
    const tbl = funnelTable(m, versus);
    tbl.hidden = true;
    const toggle = h("button", { type: "button", class: "b", "aria-pressed": "false", onclick: () => {
      const on = toggle.getAttribute("aria-pressed") !== "true";
      toggle.setAttribute("aria-pressed", String(on));
      toggle.textContent = on ? "View as funnel" : "View as table";
      tbl.hidden = !on; chart.hidden = on;
    } }, "View as table");
    const exportBtn = button("Export CSV", { icon: "download", onClick: asyncClick(async () => toast(exportToast(await exportCsv(state, "funnel")))) });
    host.replaceChildren(h("section", { class: "pn ar-fn" },
      h("header", { class: "rt-head" }, h("div", { class: "rt-ttl" }, h("h2", { class: "rt-title" }, "Funnel"), h("p", { class: "rt-desc mu" }, "How many sessions reached each stage of buying. Stages are saved per visit, so a step can exceed the one before it.")), h("div", { class: "rt-tools" }, toggle, exportBtn)),
      h("div", { class: "fn-hero" },
        h("div", { class: "fn-big" }, h("b", { class: "fn-big-v" }, fmtPct(m.overall, m.overall !== null && m.overall < 0.1 ? 2 : 1)), h("span", { class: "fn-big-l" }, last.id === "order" ? "of sessions ended in an order" : `of sessions reached \u201c${last.label}\u201d`)),
        h("div", { class: "fn-facts" },
          m.overallDelta && h("p", null, deltaNode(m.overallDelta, versus), " ", h("span", { class: "mu" }, versus)),
          m.biggest && h("p", null, "Biggest drop: ", h("strong", null, `before “${m.biggest.label}”`), h("span", { class: "mu" }, ` · ${dropoffText(m.biggest)}`)),
          res.sampled && h("p", { class: "mu" }, badge("Sampled", "y"), " Counts are estimates."))),
      chart, tbl));
  }
  load();
  return [host];
}

// ---- live

function liveTab(state) {
  const root = h("div", { class: "lv" });
  const born = Date.now();
  let attached = false;
  let fetchedAt = 0;
  let lastError = null;
  let tableView = false;

  const big = h("b", { class: "lv-big", "aria-live": "polite" }, DASH);
  const sub = h("span", { class: "lv-sub mu" }, "Active in the last 5 minutes");
  const dot = h("i", { class: "lv-dot", "aria-hidden": "true" });
  const status = h("p", { class: "lv-status mu", role: "status" }, "Loading…");
  const chartHost = h("div", { class: "lv-chart" });
  const errSlot = h("div");
  const pagesHost = h("div");
  const countriesHost = h("div");

  const sessionsTbl = reportTable({
    caption: "Active now",
    description: "Visits with activity in the last 5 minutes. Select one to see its journey.",
    columns: [
      { key: "label", label: "Page", type: "name", path: true, align: "left" },
      { key: "country", label: "Country", align: "left", render: (r) => h("span", null, r.country ? countryName(r.country) : DASH) },
      { key: "device", label: "Device", align: "left", render: (r) => h("span", null, r.device ? r.device.charAt(0).toUpperCase() + r.device.slice(1) : DASH) },
      { key: "secondsAgo", label: "Last seen", align: "right", render: (r) => h("span", { class: "lv-ago num", dataset: { s: r.secondsAgo, at: r.fetchedAt } }, liveAgo(r.secondsAgo)) },
    ],
    rows: [],
    loading: true,
    onRowClick: (row) => openSession(row.id),
    rowTitle: () => "Open this visit",
    emptyText: "No one is on the site right now",
    emptyHint: "Open your store in another tab to see yourself appear here. Your own visits are not counted if you have used /?analytics=ignore in this browser.",
    skeletonRows: 4,
  });

  const pauseBtn = h("button", { type: "button", class: "b", onclick: () => {
    if (poller.status === "paused") { poller.resume(); } else { poller.pause(); }
    paintControls();
  } }, "Pause updates");
  const refreshBtn = h("button", { type: "button", class: "b", onclick: () => poller.refresh() }, "Refresh now");

  function paintControls() {
    const paused = poller.status === "paused";
    pauseBtn.textContent = paused ? "Resume updates" : "Pause updates";
    root.classList.toggle("is-paused", paused);
    paintStatus();
  }
  function paintStatus() {
    if (!fetchedAt) return;
    const age = Math.round((Date.now() - fetchedAt) / 1000);
    const paused = poller.status === "paused";
    status.textContent = lastError
      ? `Couldn’t refresh (${lastError}). Showing data from ${liveAgo(age)}.`
      : paused ? `Paused. Last updated ${liveAgo(age)}.` : `Updated ${liveAgo(age)}. Refreshes every 30 seconds while this tab is open.`;
  }

  function paint(res) {
    fetchedAt = Date.now();
    lastError = null;
    big.textContent = number(res.activeVisitors);
    sub.textContent = `${res.activeVisitors === 1 ? "person" : "people"} on the site, active in the last ${res.windowMinutes || 5} minutes`;
    chartHost.replaceChildren(minuteBars(res.perMinute, { table: tableView, onToggle: (on) => { tableView = on; } }));
    sessionsTbl.update({ rows: liveRows(res, fetchedAt), total: (res.activeSessions || []).length, loading: false });
    pagesHost.replaceChildren(rankList({ items: (res.topPages || []).map((p) => ({ label: p.path, value: p.visitors })), empty: "No page activity in the last 5 minutes." }));
    countriesHost.replaceChildren(rankList({ items: (res.topCountries || []).map((c) => ({ label: c.country ? countryName(c.country) : DASH, value: c.visitors })), empty: "No visitors in the last 5 minutes." }));
    paintStatus();
  }

  let ticker = null;
  const onLivePath = () => current().path.startsWith("/analytics");
  // The node is created before the shell attaches it, so "not connected yet" is normal for a moment; after it has been attached once,
  // disconnection (tab switch, filter re-render) or leaving Analytics means this view is dead and every timer must go.
  const alive = () => {
    if (root.isConnected) attached = true;
    if (attached) return root.isConnected && onLivePath();
    return Date.now() - born < 10000;
  };
  const onVisible = () => { if (document.visibilityState === "visible") poller.wake(); };
  function teardown() {
    poller.stop();
    clearInterval(ticker);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("hashchange", onHash);
  }
  function onHash() { if (!alive()) teardown(); }

  const poller = createPoller({
    intervalMs: 30000,
    canRun: () => document.visibilityState !== "hidden" && alive(),
    run: async () => {
      if (!alive()) { teardown(); return; }
      try { paint(await fetchRealtime()); } catch (err) {
        lastError = err.message || "network error";
        // Before the first success there is nothing to keep showing, so say so prominently; afterwards the stale data stays with a note.
        if (!fetchedAt) errSlot.replaceChildren(errorBox(err, () => { errSlot.replaceChildren(); poller.refresh(); }));
        else paintStatus();
        return;
      }
      errSlot.replaceChildren();
    },
  });

  function mount() {
    root.append(
      errSlot,
      h("section", { class: "pn lv-hero" },
        h("div", { class: "lv-now" }, h("div", { class: "lv-num" }, dot, big), sub),
        h("div", { class: "lv-plot" }, h("h2", { class: "rt-title" }, "Page views per minute"), chartHost)),
      h("div", { class: "lv-bar" }, status, h("div", { class: "lv-ctl" }, pauseBtn, refreshBtn)),
      h("div", { class: "lv-grid" },
        sessionsTbl,
        h("div", { class: "lv-side" },
          h("section", { class: "pn lv-card" }, h("h2", { class: "rt-title" }, "Top pages now"), pagesHost),
          h("section", { class: "pn lv-card" }, h("h2", { class: "rt-title" }, "Top countries now"), countriesHost))));
  }
  mount();
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("hashchange", onHash);
  // Keep "12s ago" honest between polls with one cheap 1 s timer; the same tick is what notices the view was removed.
  ticker = setInterval(() => {
    if (!alive()) { teardown(); return; }
    const now = Date.now();
    root.querySelectorAll(".lv-ago").forEach((el) => { el.textContent = liveAgo(Number(el.dataset.s) + (now - Number(el.dataset.at)) / 1000); });
    paintStatus();
  }, 1000);
  poller.start();
  return [root];
}

// ---------------------------------------------------------------------------------------------------------------- entry point

/**
 * The shared filter bar is sticky, so a table header that sticks at top:0 would slide under it. Measure the bar (it wraps on narrow screens,
 * so its height varies) and expose it as --rp-sticky-top for the table headers; stops observing once this tab is no longer in the page.
 */
function trackStickyBar(root) {
  if (typeof ResizeObserver === "undefined" || typeof requestAnimationFrame === "undefined") return;
  requestAnimationFrame(() => {
    if (!root.isConnected) return;
    const bar = document.querySelector(".an-bar-host");
    const sync = () => root.style.setProperty("--rp-sticky-top", `${bar ? bar.offsetHeight : 0}px`);
    sync();
    if (!bar) return;
    const ro = new ResizeObserver(() => { if (root.isConnected) sync(); else ro.disconnect(); });
    ro.observe(bar);
  });
}

let deepLinkDone = "";
export async function reportTab(tab, state, { rerender } = {}) {
  const root = h("div", { class: `ar ar-${tab}` });
  const build = { acquisition: acquisitionTab, audience: audienceTab, behaviour: behaviourTab, technology: technologyTab, funnel: funnelTab, live: liveTab }[tab];
  if (!build) {
    root.append(emptyState("Unknown report", `There is no "${tab}" report.`));
    return root;
  }
  root.append(...build(state, { rerender }));
  trackStickyBar(root);
  // ?visit=<id> opens that visit's journey (shareable link); once per id so closing the drawer is not undone by a re-render.
  const visit = current().query.get("visit");
  if (visit && visit !== deepLinkDone) { deepLinkDone = visit; queueMicrotask(() => openSession(visit)); }
  if (!visit) deepLinkDone = "";
  return root;
}
