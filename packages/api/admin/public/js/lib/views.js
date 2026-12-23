// Saved views for a list: a name for the filters in the address, kept in this browser. savedViews("orders", "/orders", { hasFilters }) gives a
// row of links with a "Save view" button; call refresh() after the filters change.
import { announce } from "./drag.js";
import { clear, h } from "./h.js";
import { icon } from "./icons.js";
import { current } from "./router.js";
import { button, field, input, modal } from "./ui.js";

const KEY = "shopiflare.views.v1";
export const MAX_VIEWS = 12;
const store = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const read = () => { try { const v = JSON.parse((store() && store().getItem(KEY)) || "{}"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };
export const viewsOf = (list) => { const v = read()[list]; return Array.isArray(v) ? v.filter((x) => x && typeof x.name === "string" && typeof x.query === "string") : []; };
export function saveViews(list, views) { try { store().setItem(KEY, JSON.stringify({ ...read(), [list]: views })); return true; } catch { return false; } }
/** The same filters give the same text, whatever order they were chosen in. */
export const queryKey = (query) => { const q = new URLSearchParams(query); q.delete("at"); q.sort(); return q.toString(); };

export function savedViews(list, path) {
  const el = h("div", { class: "views" });
  function refresh() {
    const now = queryKey(current().query);
    const views = viewsOf(list);
    const saved = views.some((v) => v.query === now);
    clear(el);
    if (!views.length && !now) return;
    el.append(...views.map((v) => h("span", { class: `view${v.query === now ? " on" : ""}` },
      h("a", { href: `#${path}${v.query ? `?${v.query}` : ""}`, "aria-current": v.query === now ? "true" : undefined }, v.name),
      h("button", { type: "button", "aria-label": `Remove the view ${v.name}`, title: "Remove", onclick: () => { saveViews(list, views.filter((x) => x !== v)); refresh(); announce(`View ${v.name} removed`); (el.querySelector("a,button") || document.getElementById("main")).focus(); } }, icon("close", 12)))));
    if (now && !saved && views.length < MAX_VIEWS) el.append(button("Save this view", { small: true, icon: "plus", onClick: ask }));
  }
  function ask() {
    const query = queryKey(current().query);
    const name = input({ maxlength: 40, placeholder: "For example: Waiting in the US" });
    const err = h("p", { class: "fld-err", role: "alert" });
    const save = () => {
      const n = name.value.trim();
      if (!n) { err.textContent = "Give the view a name."; name.focus(); return; }
      if (!saveViews(list, [...viewsOf(list).filter((v) => v.name !== n), { name: n, query }])) { err.textContent = "This browser cannot keep views."; return; }
      m.close(); refresh(); announce(`View ${n} saved`);
      const a = el.querySelector("[aria-current]"); if (a) a.focus();
    };
    const m = modal({ title: "Save this view", body: h("form", { onsubmit: (e) => { e.preventDefault(); save(); } }, field("Name", name, { hint: "Keeps the filters as they are now, in this browser." }), err), actions: [button("Cancel", { onClick: () => m.close() }), button("Save view", { primary: true, onClick: save })] });
  }
  refresh();
  return { el, refresh };
}
