// Mobile table pattern (docs/admin-ui-patterns.md): on a phone every `table.tb` becomes one card per row,
// each cell labelled with its column header. Screens write an ordinary table; this adds the labels.
// A cell's own data-label wins; data-label="" shows the value with no label (an actions cell).
// Opt out with class `nostk` (a grid that must stay a grid, e.g. a file preview); tables with their own
// layout (.ord-tb orders list, .pe-vt/.pe-st editor forms) carry their own CSS and are skipped here.
const SKIP = ".nostk,.ord-tb,.pe-vt,.pe-st";

function headerLabel(th) {
  if (!th) return "";
  if (th.hasAttribute("data-label")) return th.getAttribute("data-label");
  if (th.querySelector("input")) return "";
  const c = th.cloneNode(true);
  c.querySelectorAll(".sr,.sr-only").forEach((n) => n.remove());
  return c.textContent.replace(/\s+/g, " ").trim();
}

export function stackTable(t) {
  if (!(t instanceof HTMLTableElement) || t.matches(SKIP)) return;
  const heads = t.tHead && t.tHead.rows.length ? [...t.tHead.rows[t.tHead.rows.length - 1].cells] : [];
  if (!heads.length) return;
  const labels = heads.map(headerLabel);
  t.classList.add("stk");
  for (const body of t.tBodies) {
    for (const tr of body.rows) {
      let i = 0;
      for (const td of tr.cells) {
        if (td.colSpan > 1) { i += td.colSpan; continue; }
        if (!td.hasAttribute("data-label") && i < labels.length) td.setAttribute("data-label", labels[i]);
        i += 1;
      }
    }
  }
}

/** Watches the page so tables added or extended later (tab switches, Load more, modals) are labelled too. */
export function initTableStacking(root = document.body) {
  const pending = new Set();
  let queued = false;
  const flush = () => { queued = false; for (const t of pending) if (t.isConnected) stackTable(t); pending.clear(); };
  const add = (n) => {
    if (n.nodeType !== 1) return;
    const own = n.closest && n.closest("table.tb");
    if (own) pending.add(own);
    if (n.querySelectorAll) n.querySelectorAll("table.tb").forEach((t) => pending.add(t));
  };
  new MutationObserver((muts) => {
    for (const m of muts) { add(m.target); m.addedNodes.forEach(add); }
    if (pending.size && !queued) { queued = true; requestAnimationFrame(flush); }
  }).observe(root, { childList: true, subtree: true });
  root.querySelectorAll("table.tb").forEach(stackTable);
}
