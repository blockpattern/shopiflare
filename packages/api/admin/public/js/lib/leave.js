// The one unsaved-changes guard. A screen says whether it has unsaved edits, and every way out asks first: a link, Back, search, closing the tab.
import { confirmDialog } from "./ui.js";

let guard = null; // { dirty(): boolean, ask?(target): Promise<boolean> }
let overlay = null; // the same, for a dialog that edits (the setup guide): asked first, the page under it keeps its own guard
let installed = false;

const askDiscard = () => confirmDialog({ title: "Discard unsaved changes?", message: "You have changes that are not saved. If you leave now they will be lost.", confirmLabel: "Discard and leave", danger: true });

/** setGuard({ dirty, ask }): `ask(target)` replaces the standard question (it resolves true to leave). setGuard(null) when there is nothing to protect. */
export function setGuard(g) { guard = g; install(); }
export function setOverlayGuard(g) { overlay = g; install(); }
/** True when the page (not a dialog over it) has unsaved edits. */
export const pageIsDirty = () => Boolean(guard && guard.dirty());

/** The router calls this before it listens itself. Chrome runs the listeners of `window` in the order they were added, capture or not. */
export function install() {
  if (installed) return;
  installed = true;
  window.addEventListener("beforeunload", (e) => { if (pageIsDirty() || (overlay && overlay.dirty())) { e.preventDefault(); e.returnValue = ""; } });
  // Added first (see above), so it can stop the router's own listener.
  window.addEventListener("hashchange", async (e) => {
    const asking = [overlay, guard].filter((g) => g && g.dirty());
    if (!asking.length) { guard = null; return; }
    e.stopImmediatePropagation();
    const target = location.hash;
    let back = "#/";
    try { back = new URL(e.oldURL).hash || "#/"; } catch { /* keep the default */ }
    history.replaceState(null, "", back);
    for (const g of asking) if (!(await (g.ask || askDiscard)(target))) return;
    if (overlay && overlay.discard) overlay.discard(); // the dialog stays or closes by the new address; it is not asked twice
    guard = null;
    location.hash = target;
  }, true);
}
/** For screens that only need the standard question. Pass null when there is nothing to protect. */
export const setDirtyCheck = (fn) => setGuard(fn && { dirty: fn });
