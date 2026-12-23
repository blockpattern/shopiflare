// Shared DOM helpers for the content, inbox, settings and audit screens: unsaved-changes guard, bound form fields,
// reorderable lists, media field, problem boxes. Strings are always inserted as text through h().
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { announce, handleAttrs, sortable } from "../lib/drag.js";
import { button, confirmDialog, field, input, select, textarea, toast } from "../lib/ui.js";

// ---------------------------------------------------------------- unsaved changes guard (lib/leave.js)
export { setDirtyCheck } from "../lib/leave.js";
/** Ask before throwing away edits inside a screen (switching tabs, opening another record). Resolves true when it is fine to go on. */
export async function confirmLeave(isDirty) {
  if (!isDirty()) return true;
  return confirmDialog({ title: "Discard unsaved changes?", message: "You have changes that are not saved. If you continue they will be lost.", confirmLabel: "Discard changes", danger: true });
}

// ---------------------------------------------------------------- small shared renderers
export const dash = "–";
export function problemsBox(problems, { title = "Fix these before saving", tone = "error" } = {}) {
  const box = h("div", { class: "pr-box " + tone, role: tone === "error" ? "alert" : "status", hidden: !problems.length });
  if (problems.length) box.append(icon("alert", 16), h("div", null, h("strong", null, title), h("ul", null, problems.map((p) => h("li", null, p)))));
  return box;
}
/** Replace the contents of a `problemsBox` in place. */
export function setProblems(box, problems, title = "Fix these before saving") {
  clear(box);
  box.hidden = !problems.length;
  if (problems.length) box.append(icon("alert", 16), h("div", null, h("strong", null, title), h("ul", null, problems.map((p) => h("li", null, p)))));
}
export const notice = (text, tone = "warn", extra) => h("div", { class: `pr-box ${tone}`, role: "note" }, icon("alert", 16), h("div", null, text, extra));
/** 403 / error / empty states in one place. */
export function loadErrorBox(err, retry) {
  const forbidden = err && err.status === 403;
  return h("div", { class: "errbox", role: "alert" }, icon("alert", 18), h("div", { class: "grow" }, h("strong", null, forbidden ? "You don't have access to this" : "Couldn't load this"), h("p", null, forbidden ? "Only the store owner can open this section." : err && err.message ? err.message : String(err))), !forbidden && retry && button("Try again", { small: true, onClick: retry }));
}

// ---------------------------------------------------------------- bound fields (they write straight into `obj[key]`)
/**
 * textField("Headline", obj, "headline", touch, { max, hint, multiline, rows, placeholder, required, readOnly })
 * `touch` is called after every edit (the owner recomputes dirty state and problems).
 */
export function textField(label, obj, key, touch, o = {}) {
  const common = { value: obj[key] ?? "", maxlength: o.max, placeholder: o.placeholder, required: o.required, disabled: o.disabled, onInput: (e) => { obj[key] = e.target.value; touch(); } };
  const ctl = o.multiline ? textarea({ ...common, rows: o.rows || 3 }) : input({ ...common, type: o.type || "text", inputmode: o.inputmode, autocomplete: o.autocomplete });
  if (o.mono) ctl.classList.add("mono");
  return field(label, ctl, { hint: o.hint, required: o.required });
}
/** Like textField for a value that may be null when empty (writes null instead of ""). */
export function nullableText(label, obj, key, touch, o = {}) {
  const ctl = input({ value: obj[key] ?? "", maxlength: o.max, placeholder: o.placeholder, disabled: o.disabled, onInput: (e) => { obj[key] = e.target.value.trim() === "" ? null : e.target.value; touch(); } });
  return field(label, ctl, { hint: o.hint });
}
export function selectField(label, options, obj, key, touch, o = {}) {
  const ctl = select(options, obj[key] ?? options[0].value, (e) => { obj[key] = e.target.value; touch(); o.onChange && o.onChange(e.target.value); }, { disabled: o.disabled });
  return field(label, ctl, { hint: o.hint });
}
export function numberField(label, obj, key, touch, o = {}) {
  const ctl = input({ type: "number", value: obj[key] ?? "", min: o.min, max: o.max, step: o.step || 1, inputmode: "numeric", disabled: o.disabled, onInput: (e) => { const v = e.target.value; obj[key] = v === "" ? "" : Number(v); touch(); } });
  return field(label, ctl, { hint: o.hint });
}
/** Button label + link pair stored as obj[key] = { label, url } | null. */
export function ctaFields(label, obj, key, touch, o = {}) {
  if (!obj[key]) obj[key] = { label: "", url: "" };
  const cta = obj[key];
  const l = input({ value: cta.label ?? "", maxlength: 40, placeholder: o.labelPlaceholder || "Button label", "aria-label": `${label} label`, onInput: (e) => { cta.label = e.target.value; touch(); } });
  const u = input({ value: cta.url ?? "", maxlength: 500, placeholder: o.urlPlaceholder || "/collections/all", "aria-label": `${label} link`, onInput: (e) => { cta.url = e.target.value; touch(); } });
  const idl = `cta${Math.random().toString(36).slice(2, 8)}`;
  return h("div", { class: "fld", role: "group", "aria-labelledby": idl }, h("span", { class: "lb", id: idl }, label), h("div", { class: "cta-row" }, l, u), h("p", { class: "hint mu" }, o.hint || "Leave both empty for no button. The link is a site path (/collections/all), an https:// URL or a mailto: link."));
}

// ---------------------------------------------------------------- media field
// The Worker serves `/media/` + the R2 key, and keys start with `media/` (so `/media/media/2026/12/x.webp`). Same rule as lib/media-picker.js.
export const mediaSrc = (ref) => (ref ? (ref.r2Key ? "/media/" + ref.r2Key : ref.externalUrl || "") : "");
let pickerPromise;
function loadPicker() {
  pickerPromise ||= import("../lib/media-picker.js").then((m) => m.pickMedia).catch(() => null);
  return pickerPromise;
}
/**
 * Image chooser storing obj[key] = { r2Key, externalUrl, alt } | null. Uses the media library picker when it exists
 * and falls back to a plain https:// URL field when it does not.
 */
export function mediaField(label, obj, key, touch, o = {}) {
  const host = h("div", { class: "fld media-fld", role: "group" });
  const lid = `mf${Math.random().toString(36).slice(2, 8)}`;
  let picker = undefined;
  loadPicker().then((p) => { picker = p; draw(); });
  function set(ref) { obj[key] = ref; touch(); draw(); }
  function draw() {
    clear(host);
    const ref = obj[key];
    const src = mediaSrc(ref);
    host.setAttribute("aria-labelledby", lid);
    host.append(h("span", { class: "lb", id: lid }, label));
    const row = h("div", { class: "media-row" });
    row.append(src ? h("img", { class: "media-thumb", src, alt: "" }) : h("div", { class: "media-thumb empty", "aria-hidden": "true" }, icon("media", 22)));
    const side = h("div", { class: "media-side" });
    if (picker) {
      side.append(h("div", { class: "row" },
        button(src ? "Change" : "Choose from library", { small: true, disabled: o.disabled, onClick: async () => {
          const r = await picker({ kind: o.kind || "image" });
          if (r) set({ r2Key: r.r2Key, externalUrl: null, alt: ref && ref.alt ? ref.alt : r.alt || "" });
        } }),
        src && button("Remove", { small: true, disabled: o.disabled, onClick: () => set(null) })));
    } else {
      const u = input({ value: ref && ref.externalUrl ? ref.externalUrl : "", placeholder: "https://… image address", "aria-label": `${label} address`, disabled: o.disabled, onInput: (e) => {
        const v = e.target.value.trim();
        obj[key] = v ? { r2Key: null, externalUrl: v, alt: (obj[key] && obj[key].alt) || "" } : null;
        touch();
      }, onChange: draw });
      side.append(u, h("p", { class: "hint mu" }, "The media library isn't available here, so paste an https:// image address."));
    }
    if (ref && (ref.r2Key || ref.externalUrl) && !o.noAlt) {
      side.append(field("Alt text", input({ value: ref.alt || "", maxlength: 200, disabled: o.disabled, onInput: (e) => { ref.alt = e.target.value; touch(); } }), { hint: "Describe the image for people who can't see it. Required." }));
    }
    row.append(side);
    host.append(row);
    if (o.hint) host.append(h("p", { class: "hint mu" }, o.hint));
  }
  draw();
  return host;
}

/**
 * Library video chooser storing obj[key] = { r2Key, externalUrl: null, alt: "" } | null. Shows a small muted preview of the chosen file.
 * `o.onChange` runs after a choice or removal (for example to redraw the form).
 */
export function videoField(label, obj, key, touch, o = {}) {
  const host = h("div", { class: "fld media-fld", role: "group" });
  const lid = `vf${Math.random().toString(36).slice(2, 8)}`;
  let picker = null;
  loadPicker().then((p) => { picker = p; draw(); });
  function set(ref) { obj[key] = ref; touch(); draw(); if (o.onChange) o.onChange(); }
  function draw() {
    clear(host);
    const ref = obj[key];
    const src = ref && ref.r2Key ? mediaSrc(ref) : "";
    host.setAttribute("aria-labelledby", lid);
    host.append(h("span", { class: "lb", id: lid }, label));
    const row = h("div", { class: "media-row" });
    row.append(src ? h("video", { class: "media-thumb", src: `${src}#t=0.1`, muted: true, preload: "metadata", playsinline: true, "aria-hidden": "true", tabindex: "-1" }) : h("div", { class: "media-thumb empty", "aria-hidden": "true" }, icon("media", 22)));
    const side = h("div", { class: "media-side" });
    if (src) side.append(h("p", { class: "mu" }, String(ref.r2Key).split("/").pop()));
    if (picker) {
      side.append(h("div", { class: "row" },
        button(src ? "Change" : "Choose from library", { small: true, disabled: o.disabled, onClick: async () => {
          const r = await picker({ kind: "video" });
          if (r) set({ r2Key: r.r2Key, externalUrl: null, alt: "" });
        } }),
        src && button("Remove", { small: true, disabled: o.disabled, onClick: () => set(null) })));
    } else {
      side.append(h("p", { class: "hint mu" }, "The media library isn't available here."));
    }
    row.append(side);
    host.append(row);
    if (o.hint) host.append(h("p", { class: "hint mu" }, o.hint));
  }
  draw();
  return host;
}

// ---------------------------------------------------------------- reorderable list
/**
 * repeater(list, { noun, render(item, i) -> Node, make() -> newItem, max, min, onChange, addLabel, empty })
 * Edits `list` IN PLACE (add, remove, reorder) and calls onChange() after each structural change.
 * Each row has a drag handle (drag with the mouse, or focus it and use the arrow keys) and a remove button.
 */
export function repeater(list, o) {
  const noun = o.noun || "item";
  const listEl = h("div", { class: "rp-list", role: "list" });
  const addBtn = button(o.addLabel || `Add ${noun}`, { small: true, icon: "plus", disabled: o.disabled, onClick: () => { list.push(o.make()); draw(list.length - 1); o.onChange && o.onChange(); } });
  const wrap = h("div", { class: "rp" }, listEl, h("div", { class: "rp-foot" }, addBtn));
  function draw(focusIndex) {
    clear(listEl);
    if (list.length) listEl.setAttribute("role", "list"); else listEl.removeAttribute("role"); // an empty list has no list items to own
    if (!list.length && o.empty) listEl.append(h("p", { class: "mu rp-empty" }, o.empty));
    list.forEach((item, i) => {
      const del = h("button", { type: "button", class: "b s rp-del", disabled: o.disabled || (o.min !== undefined && list.length <= o.min), "aria-label": `Remove ${noun} ${i + 1}`, title: "Remove", onclick: () => { list.splice(i, 1); draw(Math.min(i, list.length - 1)); o.onChange && o.onChange(); announce(`${noun} removed`); } }, icon("trash", 14));
      const row = h("div", { class: "rp-row", role: "listitem" }, h("button", { ...handleAttrs(`Reorder ${noun} ${i + 1}`), disabled: o.disabled || list.length < 2 }, icon("drag", 18)), h("div", { class: "rp-body" }, o.render(item, i)), del);
      listEl.append(row);
    });
    addBtn.disabled = !!o.disabled || (o.max !== undefined && list.length >= o.max);
    addBtn.title = o.max !== undefined && list.length >= o.max ? `At most ${o.max}` : "";
    if (focusIndex !== undefined && focusIndex >= 0) {
      const el = listEl.children[focusIndex] && listEl.children[focusIndex].querySelector(".rp-body input, .rp-body textarea, .rp-body select");
      if (el) requestAnimationFrame(() => el.focus());
    }
  }
  sortable(listEl, { items: () => [...listEl.querySelectorAll(":scope > .rp-row")], handle: ".drag", onReorder: (from, to) => { const [x] = list.splice(from, 1); list.splice(to, 0, x); draw(); o.onChange && o.onChange(); }, refocus: true });
  draw();
  return wrap;
}

// ---------------------------------------------------------------- misc
/** Download text as a file in the browser. */
export function downloadText(filename, text, type = "text/plain;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h("a", { href: url, download: filename, hidden: true });
  document.body.append(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
}
/** Sets page-header buttons for a tab: Discard + primary. Returns { update(dirty, busy) }. */
export function headerActions(setActions, { primaryLabel, onSave, onDiscard, extra = [] }) {
  const discard = button("Discard", { disabled: true, onClick: () => onDiscard() });
  const save = button(primaryLabel, { primary: true, disabled: true, onClick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await onSave(); } catch (err) { toast(err.message || "Couldn't save", "error"); } finally { b.disabled = false; api.update(); }
  } });
  save.dataset.save = ""; // keeps the header in view (10-base.css): saving is in the same place on every page
  const api = {
    discard, save,
    state: { dirty: false, blocked: false },
    update(dirty = api.state.dirty, blocked = api.state.blocked) {
      api.state = { dirty, blocked };
      discard.disabled = !dirty;
      save.disabled = !dirty || blocked;
      save.title = blocked ? "Fix the problems listed on the page first" : "";
    },
  };
  setActions([...extra, discard, save]);
  return api;
}
export const storeDomain = (state) => (state.store && (state.store.domain || state.store.name)) || "your store";
/**
 * Origin of the public storefront, for links and previews: the store's own domain. On this computer the admin and the storefront are the same
 * server under two names (localhost and 127.0.0.1), so the storefront is the other one. Never a relative link: on the admin's own address
 * every page is the admin.
 */
export function storefrontBase(state, loc = location) {
  const other = { localhost: "127.0.0.1", "127.0.0.1": "localhost" }[loc.hostname];
  if (other) return `${loc.protocol}//${other}${loc.port ? `:${loc.port}` : ""}`;
  const d = state.store && state.store.domain;
  return !d || loc.hostname === d ? "" : `https://${d}`;
}
