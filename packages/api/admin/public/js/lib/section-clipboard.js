// A clipboard for page blocks (sections), shared by the Homepage, Product page and Category page builders (and the Product and
// Category editors that embed them). Copy takes an exact snapshot of a block, settings and content included; Paste adds it to
// another page as a new block. It lives in memory and in localStorage (so it survives a reload and a second tab); it never
// touches the system clipboard, so whatever text you have copied stays copied.
const KEY = "shopiflare.admin.block-clipboard";
const MAX_BYTES = 200_000;
export const CLIP_EVENT = "admin:block-clipboard";

let mem = null;

const clone = (v) => JSON.parse(JSON.stringify(v));

/** A snapshot of a block: type, whether it is switched on, and a deep copy of its data. `from` names the page it came from. */
export function makeClip(section, from = "") {
  return { v: 1, type: String(section.type), enabled: section.enabled !== false, data: clone(section.data || {}), from: String(from || ""), at: Date.now() };
}

/** Checks the shape of a stored clip. Returns the clip, or null when it is missing or not one of ours. */
export function parseClip(raw) {
  let o = raw;
  if (typeof raw === "string") {
    if (raw.length > MAX_BYTES) return null;
    try { o = JSON.parse(raw); } catch { return null; }
  }
  if (!o || typeof o !== "object" || o.v !== 1 || typeof o.type !== "string" || !o.type) return null;
  if (!o.data || typeof o.data !== "object" || Array.isArray(o.data)) return null;
  return { v: 1, type: o.type, enabled: o.enabled !== false, data: clone(o.data), from: typeof o.from === "string" ? o.from : "", at: Number(o.at) || 0 };
}

const storage = () => { try { return globalThis.localStorage || null; } catch { return null; } };

/** Remembers a clip and tells open builders (so their Paste button appears). */
export function saveClip(clip) {
  mem = clip;
  const s = storage();
  if (s) { try { s.setItem(KEY, JSON.stringify(clip)); } catch { /* storage full or blocked: the in-memory copy still works */ } }
  if (typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") globalThis.dispatchEvent(new CustomEvent(CLIP_EVENT));
}

/** The latest clip (another tab may have copied more recently than this one), or null. */
export function loadClip() {
  let stored = null;
  const s = storage();
  if (s) { try { stored = parseClip(s.getItem(KEY)); } catch { stored = null; } }
  if (stored && (!mem || stored.at >= mem.at)) mem = stored;
  return mem;
}

/** Why a clip cannot be pasted on a page, or null when it can. `allowed` is the list of block types the page accepts. */
export function pasteProblem(clip, allowed, label, where) {
  if (!clip) return "Nothing is copied yet. Copy a block on another page first.";
  if (!allowed.includes(clip.type)) return `${label} blocks can't go on ${where}.`;
  return null;
}

/** Calls `fn` whenever a block is copied, in this tab or another one, until `alive()` turns false (the builder was left). */
export function watchClip(alive, fn) {
  if (typeof globalThis.addEventListener !== "function") return;
  const handler = (e) => {
    if (e && e.type === "storage" && e.key !== KEY) return;
    if (!alive()) { globalThis.removeEventListener(CLIP_EVENT, handler); globalThis.removeEventListener("storage", handler); return; }
    fn();
  };
  globalThis.addEventListener(CLIP_EVENT, handler);
  globalThis.addEventListener("storage", handler);
}
