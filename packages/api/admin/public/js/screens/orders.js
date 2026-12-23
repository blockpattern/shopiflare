// Orders list (board: Orders, one store): status tabs with counts, search, filters, needs-review, keyset load-more,
// bulk selection, CSV export, table on desktop and cards at 640px and below.
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { number } from "../lib/format.js";
import { navigate, route, setQuery } from "../lib/router.js";
import { state } from "../lib/state.js";
import { savedViews } from "../lib/views.js";
import { asyncClick, button, confirmDialog, debounce, input, select, tabs, toast } from "../lib/ui.js";
import { exportOrdersCsv, fetchOrderCounts, fetchOrders, download, stamp, getOrderPrefix, refreshBadges, transitionOrder } from "./orders-api.js";
import { PAYMENT_LABELS, STATUS_TABS, bulkOrderable, countryName, listDate, ordersToCsv, tabCount } from "./orders-model.js";
import { errorState, fulfilmentBadgeEl, orderLink, pageSub, paymentBadgeEl, refOf, reviewBadgeEl, totalOf } from "./orders-ui.js";


const DATE_OPTIONS = [{ value: "0", label: "Any time" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }];
const PAYMENT_OPTIONS = [{ value: "", label: "Any payment" }, ...Object.entries(PAYMENT_LABELS).map(([value, label]) => ({ value, label }))];

route("/orders", (ctx) => {
  const q0 = ctx.query;
  const f = {
    tab: STATUS_TABS.some((t) => t.id === q0.get("tab")) ? q0.get("tab") : "all",
    q: q0.get("q") || "",
    payment: q0.get("payment") || "",
    country: q0.get("country") || "",
    sinceDays: Number(q0.get("days")) || 0,
  };
  let rows = [];
  let nextCursor = null;
  let counts = null;
  let loadToken = 0;
  const selected = new Set();

  const tabsEl = h("div", {});
  const filtersEl = h("div", { class: "bar" });
  const bulkEl = h("div", {});
  const resultEl = h("section", { class: "pn flush", "aria-label": "Orders" });
  const liveEl = h("p", { class: "sr", role: "status", "aria-live": "polite" });
  const subEl = pageSub("");
  const views = savedViews("orders", "/orders");

  const hasFilters = () => f.tab !== "all" || f.q || f.payment || f.country || f.sinceDays;
  const syncUrl = () => { setQuery({ tab: f.tab === "all" ? "" : f.tab, q: f.q, payment: f.payment, country: f.country, days: f.sinceDays || "" }); views.refresh(); };

  // ---------- header ----------
  // A plain list export: it downloads the orders that match the filters and does not change any order.
  const exportBtn = button("Export list (CSV)", { icon: "download", title: "Download the orders that match these filters. This does not change any order.", onClick: asyncClick(async () => {
    const r = await exportOrdersCsv(f);
    toast(r.truncated ? "Downloaded the newest 500 matching orders (the file is capped at 500)" : "Downloaded the order list");
  }) });
  ctx.setActions([exportBtn]);

  // ---------- tabs ----------
  function renderTabs() {
    const hadFocus = tabsEl.contains(document.activeElement);
    clear(tabsEl).append(tabs(STATUS_TABS.map((t) => ({ id: t.id, label: t.label, count: tabCount(counts, t.id) })), f.tab, (id) => { f.tab = id; reload(); }, { label: "Filter orders by status" }));
    if (hadFocus) { const on = tabsEl.querySelector(".tab.on"); on && on.focus({ preventScroll: true }); }
    subEl.textContent = counts && counts.total !== undefined ? `${number(counts.total)} ${counts.total === 1 ? "order" : "orders"} in total` : "";
  }

  // ---------- filters ----------
  const onSearch = debounce((v) => { f.q = v; reload(); }, 300);
  function renderFilters() {
    const countries = ((state.store && state.store.allowedCountries) || []).map((c) => ({ value: c, label: countryName(c) })).sort((a, b) => a.label.localeCompare(b.label));
    // A country in the URL that is not (or no longer) an allowed market still has to be selectable.
    if (f.country && !countries.some((c) => c.value === f.country)) countries.push({ value: f.country, label: countryName(f.country) });
    clear(filtersEl).append(
      input({ type: "search", value: f.q, placeholder: "Search order number, name or email", ariaLabel: "Search orders by number, name or email", onInput: (e) => onSearch(e.target.value) }),
      select([{ value: "", label: "All countries" }, ...countries], f.country, (e) => { f.country = e.target.value; reload(); }, { ariaLabel: "Filter by country" }),
      select(DATE_OPTIONS, String(f.sinceDays || 0), (e) => { f.sinceDays = Number(e.target.value); reload(); }, { ariaLabel: "Filter by date" }),
      select(PAYMENT_OPTIONS, f.payment, (e) => { f.payment = e.target.value; reload(); }, { ariaLabel: "Filter by payment status" }),
    );
  }

  // ---------- bulk bar ----------
  function renderBulk() {
    clear(bulkEl);
    if (!selected.size) return;
    const chosen = rows.filter((r) => selected.has(r.id));
    const eligible = chosen.filter(bulkOrderable);
    bulkEl.append(h("div", { class: "bulk", role: "region", "aria-label": "Bulk actions" },
      h("span", { class: "bulk-n" }, `${selected.size} selected`),
      h("span", { class: "bulk-sep", "aria-hidden": "true" }),
      h("button", { type: "button", class: "b s bulk-w", onclick: () => { download(`orders-selected-${stamp()}.csv`, ordersToCsv(chosen, getOrderPrefix())); toast(`Exported ${chosen.length} ${chosen.length === 1 ? "order" : "orders"}`); } }, icon("download", 14), "Export selected (CSV)"),
      h("button", { type: "button", class: "b s", disabled: !eligible.length, title: eligible.length ? "" : "Only orders that are not yet ordered and not waiting for review", onclick: asyncClick(() => bulkMarkOrdered(eligible)) }, `Mark as ordered${eligible.length ? ` (${eligible.length})` : ""}`),
      h("span", { class: "grow" }),
      h("span", { class: "bulk-hint" }, "Orders that need review are never changed in bulk"),
      h("button", { type: "button", class: "b s", onclick: () => { selected.clear(); renderResults(); renderBulk(); } }, "Clear selection")));
  }

  async function bulkMarkOrdered(eligible) {
    const ok = await confirmDialog({ title: `Mark ${eligible.length} ${eligible.length === 1 ? "order" : "orders"} as Ordered?`, message: "Use this once the supplier order has been placed. Each change is written to the order's timeline.", confirmLabel: "Mark as ordered" });
    if (!ok) return;
    let done = 0;
    const failed = [];
    for (const o of eligible) {
      try { await transitionOrder(o.id, { to: "ordered" }); done++; } catch (e) { failed.push(`${refOf(o)}: ${e.message}`); }
    }
    toast(failed.length ? `${done} updated, ${failed.length} failed. ${failed[0]}` : `${done} ${done === 1 ? "order" : "orders"} marked as Ordered`, failed.length ? "error" : "ok");
    selected.clear();
    await reload();
  }

  // ---------- table ----------
  function toggleAll(on) {
    for (const r of rows) (on ? selected.add(r.id) : selected.delete(r.id));
    renderResults();
    renderBulk();
  }

  function rowEl(o) {
    const checked = selected.has(o.id);
    const cb = h("input", { type: "checkbox", checked, "aria-label": `Select order ${refOf(o)}`, onchange: (e) => { (e.target.checked ? selected.add(o.id) : selected.delete(o.id)); tr.classList.toggle("sel", e.target.checked); renderBulk(); syncHead(); } });
    const tr = h("tr", { class: "click" + (checked ? " sel" : ""), onclick: (e) => { if (!e.target.closest("a,button,input,label")) navigate(`/orders/${encodeURIComponent(o.id)}`); } },
      h("td", { class: "c-ck", "data-label": "" }, cb),
      h("td", { class: "c-ref", "data-label": "Order" }, h("b", null, orderLink(o))),
      h("td", { class: "c-date mu", "data-label": "Date" }, listDate(o.createdAt)),
      h("td", { class: "c-cust", "data-label": "Customer" }, o.customerName || o.customerEmail || "–"),
      h("td", { class: "c-ship", "data-label": "Ship to" }, countryName(o.shipCountry) || "–"),
      h("td", { class: "r c-items num", "data-label": "Items" }, o.itemCount === null ? "–" : String(o.itemCount)),
      h("td", { class: "r c-total", "data-label": "Total" }, h("b", { class: "num" }, totalOf(o))),
      h("td", { class: "c-pay", "data-label": "Payment" }, paymentBadgeEl(o.paymentStatus)),
      h("td", { class: "c-ful", "data-label": "Fulfilment" }, h("span", { class: "badges" }, o.needsReview && reviewBadgeEl(), fulfilmentBadgeEl(o.fulfillmentStatus))));
    return tr;
  }

  let headCb = null;
  function syncHead() {
    if (!headCb) return;
    const n = rows.filter((r) => selected.has(r.id)).length;
    headCb.checked = rows.length > 0 && n === rows.length;
    headCb.indeterminate = n > 0 && n < rows.length;
  }

  function renderResults(loading = false, error = null) {
    clear(resultEl);
    if (error) { resultEl.append(errorState(error, () => reload())); return; }
    if (loading && !rows.length) { resultEl.append(h("div", { class: "spin", role: "status" }, h("span", { class: "spin-dot" }), "Loading orders…")); return; }
    if (!rows.length) {
      resultEl.append(h("div", { class: "empty" },
        h("strong", null, hasFilters() ? "No orders match these filters" : "No orders yet"),
        h("p", { class: "mu" }, hasFilters() ? "Try a different search, or clear the filters." : "Paid orders from the storefront appear here."),
        hasFilters() && button("Clear filters", { onClick: () => { Object.assign(f, { tab: "all", q: "", payment: "", country: "", sinceDays: 0 }); renderFilters(); reload(); } })));
      return;
    }
    headCb = h("input", { type: "checkbox", "aria-label": "Select all loaded orders", onchange: (e) => toggleAll(e.target.checked) });
    const cols = ["", "Order", "Date", "Customer", "Ship to", "Items", "Total", "Payment", "Fulfilment"];
    resultEl.append(
      h("div", { class: "tbw" }, h("table", { class: "tb ord-tb" },
        h("caption", { class: "sr" }, "Orders, newest first. Select an order number to open it."),
        h("thead", null, h("tr", null, cols.map((c, i) => h("th", { scope: "col", class: c === "Items" || c === "Total" ? "r" : "", ...(i === 0 ? { class: "c-ck" } : {}) }, i === 0 ? headCb : c)))),
        h("tbody", null, rows.map(rowEl)))),
      h("div", { class: "ord-foot" },
        h("span", { class: "mu" }, `Showing ${number(rows.length)} ${rows.length === 1 ? "order" : "orders"}${nextCursor ? " (more available)" : ""}`),
        nextCursor && button("Load more", { onClick: asyncClick(loadMoreRows) })));
    syncHead();
  }

  // ---------- data ----------
  async function loadMoreRows() {
    const page = await fetchOrders(f, { cursor: nextCursor });
    rows = rows.concat(page.orders);
    nextCursor = page.nextCursor;
    renderResults();
    liveEl.textContent = `${rows.length} orders loaded`;
  }

  async function reload() {
    const my = ++loadToken;
    syncUrl();
    selected.clear();
    rows = [];
    nextCursor = null;
    renderTabs();
    renderBulk();
    renderResults(true);
    try {
      const [page, c] = await Promise.all([fetchOrders(f), fetchOrderCounts()]);
      if (my !== loadToken) return;
      rows = page.orders;
      nextCursor = page.nextCursor;
      counts = c;
      liveEl.textContent = rows.length ? `${rows.length} ${rows.length === 1 ? "order" : "orders"} shown${nextCursor ? ", more available" : ""}` : "No orders match";
      renderTabs();
      renderResults();
      refreshBadges();
    } catch (err) {
      if (my !== loadToken) return;
      rows = [];
      nextCursor = null;
      renderResults(false, err);
    }
  }

  const root = h("div", { class: "ord", style: { display: "grid", gap: "16px" } }, subEl, views.el, tabsEl, filtersEl, bulkEl, resultEl, liveEl);
  renderFilters();
  reload();
  return root;
});
