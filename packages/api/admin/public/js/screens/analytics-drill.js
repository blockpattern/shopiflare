// Drill-down for Analytics: a dialog showing one segment (e.g. "Country: Australia") with its headline numbers, trend and most
// recent visits, and the journey of a single visit as a vertical timeline.
//
//   openDrill({ dim, key, label }, state)   segment panel
//   openSession(id)                         one visit (from a visits list, the Live tab, or a ?visit=<id> deep link)
//
// Built on the shared modal() from lib/ui.js (focus trap, Escape, focus restored on close) the same dialog every other screen uses. Only one exists at a
// time: opening a visit from inside a segment swaps the content and offers "Back", instead of stacking a second dialog (two stacked modals
// would both react to Escape because modal() listens on the document).
import { h } from "../lib/h.js";
import { number } from "../lib/format.js";
import { setQuery } from "../lib/router.js";
import { badge, button, errorBox, modal, spinner } from "../lib/ui.js";
import { fetchSession, fetchSessions, fetchSummary } from "./analytics-api.js";
import { FILTER_LABELS, compareText, update } from "./analytics-state.js";
import { DASH, deltaNode, deltaOf, fmtDuration, fmtInt, fmtMoney, fmtPct, visitorsReason } from "./analytics-table.js";
import { METRICS, trendChart } from "./analytics-viz.js";
import { countryName } from "./orders-model.js";

// ---------------------------------------------------------------------------------------------------------------- pure helpers

/** "just now", "5 min ago", "3 h ago", "2 d ago", else a short date. */
export function agoText(ms, now = Date.now()) {
  if (ms === null || ms === undefined) return DASH;
  const sec = Math.max(0, Math.round((now - ms) / 1000));
  if (sec < 45) return "just now";
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  if (sec < 86400 * 14) return `${Math.round(sec / 86400)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
/** Offset from the start of the visit: "0:00", "+0:42", "+12:03". */
export function offsetText(ms) {
  if (!ms || ms < 1000) return "0:00";
  const s = Math.round(ms / 1000);
  return `+${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export const CHANNEL_LABEL = { direct: "Direct", organic_search: "Organic search", paid: "Paid", social: "Social", email: "Email", referral: "Referral", other: "Other" };
export const channelLabel = (c) => CHANNEL_LABEL[c] || (c ? String(c).replace(/_/g, " ") : "Direct");

/** GET /sessions answers exactly { sessions, nextCursor }; the cursor is opaque and is passed back unchanged as `cursor`. */
export function parseSessionPage(res) {
  return { items: (res && res.sessions) || [], next: (res && res.nextCursor) || null };
}

/** One sentence on how the visit began. */
export function arrivalText(d) {
  const ch = channelLabel(d.channel);
  if (d.campaign) return { title: `Campaign: ${d.campaign}`, detail: [d.medium && `Medium: ${d.medium}`, d.referrerHost && `via ${d.referrerHost}`, `Channel: ${ch}`].filter(Boolean).join(" · ") };
  if (d.referrerHost) return { title: `Arrived from ${d.referrerHost}`, detail: `Channel: ${ch}` };
  if (d.source && d.channel !== "direct") return { title: `Arrived from ${d.source}`, detail: `Channel: ${ch}` };
  return { title: "Arrived directly", detail: "No referrer, so the visit is counted as direct" };
}

/**
 * Groups a visit into: how it began, the pages in order (with time since start and time spent before the next page), and what happened
 * during the visit. Cart, checkout and order are saved per visit, not per page, so they are shown as a separate group instead of being
 * placed at an invented moment.
 */
export function timelineOf(d) {
  // startedAt and every page's `t` are unix milliseconds (ingest stores Date.now() for both), so a page's offset is a plain difference.
  const startMs = Number(d.startedAt) || 0;
  const arrive = { kind: "arrive", atMs: startMs, offsetMs: 0, ...arrivalText(d) };
  const pages = (d.pages || []).map((p) => ({ kind: "page", path: p.path, atMs: Number(p.t) || startMs }));
  pages.forEach((p, i) => {
    p.offsetMs = Math.max(0, p.atMs - startMs);
    p.dwellMs = i < pages.length - 1 ? Math.max(0, pages[i + 1].atMs - p.atMs) : null;
    p.entry = i === 0;
    p.exit = i === pages.length - 1;
  });
  const outcomes = [];
  if (d.cartAdded) outcomes.push({ kind: "cart", title: "Added to cart" });
  if (d.checkoutStarted) outcomes.push({ kind: "checkout", title: "Started checkout" });
  if (d.orderId) outcomes.push({ kind: "order", title: "Placed an order", orderId: d.orderId, revenueMinor: d.revenueMinor, currency: d.currency });
  return { startMs, arrive, pages, outcomes };
}

/** Summary line under a visit in the list: "Mobile · Safari · Organic search · Australia". */
export function visitMeta(v) {
  return [cap(v.device), v.browser, channelLabel(v.channel), v.country ? countryName(v.country) : ""].filter(Boolean).join(" · ");
}
const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : "");

/** A blank value comes back from the API as key '' but is filtered on with the literal "(none)" (an empty filter value means "no filter"). */
export const toFilterValue = (key) => (key === "" ? "(none)" : key);
export const fromFilterValue = (value) => (value === "(none)" ? "" : value);

/** State for a segment: the current filters plus this segment. */
export const segmentState = (state, dim, key) => ({ ...state, filters: { ...state.filters, [dim]: toFilterValue(key) } });

// ---------------------------------------------------------------------------------------------------------------- drawer shell

let dr = null; // { m, host, titleEl, view, stack }

function ensureDrawer(title) {
  if (dr) return dr;
  const host = h("div", { class: "dr-host" });
  const m = modal({ title, body: host, onClose: () => { dr = null; setQuery({ visit: null }); } });
  m.el.classList.add("dr");
  dr = { m, host, titleEl: m.el.querySelector("h2"), view: null, stack: [] };
  return dr;
}
function setView(view) {
  const d = dr;
  d.view = view;
  d.titleEl.textContent = view.title;
  d.m.el.setAttribute("aria-label", view.title);
  d.host.replaceChildren(view.node);
  d.m.el.querySelector(".modal-b").scrollTop = 0;
}
const alive = (view) => dr && dr.view === view;

// ---------------------------------------------------------------------------------------------------------------- segment drill-down

const TREND_METRICS = ["sessions", "pageviews", "orders", "revenueMinor"];

export function openDrill({ dim, key, label }, state) {
  const dstate = segmentState(state, dim, key);
  const text = label === "" || label === undefined || label === null ? "(none)" : String(label);
  const heading = FILTER_LABELS[dim] || dim;
  const d = ensureDrawer(heading);
  d.stack = [];
  const node = h("div", { class: "dr-view" });
  const view = { title: heading, node, state: dstate, dim, key, label: text };
  setView(view);
  buildSegment(view, state);
}

async function buildSegment(view, state) {
  const { dim, key, label, state: dstate, node } = view;
  node.replaceChildren(h("div", { class: "dr-skel" }, spinner("Loading this segment…")));
  let sum;
  try { sum = await fetchSummary(dstate); } catch (err) {
    if (!alive(view)) return;
    node.replaceChildren(errorBox(err, () => buildSegment(view, state)));
    return;
  }
  if (!alive(view)) return;
  const cur = sum.currency;
  const t = sum.totals, p = sum.previous;
  const versus = compareText(dstate) || "vs the previous period";

  const head = h("header", { class: "dr-head" },
    h("h3", { class: "dr-name" }, label),
    h("p", { class: "mu" }, `${rangeText(sum.range)}${sum.sampled ? " · Sampled: counts are estimates" : ""}`),
    h("div", { class: "dr-actions" }, button("Filter the report by this", { onClick: () => { update({ filters: { [dim]: toFilterValue(key) } }); dr && dr.m.close(); } })));

  const metric = (lab, value, d, tip) => h("div", { class: "dr-m", title: tip }, h("span", { class: "dr-m-l" }, lab), h("b", { class: "dr-m-v" }, value), d ? h("span", { class: "dr-m-d" }, deltaNode(d, versus)) : h("span", { class: "dr-m-d" }));
  const metrics = h("div", { class: "dr-metrics" },
    metric("Sessions", fmtInt(t.sessions), p && deltaOf("relative", t.sessions, p.sessions)),
    metric("Visitors", fmtInt(t.visitors), p && deltaOf("relative", t.visitors, p.visitors), t.visitors === null || t.visitors === undefined ? visitorsReason("country", dstate.filters) : "Distinct visitors per day, added up over the range."),
    metric("Conversion rate", fmtPct(t.conversionRate), p && deltaOf("points", t.conversionRate, p.conversionRate)),
    metric("Bounce rate", fmtPct(t.bounceRate), null),
    metric("Avg. time on site", fmtDuration(t.avgDurationMs), null),
    metric("Revenue", fmtMoney(t.revenueMinor, cur), p && deltaOf("relative", t.revenueMinor, p.revenueMinor)));

  // trend with a small metric switch (segmented buttons, not tabs: it changes the plot, not the page)
  const chartBox = h("div", { class: "dr-chart" });
  let metricId = "sessions";
  const sg = h("div", { class: "sg", role: "group", "aria-label": "Trend metric" });
  const paintChart = () => {
    chartBox.replaceChildren(trendChart({ series: sum.series, previousSeries: sum.previousSeries, metric: metricId, currency: cur, granularity: sum.granularity, label: METRICS[metricId].label, height: 190 }));
    [...sg.children].forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m === metricId)));
  };
  TREND_METRICS.forEach((m) => sg.append(h("button", { type: "button", class: "sg-b", dataset: { m }, "aria-pressed": String(m === metricId), onclick: () => { metricId = m; paintChart(); } }, METRICS[m].label)));
  paintChart();

  const list = h("ul", { class: "dr-visits" });
  const more = h("div", { class: "dr-more" });
  const visitsHead = h("h4", { class: "dr-h" }, "Recent visits");
  const section = h("section", { class: "dr-sec", "aria-label": "Recent visits" }, visitsHead, list, more);
  let cursor = null;
  const loadVisits = async (first) => {
    more.replaceChildren(first ? h("p", { class: "mu ar-pad" }, "Loading visits…") : "");
    try {
      const res = await fetchSessions(dstate, { limit: 20, ...(cursor ? { cursor } : {}) });
      if (!alive(view)) return;
      const page = parseSessionPage(res);
      for (const v of page.items) list.append(h("li", null, visitRow(v, cur, (btn) => showSession(v.id, view, btn))));
      cursor = page.next;
      if (!list.children.length) more.replaceChildren(h("p", { class: "mu ar-pad" }, "No individual visits are kept for this period (visits are stored for 180 days)."));
      else more.replaceChildren(cursor ? button("Load more visits", { onClick: (e) => { e.currentTarget.disabled = true; return loadVisits(false); } }) : null);
    } catch (err) {
      if (!alive(view)) return;
      more.replaceChildren(errorBox(err, () => loadVisits(first)));
    }
  };

  node.replaceChildren(head, metrics, h("section", { class: "dr-sec", "aria-label": "Trend" }, h("div", { class: "dr-sec-h" }, h("h4", { class: "dr-h" }, "Trend"), sg), chartBox), section);
  loadVisits(true);
}

function rangeText(r) {
  if (!r) return "";
  const f = (s) => new Date(`${s}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  return r.from === r.to ? f(r.from) : `${f(r.from)} to ${f(r.to)} · ${number(r.days)} days`;
}

/** One visit in a list: entry page, a line of context, and on the right how long it lasted and whether it ended in an order. */
export function visitRow(v, currency, onOpen) {
  const ms = Number(v.startedAt);
  const b = h("button", { type: "button", class: "dr-visit", onclick: () => onOpen(b) },
    h("span", { class: "dr-v-main" },
      h("span", { class: "dr-v-path", title: v.entryPath }, v.entryPath || "/"),
      h("span", { class: "dr-v-meta mu" }, `${agoText(ms)} · ${visitMeta(v)}`)),
    h("span", { class: "dr-v-side" },
      v.orderId ? badge(`Order ${fmtMoney(v.revenueMinor, v.currency || currency)}`, "g") : null,
      h("span", { class: "dr-v-stats mu" }, `${number(v.pageviews)} ${v.pageviews === 1 ? "page" : "pages"} · ${fmtDuration(v.durationMs)}`)));
  return b;
}

// ---------------------------------------------------------------------------------------------------------------- one visit

function showSession(id, fromView, trigger) {
  const d = dr;
  d.stack.push({ view: fromView, trigger });
  buildSession(id, d, true);
}

/** Opens a visit in the drawer (replacing a segment view if one is open, with a Back button to return to it). */
export function openSession(id, opts = {}) {
  const d = ensureDrawer("Visit");
  if (!d.view) d.stack = [];
  buildSession(id, d, d.stack.length > 0, opts);
}

function buildSession(id, d, canGoBack) {
  const node = h("div", { class: "dr-view" }, h("div", { class: "dr-skel" }, spinner("Loading this visit…")));
  const view = { title: "Visit", node, id };
  setView(view);
  setQuery({ visit: id });
  const backLabel = canGoBack && d.stack.length ? `Back to ${d.stack[d.stack.length - 1].view.label || d.stack[d.stack.length - 1].view.title}` : "Back";
  const back = () => {
    const prev = d.stack.pop();
    if (!prev) return;
    setQuery({ visit: null });
    setView(prev.view);
    if (prev.trigger && prev.trigger.isConnected) prev.trigger.focus();
  };
  fetchSession(id).then((detail) => {
    if (!alive(view)) return;
    view.title = visitTitle(detail);
    d.titleEl.textContent = view.title;
    d.m.el.setAttribute("aria-label", view.title);
    node.replaceChildren(...sessionBody(detail, canGoBack ? back : null, backLabel));
  }, (err) => {
    if (!alive(view)) return;
    node.replaceChildren(canGoBack ? button(backLabel, { onClick: back }) : null, errorBox(err.status === 404 ? { message: "This visit is no longer stored. Individual visits are kept for 180 days." } : err, () => buildSession(id, d, canGoBack)));
  });
}

const visitTitle = (d) => `${d.country ? countryName(d.country) : "Visit"}${d.device ? ` · ${cap(d.device)}` : ""}`;

function sessionBody(d, back, backLabel) {
  const tl = timelineOf(d);
  const when = tl.startMs ? new Date(tl.startMs).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : DASH;
  const kv = (k, v) => (v === undefined || v === null || v === "" ? null : [h("dt", null, k), h("dd", null, v)]);
  const where = [d.region, d.country && countryName(d.country)].filter(Boolean).join(", ");
  const facts = h("dl", { class: "dr-kv" },
    kv("Started", when), kv("Time on site", fmtDuration(d.durationMs)), kv("Pages viewed", fmtInt(d.pageviews)),
    kv("Location", where), kv("Device", cap(d.device)), kv("Browser", d.browser), kv("Operating system", d.os),
    kv("Screen", d.screen), kv("Language", d.language), kv("Channel", channelLabel(d.channel)), kv("Source", d.source), kv("Campaign", d.campaign));

  const rows = [];
  rows.push(h("li", { class: "jr-i arrive" }, h("span", { class: "jr-t" }, "0:00"), h("span", { class: "jr-dot", "aria-hidden": "true" }), h("div", { class: "jr-c" }, h("strong", null, tl.arrive.title), h("p", { class: "mu" }, tl.arrive.detail))));
  for (const p of tl.pages) {
    rows.push(h("li", { class: "jr-i page" }, h("span", { class: "jr-t", title: new Date(p.atMs).toLocaleTimeString() }, offsetText(p.offsetMs)), h("span", { class: "jr-dot", "aria-hidden": "true" }),
      h("div", { class: "jr-c" }, h("span", { class: "jr-path", title: p.path }, p.path),
        h("p", { class: "mu" }, [p.entry && "Entry page", p.exit && tl.pages.length > 1 && "Exit page", p.dwellMs !== null && `${fmtDuration(p.dwellMs)} until the next page`].filter(Boolean).join(" · ") || (p.exit && tl.pages.length === 1 ? "Entry and exit page" : "")))));
  }
  if (!tl.pages.length) rows.push(h("li", { class: "jr-i page" }, h("span", { class: "jr-t" }, ""), h("span", { class: "jr-dot", "aria-hidden": "true" }), h("div", { class: "jr-c mu" }, "No pages were recorded for this visit.")));
  const timeline = h("ol", { class: "jr" }, rows);

  const outcome = tl.outcomes.length
    ? h("section", { class: "dr-sec", "aria-label": "What happened" }, h("h4", { class: "dr-h" }, "What happened"),
      h("ul", { class: "jr-out" }, tl.outcomes.map((o) => h("li", { class: `jr-o ${o.kind}` }, h("span", { class: "jr-dot", "aria-hidden": "true" }),
        h("span", null, h("strong", null, o.title), o.kind === "order" && o.revenueMinor ? ` · ${fmtMoney(o.revenueMinor, o.currency)}` : "")))),
      h("p", { class: "mu dr-note" }, "Cart, checkout and order are saved for the whole visit, not for a single page."))
    : null;

  return [
    back && button(backLabel, { class: "dr-back-b", onClick: back }),
    d.orderId ? h("div", { class: "dr-order" }, badge("Order placed", "g"), h("b", { class: "dr-order-v" }, fmtMoney(d.revenueMinor, d.currency))) : null,
    h("section", { class: "dr-sec", "aria-label": "Visit details" }, facts),
    h("section", { class: "dr-sec", "aria-label": "Journey" }, h("h4", { class: "dr-h" }, "Journey"), timeline),
    outcome,
  ];
}
