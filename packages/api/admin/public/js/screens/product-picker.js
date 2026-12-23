// A small product picker: search, choose, take away. `list` is the caller's array of { id, title }; `touch` is called after a change.
import { api } from "../lib/api.js";
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";

export function productPicker(label, list, touch, { disabled = false } = {}) {
  const chips = h("div", { class: "pill-row" });
  const box = h("input", { class: "in", type: "search", id: "pp-in", placeholder: "Search products", autocomplete: "off", disabled });
  const hits = h("div", { class: "pe-suggest", role: "listbox", "aria-label": "Matching products", hidden: true });
  const draw = () => chips.replaceChildren(...list.map((p) => h("span", { class: "bd chip" }, p.title, !disabled && h("button", { type: "button", class: "chip-x", "aria-label": `Remove ${p.title}`, onclick: () => { list.splice(list.indexOf(p), 1); draw(); touch(); box.focus(); } }, icon("close", 11)))));
  let timer;
  box.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = box.value.trim();
      if (!q) { hits.hidden = true; return; }
      try {
        const found = ((await api.get("/api/admin/products", { q, limit: 8 })).items || []).filter((p) => !list.some((x) => x.id === p.id));
        hits.replaceChildren(...(found.length ? found.map((p) => h("button", { type: "button", role: "option", class: "pe-sug", onclick: () => { list.push({ id: p.id, title: p.title }); box.value = ""; hits.hidden = true; draw(); touch(); box.focus(); } }, p.title)) : [h("div", { class: "mu pe-sug-n" }, "No matching products")]));
        hits.hidden = false;
      } catch { hits.hidden = true; }
    }, 250);
  });
  box.addEventListener("keydown", (e) => { if (e.key === "Escape" && !hits.hidden) { e.stopPropagation(); hits.hidden = true; } });
  draw();
  return h("div", { class: "fld pe-rel" }, h("label", { class: "lb", for: "pp-in" }, label), box, hits, chips);
}
