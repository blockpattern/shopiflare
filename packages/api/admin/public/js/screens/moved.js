// "What moved": one note on Home for a store that is older than the regrouped menu (`movedNote` in GET /api/admin/onboarding, set by migration
// 0022). Each person closes it once in their browser; when the owner closes it, it is gone for everyone.
import { api } from "../lib/api.js";
import { h } from "../lib/h.js";
import { isOwner } from "../lib/state.js";
import { button } from "../lib/ui.js";

const KEY = "shopiflare.moved.v1";
const read = () => { try { return localStorage.getItem(KEY); } catch { return "seen"; } };
const settle = () => {
  if (isOwner()) api.post("/api/admin/onboarding/moved-note-seen").catch(() => {}); // closed here either way
  try { localStorage.setItem(KEY, "seen"); } catch { /* private mode: it is not shown there */ }
};

const MOVES = [
  ["Content", "Online store, Design", "#/store/design"], ["Navigation and footer", "Online store, Menus and footer", "#/store/menus"], ["Settings, Theme", "Online store, Themes", "#/store/themes"],
  ["Media", "Online store, Images and videos", "#/store/files"], ["DSers and Fulfilment", "Orders, Fulfilment", "#/orders/fulfilment"], ["Pricing", "Products, Pricing and margins", "#/products/pricing"],
  ["Inbox", "Customers, Messages", "#/customers/messages"], ["Audit", "Settings, Activity log", "#/settings/activity"],
];
export function movedNote(data) {
  if (!data || !data.movedNote || read()) return "";
  const el = h("section", { class: "pn moved", "aria-labelledby": "mv-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "mv-h" }, "The menu has been rearranged"), button("Got it", { small: true, onClick: () => { settle(); el.remove(); document.getElementById("main").focus(); } })),
    h("p", { class: "mu" }, "Everything is still here, and your old links and bookmarks still work. Search finds the old names too."),
    h("ul", { class: "mv-l" }, MOVES.map(([was, now, href]) => h("li", null, h("span", { class: "mu" }, `${was}: `), h("a", { href }, now)))));
  return el;
}
