// Products > Inventory: every variant that is posted, its count, and saving many at once.
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { plural } from "../lib/format.js";
import { route, setQuery } from "../lib/router.js";
import { isOwner } from "../lib/state.js";
import { badge, button, codeChip, debounce, emptyState, errorBox, loadMore, spinner, tabs, toast, toggle } from "../lib/ui.js";
import { confirmLeave, headerActions, setDirtyCheck } from "./ops-kit.js";
import { fetchInventory, historyModal, saveInventory, stockSettingsModal } from "./stock.js";
import { countText, owedText, parseCount, stockPatch, stockState } from "./stock-logic.js";

const TABS = [["all", "All"], ["counted", "Counted"], ["low", "Low"], ["out", "Sold out"]];
const SAVE_AT_ONCE = 50;
const enc = encodeURIComponent;
const nameOf = (i) => (i.variantTitle ? `${i.productTitle}, ${i.variantTitle}` : i.productTitle);

route("/products/inventory", async (ctx) => {
  const view = { show: TABS.some(([id]) => id === ctx.query.get("show")) ? ctx.query.get("show") : "all", q: ctx.query.get("q") || "" };
  /** { base: as saved, draft: as edited, text: as typed, error, note, el } */
  let rows = [];
  let next = null;
  let counts = null;
  let settings = { lowAt: 3, showLeft: false, showLeftAt: 3 };
  let seq = 0;

  const changed = () => rows.filter((r) => r.error || stockPatch(r.draft, r.base));
  const dirty = () => changed().length > 0;
  setDirtyCheck(dirty);
  const settingsBtn = isOwner() ? button("Stock settings", { onClick: () => stockSettingsModal(settings, async (s) => { settings = s; rows.forEach(drawRow); if (!dirty()) await load(true); }) }) : null;
  const head = headerActions(ctx.setActions, { primaryLabel: "Save", onSave: save, onDiscard: () => { rows.forEach((r) => { reset(r, r.base); drawRow(r); }); update(); }, extra: settingsBtn ? [settingsBtn] : [] });

  const tabsHost = h("div");
  const list = h("div", { "aria-live": "off" });
  const moreEl = h("div");
  const search = h("input", { class: "in", type: "search", value: view.q, placeholder: "Search products and SKUs", "aria-label": "Search products and SKUs", oninput: debounce(async () => {
    const q = search.value.trim();
    if (q === view.q) return;
    if (!(await confirmLeave(dirty))) { search.value = view.q; return; }
    view.q = q; sync(); load(true);
  }, 300) });
  const sync = () => setQuery({ show: view.show === "all" ? "" : view.show, q: view.q });
  const drawTabs = () => clear(tabsHost).append(tabs(TABS.map(([id, label]) => ({ id, label, count: counts ? counts[id] : null })), view.show, async (id) => {
    if (id === view.show || !(await confirmLeave(dirty))) return;
    view.show = id; sync(); drawTabs(); load(true);
  }, { label: "Filter by stock" }));

  function update() {
    const n = changed().length;
    head.save.textContent = n ? `Save ${plural(n, "change")}` : "Save";
    head.update(n > 0, rows.some((r) => r.error));
  }
  const reset = (r, base) => Object.assign(r, { base: { ...base }, draft: { ...base }, text: countText(base.stockCount), error: "" });
  const touch = (r) => { r.note = ""; drawRow(r); update(); };

  /** The row is drawn once; after an edit only what the edit changes is replaced, so the focus stays where it is. */
  function buildRow(r) {
    const i = r.base;
    const name = nameOf(i);
    const err = h("p", { class: "fld-err", role: "alert", hidden: true, id: `inv-${i.variantId}-e` });
    const count = h("input", { class: "in inv-n", inputmode: "numeric", autocomplete: "off", placeholder: "Not counted", "aria-label": `${name}: how many are in stock. Empty is not counted`, "aria-describedby": err.id, value: r.text, oninput: () => {
      r.text = count.value;
      const p = parseCount(r.text, r.base.stockCount);
      r.error = p.error || "";
      if (!p.error) r.draft.stockCount = r.text === countText(r.base.stockCount) ? r.base.stockCount : p.value;
      touch(r);
    }, onkeydown: (e) => {
      // Up and down go to the row above and below, as in a spreadsheet.
      const step = e.key === "ArrowDown" || e.key === "Enter" ? 1 : e.key === "ArrowUp" ? -1 : 0;
      const to = step && rows[rows.indexOf(r) + step];
      if (to) { e.preventDefault(); to.ui.count.focus(); to.ui.count.select(); }
    } });
    const sw = toggle(r.draft.inStock, (on) => { r.draft.inStock = on; touch(r); });
    sw.setAttribute("aria-label", `${name} in stock`);
    const back = h("input", { type: "checkbox", class: "cbx", checked: r.draft.stockBackorder, "aria-label": `Keep selling ${name} when it runs out`, onchange: () => { r.draft.stockBackorder = back.checked; touch(r); } });
    const low = h("input", { class: "in inv-n", inputmode: "numeric", autocomplete: "off", "aria-label": `${name}: running low from`, value: countText(r.draft.stockLowAt), oninput: () => {
      const p = parseCount(low.value);
      r.error = p.error || (p.value > 1000 ? "1000 at most." : "");
      if (!r.error) r.draft.stockLowAt = p.value;
      touch(r);
    } });
    const state = h("span", { class: "inv-s" });
    r.ui = { count, sw, back, low, state, err };
    r.el = h("tr", null,
      h("td", { "data-label": "" }, h("a", { class: "pg-title", href: `#/products/${enc(i.productId)}?sec=variants` }, i.productTitle), i.variantTitle && h("div", { class: "mu" }, i.variantTitle), i.productStatus === "draft" && badge("Draft", "y")),
      h("td", null, codeChip(i.sku)),
      h("td", null, h("div", { class: "inv-c" }, count, sw), err),
      h("td", null, state),
      h("td", null, back),
      h("td", null, low),
      h("td", { class: "r", "data-label": "" }, h("button", { type: "button", class: "b s", "aria-label": `Stock history of ${name}`, onclick: () => historyModal(i.variantId, name) }, "History")));
    drawRow(r);
    return r.el;
  }
  function drawRow(r) {
    if (!r.ui) return;
    const { count, sw, back, low, state, err } = r.ui;
    const counted = r.draft.stockCount !== null;
    if (count.value !== r.text) count.value = r.text;
    err.hidden = !r.error; err.textContent = r.error;
    if (r.error) count.setAttribute("aria-invalid", "true"); else count.removeAttribute("aria-invalid");
    sw.hidden = counted;
    if (sw.getAttribute("aria-checked") !== String(r.draft.inStock)) sw.setAttribute("aria-checked", String(r.draft.inStock));
    back.disabled = low.disabled = !counted;
    back.checked = r.draft.stockBackorder;
    if (document.activeElement !== low) low.value = countText(r.draft.stockLowAt);
    low.placeholder = String(settings.lowAt);
    const [words, tone] = stockState(r.draft, settings.lowAt);
    const owed = owedText(r.draft);
    clear(state).append(badge(words, tone));
    if (owed) state.append(h("small", { class: "mu" }, owed));
    if (r.note) state.append(h("small", { class: "inv-note", role: "status" }, r.note));
    r.el && r.el.classList.toggle("inv-ch", Boolean(r.error || stockPatch(r.draft, r.base)));
  }

  function drawList() {
    if (!rows.length) {
      const filtered = view.q || view.show !== "all";
      const words = { low: ["Nothing is running low", "Counted variants show here when few are left."], out: ["Nothing is sold out", ""], counted: ["Nothing is counted yet", "Under All, type how many you have of a variant to start counting it."] }[view.show];
      clear(list).append(h("div", { class: "pn" }, view.q ? emptyState("Nothing matches", "Try another word.") : filtered ? emptyState(words[0], words[1]) : emptyState("No products yet", "Products you send by post show here.")));
      return;
    }
    clear(list).append(h("section", { class: "pn pg-panel" }, h("div", { class: "tbw" }, h("table", { class: "tb inv-t" },
      h("thead", null, h("tr", null, ["Product", "SKU", "In stock", "Status", "Keep selling at 0", "Low from", ""].map((t, i) => h("th", { scope: "col" }, t || h("span", { class: "sr-only" }, i === 6 ? "History" : ""))))),
      h("tbody", null, rows.map((r) => r.el || buildRow(r)))))));
  }

  async function load(first) {
    const my = ++seq;
    if (first) { rows = []; next = null; clear(list).append(spinner("Loading stock…")); clear(moreEl); }
    try {
      const r = await fetchInventory({ q: view.q, show: view.show, cursor: first ? undefined : next, limit: 50 });
      if (my !== seq) return;
      settings = r.settings;
      if (r.counts) counts = r.counts;
      rows = rows.concat(r.items.map((i) => { const row = { note: "" }; reset(row, i); return row; }));
      next = r.nextCursor;
      drawTabs(); drawList(); update();
      clear(moreEl).append(loadMore(Boolean(next), () => load(false)) || "");
    } catch (err) { if (my === seq) clear(list).append(errorBox(err, () => load(first))); }
  }

  async function save() {
    const todo = changed();
    if (todo.some((r) => r.error)) return;
    let saved = 0;
    let refused = 0;
    for (let i = 0; i < todo.length; i += SAVE_AT_ONCE) {
      const part = todo.slice(i, i + SAVE_AT_ONCE);
      const res = await saveInventory(part.map((r) => ({ variantId: r.base.variantId, ...stockPatch(r.draft, r.base) })));
      res.items.forEach((x, n) => {
        const r = part[n];
        const typed = r.draft.stockCount;
        const now = { ...r.base, stockBackorder: r.draft.stockBackorder, stockLowAt: r.draft.stockLowAt, stockCount: x.stockCount, inStock: x.inStock, stockSeq: x.stockSeq };
        if (x.status === "conflict") {
          refused++;
          r.base = now; // saving again now sets it on purpose
          r.note = `Somebody else set this to ${countText(x.stockCount) || "not counted"}. Save again to use your number.`;
        } else {
          saved++;
          reset(r, now);
          r.note = typeof typed === "number" && x.stockCount !== typed ? `${typed - x.stockCount > 0 ? "Sold" : "Came back"} meanwhile: ${Math.abs(typed - x.stockCount)}` : "";
        }
        drawRow(r);
      });
    }
    update();
    if (saved) toast(`${plural(saved, "variant")} saved`);
    if (refused) toast(`${plural(refused, "variant")} not saved: somebody else changed the count`, "error");
    fetchInventory({ q: view.q, show: view.show, limit: 1 }).then((r) => { if (r.counts) { counts = r.counts; drawTabs(); } }).catch(() => {});
  }

  drawTabs();
  await load(true);
  return h("div", { class: "pg inv" },
    h("p", { class: "mu pg-sub" }, "Type how many you have to start counting. Each sale takes them off."),
    tabsHost,
    h("div", { class: "bar pg-bar" }, search),
    list, moreEl);
});
