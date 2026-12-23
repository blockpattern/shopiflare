// Finding and showing a place on a page: `?at=support-email` scrolls to that field or section, highlights it and moves focus there.
// An anchor is a `data-at` attribute, or the slug of a visible label or heading. The registry test draws every screen and fails if one is missing.
import { ITEMS, anchorOf, pageFor, slugOf } from "../registry.js";
import { h } from "./h.js";

/** A label's own words, without the small "Optional" or "Suggests prices" notes and the required star inside it. */
const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" ").trim() || el.textContent.trim();

export function findAnchor(root, at) {
  if (!at) return null;
  const direct = [...root.querySelectorAll("[data-at]")].find((el) => el.dataset.at === at);
  if (direct) return direct;
  for (const el of root.querySelectorAll("h2,h3,legend,.lb,.ph-actions button,button.b")) if (slugOf(ownText(el)) === at) return el;
  return null;
}

/** The box to highlight for an anchor: the whole field or panel. */
export const boxOf = (el) => (el.matches(".lb,legend") ? el.closest(".fld,fieldset") : el.matches("h2,h3") ? el.closest("section") : null) || el;

function focusable(box, el) {
  if (el.matches("button")) return el;
  if (el.matches(".lb,legend")) { const c = box.querySelector("input:not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled])"); if (c) return c; }
  if (!box.hasAttribute("tabindex")) box.setAttribute("tabindex", "-1");
  return box;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Pages can redraw or grow just after they appear (a picker loads, a table fills). For two seconds: if the target was replaced, land on the new
 * one; if it was pushed out of view, bring it back. Stops at the first key, click or scroll: from then on the person is in charge.
 */
async function hold(root, at, box, land, alive) {
  for (let i = 0; i < 20 && alive(); i++) {
    await wait(100);
    if (!alive()) break;
    if (!box().isConnected) { const again = findAnchor(root, at); if (again) land(again, false); continue; }
    const r = box().getBoundingClientRect();
    if (i > 6 && r.height && (r.top > window.innerHeight - 40 || r.bottom < 60)) box().scrollIntoView({ block: "center" });
  }
}
/** Runs `stop` at the first key, click or scroll. Returns a function that stops listening. */
function untilTouched(stop) {
  const events = ["keydown", "pointerdown", "wheel", "touchstart"];
  for (const e of events) window.addEventListener(e, stop, { capture: true, passive: true });
  return () => { for (const e of events) window.removeEventListener(e, stop, { capture: true }); };
}

/**
 * Goes to the anchor once the page has drawn it (screens load their data after they mount). `alive()` stops the wait when the person has
 * moved on. Returns true when it landed. A field that is not shown right now lands on its fallback, with a note saying why.
 */
export async function goToAnchor(root, at, { alive: here = () => true, tries = 60, every = 100, path = "" } = {}) {
  const page = pageFor(path);
  const item = page && ITEMS.find((i) => i.page === page.id && anchorOf(i) === at);
  // The page may still be drawing. If the person starts using it before the place appears, they keep the focus.
  let mine = true;
  const release = untilTouched(() => { mine = false; });
  const alive = () => mine && here();
  let el = null;
  for (let i = 0; i < tries && alive(); i++) {
    el = findAnchor(root, at);
    if (!el && item && item.fallback && findAnchor(root, item.fallback)) { await wait(every); el = findAnchor(root, at) || findAnchor(root, item.fallback); }
    if (el) break;
    await wait(every);
  }
  if (!el || !alive()) { release(); return false; }
  const calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let box;
  const land = (target, first) => {
    box = boxOf(target);
    const tall = box.getBoundingClientRect().height > window.innerHeight * 0.7;
    if (box.scrollIntoView) box.scrollIntoView({ behavior: calm || !first ? "auto" : "smooth", block: tall ? "start" : "center" });
    focusable(box, target).focus({ preventScroll: true });
    box.classList.add("at-hit");
  };
  land(el, true);
  hold(root, at, () => box, land, alive).finally(release);
  setTimeout(() => box.classList.remove("at-hit"), 2200);
  if (item && item.shownWhen && !findAnchor(root, at)) {
    const note = h("p", { class: "at-note", role: "status" }, `${item.label}: ${item.shownWhen}`);
    box.append(note);
    setTimeout(() => note.remove(), 8000);
  }
  return true;
}
