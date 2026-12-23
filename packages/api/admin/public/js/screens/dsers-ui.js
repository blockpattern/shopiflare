// Small helpers shared by the DSers screens. They only assemble the shared kit (lib/ui.js, 12-patterns.css) so the DSers tabs read like the rest
// of the admin; the few `.ds-*` classes they use (css-src/36-dsers.css) are layout glue, never a second look for a pattern.
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { badge, codeChip, copyButton, select, tabs } from "../lib/ui.js";
import { FILE_FORMATS, readFormat, writeFormat } from "./dsers-orders-model.js";

/**
 * Second-level filter (a screen has one tab bar, so a filter under the hub tabs is a select in the filter bar).
 * Renders "Label (count)" options into `host`. o.inline: only the select, for a host that already sits inside a `.bar`.
 */
export function mountFilter(host, items, active, onSelect, o = {}) {
  const hadFocus = host.contains(document.activeElement);
  const sel = select(items.map((t) => ({ value: t.id, label: t.count === undefined || t.count === null ? t.label : `${t.label} (${t.count})` })), active, (e) => onSelect(e.target.value), { ariaLabel: o.label });
  host.replaceChildren(o.inline ? sel : h("div", { class: "bar" }, sel));
  if (hadFocus) sel.focus({ preventScroll: true });
  return sel;
}

/**
 * The shared tabs() bar rendered into `host` (replacing what was there). Adds what tabs() does not have:
 *   items[].hint   a screen-reader hint after the count ("to send"), also its tooltip
 *   o.roving       one tab stop, Arrow/Home/End move to and open a tab (WAI-ARIA tabs), focus survives the re-render
 *   o.idPrefix, o.controls  ids and aria-controls for a tab panel
 * Call it again to repaint (counts changed, another tab opened).
 */
export function mountTabs(host, items, active, onSelect, o = {}) {
  const hadFocus = host.contains(document.activeElement);
  const el = tabs(items.map(({ id, label, count }) => ({ id, label, count })), active, onSelect, { label: o.label });
  const btns = [...el.children];
  items.forEach((t, i) => {
    const b = btns[i];
    b.dataset.tab = t.id;
    if (o.idPrefix) b.id = `${o.idPrefix}${t.id}`;
    if (o.controls) b.setAttribute("aria-controls", o.controls);
    if (t.hint) { b.title = t.hint; b.append(h("span", { class: "sr-only" }, ` ${t.hint}`)); }
    if (o.roving) b.tabIndex = t.id === active ? 0 : -1;
  });
  if (o.roving) {
    el.addEventListener("keydown", (e) => {
      const i = items.findIndex((t) => t.id === active), n = items.length;
      const to = e.key === "ArrowRight" ? (i + 1) % n : e.key === "ArrowLeft" ? (i + n - 1) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1;
      if (to < 0) return;
      e.preventDefault();
      onSelect(items[to].id);
    });
  }
  host.replaceChildren(el);
  if (hadFocus) { const on = el.querySelector('[aria-selected="true"]'); on && on.focus({ preventScroll: true }); }
  return el;
}

/** The shared callout: tone "ok" | "bad" | "warn" | "" (plain). Children go in the text column. */
export const callout = (tone, ...children) => h("div", { class: `callout ${tone || "info"}`, role: tone === "bad" ? "alert" : tone === "ok" ? "status" : "note" }, tone && icon(tone === "ok" ? "check" : "alert", 18), h("div", null, ...children));

/** A SKU / id as a code chip with a copy button next to it (empty shows a dash). */
export const codeCopy = (text, label) => (text ? h("span", { class: "ds-cp" }, codeChip(text), copyButton(text, label || `Copy ${text}`)) : codeChip(text));

/** A badge with a leading icon (state is text plus a shape, never colour alone). */
export function iconBadge(text, tone, name) {
  const b = badge(text, tone);
  if (name) b.prepend(icon(name, 12));
  return b;
}

/** Sticky bulk-action bar: the shared `.bulk` markup (strong + small buttons), pinned to the bottom while a list scrolls. */
export const bulkBar = (label, ...children) => h("div", { class: "bulk ds-pin", role: "region", "aria-label": label }, ...children);

/** The shared search + filter row (see products.js, audit.js): `.bar` > `input.in[type=search]`, then any selects. Returns { el, input }. */
export function searchBar({ value, placeholder, label, onInput }, ...more) {
  const input = h("input", { class: "in", type: "search", value, placeholder, "aria-label": label, autocomplete: "off", oninput: onInput });
  return { el: h("div", { class: "bar", role: "group", "aria-label": "Search and filters" }, input, ...more), input };
}

/** File type radio group (.xlsx or .csv), remembered across the DSers screens. Returns { el, value() }. */
export function formatPicker(current = readFormat(), onChange, name = "dsers-fmt") {
  let value = current;
  const el = h("fieldset", { class: "ds-fmt" },
    h("legend", { class: "lb" }, "File type"),
    FILE_FORMATS.map((f) => h("label", { class: "ck ds-opt" },
      h("input", { type: "radio", class: "cbx", name, value: f.id, checked: f.id === value, onchange: () => { value = f.id; writeFormat(value); onChange && onChange(value); } }),
      h("span", null, h("b", null, f.label), h("span", { class: "mu ds-opt-n" }, f.note)))));
  return { el, value: () => value };
}

/** Drag-and-drop file target, built like the media screen's (`.md-drop`). onFile(file) is called once per chosen file. */
export function dropZone({ id, title, help, accept, onFile, busy = false, label = "Choose a file" }) {
  const input = h("input", { type: "file", class: "sr-only", id, accept, "aria-label": title, onchange: (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) onFile(f); } });
  const zone = h("div", { class: "md-drop" + (busy ? " busy" : "") },
    icon("upload", 24), h("strong", null, title), help && h("p", { class: "mu" }, help),
    h("label", { class: "b p", for: id, role: "button", tabindex: 0, onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } } }, icon("plus", 16), label));
  zone.addEventListener("dragover", (e) => { e.preventDefault(); zone.classList.add("over"); });
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => { e.preventDefault(); zone.classList.remove("over"); const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) onFile(f); });
  return h("div", null, input, zone);
}

/** Collapsible block (native details). */
export const disclosure = (title, body, { open = false, cls = "" } = {}) => h("details", { class: `ds-det ${cls}`.trim(), open: open ? "" : undefined }, h("summary", null, h("span", null, title), icon("chevron", 14)), h("div", { class: "ds-det-b" }, body));

