// The things the design editor publishes, by key: how to read and save each one, and where its past versions are in the activity log.
//   block:<key>              PUT /api/admin/content/:key            menus            PUT /api/admin/navigation
//   theme:<id>               PUT /api/admin/theme/settings (owner)  layout:<kind>:<id>  PUT /api/admin/{products|collections}/:id/page-layout
// read() and write() answer the same shape, `stamp` turns it into text to compare two versions, `past` finds the value in an activity log entry.
import { api } from "../lib/api.js";
import { getBlockFull, putBlockFull } from "./content-api.js";

const enc = encodeURIComponent;
const BASES = { product: "/api/admin/products", collection: "/api/admin/collections", page: "/api/admin/pages" };
const TABLES = { product: "products", collection: "collections", page: "pages" };
const links = (list) => (list || []).map((i) => ({ label: i.label, url: i.url }));
const menus = (r) => ({ header: links(r.header), footer: links(r.footer) });

const menusIn = (e, side) => (e.diff ? Object.fromEntries(Object.entries(e.diff).filter(([k, v]) => ["header", "footer"].includes(k) && v && v[side]).map(([k, v]) => [k, v[side]])) : null);
const BLOCKS = ["home_sections", "marquee", "announcement", "footer", "trust_strip", "policy_copy"];
const plain = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const listOf = (v, ok) => Array.isArray(v) && v.every(ok);
/** Whether a kept draft still looks like what its editor writes. Browser storage outlives upgrades, so nothing in it is trusted. */
export function usable(key, value) {
  const [type, a, b] = String(key).split(":");
  if (!plain(value)) return false;
  if ((type === "block" && a === "home_sections") || (type === "layout" && BASES[a] && b)) return listOf(value.sections, (s) => plain(s) && typeof s.type === "string" && typeof s.id === "string" && plain(s.data));
  if (type === "menus") return listOf(value.header, plain) && listOf(value.footer, plain);
  if (type === "theme") return Boolean(a) && Object.values(value).every((v) => typeof v === "string");
  return type === "block" && BLOCKS.includes(a);
}

export function docFor(key) {
  const [type, a, ...rest] = key.split(":");
  const b = rest.join(":");
  if (type === "block") return {
    read: async () => (await getBlockFull(a)).value,
    write: async (value) => { const r = await putBlockFull(a, value); return { raw: r.value, warnings: r.warnings }; },
    stamp: JSON.stringify,
    log: { entity: "content_blocks", entityId: a }, past: (e) => (e.action === "content.save" ? e.diff && e.diff.after : null), before: (e) => e.diff && e.diff.before,
  };
  if (type === "menus") return {
    read: async () => menus(await api.get("/api/admin/navigation")),
    write: async (value) => ({ raw: menus(await api.put("/api/admin/navigation", value)) }),
    stamp: JSON.stringify,
    // An entry holds only the menus that changed; the others are left as they are.
    log: { entity: "navigation" }, past: (e) => menusIn(e, "after"), before: (e) => menusIn(e, "before"),
  };
  if (type === "theme") {
    const pick = (r) => { const t = r.themes.find((x) => x.manifest.id === a); if (!t) throw new Error("That theme is not installed any more."); return { manifest: t.manifest, values: t.values }; };
    return {
      read: async () => pick(await api.get("/api/admin/theme")),
      write: async (value) => ({ raw: pick(await api.put("/api/admin/theme/settings", { themeId: a, values: value })) }),
      stamp: (raw) => JSON.stringify(raw.values),
      log: { action: "theme.settings" }, past: (e) => (e.diff && e.diff.theme === a ? e.diff.values : null), before: (e) => (e.diff && e.diff.theme === a ? e.diff.before : null),
    };
  }
  if (type === "layout" && BASES[a]) {
    const url = `${BASES[a]}/${enc(b)}/page-layout`;
    return {
      read: () => api.get(url),
      // Back to the built-in layout is a value like any other here: `builtIn` says the page should have no layout of its own.
      write: async ({ builtIn, ...layout }) => ({ raw: builtIn ? await api.del(url) : await api.put(url, { layout }) }),
      stamp: (raw) => JSON.stringify([raw.usingDefault, raw.effective]),
      log: { entity: TABLES[a], entityId: b, action: `${a}.page_layout` }, past: (e) => (e.diff && e.diff.layout) || null, before: (e) => (e.diff && e.diff.before) || null,
    };
  }
  throw new Error(`Unknown document ${key}`);
}

/** The part of a preview request one draft fills in. A layout belongs to one page, so only that page's own preview uses it. */
export function previewPart(key, value) {
  const [type, a] = key.split(":");
  if (type === "block") return { blocks: { [a]: value } };
  if (type === "menus") return { menus: value };
  if (type === "theme") return { themeId: a, settings: value };
  return {};
}
