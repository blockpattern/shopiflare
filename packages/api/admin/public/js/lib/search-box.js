// The search box: a button in the top bar, Cmd/Ctrl+K or "/" anywhere. Pages, settings and actions match on this device; orders, customers and
// products come from GET /api/admin/find after a short pause. Choosing a result opens its page and goes to the exact field (lib/anchors.js).
// Keyboard: a combobox with a listbox. Focus stays in the box; the arrow keys move the highlighted option.
import { goToAnchor } from "./anchors.js";
import { api } from "./api.js";
import { clear, h } from "./h.js";
import { icon } from "./icons.js";
import { current, navigate } from "./router.js";
import { entries, nearEntries, searchEntries, starters } from "./search.js";
import { badge, modal } from "./ui.js";

const PAUSE_MS = 250;
const isMac = /Mac|iPhone|iPad/.test((globalThis.navigator && (navigator.platform || navigator.userAgent)) || "");
const enc = encodeURIComponent;

/** Same page, another place on it: go there without redrawing, so unsaved edits stay. */
function open(href) {
  const [path, q] = href.slice(1).split("?");
  const want = new URLSearchParams(q || "");
  const at = want.get("at");
  const now = current();
  const same = now.path === path && [...want].every(([k, v]) => k === "at" || now.query.get(k) === v);
  if (at && same) goToAnchor(document.getElementById("app"), at, { path, tries: 5 });
  else if (same && now.query.size === want.size) document.getElementById("main").focus(); // already here: redrawing would drop unsaved edits
  else navigate(href.slice(1));
}

const recordRows = (r) => [
  ...r.orders.map((o) => ({ label: `Order ${o.reference}`, where: o.customerName, kindLabel: "Order", href: `#/orders/${enc(o.id)}` })),
  ...r.products.map((p) => ({ label: p.title, where: [p.sku, p.status !== "active" && p.status].filter(Boolean).join(" · ") || "Products", kindLabel: "Product", href: `#/products/${enc(p.id)}` })),
  ...r.customers.map((c) => ({ label: c.name || c.email, where: c.email, kindLabel: "Customer", href: `#/customers/${enc(c.email)}` })),
];
const furtherRows = (q) => {
  const rows = [
  { label: `Search customers for “${q}”`, where: "By name or email", kindLabel: "Customers", href: `#/customers?q=${enc(q)}` },
  { label: `Search orders for “${q}”`, where: "By name, email or number", kindLabel: "Orders", href: `#/orders?q=${enc(q)}` },
  { label: `Search products for “${q}”`, where: "By title, SKU or tag", kindLabel: "Products", href: `#/products?q=${enc(q)}` },
  ];
  return /\d/.test(q) && !q.includes("@") ? [rows[1], rows[0], rows[2]] : rows; // a number is most likely an order
};

let openDialog = null;
export function openSearch(cond) {
  if (openDialog) return;
  const list = entries(cond);
  let options = [];
  let active = 0;
  let turn = 0;
  let timer = null;
  let moved = false; // the person chose an option with the arrows or the pointer
  let records = { q: "", rows: [], failed: false, truncated: false };
  let enter = false; // Enter was pressed before the lookup answered

  const box = h("input", { class: "sb-in", type: "search", placeholder: "Search pages, settings, orders, products", "aria-label": "Search the admin", role: "combobox", "aria-expanded": "true", "aria-controls": "sb-list", "aria-autocomplete": "list", autocomplete: "off", spellcheck: "false", maxlength: 120 });
  const listEl = h("div", { class: "sb-list", id: "sb-list", role: "listbox", "aria-label": "Results" });
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });
  const dlg = modal({
    title: "Search", class: "search-dlg", onClose: () => { openDialog = null; clearTimeout(timer); turn++; },
    body: h("div", { style: { display: "contents" } }, box, listEl, live, h("div", { class: "sb-f", "aria-hidden": "true" }, "↑ ↓ to move · Enter to open · Esc to close")),
  });
  openDialog = dlg;

  const choose = (o) => { dlg.close(); open(o.href); };
  function highlight(i, scroll = true) {
    active = options.length ? (i + options.length) % options.length : 0;
    listEl.querySelectorAll('[role="option"]').forEach((el, n) => el.setAttribute("aria-selected", String(n === active)));
    const el = document.getElementById(`sb-${active}`);
    if (el && options.length) { box.setAttribute("aria-activedescendant", el.id); if (scroll && el.scrollIntoView) el.scrollIntoView({ block: "nearest" }); } else box.removeAttribute("aria-activedescendant");
  }
  function draw() {
    const q = box.value.trim();
    const found = searchEntries(list, q);
    const settled = q.length < 2 || records.q === q;
    const rows = records.q === q ? records.rows : [];
    const near = q && settled && !found.length && !rows.length ? nearEntries(list, q) : []; // a guess never outranks a real record
    const groups = q
      ? [["Pages, settings and actions", found], [near.length ? "Did you mean" : "", near], ["Records", rows], [found.length || rows.length ? "Look further" : "", q.length >= 2 ? furtherRows(q) : []]]
      : [["Quick actions", starters(list)]];
    options = [];
    clear(listEl);
    if (q && !settled && !found.length) listEl.append(h("p", { class: "sb-e mu", role: "presentation" }, "Searching…"));
    else if (q && !found.length && !rows.length) listEl.append(h("p", { class: "sb-e mu", role: "presentation" }, `Nothing called “${q}”.`, records.failed && records.q === q ? " Orders and products could not be searched: check your connection." : records.truncated ? " Only part of your product list was checked: use the product search below." : ""));
    groups.forEach(([title, items], g) => {
      if (!items.length) return;
      listEl.append(h("div", { role: "group", "aria-labelledby": title ? `sb-g${g}` : undefined, "aria-label": title ? undefined : "Search in a list" }, title && h("div", { class: "sb-g", id: `sb-g${g}` }, title), items.map((o) => {
        const n = options.push(o) - 1;
        return h("div", { class: "sb-o", role: "option", id: `sb-${n}`, "aria-selected": "false", onclick: () => choose(o), onmousemove: () => { if (n !== active) { moved = true; highlight(n, false); } } },
          h("div", { class: "grow" }, h("b", null, o.label), (o.where || o.note) && h("small", null, [o.where, o.note].filter(Boolean).join(" · "))), badge(o.kindLabel));
      })));
    });
    highlight(0);
    const n = found.length + rows.length;
    live.textContent = q ? (!settled && !n ? "Searching" : n ? `${n} ${n === 1 ? "result" : "results"}` : near.length ? `No exact match. ${near.length} close` : "No results") : "";
  }
  async function lookup(q) {
    const my = ++turn;
    let next;
    try { const r = await api.get("/api/admin/find", { q }); next = { q, rows: recordRows(r), failed: false, truncated: Boolean(r.truncated) }; } catch { next = { q, rows: [], failed: true, truncated: false }; }
    if (my !== turn) return; // something newer was typed, or the box closed
    records = next;
    // The first result is highlighted, unless the person already moved: then their choice stays put when the records arrive.
    const at = moved && options[active] && options[active].href;
    draw();
    const again = at ? options.findIndex((o) => o.href === at) : -1;
    if (again > 0) highlight(again);
    if (enter && options[active]) choose(options[active]);
  }
  box.addEventListener("input", () => {
    clearTimeout(timer);
    turn++;
    moved = false;
    enter = false;
    draw();
    const q = box.value.trim();
    if (q.length >= 2) timer = setTimeout(() => lookup(q), PAUSE_MS);
  });
  box.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "ArrowDown") { e.preventDefault(); moved = true; highlight(active + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); moved = true; highlight(active - 1); }
    else if (e.key === "Enter") {
      e.preventDefault();
      const q = box.value.trim();
      // Typed fast: with no page or setting to open yet, wait for the records instead of opening the wrong thing.
      if (q.length >= 2 && records.q !== q && !moved && !searchEntries(list, q).length) { if (!enter) { enter = true; clearTimeout(timer); lookup(q); } } else if (options[active]) choose(options[active]);
    }
  });
  draw();
}

// WCAG 2.1.4: a single-character shortcut must be possible to turn off (voice control and slips can press it by accident).
const SLASH_KEY = "admin-slash-search";
export const slashOn = () => { try { return localStorage.getItem(SLASH_KEY) !== "off"; } catch { return true; } };
export function setSlash(on) { try { if (on) localStorage.removeItem(SLASH_KEY); else localStorage.setItem(SLASH_KEY, "off"); } catch { /* private mode: stays on */ } }

/** The top bar button. Also listens for Cmd/Ctrl+K anywhere, and "/" when nothing is being typed. */
export function searchButton(cond) {
  document.addEventListener("keydown", (e) => {
    const typing = e.target.closest && e.target.closest("input,textarea,select,[contenteditable]");
    const k = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k";
    const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey && !typing && slashOn();
    if ((!k && !slash) || document.querySelector(".modal")) return; // never on top of another dialog
    e.preventDefault();
    openSearch(cond);
  });
  return h("button", { type: "button", class: "srch", "aria-haspopup": "dialog", "aria-keyshortcuts": isMac ? "Meta+K" : "Control+K", onclick: () => openSearch(cond) },
    icon("search", 16), h("span", { class: "grow" }, "Search"), h("kbd", { "aria-hidden": "true" }, isMac ? "⌘K" : "Ctrl K"));
}
