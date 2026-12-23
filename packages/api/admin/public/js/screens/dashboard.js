// Dashboard (board: Main, one store). KPIs, 30-day revenue chart with a text alternative, call-outs, recent orders, webhook health, setup checklist.
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { money, number, relative } from "../lib/format.js";
import { navigate, route } from "../lib/router.js";
import { state } from "../lib/state.js";
import { badge, codeChip, select, statTile } from "../lib/ui.js";
import { deltaBadge, sparkline } from "../lib/charts.js";
import { currencySymbols, fetchDashboard } from "./orders-api.js";
import { movedCard, setupCard } from "./onboarding.js";
import { setupPlace, AREA_NAMES, PERIODS, attentionHref, attentionItems, barGeometry, chartSummary, dailySeries, kpiDelta, periodStats, shortDay, webhookState } from "./dashboard-model.js";
import { emitBadges, errorState, fulfilmentBadgeEl, orderLink, pageSub, reviewBadgeEl, svgEl, totalOf } from "./orders-ui.js";
import { listDate } from "./orders-model.js";


const ATTENTION_TONES = { orders_to_fulfil: "bl", orders_need_review: "y", rates_stale: "y", unconfirmed_products: "r", stock_low: "y", inbox_new: "bl", dsers_orders_to_send: "bl", dsers_orders_waiting: "bl", dsers_variants_to_send: "y", dsers_products_attention: "y" };

function pickCurrency(dash) {
  const want = state.store && state.store.defaultCurrency;
  if (want && dash.currencies.includes(want)) return want;
  // Otherwise the currency with the most 30-day revenue, then the first one we know.
  const best = Object.entries(dash.periods.days30).sort((a, b) => b[1].revenueMinor - a[1].revenueMinor)[0];
  return (best && best[0]) || dash.currencies[0] || want || "";
}

/** Delta line under a figure: the shared badge plus what it is measured against. Nothing when there is no earlier period to compare. */
const deltaFoot = (d, prevLabel, format) => (d ? [deltaBadge(d.cur, d.prev, { format, compareText: `vs ${prevLabel}` }), h("span", { class: "mu" }, `vs ${prevLabel}`)] : undefined);
const trend = (values) => sparkline({ values, color: "var(--ch-1)" });

/** 30-day revenue bars. The SVG is for sighted users; it carries a text summary and a hidden data table for everyone else. */
function revenueChart(rows, symbol, currency) {
  const { bars, ticks } = barGeometry(rows);
  const fmt = (m) => money(m, symbol);
  const summary = chartSummary(rows, currency, fmt);
  const mid = rows[Math.floor(rows.length / 2)];
  const svg = svgEl("svg", { class: "chart", viewBox: "0 0 920 256", role: "img", "aria-label": summary },
    ticks.flatMap((t) => [
      svgEl("line", { x1: 0, x2: 860, y1: t.y, y2: t.y, class: "grid-l" }),
      svgEl("text", { x: 868, y: t.y + 4 }, fmt(t.minor).replace(/\.00$/, "")),
    ]),
    bars.map((b) => svgEl("rect", { x: b.x, y: b.y, width: b.w, height: Math.max(b.h, 0), rx: 2, class: "bar-r" }, svgEl("title", {}, `${shortDay(b.day)}: ${fmt(rows.find((r) => r.day === b.day).revenueMinor)}`))),
    svgEl("text", { x: 0, y: 248 }, shortDay(rows[0].day)),
    svgEl("text", { x: 416, y: 248 }, shortDay(mid.day)),
    svgEl("text", { x: 834, y: 248 }, shortDay(rows[rows.length - 1].day)),
  );
  const table = h("table", { class: "sr" }, h("caption", null, `Daily revenue in ${currency}`), h("thead", null, h("tr", null, h("th", { scope: "col" }, "Day"), h("th", { scope: "col" }, "Orders"), h("th", { scope: "col" }, "Revenue"))),
    h("tbody", null, rows.map((r) => h("tr", null, h("th", { scope: "row" }, shortDay(r.day)), h("td", null, String(r.orders)), h("td", null, fmt(r.revenueMinor))))));
  return h("div", null, svg, table);
}

function attentionPanel(dash) {
  const rows = attentionItems(dash).map((a) => {
    const href = attentionHref(a);
    const inner = [badge(String(a.count), ATTENTION_TONES[a.key] ?? ""), h("span", { class: "att-l" }, a.label), AREA_NAMES[a.area] && h("span", { class: "att-t" }, AREA_NAMES[a.area])];
    return href ? h("a", { class: "att", href }, inner) : h("div", { class: "att" }, inner);
  });
  if (dash.webhook && webhookState(dash.webhook).tone === "r") rows.push(h("a", { class: "att", href: "#/settings/checkout?at=stripe" }, badge("!", "r"), h("span", { class: "att-l" }, "Payment webhook signing secret is missing"), h("span", { class: "att-t" }, "Settings")));
  return h("section", { class: "pn", "aria-labelledby": "att-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "att-h" }, "Needs attention")),
    rows.length ? rows : h("div", { class: "att" }, badge("0", "g"), h("span", { class: "att-l" }, "Nothing needs your attention right now")));
}

function recentOrdersPanel(dash) {
  const body = dash.recent.length
    ? h("div", { class: "tbw" }, h("table", { class: "tb" },
        h("thead", null, h("tr", null, ["Order", "Customer", "Date", "Total", "Status"].map((c) => h("th", { scope: "col", class: c === "Total" ? "r" : "" }, c)))),
        h("tbody", null, dash.recent.map((o) => h("tr", { class: "click", onclick: (e) => { if (!e.target.closest("a")) navigate(`/orders/${encodeURIComponent(o.id)}`); } },
          h("td", null, h("b", null, orderLink(o))),
          h("td", null, `${o.customerName || o.customerEmail || "–"}${o.shipCountry ? ` (${o.shipCountry})` : ""}`),
          h("td", { class: "mu" }, listDate(o.createdAt)),
          h("td", { class: "r num" }, totalOf(o)),
          h("td", null, o.needsReview ? reviewBadgeEl() : fulfilmentBadgeEl(o.fulfillmentStatus)))))))
    : h("div", { class: "empty" }, h("strong", null, "No orders yet"), h("p", { class: "mu" }, "Paid orders from the storefront appear here as soon as the payment webhook receives them."));
  return h("section", { class: "pn flush", "aria-labelledby": "ro-h" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ro-h" }, "Recent orders"), h("a", { class: "b s", href: "#/orders" }, "View all orders")), body);
}

function webhookPanel(dash) {
  const w = dash.webhook;
  const st = webhookState(w);
  const types = w ? Object.entries(w.byType).sort((a, b) => b[1] - a[1]) : [];
  return h("section", { class: "pn", "aria-labelledby": "wh-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "wh-h" }, "Payment webhook"), badge(st.label, st.tone)),
    w && w.lastEvent
      ? h("div", { class: "hl" },
          h("div", { class: "row" }, h("span", { class: "mu" }, "Last event processed"), h("span", null, relative(w.lastEvent.processedAt))),
          h("div", { class: "row" }, h("span", { class: "mu" }, "Event type"), codeChip(w.lastEvent.type)),
          types.length > 0 && h("div", null, h("div", { class: "mu", style: { marginBottom: "4px" } }, `Last ${number(w.windowSize)} events`), types.map(([t, n]) => h("div", { class: "row" }, codeChip(t), h("b", { class: "num" }, String(n))))))
      : h("p", { class: "mu" }, w && !w.secretConfigured ? "The signing secret is not set, so incoming events are rejected." : "No events have been processed yet. Place a test order to check the connection."),
    h("p", { class: "mu" }, "Only processed events are recorded here. Failed deliveries are listed in the payment provider's dashboard."));
}

function setupPanel(dash) {
  const items = dash.setup.items;
  const done = items.filter((i) => i.status === "ok").length;
  return h("section", { class: "pn", id: "setup", "aria-labelledby": "su-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "su-h" }, "Setup checklist"), badge(dash.setup.complete ? "All done" : `${done} of ${items.length}`, dash.setup.complete ? "g" : "y")),
    items.length
      ? h("ul", { class: "cl" }, items.map((i) => h("li", null,
          h("span", { class: `ico ${i.status === "ok" ? "ok" : "todo"}` }, icon(i.status === "ok" ? "check" : "alert", 16)),
          h("div", null, h("b", null, i.label, h("span", { class: "sr" }, i.status === "ok" ? " (done)" : i.status === "warn" ? " (needs a look)" : " (to do)")), i.detail && h("small", null, i.detail),
            i.status !== "ok" && setupPlace(i) && h("small", null, h("a", { href: setupPlace(i).href }, `Open ${setupPlace(i).label}`))))))
      : h("p", { class: "mu" }, "No checklist items."));
}

function render(root, dash, ui) {
  const periodDef = PERIODS.find((p) => p.id === ui.period);
  const symbol = currencySymbols()[ui.currency] || (ui.currency ? ui.currency + " " : "");
  const fmt = (m) => money(m, symbol);
  const stats = periodStats(dash, ui.period, ui.currency);
  const now = new Date(`${dash.today}T00:00:00Z`);
  const sparkDays = Math.max(7, periodDef.days);
  const rows = dailySeries(dash, ui.currency, sparkDays, now);
  const revDelta = kpiDelta(dash, ui.period, ui.currency, "revenueMinor", now);
  const ordDelta = kpiDelta(dash, ui.period, ui.currency, "orders", now);
  const aovSeries = rows.map((r) => (r.orders ? r.revenueMinor / r.orders : 0));
  const chartRows = dailySeries(dash, ui.currency, 30, now);

  const filters = h("div", { class: "bar" },
    select(PERIODS.map((p) => ({ value: p.id, label: p.select })), ui.period, (e) => { ui.period = e.target.value; render(root, dash, ui); }, { ariaLabel: "Date range" }),
    dash.currencies.length > 1 && select(dash.currencies.map((c) => ({ value: c, label: c })), ui.currency, (e) => { ui.currency = e.target.value; render(root, dash, ui); }, { ariaLabel: "Currency" }),
    h("span", { class: "mu bar-note" }, "Before refunds, in the currency customers paid in. Nothing is converted."));

  const kpis = h("div", { class: "kpis", role: "group", "aria-label": `Key figures for ${periodDef.select.toLowerCase()}` },
    statTile({ label: "Revenue", value: fmt(Math.round(stats.revenueMinor / 100) * 100).replace(/\.00$/, ""), foot: deltaFoot(revDelta, periodDef.previous, fmt), spark: trend(rows.map((r) => r.revenueMinor)) }),
    statTile({ label: "Orders", value: number(stats.orders), foot: deltaFoot(ordDelta, periodDef.previous, number), spark: trend(rows.map((r) => r.orders)) }),
    statTile({ label: "Average order value", value: stats.aovMinor === null ? "–" : fmt(stats.aovMinor), spark: trend(aovSeries) }),
    statTile({ label: "Orders to fulfil", value: number(dash.unfulfilled), href: "#/orders/fulfilment", tone: dash.needsReview ? "warn" : undefined,
      hint: dash.needsReview ? `${dash.needsReview} need${dash.needsReview === 1 ? "s" : ""} review` : "None waiting for review" }));

  const chartPanel = h("section", { class: "pn", "aria-labelledby": "rev-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "rev-h" }, `Revenue, last 30 days${ui.currency ? ` (${ui.currency})` : ""}`)),
    ui.currency ? revenueChart(chartRows, symbol, ui.currency) : h("div", { class: "empty" }, h("strong", null, "No sales yet"), h("p", { class: "mu" }, "The chart fills in once the first order is paid.")));

  clear(root).append(
    pageSub("Sales and the things that need you."),
    setupCard(),
    movedCard(),
    filters,
    kpis,
    h("div", { class: "dash-row" }, chartPanel, attentionPanel(dash)),
    recentOrdersPanel(dash),
    h("div", { class: "dash-3" }, webhookPanel(dash), setupPanel(dash)),
  );
}

route("/", async () => {
  let dash;
  try {
    dash = await fetchDashboard();
  } catch (err) {
    return errorState(err, () => navigate("/"));
  }
  emitBadges({ reviewCount: dash.needsReview, inboxCount: dash.inboxNew });
  const root = h("div", { class: "dash", style: { display: "grid", gap: "20px" } });
  render(root, dash, { period: "days30", currency: pickCurrency(dash) });
  return root;
});
