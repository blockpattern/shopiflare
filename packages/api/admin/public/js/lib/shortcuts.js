// The list of keyboard shortcuts ("?" or the account menu). Single keys follow the same off switch as "/" (WCAG 2.1.4).
import { h } from "./h.js";
import { slashOn } from "./search-box.js";
import { modal } from "./ui.js";

const mac = /Mac|iPhone|iPad/.test((globalThis.navigator && (navigator.platform || navigator.userAgent)) || "");
const mod = mac ? "⌘" : "Ctrl";
export const SHORTCUTS = [
  ["Anywhere", [[`${mod} K`, "Search"], ["/", "Search (can be turned off in the account menu)"], ["?", "This list (turned off together with /)"], ["Esc", "Close a dialog or the menu"]]],
  ["Design, menus and policies", [[`${mod} Z`, "Undo, when you are not typing in a field"], [`${mod} Shift Z`, "Redo"]]],
  ["Editing a product", [[`${mod} S`, "Save"]]],
  ["Lists you can reorder", [["↑ ↓", "Move the row, when its handle is focused"]]],
];
export function openShortcuts() {
  modal({ title: "Keyboard shortcuts", body: h("div", { class: "keys" }, SHORTCUTS.map(([title, rows]) => h("section", null, h("h3", { class: "ph2" }, title), h("dl", null, rows.map(([k, what]) => h("div", null, h("dt", null, k.split(" ").map((x) => h("kbd", null, x))), h("dd", null, what))))))) });
}
export function listenForHelp() {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || !slashOn() || document.querySelector(".modal")) return;
    if (e.target.closest && e.target.closest("input,textarea,select,[contenteditable]")) return;
    e.preventDefault(); openShortcuts();
  });
}
