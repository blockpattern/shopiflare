// A long list of tick boxes as one stop for the Tab key: the arrow keys, Home and End move inside it. Without this a list of every country is
// some 240 stops between a field and the Save button.
/** Call again after the list is redrawn; it wires the keys once. */
export function arrowList(el) {
  const boxes = () => [...el.querySelectorAll("input:not(:disabled)")];
  const only = (box) => { for (const b of boxes()) b.tabIndex = b === box ? 0 : -1; };
  only(boxes().find((b) => b.checked) || boxes()[0]);
  if (el.dataset.arrows) return;
  el.dataset.arrows = "1";
  el.addEventListener("focusin", (e) => { if (e.target.matches("input")) only(e.target); });
  el.addEventListener("keydown", (e) => {
    const all = boxes(); const at = all.indexOf(e.target);
    const to = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key];
    if (at < 0 || to === undefined) return;
    e.preventDefault();
    if (all[to]) all[to].focus();
  });
}
