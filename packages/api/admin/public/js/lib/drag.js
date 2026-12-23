// Drag-to-reorder for lists and grids, with a keyboard alternative (focus the handle, press ArrowUp/ArrowDown or
// ArrowLeft/ArrowRight; Home/End jump to the ends). Pointer Events, so it works with mouse, pen and touch.
//
//   const s = sortable(listEl, { items: () => [...listEl.children], handle: ".drag", label: (i) => "Item " + (i+1), onReorder: (from, to) => {...} });
//   s.destroy();
//
// onReorder(from, to) is called ONCE per completed move; the caller updates its data and re-renders. After a keyboard
// move call `refocus(listEl, to)` (or pass `refocus: true` and let the helper do it on the next frame).

/** Pure: returns a new array with the element at `from` moved to `to` (indexes clamped). */
export function moveItem(arr, from, to) {
  const out = arr.slice();
  if (from < 0 || from >= out.length) return out;
  const t = Math.max(0, Math.min(out.length - 1, to));
  const [x] = out.splice(from, 1);
  out.splice(t, 0, x);
  return out;
}

/** Pure: index of the rect whose centre is nearest to (x, y). */
export function nearestIndex(rects, x, y) {
  let best = -1;
  let bestD = Infinity;
  rects.forEach((r, i) => {
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const d = (cx - x) ** 2 + (cy - y) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

let live;
/** Polite screen-reader announcement ("Moved to position 2 of 5"). */
export function announce(message) {
  if (!live) {
    live = document.createElement("div");
    live.setAttribute("aria-live", "polite");
    live.setAttribute("role", "status");
    live.className = "sr-only";
    document.body.append(live);
  }
  live.textContent = "";
  setTimeout(() => { live.textContent = message; }, 20);
}

/** Put focus back on the handle of item `index` after a re-render. */
export function refocus(container, index, handleSelector = ".drag") {
  requestAnimationFrame(() => {
    const el = [...container.querySelectorAll(handleSelector)][index];
    if (el) el.focus();
  });
}

export function sortable(container, o) {
  const handleSel = o.handle || ".drag";
  const getItems = o.items || (() => [...container.children]);
  let drag = null;

  const onDown = (e) => {
    const handle = e.target.closest(handleSel);
    if (!handle || !container.contains(handle) || (e.button !== undefined && e.button !== 0)) return;
    const items = getItems();
    const el = items.find((it) => it.contains(handle));
    if (!el) return;
    e.preventDefault();
    drag = { from: items.indexOf(el), to: items.indexOf(el), el, handle, id: e.pointerId };
    el.classList.add("dragging");
    container.classList.add("drag-active");
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onMove = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const items = getItems();
    const to = nearestIndex(items.map((it) => it.getBoundingClientRect()), e.clientX, e.clientY);
    if (to < 0) return;
    drag.to = to;
    items.forEach((it, i) => { it.classList.toggle("drop-before", i === to && to < drag.from); it.classList.toggle("drop-after", i === to && to > drag.from); });
    // Scroll the page while dragging near the viewport edge.
    if (e.clientY < 60) window.scrollBy(0, -12); else if (e.clientY > window.innerHeight - 60) window.scrollBy(0, 12);
  };
  const end = (e, cancel) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const { from, to, el, handle, id } = drag;
    drag = null;
    try { handle.releasePointerCapture(id); } catch { /* ignore */ }
    el.classList.remove("dragging");
    container.classList.remove("drag-active");
    getItems().forEach((it) => it.classList.remove("drop-before", "drop-after"));
    if (!cancel && to !== from) {
      o.onReorder(from, to);
      announce(`Moved to position ${to + 1} of ${getItems().length}`);
    }
  };
  const onUp = (e) => end(e, false);
  const onCancel = (e) => end(e, true);
  const onKey = (e) => {
    const handle = e.target.closest(handleSel);
    if (!handle || !container.contains(handle)) return;
    const items = getItems();
    const i = items.findIndex((it) => it.contains(handle));
    if (i < 0) return;
    const key = e.key;
    let to = i;
    if (key === "ArrowUp" || key === "ArrowLeft") to = i - 1;
    else if (key === "ArrowDown" || key === "ArrowRight") to = i + 1;
    else if (key === "Home") to = 0;
    else if (key === "End") to = items.length - 1;
    else return;
    e.preventDefault();
    if (to < 0 || to >= items.length || to === i) return;
    o.onReorder(i, to);
    announce(`Moved to position ${to + 1} of ${items.length}`);
    if (o.refocus !== false) refocus(container, to, handleSel);
  };

  container.addEventListener("pointerdown", onDown);
  container.addEventListener("pointermove", onMove);
  container.addEventListener("pointerup", onUp);
  container.addEventListener("pointercancel", onCancel);
  container.addEventListener("keydown", onKey);
  return {
    destroy() {
      container.removeEventListener("pointerdown", onDown);
      container.removeEventListener("pointermove", onMove);
      container.removeEventListener("pointerup", onUp);
      container.removeEventListener("pointercancel", onCancel);
      container.removeEventListener("keydown", onKey);
    },
  };
}

/** Attributes for a drag handle button. `label` e.g. "Reorder item 2". */
export const handleAttrs = (label) => ({ type: "button", class: "drag", "aria-label": `${label}. Drag, or press the arrow keys to move.`, title: "Drag to reorder" });
