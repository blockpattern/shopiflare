// Supplier pages. DSers work is split by task: product links sit under Products > Suppliers, order files and tracking under Orders > Fulfilment.
// Tab modules are called as (container, ctx) and may return a cleanup function. ctx = { navigate, refreshSummary, getSummary, onSummary, query, setActions }.
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { number } from "../lib/format.js";
import { current, navigate, onLeave, route, setQuery } from "../lib/router.js";
import { badge, button, emptyState, errorBox, panel, spinner, statTile } from "../lib/ui.js";
import { fetchSummary } from "./dsers-api.js";
import { HUB_TABS, NOT_AUTOMATIC, checklistSteps, exportableCount, hubSubtitle, normTab } from "./dsers-model.js";
import { renderProductsTab } from "./dsers-products.js";
import { callout, mountTabs } from "./dsers-ui.js";

/** The summary numbers, shared by a page's parts. */
function summaryStore(root, onChange = () => {}) {
  let summary = null, error = null;
  const listeners = new Set();
  return {
    getSummary: () => summary,
    error: () => error,
    onSummary: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    async refreshSummary() {
      try { summary = await fetchSummary(); error = null; } catch (err) { error = err; }
      if (!root.isConnected) { listeners.clear(); return summary; }
      onChange(summary);
      for (const fn of [...listeners]) fn(summary);
      return summary;
    },
  };
}

route("/products/suppliers/links", (ctx) => {
  let cleanup = null, active = null;
  const sub = h("p", { class: "mu pg-sub" });
  const tabsHost = h("div", { class: "ds-tabs" });
  const panelEl = h("div", { class: "ds-panel", id: "dsh-panel", role: "tabpanel", tabindex: "-1" });
  const root = h("div", { class: "pg" }, sub, tabsHost, panelEl);
  const store = summaryStore(root, renderTabs);
  function renderTabs() {
    const s = store.getSummary();
    sub.textContent = hubSubtitle(s);
    mountTabs(tabsHost, [{ id: "overview", label: "Overview" }, { id: "products", label: "Products", count: s ? exportableCount(s) : undefined, hint: s ? "to send" : undefined }], active, (id) => go({ tab: id }),
      { label: "Supplier links", roving: true, idPrefix: "dsh-tab-", controls: "dsh-panel" });
  }
  /** Orders and tracking have their own pages now; products stays here and keeps the address in step. */
  function go({ tab, state, view }) {
    if (tab === "orders" || tab === "tracking" || tab === "history") { navigate(tab === "orders" ? `/orders/fulfilment${view === "exported" ? "?tab=exported" : ""}` : tab === "tracking" ? "/orders/fulfilment/tracking" : "/orders/fulfilment/files"); return; }
    setQuery({ part: tab === "overview" ? "" : tab, state: state || "", q: "" });
    show(tab);
  }
  function show(id) {
    if (cleanup) { try { cleanup(); } catch (e) { console.error(e); } cleanup = null; }
    active = id;
    ctx.setActions([]);
    panelEl.setAttribute("aria-labelledby", `dsh-tab-${id}`);
    renderTabs();
    panelEl.replaceChildren();
    cleanup = (id === "overview" ? renderOverview(panelEl, { ...store, go }) : renderProductsTab(panelEl, { navigate, ...store, query: current().query, setActions: ctx.setActions })) || null;
  }
  show(ctx.query.get("part") === "products" || ctx.query.get("state") || ctx.query.get("q") ? "products" : "overview");
  onLeave(() => cleanup && cleanup());
  setTimeout(store.refreshSummary);
  return root;
});

/** One DSers module as a page of its own. Its cleanup runs when the person leaves. */
function supplierPage(path, sub, load) {
  route(path, async (ctx) => {
    const render = await load();
    const panelEl = h("div", { class: "ds-panel" });
    const root = h("div", { class: "pg" }, h("p", { class: "mu pg-sub" }, sub), panelEl);
    const store = summaryStore(root);
    let cleanup = null;
    try { cleanup = render(panelEl, { navigate, ...store, query: ctx.query, setActions: ctx.setActions }) || null; } catch (err) { console.error(err); panelEl.replaceChildren(errorBox(err)); }
    onLeave(() => cleanup && cleanup());
    setTimeout(store.refreshSummary); // after the router has attached the page: a detached page ignores its numbers
    return root;
  });
}
supplierPage("/orders/fulfilment/tracking", "Bring tracking numbers back from your supplier's file.", async () => (await import("./dsers-tracking.js")).renderTrackingTab);
supplierPage("/orders/fulfilment/files", "Every file you have downloaded for your supplier.", async () => (await import("./dsers-history.js")).renderHistoryTab);

// ───────────────────────────── overview ─────────────────────────────

/** The stat groups. `to` is where a click goes (a hub tab, or a path in the admin); `warn` marks a number that means something is waiting for the owner. */
function groups(s) {
  const v = s.variants, o = s.orders;
  return [
    { id: "catalogue", title: "Your variants", note: "Every sellable variant, and whether it is linked to a supplier.", tiles: [
      { label: "Total variants", n: v.total, hint: "All variants in your catalogue", to: { tab: "products" } },
      { label: "Not linked to DSers", n: v.noSource, hint: "No supplier linked yet", to: { tab: "products", state: "no_source" }, warn: true },
    ] },
    { id: "products", title: "Products in DSers", note: "Where each linked variant is on the way into DSers.", tiles: [
      { label: "To send", n: v.unsent, hint: "Never sent to DSers", to: { tab: "products", state: "unsent" }, warn: true },
      { label: "Changed since sent", n: v.changed, hint: "Needs sending again", to: { tab: "products", state: "changed" }, warn: true },
      { label: "Sent, not mapped", n: v.sent, hint: "Map them in DSers, then tick Mapped", to: { tab: "products", state: "sent" } },
      { label: "Mapped", n: v.mapped, hint: "Ready for orders", to: { tab: "products", state: "mapped" } },
    ] },
    { id: "orders", title: "Orders", note: "Paid orders on their way to DSers and back.", tiles: [
      { label: "To send", n: o.toSend, hint: "Paid, not sent to DSers yet", to: { tab: "orders", view: "toSend" }, warn: true },
      { label: "Need attention", n: o.needsReview, hint: "Held for a check before sending", to: { tab: "orders", view: "needsReview" }, warn: true },
      { label: "Sent to supplier", n: o.exported, hint: "File downloaded, not yet ordered", to: { tab: "orders", view: "exported" } },
      { label: "Ordered", n: o.ordered, hint: "Placed in DSers, waiting for tracking", to: { path: "/orders?tab=ordered" } },
      { label: "Shipped, last 30 days", n: o.shippedLast30Days, hint: "Tracking received", to: { path: "/orders?tab=shipped" } },
    ] },
  ];
}

function renderOverview(panelEl, { getSummary, onSummary, refreshSummary, go, error }) {
  const host = h("div", { class: "pg" });
  panelEl.replaceChildren(host);
  const open = (to) => (to.path ? navigate(to.path) : go(to));
  const paint = () => {
    if (!host.isConnected) return;
    const s = getSummary();
    if (!s) {
      host.replaceChildren(error() ? errorBox(error(), () => { host.replaceChildren(spinner("Loading…")); refreshSummary(); }) : spinner("Loading your DSers numbers…"));
      return;
    }
    const supplier = s.dsersSupplier
      ? h("p", { class: "mu ds-sup" }, icon("check", 16), `DSers supplier: ${s.dsersSupplier.name}`)
      : callout("warn", h("b", null, "No DSers supplier set up yet. "), "Add a supplier of type ", h("code", null, "dsers"), " under ", h("a", { href: "#/products/suppliers" }, "Suppliers"), ", then link your variants to it in each product.");
    host.replaceChildren(
      supplier,
      ...groups(s).map((g) => h("section", { class: "ds-group", "aria-labelledby": `dsh-g-${g.id}` },
        h("div", { class: "ds-gh" }, h("h2", { class: "ph2", id: `dsh-g-${g.id}` }, g.title), h("p", { class: "mu" }, g.note)),
        h("div", { class: `kpis ds-k${g.tiles.length}` }, g.tiles.map((t) => statTile({ label: t.label, value: number(t.n), hint: t.hint, tone: t.warn && t.n > 0 ? "warn" : undefined, onClick: () => open(t.to) }))))),
      h("div", { class: "split" }, howItWorks(s, go), notAutomatic()));
  };
  paint();
  return onSummary(paint);
}

function howItWorks(s, go) {
  const steps = checklistSteps(s);
  const doneCount = steps.filter((x) => x.done).length;
  return panel("How it works",
    h("p", { class: "mu" }, `${doneCount} of 4 steps up to date.`),
    h("ol", { class: "ds-ol ds-steps" }, steps.map((x) => h("li", null,
      h("div", { class: "ds-st" }, h("b", null, x.title), badge(x.done ? "Up to date" : "To do", x.done ? "g" : "")),
      h("p", { class: "mu" }, x.body),
      h("p", null, h("b", null, x.detail)),
      button(x.cta, { small: true, ariaLabel: `${x.cta} (step ${x.n}: ${x.title})`, onClick: () => go({ tab: x.tab, state: x.filter === "all" ? "" : x.filter, view: x.view }) })))));
}

function notAutomatic() {
  return panel("What is not automatic",
    h("p", { class: "mu" }, "So nothing surprises you."),
    callout("warn", h("ul", { class: "ds-list" }, NOT_AUTOMATIC.map((t) => h("li", null, t)))));
}
