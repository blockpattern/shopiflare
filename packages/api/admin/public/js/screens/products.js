import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { api } from "../lib/api.js";
import { money, plural } from "../lib/format.js";
import { navigate, route, setQuery } from "../lib/router.js";
import { isOwner, state, usesDsers } from "../lib/state.js";
import { savedViews } from "../lib/views.js";
import { badge, button, confirmDialog, debounce, emptyState, errorBox, loadMore, select, spinner, tabs, toast } from "../lib/ui.js";
import { marginColor, marginDisplay, priceRange } from "./catalog-logic.js";
import { mediaUrl } from "../lib/media-picker.js";
import { dsersSummary, normCounts } from "./product-supplier.js";

// ---------------------------------------------------------------- adapter (docs/api-admin-catalogue.md)
/** GET /api/admin/products?status=&collection=&q=&attention=1&dsers=attention&cursor=&limit= -> { items (each with dsers: {total, linked, unsent, changed, sent, mapped, incomplete}), nextCursor, counts (first page only; dsersAttention too) } */
const fetchProducts = (q) => api.get("/api/admin/products", q);
/** GET /api/admin/collections -> { items: [{ id, title, slug }] } */
const fetchCollections = () => api.get("/api/admin/collections", { limit: 100 });
/** Owner only. active|draft use the status route (runs the publish guard, 422 with problems); archive has its own route. */
const setStatus = (id, status) => (status === "archived" ? api.post(`/api/admin/products/${encodeURIComponent(id)}/archive`, {}) : api.post(`/api/admin/products/${encodeURIComponent(id)}/status`, { status }));
const FLAG_TEXT = { unconfirmed_claims: "Unconfirmed claims ([CONFIRM / [TODO)", no_variants: "No variants", missing_source: "No supplier cost recorded", missing_price: "A variant has no price in an enabled currency", below_margin_floor: "Margin below the floor", missing_file: "Digital product with no file" };
const STOCK = { in_stock: "In stock", partial: "Some variants in stock", out_of_stock: "Out of stock", none: "No variants" };

/** Server row -> view model. */
export function normProduct(p) {
  const pr = p.price;
  return {
    id: p.id, slug: p.slug, title: p.title, status: p.status,
    thumb: (p.thumbnail && (p.thumbnail.url || mediaUrl(p.thumbnail.r2Key || ""))) || "",
    variantCount: p.variantCount ?? 0,
    collection: (p.collection && p.collection.title) || "",
    supplier: p.source || "", supplierKind: p.source || "",
    prices: pr ? [pr.minMinor, pr.maxMinor].filter((n) => Number.isSafeInteger(n)) : [],
    currency: pr ? pr.currency : state.store && state.store.defaultCurrency,
    marginBp: p.marginBp ?? null,
    stock: p.stock ? STOCK[p.stock] || "–" : "–",
    stockLeft: Number.isInteger(p.stockLeft) ? p.stockLeft : null, // only when every variant is counted
    dsers: normCounts(p.dsers), // null on servers that do not send it yet
    dsersSummary: dsersSummary(p.dsers),
    flags: p.flags || [],
    blockers: (p.flags || []).filter((f) => f !== "below_margin_floor").map((f) => FLAG_TEXT[f] || f),
  };
}
const symbolFor = (code) => ((state.store && state.store.currencies.find((c) => c.currency === code)) || {}).symbol || (code ? code + " " : "$");

// ---------------------------------------------------------------- screen
const TABS = [["all", "All"], ["active", "Active"], ["draft", "Draft"], ["archived", "Archived"], ["attention", "Needs attention"]];
const DSERS_ATTENTION = "attention";
const STATUS_TONE = { active: "g", draft: "y", archived: "" };
const FLOOR_BP = 2000;

route("/products", async (ctx) => {
  ctx.setActions([button("Add product", { primary: true, icon: "plus", onClick: () => navigate("/products/new") })]);
  const view = { tab: ctx.query.get("tab") || "all", q: ctx.query.get("q") || "", collection: ctx.query.get("collection") || "", dsers: ctx.query.get("dsers") === DSERS_ATTENTION ? DSERS_ATTENTION : "" };
  let rows = [];
  let next = null;
  let counts = null;
  const selected = new Set();

  const sub = h("p", { class: "mu pg-sub" });
  const tabsHost = h("div");
  const search = h("input", { class: "in", type: "search", value: view.q, placeholder: "Search products, SKUs, tags", "aria-label": "Search products, SKUs and tags", oninput: debounce(() => { view.q = search.value.trim(); sync(); load(true); }, 300) });
  const collSel = select([{ value: "", label: "All categories" }], view.collection, () => { view.collection = collSel.value; sync(); load(true); }, { ariaLabel: "Category" });
  const dsersSel = select([{ value: "", label: "All products (DSers)" }, { value: DSERS_ATTENTION, label: "Needs DSers action" }], view.dsers, () => { view.dsers = dsersSel.value; sync(); load(true); }, { ariaLabel: "Filter by DSers state" });
  const bulk = h("div", { class: "bulk", hidden: true, role: "region", "aria-label": "Bulk actions" });
  const list = h("div", { class: "pg-list", "aria-live": "polite" });
  const moreEl = h("div");
  const views = savedViews("products", "/products");
  const sync = () => { setQuery({ tab: view.tab === "all" ? "" : view.tab, q: view.q, collection: view.collection, dsers: view.dsers }); views.refresh(); };

  function renderTabs() {
    tabsHost.replaceChildren(tabs(TABS.map(([id, label]) => ({ id, label, count: counts && counts[id] !== undefined ? counts[id] : null })), view.tab, (id) => { view.tab = id; sync(); renderTabs(); load(true); }, { label: "Filter products by status" }));
    // The option shows how many products need DSers work once the first page has told us (older servers do not send it).
    const n = counts && Number.isFinite(counts.dsersAttention) ? counts.dsersAttention : null;
    dsersSel.options[1].textContent = n === null ? "Needs DSers action" : `Needs DSers action (${n})`;
  }

  function renderBulk() {
    bulk.hidden = selected.size === 0;
    bulk.replaceChildren();
    if (!selected.size) return;
    const run = (status, verb) => async () => {
      if (!isOwner()) { toast("Only the owner can change product status.", "error"); return; }
      if (!(await confirmDialog({ title: `${verb} ${plural(selected.size, "product")}?`, message: status === "archived" ? "Archived products disappear from the store. You can restore them later." : "They will be hidden from the store until published again.", confirmLabel: verb }))) return;
      let done = 0;
      for (const id of [...selected]) {
        try { await setStatus(id, status); done++; selected.delete(id); } catch (err) { toast(`${rows.find((r) => r.id === id)?.title || id}: ${err.message}`, "error"); }
      }
      if (done) toast(`${plural(done, "product")} updated`);
      load(true);
    };
    bulk.append(h("strong", null, `${selected.size} selected`), button("Move to draft", { small: true, onClick: run("draft", "Move to draft"), disabled: !isOwner() }), button("Archive", { small: true, danger: true, onClick: run("archived", "Archive"), disabled: !isOwner() }), button("Clear", { small: true, onClick: () => { selected.clear(); renderRows(); } }));
  }

  function renderRows() {
    renderBulk();
    if (!rows.length) {
      const filtered = view.q || view.collection || view.dsers || view.tab !== "all";
      list.replaceChildren(h("div", { class: "pn pg-empty" }, filtered ? emptyState("No products match", "Try a different search or clear the filters.", button("Clear filters", { onClick: () => { view.q = ""; view.collection = ""; view.dsers = ""; view.tab = "all"; search.value = ""; collSel.value = ""; dsersSel.value = ""; sync(); renderTabs(); load(true); } })) : emptyState("No products yet", "Add your first product to start building the catalogue.", button("Add product", { primary: true, icon: "plus", onClick: () => navigate("/products/new") }))));
      return;
    }
    const allOn = rows.every((r) => selected.has(r.id));
    const head = h("tr", null,
      h("th", { class: "cbx-c", scope: "col" }, h("input", { type: "checkbox", class: "cbx", "aria-label": "Select all products on this page", checked: allOn, onchange: (e) => { rows.forEach((r) => (e.target.checked ? selected.add(r.id) : selected.delete(r.id))); renderRows(); } })),
      ...["Product", "Status", usesDsers() ? "Supplier and DSers" : "Supplier", "Category"].map((t) => h("th", { scope: "col" }, t)),
      ...[`Price (${(state.store && state.store.defaultCurrency) || ""})`, "Margin"].map((t) => h("th", { class: "r", scope: "col" }, t)),
      h("th", { scope: "col" }, "Stock"));
    const body = rows.map((p) => {
      const sym = symbolFor(p.currency);
      const m = marginDisplay(p.marginBp, FLOOR_BP);
      const open = () => navigate(`/products/${encodeURIComponent(p.id)}`);
      const notes = plural(p.variantCount, "variant");
      const first = p.blockers[0];
      return h("tr", { class: "click", "data-id": p.id },
        h("td", { class: "cbx-c" }, h("input", { type: "checkbox", class: "cbx", "aria-label": `Select ${p.title}`, checked: selected.has(p.id), onclick: (e) => e.stopPropagation(), onchange: (e) => { e.target.checked ? selected.add(p.id) : selected.delete(p.id); renderBulk(); } })),
        h("td", { "data-label": "" }, h("div", { class: "pg-prod" },
          p.thumb ? h("img", { class: "th", src: p.thumb, alt: "", width: 40, height: 40, loading: "lazy" }) : h("span", { class: "th pg-nothumb" }, icon("media", 20)),
          h("div", { class: "pg-name" },
            h("a", { class: "pg-title", href: `#/products/${encodeURIComponent(p.id)}`, onclick: (e) => { e.preventDefault(); open(); } }, p.title),
            h("div", { class: "mu pg-meta" }, notes),
            dsersCell(p, "pg-dsers pg-dsers-m"),
            first && p.status !== "active" && h("div", { class: "pg-block", title: p.blockers.join("\n") }, icon("alert", 12), first, p.blockers.length > 1 && ` (+${p.blockers.length - 1} more)`)))),
        h("td", null, badge(cap(p.status), STATUS_TONE[p.status] ?? "")),
        h("td", { class: "pg-src" }, p.supplier ? h("span", { class: "pg-sup" }, p.supplier) : h("span", { class: "mu" }, "–"), dsersCell(p)),
        h("td", null, p.collection || h("span", { class: "mu" }, "–")),
        h("td", { class: "r" }, priceRange(p.prices, sym, money)),
        h("td", { class: "r" }, h("span", { class: "pg-m", style: { color: marginColor(m.tone) } }, m.text)),
        h("td", null, p.stock, p.stockLeft !== null && h("div", { class: "mu num" }, `${p.stockLeft} left`)));
    });
    body.forEach((tr, i) => tr.addEventListener("click", (e) => { if (!e.target.closest("a,button,input,label")) navigate(`/products/${encodeURIComponent(rows[i].id)}`); }));
    list.replaceChildren(h("section", { class: "pn pg-panel" },
      h("div", { class: "tbw" }, h("table", { class: "tb pg-table" }, h("thead", null, head), h("tbody", null, body))),
      h("div", { class: "pg-foot mu" }, h("span", { class: "pg-key" }, h("span", { class: "dot", style: { background: "#B91C1C" } }), `Margin below the ${FLOOR_BP / 100}% floor`), h("span", null, "Draft products with unconfirmed claims cannot be published"))));
  }
  /** DSers state under the supplier name: always a text label, plus a plain note when some variants are unlinked or missing details. */
  function dsersCell(p, cls = "pg-dsers pg-dsers-d") {
    const d = usesDsers() ? p.dsersSummary : null;
    if (!d) return null;
    return h("div", { class: cls }, h("span", { class: `bd ${d.tone}`.trim(), title: p.dsers ? `${p.dsers.linked} of ${p.dsers.total} variants linked to a supplier` : undefined }, d.label), d.notes.length ? h("div", { class: "pg-dsers-n" }, d.notes.join(", ")) : null);
  }
  const cap = (s) => String(s || "").charAt(0).toUpperCase() + String(s || "").slice(1);

  async function load(reset) {
    if (reset) { rows = []; next = null; selected.clear(); list.replaceChildren(spinner("Loading products…")); moreEl.replaceChildren(); }
    try {
      const r = await fetchProducts({ status: ["active", "draft", "archived"].includes(view.tab) ? view.tab : undefined, attention: view.tab === "attention" ? 1 : undefined, dsers: view.dsers || undefined, q: view.q, collection: view.collection, cursor: reset ? undefined : next, limit: 25 });
      const items = (r.items || []).map(normProduct);
      rows = reset ? items : rows.concat(items);
      next = r.nextCursor || null;
      if (r.counts) counts = r.counts;
      renderTabs();
      sub.textContent = counts && counts.all !== undefined ? plural(counts.all, "product") : rows.length ? plural(rows.length, "product") + (next ? "+" : "") : "No products";
      renderRows();
      moreEl.replaceChildren(loadMore(!!next, () => load(false)) || "");
    } catch (err) {
      list.replaceChildren(errorBox(err.status === 403 ? new Error("You don't have access to products.") : err, () => load(true)));
    }
  }

  fetchCollections().then((r) => {
    for (const c of r.items || []) collSel.append(h("option", { value: c.id, selected: String(c.id) === view.collection }, c.title));
    collSel.value = view.collection;
  }).catch(() => {});

  renderTabs();
  await load(true);
  return h("div", { class: "pg" },
    sub,
    tabsHost,
    views.el,
    h("div", { class: "bar pg-bar" }, search, collSel, usesDsers() && dsersSel),
    bulk, list, moreEl);
});
