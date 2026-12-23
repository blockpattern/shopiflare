// Sections and product colours that the store's theme brings itself (ThemeManifest.sections). The screens that edit pages call
// loadThemeSections() first; from then on ops-logic.js knows them next to the built-in ones.
import { api } from "./api.js";

let defs = [];
let colours = [];
let theme = "";
let ownDesign = false;
let picture = null;

/** Reads the active theme's sections. Never fails: without an answer the built-in sections still work. */
export async function loadThemeSections() {
  try {
    const all = await api.get("/api/admin/theme");
    const on = (all.themes || []).find((t) => t.active);
    setThemeSections(on && on.manifest);
    ownDesign = !on;
    picture = on && on.manifest.picture ? { src: `${on.assetBase}/${on.manifest.picture.file}`, alt: on.manifest.picture.alt } : null;
  } catch { /* keep what we had */ }
}
export function setThemeSections(manifest) {
  defs = (manifest && manifest.sections) || [];
  colours = (manifest && manifest.productColours) || [];
  theme = manifest ? manifest.name : "";
}
/**
 * True for a store whose design is code of its own without a manifest. Only such a theme can draw the options of the first design (small labels,
 * stickers, animated overlays, borders). Every other theme decides these itself, so the forms leave them out. What was saved stays saved.
 */
export const hasOwnDesign = () => ownDesign;
/** The opening picture that comes with the theme: { src, alt }, or null. */
export const themePicture = () => picture;
export const isThemeType = (type) => String(type).startsWith("x_");
export const themeSection = (type) => defs.find((d) => `x_${d.id}` === type);
export const productColours = () => colours;
/** The types the Add section list offers on a page. `where`: home, product, category or page. */
export const themeTypesFor = (where) => defs.filter((d) => !d.on || d.on.includes(where)).map((d) => `x_${d.id}`);
export function themeTypeMeta(type) {
  const d = themeSection(type);
  return d ? { label: d.name, desc: d.description } : { label: "Section of another theme", desc: `Not shown: ${theme || "this theme"} does not have it. It comes back with its own theme.` };
}

const empty = (f) => ({ text: "", rich: "", link: null, image: null, list: [] })[f.type] ?? (f.type === "choice" ? f.default : Boolean(f.default));
export const emptyGroup = (fields) => Object.fromEntries(fields.map((f) => [f.key, empty(f)]));
const filled = (v) => String(v ?? "").trim().length > 0;

/** The first words the owner would recognise the section by. */
export function describeThemeSection(s) {
  const d = themeSection(s.type);
  if (!d) return themeTypeMeta(s.type).desc;
  const first = d.fields.find((f) => f.type === "text" && filled((s.data || {})[f.key]));
  if (first) return String(s.data[first.key]).replace(/\s*\n\s*/g, " ").slice(0, 70);
  const list = d.fields.find((f) => f.type === "list" && ((s.data || {})[f.key] || []).length);
  return list ? `${s.data[list.key].length} ${list.noun}${s.data[list.key].length === 1 ? "" : "s"}` : d.description;
}

/** What stops it from being published. `isSafeLink` is ops-logic.js's own. */
export function themeSectionProblems(s, isSafeLink) {
  const def = themeSection(s.type);
  if (!def) return [];
  const p = [];
  const check = (fields, data, at) => {
    for (const f of fields) {
      const v = data[f.key], what = `${def.name}: ${at}${f.label}`;
      if (f.required && f.type === "text" && !filled(v)) p.push(`${what} is empty.`);
      if (f.type === "image") {
        const has = v && (v.r2Key || v.externalUrl);
        if (f.required && !has) p.push(`${what}: choose a picture.`);
        if (has && !filled(v.alt)) p.push(`${what}: the picture needs alt text.`);
      }
      if (f.type === "link" && v && (filled(v.label) || filled(v.url))) {
        if (!filled(v.label) || !filled(v.url)) p.push(`${what}: fill in both the label and the link, or neither.`);
        else if (!isSafeLink(v.url)) p.push(`${what}: the link must be a site path (/collections/all), an https:// URL or a mailto: link.`);
      }
      if (f.type === "list") (v || []).forEach((row, i) => check(f.fields, row || {}, `${f.noun} ${i + 1}: `));
    }
  };
  check(def.fields, s.data || {}, "");
  return p;
}

/** Ready to send. A section of another theme goes back exactly as it came. */
export function cleanThemeData(s) {
  const def = themeSection(s.type);
  if (!def) return s.data || {};
  const group = (fields, data) => Object.fromEntries(fields.map((f) => {
    const v = data[f.key];
    if (f.type === "list") return [f.key, (v || []).map((row) => group(f.fields, row || {}))];
    if (f.type === "link") return [f.key, v && filled(v.label) && filled(v.url) ? { label: v.label.trim(), url: v.url.trim() } : null];
    if (f.type === "image") return [f.key, v && (v.r2Key || v.externalUrl) ? { r2Key: v.r2Key || null, externalUrl: v.r2Key ? null : v.externalUrl, alt: String(v.alt || "").trim() } : null];
    return [f.key, v ?? empty(f)];
  }));
  return group(def.fields, s.data || {});
}
