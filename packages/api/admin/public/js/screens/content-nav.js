// Content > Navigation: header and footer menus. Add, edit, delete, reorder (drag, or arrow keys on the handle, or the Up/Down buttons).
// ADAPTER (docs/api-admin-operations.md, "Navigation"):
//   GET /api/admin/navigation -> { header: [{ id, label, url }], footer: [...] }
//   PUT /api/admin/navigation { header?: [{ label, url }], footer?: [...] } -> same shape + contentVersion
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { announce, handleAttrs, refocus, sortable } from "../lib/drag.js";
import { button, input } from "../lib/ui.js";
import { notice, problemsBox, setProblems } from "./ops-kit.js";
import { LIMITS, clone, moveItem, navProblems } from "./ops-logic.js";

const model = (r) => ({ header: (r.header || []).map((i) => ({ label: i.label, url: i.url })), footer: (r.footer || []).map((i) => ({ label: i.label, url: i.url })) });
const out = (m) => ({ header: m.header.map((i) => ({ label: i.label.trim(), url: i.url.trim() })), footer: m.footer.map((i) => ({ label: i.label.trim(), url: i.url.trim() })) });

const MENUS = [
  { key: "header", title: "Header menu", max: LIMITS.navHeader, hint: "Shown in the top bar. On small screens it moves into the menu button." },
  { key: "footer", title: "Footer menu", max: LIMITS.navFooter, hint: "Extra links shown in the footer." },
];

export async function mountNavigation(host, env) {
  let saved = model(await env.load("menus"));
  let m = clone(saved);
  let doc = { touch() {} };
  const problems = problemsBox([]);
  const panels = {};

  function touch() {
    const p = navProblems(out(m));
    setProblems(problems, p);
    doc.touch();
  }
  function drawMenu(def) {
    const list = m[def.key];
    const host2 = panels[def.key];
    clear(host2);
    const listEl = h("div", { class: "rp-list", ...(list.length ? { role: "list", "aria-label": def.title } : {}) });
    const redraw = (focus) => { drawMenu(def); touch(); if (focus !== undefined) refocus(panels[def.key], focus); };
    list.forEach((it, i) => {
      const label = input({ value: it.label, maxlength: 60, placeholder: "Lamps", "aria-label": `${def.title} link ${i + 1} label`, onInput: (e) => { it.label = e.target.value; touch(); } });
      const url = input({ value: it.url, maxlength: 500, placeholder: "/collections/lamps", "aria-label": `${def.title} link ${i + 1} address`, onInput: (e) => { it.url = e.target.value; touch(); } });
      const move = (to) => { m[def.key] = moveItem(list, i, to); announce(`Moved to position ${to + 1} of ${list.length}`); redraw(to); };
      const up = h("button", { type: "button", class: "b s mv", "aria-label": `Move ${it.label || "link"} up`, disabled: i === 0, onclick: () => move(i - 1) }, icon("chevron", 14));
      const down = h("button", { type: "button", class: "b s mv down", "aria-label": `Move ${it.label || "link"} down`, disabled: i === list.length - 1, onclick: () => move(i + 1) }, icon("chevron", 14));
      const del = h("button", { type: "button", class: "b s rp-del", "aria-label": `Remove ${it.label || "link " + (i + 1)}`, title: "Remove", onclick: () => { list.splice(i, 1); redraw(); announce("Link removed"); } }, icon("trash", 14));
      listEl.append(h("div", { class: "rp-row nav-row", role: "listitem" },
        h("button", { ...handleAttrs(`Reorder link ${i + 1}`), disabled: list.length < 2 }, icon("drag", 18)),
        h("div", { class: "rp-body cta-row" }, label, url),
        h("div", { class: "nav-mv" }, up, down), del));
    });
    if (!list.length) listEl.append(h("p", { class: "mu rp-empty" }, def.key === "header" ? "No links: the storefront shows its default header links." : "No links."));
    sortable(listEl, { items: () => [...listEl.querySelectorAll(":scope > .rp-row")], handle: ".drag", onReorder: (from, to) => { m[def.key] = moveItem(list, from, to); redraw(); }, refocus: true });
    const add = button("Add link", { small: true, icon: "plus", disabled: list.length >= def.max, title: list.length >= def.max ? `At most ${def.max}` : "", onClick: () => { list.push({ label: "", url: "" }); drawMenu(def); touch(); const rows = panels[def.key].querySelectorAll(".rp-row"); rows[rows.length - 1]?.querySelector("input")?.focus(); } });
    host2.append(h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, def.title), h("span", { class: "mu hint" }, `${list.length} of ${def.max}`)), h("p", { class: "mu hint" }, def.hint), listEl, h("div", { class: "rp-foot" }, add));
  }
  for (const def of MENUS) panels[def.key] = h("section", { class: "pn", "aria-label": def.title });
  host.append(problems, panels.header, panels.footer, notice("A link is a site path (/collections/all or /policies/returns), an https:// URL or a mailto: link. Drag the handle to reorder, or focus it and press the arrow keys. The footer's own columns are edited in the Footer tab."));
  MENUS.forEach(drawMenu);
  touch();

  const show = (v) => { m = model(v); MENUS.forEach(drawMenu); touch(); };
  doc = env.doc({
    key: "menus", label: "Menus", href: "#/store/menus?part=menus", get: () => out(m), saved: () => out(saved), set: show, problems: () => navProblems(out(m)),
    raw: () => clone(m), setRaw: (v) => { m = v; MENUS.forEach(drawMenu); touch(); },
    norm: (v) => out(model({ ...saved, ...v })), // a past version may hold one menu only
    committed: (v) => { saved = model(v); show(saved); },
  });
}
