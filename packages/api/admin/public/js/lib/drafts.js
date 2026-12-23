// Unpublished edits, kept in this browser until they are published or discarded. One record per thing that can be published:
//   { key: "block:home_sections", label, href, value, base, at, ok }
//   base  the published version the edit started from (as text): a different one later means somebody else published in between
//   ok    false while the edit has problems, so it is left out of previews and of "publish everything"
// Nothing here goes to the server. A private window or a full storage makes put() answer false: then the page asks before it is left.
const KEY = "shopiflare.design.v1";
const store = () => { try { return globalThis.localStorage || null; } catch { return null; } };

export function allDrafts() {
  try {
    const raw = JSON.parse((store() && store().getItem(KEY)) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).filter(([k, d]) => d && typeof d === "object" && typeof d.base === "string" && d.value !== undefined && d.key === k)) : {};
  } catch { return {}; }
}
export const getDraft = (key) => allDrafts()[key] || null;
function write(all) {
  try { const s = store(); if (!s) return false; if (Object.keys(all).length) s.setItem(KEY, JSON.stringify(all)); else s.removeItem(KEY); return true; } catch { return false; }
}
export function putDraft(d) { const all = allDrafts(); all[d.key] = { ...d, at: d.at || new Date().toISOString() }; return write(all); }
export function dropDraft(key) { const all = allDrafts(); if (!(key in all)) return true; delete all[key]; return write(all); }

/** Undo and redo over whole states kept as text. push() ignores a state equal to the current one. */
export function timeline(limit = 100) {
  let list = [];
  let i = -1;
  return {
    reset(s) { list = [s]; i = 0; },
    push(s) { if (list[i] === s) return; list = list.slice(0, i + 1); list.push(s); if (list.length > limit) list.shift(); i = list.length - 1; },
    undo() { return i > 0 ? list[--i] : null; },
    redo() { return i < list.length - 1 ? list[++i] : null; },
    get now() { return list[i]; },
    get canUndo() { return i > 0; },
    get canRedo() { return i < list.length - 1; },
  };
}
