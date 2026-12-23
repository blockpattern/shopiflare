// Matching for the search box: pages, tabs, sections, fields and actions from the registry, on this device, with no request. No DOM.
import { AREAS, ITEMS, PAGES, areaById, crumbs, hrefOf, menuPages, pageById, visible } from "../registry.js";

const KIND_LABEL = { area: "Menu", page: "Page", tab: "View", section: "Section", field: "Field", action: "Action" };
const fold = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9%]+/g, " ").trim();

/** Every entry this person can open: { label, kind, kindLabel, where, href, words, note }. */
export function entries(cond) {
  const out = [];
  for (const a of AREAS) { // a menu area that is not also a page's name: "Settings", "Marketing", "Online store"
    const first = menuPages(a.id, cond)[0];
    if (first && first.label !== `All ${a.label.toLowerCase()}` && !PAGES.some((p) => p.label === a.label)) out.push({ label: a.label, kind: "area", where: "Menu", href: `#${first.path}`, words: a.words || [], area: a.id });
  }
  for (const p of PAGES) {
    if (p.path.includes(":") || !visible(p, cond)) continue;
    if (ITEMS.some((i) => i.page === p.id && i.kind === "action" && p.nav === false)) continue; // "New product" is found as "Add product"
    const trail = crumbs(p).map((c) => c.label);
    out.push({ label: p.label, kind: "page", where: trail.join(" › ") || "", href: `#${p.path}`, words: p.words || [], area: p.area });
  }
  for (const i of ITEMS) {
    const p = pageById(i.page);
    if (!visible(i, cond) || !visible(p, cond)) continue;
    const area = areaById(p.area).label;
    const own = p.label === area ? [area] : [area, p.nav === false ? pageById(p.parent).label : p.label];
    out.push({ label: i.label, kind: i.kind, where: own.join(" › "), href: hrefOf(i), words: i.words || [], note: i.shownWhen, area: p.area });
  }
  return out.map((e) => ({ ...e, kindLabel: KIND_LABEL[e.kind], _l: fold(e.label), _w: e.words.map(fold), _c: fold(e.where) }));
}

const BONUS = { area: 7, page: 6, action: 4, section: 2, field: 1, tab: 0 };
const startsWord = (text, q) => text.startsWith(q) || text.includes(` ${q}`);

function score(e, q, parts) {
  const base = e._l === q ? 100 : e._w.includes(q) ? 90 : e._l.startsWith(q) ? 80 : startsWord(e._l, q) ? 65 : e._w.some((w) => w.startsWith(q)) ? 55 : e._w.some((w) => startsWord(w, q)) ? 45 : 0;
  if (base) return base + BONUS[e.kind];
  // Every typed word starts a word somewhere in the entry: "tax settings", "store footer".
  const all = `${e._l} ${e._w.join(" ")} ${e._c}`;
  if (parts.length > 1 && parts.every((t) => startsWord(all, t)) && parts.some((t) => startsWord(`${e._l} ${e._w.join(" ")}`, t))) return 30 + BONUS[e.kind];
  return q.length >= 3 && e._l.includes(q) ? 20 + BONUS[e.kind] : 0;
}

/** Best first. Ties keep the menu's order. */
export function searchEntries(list, text, limit = 8) {
  const q = fold(text);
  if (!q) return [];
  const parts = q.split(" ");
  return list.map((e, i) => ({ e, i, s: score(e, q, parts) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s || a.i - b.i).slice(0, limit).map((x) => x.e);
}

/** Letters changed, added, missing or swapped between two words. */
export function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
/** "Did you mean": entries with a word one or two typing slips away. */
export function nearEntries(list, text, limit = 4) {
  const q = fold(text);
  if (q.length < 4) return [];
  const max = q.length > 6 ? 2 : 1;
  const near = (t) => Math.min(...[t, ...t.split(" ")].map((w) => distance(q, w)));
  return list.map((e, i) => ({ e, i, d: Math.min(near(e._l), ...e._w.map(near)) })).filter((x) => x.d <= max).sort((a, b) => a.d - b.d || a.i - b.i).slice(0, limit).map((x) => x.e);
}
/** Shown before anything is typed. */
export const starters = (list) => list.filter((e) => e.kind === "action");
