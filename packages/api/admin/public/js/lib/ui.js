// Admin UI kit. Every function returns a DOM node.
import { append, clear, h } from "./h.js";
import { icon } from "./icons.js";

/** button("Save", { primary, danger, small, onClick, disabled, icon: "plus", type }) */
export function button(label, o = {}) {
  const cls = ["b", o.primary && "p", o.danger && "d", o.small && "s", o.class].filter(Boolean).join(" ");
  const b = h("button", { class: cls, type: o.type || "button", disabled: o.disabled, title: o.title, "aria-label": o.ariaLabel, onclick: o.onClick }, o.icon && icon(o.icon, o.small ? 14 : 16), label);
  return b;
}
/** Runs an async handler, disables the button while it runs, shows errors as toasts. */
export function asyncClick(fn) {
  return async (e) => {
    const b = e.currentTarget;
    if (b.disabled) return;
    b.disabled = true;
    try { await fn(e); } catch (err) { toast(err.message || "Something went wrong", "error"); } finally { b.disabled = false; }
  };
}
/** badge("Paid", "g") tones: g green, y amber, r red, bl blue, k dark, "" neutral. */
export const badge = (text, tone = "") => h("span", { class: `bd ${tone}`.trim() }, text);
export const panel = (title, ...children) => h("section", { class: "pn" }, title && h("h2", null, title), ...children);
export const muted = (text) => h("span", { class: "mu" }, text);
export const spinner = (label = "Loading…") => h("div", { class: "spin", role: "status" }, h("span", { class: "spin-dot" }), label);
export const emptyState = (title, body, action) => h("div", { class: "empty" }, h("strong", null, title), body && h("p", { class: "mu" }, body), action);
export function errorBox(err, retry) {
  return h("div", { class: "errbox", role: "alert" }, icon("alert", 18), h("div", null, h("strong", null, "Couldn't load this"), h("p", null, err && err.message ? err.message : String(err))), retry && button("Try again", { small: true, onClick: retry }));
}

/** field("Label", inputNode, { hint, error, id }) wraps a control with label, hint and error text. */
export function field(label, control, o = {}) {
  const id = o.id || control.id || `f${Math.random().toString(36).slice(2, 8)}`;
  if (!control.id) control.id = id;
  if (o.hint) control.setAttribute("aria-describedby", `${id}-h`);
  return h("div", { class: "fld" }, h("label", { class: "lb", for: id }, label, o.required && h("span", { class: "req", "aria-hidden": "true" }, " *")), control, o.hint && h("p", { class: "hint mu", id: `${id}-h` }, o.hint), o.error && h("p", { class: "fld-err", role: "alert" }, o.error));
}
export const input = (o = {}) => h("input", { class: "in", "aria-label": o["aria-label"] || o.ariaLabel, type: o.type || "text", name: o.name, value: o.value ?? "", placeholder: o.placeholder, maxlength: o.maxlength, min: o.min, max: o.max, step: o.step, required: o.required, disabled: o.disabled, readOnly: o.readOnly, autocomplete: o.autocomplete || "off", inputmode: o.inputmode, oninput: o.onInput, onchange: o.onChange });
export const textarea = (o = {}) => h("textarea", { class: "in ta", "aria-label": o["aria-label"] || o.ariaLabel, name: o.name, rows: o.rows || 4, placeholder: o.placeholder, maxlength: o.maxlength, required: o.required, disabled: o.disabled, oninput: o.onInput, onchange: o.onChange }, o.value ?? "");
/** select([{value,label}], value, onChange) */
export function select(options, value, onChange, o = {}) {
  const s = h("select", { class: "in sel", "aria-label": o["aria-label"] || o.ariaLabel, name: o.name, disabled: o.disabled, onchange: onChange }, options.map((x) => h("option", { value: x.value, selected: String(x.value) === String(value) }, x.label)));
  return s;
}
/** toggle(checked, onChange, "Label") : accessible switch. */
export function toggle(checked, onChange, label) {
  const b = h("button", { type: "button", role: "switch", "aria-checked": String(!!checked), class: "swb" + (checked ? " on" : ""), onclick: () => { const on = b.getAttribute("aria-checked") !== "true"; b.setAttribute("aria-checked", String(on)); b.classList.toggle("on", on); onChange && onChange(on); } }, h("span", { class: "sw" + (checked ? " on" : "") }), label && h("span", null, label));
  const sw = b.firstChild;
  new MutationObserver(() => sw.classList.toggle("on", b.getAttribute("aria-checked") === "true")).observe(b, { attributes: true, attributeFilter: ["aria-checked"] });
  return b;
}
export const checkbox = (checked, onChange, label) => h("label", { class: "ck" }, h("input", { type: "checkbox", checked: !!checked, onchange: (e) => onChange && onChange(e.target.checked) }), label && h("span", null, label));

/** table([{key,label,align,render(row)}], rows, { onRowClick, empty }) */
export function table(columns, rows, o = {}) {
  if (!rows.length) return o.empty || emptyState("Nothing here yet");
  const head = h("tr", null, columns.map((c) => h("th", { class: c.align === "right" ? "r" : "", scope: "col" }, c.label)));
  const body = rows.map((row) => {
    const tr = h("tr", { class: o.onRowClick ? "click" : "", tabindex: o.onRowClick ? 0 : undefined, onclick: o.onRowClick && ((e) => { if (!e.target.closest("button,a,input,select,label")) o.onRowClick(row); }), onkeydown: o.onRowClick && ((e) => { if (e.key === "Enter" && e.target === tr) o.onRowClick(row); }) }, columns.map((c) => h("td", { class: c.align === "right" ? "r" : "" }, c.render ? c.render(row) : row[c.key] ?? "")));
    return tr;
  });
  return h("div", { class: "tbw" }, h("table", { class: "tb" }, h("thead", null, head), h("tbody", null, body)));
}
/** tabs([{id,label,count?}], activeId, onSelect): the one tab bar for every screen. `count` renders as a muted number after the label. */
export function tabs(items, active, onSelect, o = {}) {
  return h("div", { class: "tabs", role: "tablist", "aria-label": o.label },
    items.map((t) => h("button", { type: "button", role: "tab", class: "tab" + (t.id === active ? " on" : ""), "aria-selected": String(t.id === active), onclick: () => onSelect(t.id) },
      t.label, t.count !== null && t.count !== undefined && h("span", { class: "tab-n num" }, " ", String(t.count)))));
}
/**
 * Figure tile: the one tile for Dashboard, Analytics and every overview.
 * statTile({ label, value, hint | foot, spark, tone: "warn"|"bad"|"ok", selected, onClick | href, attrs })
 * `hint` is a line of text; `foot` is a list of nodes (a delta badge and its "vs previous period"); `spark` is a sparkline beside the value;
 * `selected` (true/false) makes it a toggle button that shows a top accent when on.
 */
export function statTile(o) {
  const foot = o.foot ? [].concat(o.foot).filter(Boolean) : o.hint ? [o.hint] : [];
  const body = [
    h("div", { class: "lab" }, o.label),
    h("div", { class: "kpi-vr" }, h("div", { class: "val num", title: o.valueTitle }, String(o.value)), o.spark && h("span", { class: "kpi-sp" }, o.spark)),
    foot.length > 0 && h("div", { class: "dl" }, ...foot),
  ];
  const toggle = o.selected !== undefined;
  const cls = `pn kpi-c${o.tone ? ` ${o.tone}` : ""}${o.onClick || o.href ? " btn" : ""}${o.selected ? " on" : ""}`;
  const attrs = { class: cls, ...(o.attrs || {}) };
  if (o.href) return h("a", { ...attrs, href: o.href }, ...body);
  if (o.onClick) return h("button", { ...attrs, type: "button", "aria-pressed": toggle ? String(!!o.selected) : undefined, onclick: o.onClick }, ...body);
  return h("div", attrs, ...body);
}
/** A technical value (SKU, product id, supplier SKU): monospace chip. Empty shows a dash. */
export const codeChip = (text) => (text ? h("code", { class: "cc" }, text) : h("span", { class: "mu" }, "–"));
/** Copy-to-clipboard icon button. */
export function copyButton(text, label = "Copy") {
  return h("button", { type: "button", class: "b s cpy", title: label, "aria-label": label, onclick: async (e) => {
    const btn = e.currentTarget; // read before the await: the browser clears currentTarget once the handler yields
    try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Couldn't copy: select the text instead", "error"); }
    btn.blur();
  } }, icon("copy", 14));
}
/** http(s) URL or null. */
export function safeUrl(u) { try { const x = new URL(String(u || "")); return x.protocol === "https:" || x.protocol === "http:" ? x.href : null; } catch { return null; } }
/** Link to an outside site: opens in a new tab, shows the host. */
export function extLink(url, label) {
  const href = safeUrl(url);
  if (!href) return null;
  let host = ""; try { host = new URL(href).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
  return h("a", { class: "ext", href, target: "_blank", rel: "noopener noreferrer", "aria-label": `Open ${label || host} in a new tab` }, label || host, icon("external", 14));
}
/** Cursor "Load more" footer for keyset lists. */
export function loadMore(hasMore, onMore) {
  return hasMore ? h("div", { class: "more" }, button("Load more", { onClick: asyncClick(onMore) })) : null;
}

// ---- overlays ----
let toastHost;
export function toast(message, tone = "ok") {
  toastHost ||= document.body.appendChild(h("div", { class: "toasts", "aria-live": "polite" }));
  const t = h("div", { class: `toast ${tone}`, role: tone === "error" ? "alert" : "status" }, tone === "error" ? icon("alert", 16) : icon("check", 16), message);
  toastHost.append(t);
  setTimeout(() => t.remove(), tone === "error" ? 7000 : 3500);
}
/** modal({ title, body: Node, actions: [Node], onClose, beforeClose }) -> { close() }. Esc closes, focus is trapped, focus returns on close.
 *  beforeClose (optional, may be async) runs for the X, Esc and a click outside; return false to keep the dialog open (unsaved changes). close() always closes. */
const dialogs = []; // open dialogs, topmost last: only that one reacts to keys, and everything under it is inert
function settleDialogs() {
  const app = document.getElementById("app");
  if (app) app.inert = dialogs.length > 0;
  dialogs.forEach((d, i) => { d.inert = i < dialogs.length - 1; });
  document.documentElement.classList.toggle("has-dialog", dialogs.length > 0);
}
export function modal(o) {
  const prev = document.activeElement;
  const close = () => {
    if (!dialogs.includes(back)) return;
    dialogs.splice(dialogs.indexOf(back), 1);
    back.remove(); document.removeEventListener("keydown", onKey, true);
    settleDialogs(); // before the focus goes back: an inert element cannot take it
    // Back to where the person was; if that is gone or under another dialog, to the top dialog or the page.
    const top = dialogs[dialogs.length - 1];
    const usable = prev && prev.isConnected && prev !== document.body && (!top || top.contains(prev));
    const to = usable ? prev : top ? top.querySelector(".modal") : document.getElementById("main");
    if (to && to.focus) to.focus({ preventScroll: !usable });
    o.onClose && o.onClose();
  };
  const request = async () => { if (o.beforeClose && (await o.beforeClose()) === false) return; close(); };
  const dlg = h("div", { class: "modal" + (o.class ? ` ${o.class}` : ""), role: "dialog", "aria-modal": "true", "aria-label": o.title, tabindex: "-1" }, h("div", { class: "modal-h" }, h("h2", null, o.title), h("button", { class: "b s", type: "button", "aria-label": "Close", onclick: request }, icon("close", 14))), h("div", { class: "modal-b" }, o.body), o.actions && h("div", { class: "modal-f" }, o.actions));
  const back = h("div", { class: "back", onmousedown: (e) => e.target === back && request() }, dlg);
  const onKey = (e) => {
    if (dialogs[dialogs.length - 1] !== back) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); request(); }
    if (e.key === "Tab") {
      const f = [...dlg.querySelectorAll("a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex='-1'])")];
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  document.addEventListener("keydown", onKey, true);
  document.body.append(back);
  dialogs.push(back);
  window.dispatchEvent(new CustomEvent("admin:dialog")); // the phone menu closes when a dialog opens over it
  settleDialogs();
  (dlg.querySelector("input,select,textarea") || dlg).focus();
  return { close, el: dlg };
}
/** confirmDialog({ title, message, confirmLabel, danger }) -> Promise<boolean> */
export function confirmDialog(o) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } m.close(); };
    const m = modal({ title: o.title, body: h("p", null, o.message), onClose: () => { if (!done) { done = true; resolve(false); } }, actions: [button("Cancel", { onClick: () => finish(false) }), button(o.confirmLabel || "Confirm", { primary: !o.danger, danger: o.danger, onClick: () => finish(true) })] });
  });
}
/** Debounce helper for search boxes. */
export function debounce(fn, ms = 300) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
export { append, clear, h, icon };
