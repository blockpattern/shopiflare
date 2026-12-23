// Orders > Fulfilment: one page, four tabs that follow an order: To send, Sent to supplier, Ordered, Shipped, with held-back orders on top.
// With a supplier that takes DSers files, To send and Sent to supplier are the check-and-send lists of dsers-orders.js. Without one they are
// plain lists with a next step per order. The generic CSV and the "How it works" steps are below.
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { navigate, onLeave, route, setQuery } from "../lib/router.js";
import { usesDsers } from "../lib/state.js";
import { asyncClick, button, tabs, toast } from "../lib/ui.js";
import { fetchSummary } from "./dsers-api.js";
import { isSendable, moneyBack } from "./dsers-orders-model.js";
import { download, fetchOrderCounts, fetchOrders, getOrderPrefix, refreshBadges, stamp, transitionOrder } from "./orders-api.js";
import { FLOW_STEPS, HAND_STEPS, QUEUE_COLUMNS, buildQueue, countryName, listDate, ordersToCsv, paymentBadge, statusPhrase } from "./orders-model.js";
import { errorState, fulfilmentBadgeEl, orderLink, pageSub, refOf, reviewBadgeEl, totalOf, trackingModal } from "./orders-ui.js";


// The next step of an order in a plain list. With DSers files, "To send" and "Sent to supplier" are not plain lists.
const NEXT = {
  unfulfilled: { to: "ordered", label: "Mark as ordered", primary: true },
  exported: { to: "ordered", label: "Mark as ordered", primary: true },
  ordered: { to: "shipped", label: "Add tracking and ship…", primary: true },
  shipped: { to: "delivered", label: "Mark as delivered", primary: false },
};

route("/orders/fulfilment", async (ctx) => {
  let loaded, supplier;
  try {
    const [l, sum] = await Promise.all([loadAll(), fetchSummary()]);
    loaded = l; supplier = (sum && sum.dsersSupplier) || null; // the supplier that takes DSers files, if there is one. A failed answer is an error, not "none".
  } catch (err) {
    return errorState(err, () => navigate("/orders/fulfilment"));
  }
  if (usesDsers()) ctx.setActions([h("a", { class: "b", href: "#/orders/fulfilment/files" }, "Supplier files"), h("a", { class: "b", href: "#/orders/fulfilment/tracking" }, "Import tracking")]);
  let { orders, counts } = loaded;
  let active = QUEUE_COLUMNS.some((c) => c.id === ctx.query.get("tab")) ? ctx.query.get("tab") : "unfulfilled";
  const root = h("div", { class: "fq", style: { display: "grid", gap: "20px" } });
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });
  let otherOpen = false; // keeps "Other suppliers" open across tab switches and refreshes

  async function loadAll() {
    const [review, ...cols] = await Promise.all([
      fetchOrders({ tab: "review" }, { limit: 100 }),
      ...QUEUE_COLUMNS.map((c) => fetchOrders({ tab: c.id }, { limit: 100 })),
    ]);
    const counts = await fetchOrderCounts();
    refreshBadges();
    const all = [...review.orders];
    for (const c of cols) for (const o of c.orders) if (!all.some((x) => x.id === o.id)) all.push(o);
    return { orders: all, counts, more: { review: !!review.nextCursor, ...Object.fromEntries(QUEUE_COLUMNS.map((c, i) => [c.id, !!cols[i].nextCursor])) } };
  }
  let more = loaded.more;

  // ---- the check-and-send lists: one instance for both tabs, alive until the page is left
  const LISTS = { unfulfilled: "send", exported: "sent" };
  let stop = null;
  let filesEl = null;
  function filesList(tab) {
    if (filesEl) { if (stop) stop.setView(LISTS[tab]); return filesEl; }
    filesEl = h("div", { class: "ds-panel" });
    import("./dsers-orders.js").then(({ renderOrdersTab }) => {
      if (gone) return;
      stop = renderOrdersTab(filesEl, { only: LISTS[active] || LISTS[tab], onView: (v) => go(v === "sent" ? "exported" : "unfulfilled"), refreshSummary: () => refresh("") });
    }).catch((err) => { // offline, or signed out: say so, and try again on request
      if (gone) return;
      const el = filesEl; filesEl = null;
      if (el) clear(el).append(errorState(err, () => render()));
    });
    return filesEl;
  }
  let gone = false;
  onLeave(() => { gone = true; if (stop) stop(); });
  function go(tab) { active = tab; setQuery({ tab: tab === "unfulfilled" ? "" : tab }); render(); }

  async function refresh(message) {
    const l = await loadAll();
    const at = document.activeElement;
    orders = l.orders;
    counts = l.counts;
    more = l.more;
    render();
    if (at && at !== document.activeElement && root.contains(at)) at.focus(); // drawing again took it away
    if (message) live.textContent = message;
  }

  async function advance(o) {
    const next = NEXT[o.fulfillmentStatus];
    if (!next) return;
    if (next.to === "shipped") {
      trackingModal(o, async () => { toast(`${refOf(o)} marked as shipped`); await refresh(`${refOf(o)} marked as shipped`); });
      return;
    }
    await transitionOrder(o.id, { to: next.to });
    toast(`${refOf(o)} marked as ${statusPhrase(next.to)}`);
    await refresh(`${refOf(o)} marked as ${statusPhrase(next.to)}`);
  }

  function csvFor(rows, name) {
    download(`${name}-${stamp()}.csv`, ordersToCsv(rows, getOrderPrefix()));
    toast(`Downloaded ${rows.length} ${rows.length === 1 ? "order" : "orders"}`);
  }

  function queueTable(rows, col) {
    if (!rows.length) return h("p", { class: "fq-empty" }, col.id === "unfulfilled" ? "Nothing waiting. New paid orders appear here." : `No orders are ${statusPhrase(col.id)} right now.`);
    const next = NEXT[col.id];
    const tracked = col.id === "ordered" || col.id === "shipped";
    return h("div", { class: "tbw" }, h("table", { class: "tb fq-tb" },
      h("caption", { class: "sr" }, `${col.title}: ${rows.length} orders`),
      h("thead", null, h("tr", null, ["Order", "Date", "Customer", "Ship to", "Total", tracked && "Tracking", "Status", next && "Next step"].filter(Boolean).map((c) => h("th", { scope: "col", class: c === "Total" ? "r" : "" }, c)))),
      h("tbody", null, rows.map((o) => h("tr", null,
        h("td", { "data-label": "Order" }, h("b", null, orderLink(o))),
        h("td", { class: "mu", "data-label": "Date" }, listDate(o.createdAt)),
        h("td", { "data-label": "Customer" }, o.customerName || o.customerEmail || "–"),
        h("td", { "data-label": "Ship to" }, countryName(o.shipCountry) || "–"),
        h("td", { class: "r num", "data-label": "Total" }, totalOf(o)),
        tracked && h("td", { "data-label": "Tracking" }, o.trackingNumber ? h("code", { class: "cc" }, o.trackingNumber) : h("span", { class: "mu" }, "–")),
        h("td", { "data-label": "Status" }, fulfilmentBadgeEl(o.fulfillmentStatus)),
        next && h("td", { "data-label": "" }, col.id === "unfulfilled" && !isSendable(o) ? h("span", { class: "mu" }, `${paymentBadge(o.paymentStatus).label}: do not order it`) : h("div", { class: "fq-actions" }, h("button", { type: "button", class: "b s" + (next.primary ? " p" : ""), onclick: asyncClick(() => advance(o)), "aria-label": `${next.label.replace("…", "")} for ${refOf(o)}` }, next.label))))))));
  }

  function exportPreview(rows) {
    const head = ["Order", "Name", "Email", "Country", "Total", "Status"];
    return h("div", { class: "tbw" }, h("table", { class: "tb nostk" },
      h("caption", { class: "sr" }, "Preview of the first rows of the CSV file"),
      h("thead", null, h("tr", null, head.map((c) => h("th", { scope: "col", class: c === "Total" ? "r" : "" }, c)))),
      h("tbody", null, rows.slice(0, 5).map((o) => h("tr", null, h("td", null, refOf(o)), h("td", null, o.customerName), h("td", null, o.customerEmail), h("td", null, o.shipCountry), h("td", { class: "r num" }, totalOf(o)), h("td", null, fulfilmentBadgeEl(o.fulfillmentStatus)))))));
  }

  /** Secondary and collapsed: a plain list for suppliers other than DSers. It only downloads a file; it does not change any order. */
  function otherSuppliers(all, col) {
    const rows = ["unfulfilled", "exported"].includes(col.id) ? all.filter((o) => !moneyBack(o)) : all;
    const left = all.length - rows.length;
    const n = rows.length;
    return h("details", { class: "pn od-more fq-other", open: otherOpen, ontoggle: (e) => { otherOpen = e.currentTarget.open; } },
      h("summary", null, "Other suppliers: generic CSV", icon("chevron", 14)),
      h("div", { class: "fq-other-b" },
        h("p", { class: "mu" }, `Downloads a CSV of the ${n} ${n === 1 ? "order" : "orders"} in "${col.title}": order, name, email, country, total and status. It does not change any order: mark each one as ordered once you have placed it.${left ? ` Left out: ${left} refunded or disputed.` : ""}`),
        n > 0 && exportPreview(rows),
        h("div", { class: "od-act" }, button("Download CSV", { icon: "download", disabled: !n, title: n ? "" : "Nothing to download in this list", onClick: () => csvFor(rows, `queue-${col.id}`) }))));
  }

  function render() {
    const q = buildQueue(orders);
    const cnt = (c) => (counts && counts.byFulfillment && counts.byFulfillment[c.id] !== undefined ? counts.byFulfillment[c.id] : q.byStatus[c.id].length);
    const col = QUEUE_COLUMNS.find((c) => c.id === active);
    const rows = q.byStatus[col.id];
    // Orders that already went out in a file keep the file list (it can undo a send), also after the supplier is switched off.
    const files = Boolean(LISTS[col.id] && (supplier || (col.id === "exported" && rows.length)));

    clear(root).append(
      pageSub("Follow paid orders from To send to Shipped."),
      h("div", { class: "fq-grid" },
        h("div", { class: "fq-main" },
          q.review.length > 0 && h("section", { class: "pn warn", "aria-labelledby": "fr-h" },
            h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "fr-h" }, "Needs review"), reviewBadgeEl()),
            h("p", { class: "mu" }, "These orders are held back from the queue until someone checks them."),
            h("ul", { class: "cl" }, q.review.map((o) => h("li", null, h("span", { class: "ico todo" }, icon("alert", 16)),
              h("div", { class: "grow" }, h("b", null, orderLink(o), ` · ${o.customerName || o.customerEmail}`), h("small", null, `${listDate(o.createdAt)} · ${countryName(o.shipCountry) || "unknown country"}`)),
              h("a", { class: "b s", href: `#/orders/${encodeURIComponent(o.id)}` }, "Review"))))),
          h("section", { class: files ? "fq-files" : "pn flush", "aria-labelledby": "fq-h" },
            h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "fq-h" }, "Queue"), supplier && h("span", { class: "mu" }, `Supplier: ${supplier.name}`)),
            h("div", { class: "fq-tabs" }, tabs(QUEUE_COLUMNS.map((c) => ({ id: c.id, label: c.title, count: cnt(c) })), active, go, { label: "Queue" })),
            h("p", { class: "fq-sub mu" }, col.hint),
            files ? filesList(col.id) : queueTable(rows, col),
            !files && more[col.id] && h("p", { class: "fq-empty" }, `Showing the newest ${rows.length}. Older orders in this list are available on the Orders page.`)),
          otherSuppliers(rows, col)),
        h("section", { class: "pn", "aria-labelledby": "hw-h" },
          h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "hw-h" }, "How it works")),
          h("ol", { class: "steps" },
            (supplier ? FLOW_STEPS : HAND_STEPS).map(([t, d], i) => h("li", null, h("span", { class: "n", "aria-hidden": "true" }, String(i + 1)), h("div", null, h("b", null, t), h("small", null, d))))))),
      live);
  }

  render();
  return root;
});
