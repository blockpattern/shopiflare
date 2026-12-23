// Pure (DOM-free) helpers for the catalogue screens: products, editor, feature blocks, pricing, media.
// Everything here is unit tested in packages/api/admin/test/catalog-logic.test.ts. Money is integer minor units; rates are
// integer micro-units (units of currency per 1 USD x 1,000,000). No floats are ever stored.

// ---------------------------------------------------------------- YouTube
const YT_ID = /^[A-Za-z0-9_-]{11}$/;
/** Extracts the 11-character video id from a YouTube URL (watch, youtu.be, embed, shorts, live) or a bare id. Returns null if none. */
export function parseYouTubeId(input) {
  const s = String(input ?? "").trim();
  if (!s) return null;
  if (YT_ID.test(s)) return s;
  let u;
  try { u = new URL(/^[a-z]+:\/\//i.test(s) ? s : "https://" + s); } catch { return null; }
  const host = u.hostname.replace(/^(www\.|m\.|music\.)/, "");
  let id = null;
  if (host === "youtu.be") id = u.pathname.split("/")[1];
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] === "watch") id = u.searchParams.get("v");
    else if (["embed", "shorts", "live", "v"].includes(parts[0])) id = parts[1];
  }
  return id && YT_ID.test(id) ? id : null;
}
export const youTubeThumb = (id) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

// ---------------------------------------------------------------- publish guard
/**
 * Turns the server's publish problems (strings from services/products-admin.ts `publishProblems`) into
 * { text, section } where `section` says which editor section fixes it: "details" | "content" | "variants" | "blocks".
 */
export function formatPublishProblem(raw) {
  const s = String(raw);
  let m = /^product (\w+) still contains a \[CONFIRM or \[TODO marker$/.exec(s);
  if (m) {
    const names = { title: "title", subtitle: "short description", description_html: "description", specs_json: "specifications", highlights_json: "highlights", delivery_note: "delivery note", seo_title: "SEO title", seo_description: "SEO description", tags: "tags" };
    const seo = m[1].startsWith("seo_");
    return { text: `The ${names[m[1]] || m[1]} still contains a [CONFIRM or [TODO marker. Replace it with confirmed wording.`, section: seo ? "seo" : "details" };
  }
  if (/^product content/.test(s)) return { text: "An FAQ, in-the-box or accordion entry still contains a [CONFIRM or [TODO marker.", section: "content" };
  if (/^a variant title/.test(s)) return { text: "A variant title or SKU still contains a [CONFIRM or [TODO marker.", section: "variants" };
  if (/no variants/.test(s)) return { text: "Add at least one variant before publishing.", section: "variants" };
  m = /^variant (\S+) has no (\w{3}) price/.exec(s);
  if (m) return { text: `Variant ${m[1]} has no ${m[2]} price. Save it, or recompute prices on the Pricing page.`, section: "variants" };
  if (/no file to download/.test(s)) return { text: "Add a file: a variant has nothing to download.", section: "files" };
  if (/feature block|block/i.test(s)) return { text: s.charAt(0).toUpperCase() + s.slice(1), section: "blocks" };
  return { text: s.charAt(0).toUpperCase() + s.slice(1), section: "details" };
}

/** Client-side blocker check on a draft (a subset of what the server enforces), so the editor can warn before saving. */
export function localMarkerProblems(fields) {
  const out = [];
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value === "string" && /\[(CONFIRM|TODO)/i.test(value)) out.push(name);
  }
  return out;
}
export const hasMarker = (text) => /\[(CONFIRM|TODO)/.test(String(text ?? ""));

// ---------------------------------------------------------------- margins
const fmtPct = (bp) => `${Math.round(bp / 100)}%`;
/**
 * Margin in basis points for one variant in one currency, integer maths only.
 * priceMinor: local price; costUsdMinor: unit + shipping cost in USD minor; rateMicro: local units per USD x 1e6.
 * fee: { bp, fixedMinor, fxBp } Stripe estimates (any may be null). Returns null when it can't be computed.
 */
export function marginBp(priceMinor, costUsdMinor, rateMicro, fee = {}) {
  if (!Number.isSafeInteger(priceMinor) || priceMinor <= 0) return null;
  if (!Number.isSafeInteger(costUsdMinor) || costUsdMinor < 0) return null;
  if (!Number.isSafeInteger(rateMicro) || rateMicro <= 0) return null;
  const costLocal = Math.floor((costUsdMinor * rateMicro + 500000) / 1000000);
  const feeMinor = Math.round(((priceMinor * ((fee.bp || 0) + (fee.fxBp || 0))) / 10000)) + (fee.fixedMinor || 0);
  return Math.floor(((priceMinor - costLocal - feeMinor) * 10000) / priceMinor);
}
/** { text, tone } for a margin cell. tone: "ok" | "low" | "none". Floor in basis points (2000 = 20%). */
export function marginDisplay(bp, floorBp = 2000) {
  if (bp === null || bp === undefined || Number.isNaN(bp)) return { text: "—", tone: "none" };
  return { text: fmtPct(bp), tone: bp < floorBp ? "low" : "ok" };
}
export const marginColor = (tone) => (tone === "low" ? "var(--r-fg)" : tone === "ok" ? "var(--g-fg)" : "var(--mu)");

/** Sort rows by a key ("margin" | "variant" | "product"), ascending or descending; nulls last. Returns a new array. */
export function sortMargins(rows, key = "margin", dir = "asc") {
  const get = (r) => (key === "margin" ? r.marginBp : key === "variant" ? String(r.variant || "").toLowerCase() : String(r.product || "").toLowerCase());
  const sgn = dir === "desc" ? -1 : 1;
  return rows.slice().sort((a, b) => {
    const x = get(a), y = get(b);
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
    if (y === null || y === undefined) return -1;
    return x < y ? -sgn : x > y ? sgn : 0;
  });
}
export const belowFloor = (rows, floorBp = 2000) => rows.filter((r) => r.marginBp !== null && r.marginBp !== undefined && r.marginBp < floorBp);

// ---------------------------------------------------------------- rates (decimal text <-> integer micro-units)
/** "0.65" -> 650000; "1.3125" -> 1312500. Up to 6 decimals; returns null when invalid or zero. No floats. */
export function parseRate(text) {
  const m = /^\s*(\d{1,6})(?:[.,](\d{1,6}))?\s*$/.exec(String(text));
  if (!m) return null;
  const v = Number(m[1]) * 1000000 + Number((m[2] || "").padEnd(6, "0") || 0);
  return v > 0 ? v : null;
}
/** 650000 -> "0.65"; 1312500 -> "1.3125" (trailing zeros trimmed, at least 2 decimals). */
export function formatRate(micro) {
  if (!Number.isSafeInteger(micro)) return "";
  const whole = Math.floor(micro / 1000000);
  let frac = String(micro % 1000000).padStart(6, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  return `${whole}.${frac}`;
}
/** Basis points (e.g. Stripe fee 290) <-> percent text ("2.9"). */
export const bpToPercent = (bp) => (bp === null || bp === undefined ? "" : (bp / 100).toFixed(2).replace(/\.?0+$/, ""));
export function percentToBp(text) {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*%?\s*$/.exec(String(text));
  return m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0) : null;
}
/** Describes a rounding rule for people: step 1000 + ending 1 -> "next 10.00, ending .99"; step 500, ending 5 -> "next 5.00, ending .95". */
export function describeRounding(stepMinor, endingMinor) {
  const f = (n) => `${Math.floor(n / 100)}.${String(n % 100).padStart(2, "0")}`;
  const end = endingMinor ? `, ending .${String(100 - (endingMinor % 100 || 100)).padStart(2, "0")}` : "";
  return `Up to the next ${f(stepMinor)}${end}`;
}
/** How stale a rate is: { stale: boolean, days }. Stale after 14 days (an arbitrary, documented house rule). */
export function rateAge(updatedAt, now = Date.now(), staleDays = 14) {
  const t = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(updatedAt || "") ? updatedAt : String(updatedAt || "").replace(" ", "T") + "Z");
  if (Number.isNaN(t)) return { stale: true, days: null };
  const days = Math.floor((now - t) / 86400000);
  return { stale: days >= staleDays, days };
}

// ---------------------------------------------------------------- products / variants
export function slugify(s) {
  return String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}
/** "handheld, retro ,Retro" -> ["handheld","retro"] (trimmed, lower-cased, de-duplicated, max 20). */
export function parseTags(text) {
  const seen = new Set();
  for (const t of String(text ?? "").split(/[,\n]/)) {
    const v = t.trim().toLowerCase();
    if (v) seen.add(v.slice(0, 40));
  }
  return [...seen].slice(0, 20);
}
/** Lowest-highest price range text: "$149.99" or "$149.99 – $199.99". */
export function priceRange(minors, symbol, money) {
  const v = minors.filter((n) => Number.isSafeInteger(n));
  if (!v.length) return "—";
  const lo = Math.min(...v), hi = Math.max(...v);
  return lo === hi ? money(lo, symbol) : `${money(lo, symbol)} – ${money(hi, symbol)}`;
}
/** "In stock", "2 of 4 in stock", "Out of stock" from the variants' flags. */
export function stockLabel(inStockCount, variantCount) {
  if (!variantCount) return "No variants";
  if (inStockCount === variantCount) return "In stock";
  if (inStockCount === 0) return "Out of stock";
  return `${inStockCount} of ${variantCount} in stock`;
}
/** SEO length state: { count, tone: "ok"|"warn"|"over"|"empty", hint }. */
export function seoLength(text, ideal) {
  const count = [...String(text ?? "")].length;
  const [lo, hi] = ideal;
  if (!count) return { count, tone: "empty", hint: `Aim for ${lo} to ${hi} characters` };
  if (count > hi) return { count, tone: "over", hint: `${count - hi} over: search engines may cut it off` };
  if (count < lo) return { count, tone: "warn", hint: `Short: aim for ${lo} to ${hi}` };
  return { count, tone: "ok", hint: "Good length" };
}
export const SEO_TITLE_RANGE = [30, 60];
export const SEO_DESC_RANGE = [70, 160];

// ---------------------------------------------------------------- validation errors from the server
/**
 * The API reports zod problems as strings "path.to.field: message" (see packages/api/src/admin/router.ts errorResponse).
 * Returns { fieldPath: message } (first message wins) plus `_rest` for lines without a usable path.
 */
export function mapIssues(issues) {
  const out = {};
  const rest = [];
  for (const raw of issues || []) {
    const s = typeof raw === "string" ? raw : raw && raw.message ? `${(raw.path || []).join(".")}: ${raw.message}` : String(raw);
    const m = /^([A-Za-z0-9_.\[\]-]+):\s*(.+)$/.exec(s);
    if (m) { const k = m[1].replace(/\[(\d+)\]/g, ".$1"); if (!(k in out)) out[k] = m[2]; } else rest.push(s);
  }
  if (rest.length) out._rest = rest;
  return out;
}

/** Client validation for the product form. Returns { path: message }. */
export function validateProduct(d) {
  const e = {};
  if (!String(d.title || "").trim()) e.title = "Enter a title.";
  else if (d.title.length > 200) e.title = "Keep the title under 200 characters.";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(d.slug || "")) e.slug = "Use lower-case letters, numbers and hyphens only.";
  if (!String(d.descriptionHtml || "").replace(/<[^>]*>/g, "").trim()) e.descriptionHtml = "Add a description.";
  (d.variants || []).forEach((v, i) => {
    if (!String(v.sku || "").trim()) e[`variants.${i}.sku`] = "SKU is required.";
    if (!String(v.title || "").trim()) e[`variants.${i}.title`] = "Name the variant.";
    if (!Number.isSafeInteger(v.baseUsdMinor) || v.baseUsdMinor <= 0) e[`variants.${i}.basePrice`] = "Enter a price above zero.";
  });
  const seen = new Map();
  (d.variants || []).forEach((v, i) => {
    const k = String(v.sku || "").trim().toLowerCase();
    if (!k) return;
    if (seen.has(k)) e[`variants.${i}.sku`] = "SKUs must be unique.";
    else seen.set(k, i);
  });
  (d.media || []).forEach((m, i) => { if (m.kind === "image" && !String(m.alt || "").trim()) e[`media.${i}.alt`] = "Alt text is required."; });
  return e;
}

// ---------------------------------------------------------------- feature blocks
export const PALETTE = [
  { id: "yellow", label: "Yellow", hex: "#FFD60A", fg: "#111111" },
  { id: "cream", label: "Cream", hex: "#FFF8E1", fg: "#111111" },
  { id: "red", label: "Red", hex: "#E4002B", fg: "#FFFFFF" },
  { id: "white", label: "White", hex: "#FFFFFF", fg: "#111111" },
  { id: "ink", label: "Black", hex: "#111111", fg: "#FFFFFF" },
  { id: "cyan", label: "Cyan", hex: "#00C2FF", fg: "#111111" },
];
export const paletteById = (id) => PALETTE.find((p) => p.id === id) || PALETTE[0];
export const MOBILE_FORMATS = [{ id: "stack", label: "Stack" }, { id: "grid2", label: "2-up grid" }, { id: "swipe", label: "Swipe" }];
export const MIN_ITEMS = 2;
export const MAX_ITEMS = 6;

/** Relative luminance contrast ratio of two #RRGGBB colours (WCAG 2.x). */
export function contrastRatio(a, b) {
  const lum = (hex) => {
    const n = parseInt(hex.slice(1), 16);
    const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  };
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}
/** Which columns the storefront uses on desktop for `n` items in `cards` layout (matches the board: 2 -> 2, 3 -> 3, 4 -> 2x2, 5/6 -> 3). */
export const cardColumns = (n) => (n <= 2 ? 2 : n === 4 ? 2 : 3);

/** A fresh, empty item. */
export const emptyItem = () => ({ id: null, key: Math.random().toString(36).slice(2), mediaKind: "image", r2Key: null, externalUrl: null, posterR2Key: null, mediaUrl: "", posterUrl: "", mediaName: "", alt: "", tagline: "", title: "", bodyHtml: "", ctaLabel: "", ctaUrl: "" });

/** Problems that stop a block being saved/published. Returns [{ path, message }]. */
export function blockProblems(b) {
  const p = [];
  const n = (b.items || []).length;
  // A draft block may hold 0 to 6 items; it needs 2 to 6 valid items to be published (the server enforces the same).
  if (b.active && n < MIN_ITEMS) p.push({ path: "items", message: `A published block needs at least ${MIN_ITEMS} items.` });
  if (n > MAX_ITEMS) p.push({ path: "items", message: `A block can have at most ${MAX_ITEMS} items.` });
  if (!PALETTE.some((x) => x.id === b.bgColor)) p.push({ path: "bgColor", message: "Pick a colour from the brand palette." });
  (b.items || []).forEach((it, i) => {
    const at = (f) => `items.${i}.${f}`;
    const hasMedia = it.mediaKind === "video_youtube" ? !!parseYouTubeId(it.externalUrl) : !!it.r2Key;
    if (!hasMedia) p.push({ path: at("media"), message: it.mediaKind === "video_youtube" ? "Paste a valid YouTube link." : it.mediaKind === "image" ? "Choose an image." : "Upload a video." });
    if (it.mediaKind !== "image" && !it.posterR2Key) p.push({ path: at("poster"), message: it.mediaKind === "video_youtube" ? "Choose a poster image (shown before the video loads)." : "A video needs a poster image." });
    if ((it.ctaLabel || "").trim() && !/^(https?:\/\/|\/)/.test((it.ctaUrl || "").trim())) p.push({ path: at("ctaUrl"), message: "Button link must start with https:// or /." });
    if ((it.ctaUrl || "").trim() && !(it.ctaLabel || "").trim()) p.push({ path: at("ctaLabel"), message: "Add a label for the button." });
  });
  const text = [b.tagline, b.title, ...(b.items || []).flatMap((it) => [it.tagline, it.title, it.bodyHtml, it.ctaLabel, it.alt])].join(" ");
  if (b.active && hasMarker(text)) p.push({ path: "markers", message: "Unconfirmed claims ([CONFIRM / [TODO) are still in this block. A published block can't contain them." });
  return p;
}
/** Checklist rows for the "Live preview" panel: [{ ok, text }]. */
export function blockChecklist(b) {
  const items = b.items || [];
  const altOk = items.length > 0 && items.every((i) => String(i.alt || "").trim());
  const pal = paletteById(b.bgColor);
  const ratio = contrastRatio(pal.hex, pal.fg);
  return [
    { ok: altOk, text: altOk ? "Every item has alt text" : "Some items have no alt text (optional, but screen readers skip pictures without it)" },
    { ok: ratio >= 4.5, text: ratio >= 4.5 ? "Text meets contrast on this background" : "Text contrast is too low on this background" },
    { ok: !hasMarker([b.tagline, b.title, ...items.flatMap((it) => [it.tagline, it.title, it.bodyHtml, it.ctaLabel, it.alt])].join(" ")), text: "No unconfirmed claims ([CONFIRM) in this block" },
    { ok: items.length >= MIN_ITEMS && items.length <= MAX_ITEMS, text: `${items.length} of ${MIN_ITEMS} to ${MAX_ITEMS} items` },
  ];
}

// ---------------------------------------------------------------- shared tolerant readers (adapters use these)
/** First defined value among the given keys (camelCase and snake_case spellings of the same field). */
export function pick(o, ...keys) {
  if (!o) return undefined;
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}
/** JSON-in-text column -> array (specs/highlights/related/tags may arrive parsed or as JSON text). */
export function asArray(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === "string" && v.trim()) { try { const x = JSON.parse(v); return Array.isArray(x) ? x : []; } catch { return v.split(",").map((s) => s.trim()).filter(Boolean); } }
  return [];
}

// ---------------------------------------------------------------- price preview (mirrors packages/shared/src/pricing.ts)
/** Local price for one currency from the USD base price: convert (round half up), then round UP to `stepMinor` and subtract `endingMinor`. null when inputs are unusable. */
export function localPrice(baseUsdMinor, rateMicro, stepMinor, endingMinor) {
  if (![baseUsdMinor, rateMicro, stepMinor, endingMinor].every(Number.isSafeInteger) || baseUsdMinor < 0 || rateMicro <= 0 || stepMinor < 1 || endingMinor < 0 || endingMinor >= stepMinor) return null;
  const product = baseUsdMinor * rateMicro;
  if (!Number.isSafeInteger(product)) return null;
  const raw = Math.floor((product + 500000) / 1000000);
  return Math.ceil((raw + endingMinor) / stepMinor) * stepMinor - endingMinor;
}

// ---------------------------------------------------------------- saving: diff a draft list against what the server has
/**
 * Plans the granular API calls needed to turn `base` (last saved list, items with `id`) into `draft` (edited list; new items have no id).
 * Returns { removed: [base items], added: [draft items], updated: [{ draft, base }], reorder: boolean }.
 * `reorder` is true when the order the server would have after the removals and appends differs from the draft order.
 */
export function planListSync(base, draft, changed = () => true) {
  const baseById = new Map(base.map((b) => [b.id, b]));
  const keptIds = new Set(draft.filter((d) => d.id && baseById.has(d.id)).map((d) => d.id));
  const removed = base.filter((b) => !keptIds.has(b.id));
  const added = draft.filter((d) => !d.id || !baseById.has(d.id));
  const updated = draft.filter((d) => d.id && baseById.has(d.id) && changed(baseById.get(d.id), d)).map((d) => ({ draft: d, base: baseById.get(d.id) }));
  const existingDraftOrder = draft.filter((d) => keptIds.has(d.id)).map((d) => d.id);
  const existingBaseOrder = base.filter((b) => keptIds.has(b.id)).map((b) => b.id);
  let seenAdded = false;
  let addedBeforeExisting = false;
  for (const d of draft) { if (keptIds.has(d.id)) { if (seenAdded) addedBeforeExisting = true; } else seenAdded = true; }
  const reorder = addedBeforeExisting || existingDraftOrder.join("|") !== existingBaseOrder.join("|");
  return { removed, added, updated, reorder };
}
/** Fields of `a` that differ from `b` (shallow, JSON compare). Used to PATCH only what changed. */
export function changedKeys(a, b, keys) {
  return keys.filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null));
}

/**
 * Applies the difference between a saved list and an edited list through callbacks (so it is testable without a server).
 * create(d) -> new id (assigned onto d.id); update(d, base); remove(base); reorder(allIdsInDraftOrder).
 * Order of calls: removals, updates, creations, then one reorder when the final order needs it.
 */
export async function syncList({ base, draft, changed, create, update, remove, reorder, order = "default" }) {
  const plan = planListSync(base, draft, changed);
  const snap = (d) => JSON.parse(JSON.stringify(d));
  // `base` is updated in place after every successful call, so a retry after a partial failure never repeats finished work.
  const doRemove = async () => { for (const b of plan.removed) { await remove(b); base.splice(base.indexOf(b), 1); } };
  const doUpdate = async () => { for (const u of plan.updated) { await update(u.draft, u.base); base[base.indexOf(u.base)] = snap(u.draft); } };
  const doCreate = async () => { for (const a of plan.added) { a.id = await create(a); base.push(snap(a)); } };
  // "safe" order (published blocks must never dip below their minimum): updates, then creations, then removals.
  if (order === "safe") { await doUpdate(); await doCreate(); await doRemove(); } else { await doRemove(); await doUpdate(); await doCreate(); }
  if (plan.reorder && draft.length > 1) {
    await reorder(draft.map((d) => d.id));
    const pos = new Map(draft.map((d, i) => [d.id, i]));
    base.sort((x, y) => pos.get(x.id) - pos.get(y.id));
  }
  return plan;
}

// ---------------------------------------------------------------- countries that default to a currency
/** "nz, gb" -> { codes: ["NZ","GB"] }. Accepts commas, spaces and semicolons. Anything that is not two letters is an error. */
export function parseCountryCodes(text) {
  const parts = String(text || "").split(/[\s,;]+/).filter(Boolean).map((x) => x.toUpperCase());
  const bad = parts.filter((x) => !/^[A-Z]{2}$/.test(x));
  if (bad.length) return { error: `"${bad[0]}" is not a two-letter country code (for example NZ, GB, CA).` };
  const codes = [...new Set(parts)];
  if (codes.length > 80) return { error: "Too many countries (80 at most)." };
  return { codes };
}
/** The first other currency that already claims one of these countries, or null. `list` rows are { currency, countries }. */
export function countryClaimedBy(list, code, codes) {
  for (const row of list) {
    if (row.currency === code) continue;
    const hit = (row.countries || []).find((c) => codes.includes(c));
    if (hit) return { currency: row.currency, country: hit };
  }
  return null;
}
