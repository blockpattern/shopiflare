// Pure logic for the content, inbox, settings and audit screens (no DOM, no network): validation, guards, small helpers.
// Kept separate so it can be unit tested in node (packages/api/admin/test/*.test.ts).
import { cleanThemeData, describeThemeSection, emptyGroup, hasOwnDesign, isThemeType, themeSection, themeSectionProblems, themeTypeMeta, themeTypesFor } from "../lib/theme-sections.js";
import { findPlaceholders } from "../lib/markdown-preview.js";

export { findPlaceholders };

// ---------------------------------------------------------------- generic helpers
export function uid(prefix = "s") {
  const bytes = new Uint8Array(5);
  (globalThis.crypto || { getRandomValues: (a) => a.map(() => Math.floor(Math.random() * 256)) }).getRandomValues(bytes);
  return prefix + "_" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** Returns a new array with the item at `from` moved to `to` (clamped). Never mutates. */
export function moveItem(list, from, to) {
  const a = list.slice();
  if (from < 0 || from >= a.length) return a;
  const t = Math.max(0, Math.min(a.length - 1, to));
  const [x] = a.splice(from, 1);
  a.splice(t, 0, x);
  return a;
}
export const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function slugify(text) {
  return String(text || "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
}
/** Same rule as the server: ^[a-z0-9][a-z0-9-]{0,79}$ */
export const isSlug = (s) => /^[a-z0-9][a-z0-9-]{0,79}$/.test(s);

/** Same rule as the server (SafeUrlSchema): a site path, an https:// URL, a mailto: link or a tel: number. Never javascript:, http:, //host or backslashes. */
export function isSafeLink(url) {
  const u = String(url || "").trim();
  if (!u || u.length > 500) return false;
  if (u.startsWith("/")) return !u.startsWith("//") && !u.includes("\\") && !/\s/.test(u);
  return /^https:\/\/[^\s]+$/i.test(u) || /^mailto:[^\s]+$/i.test(u) || /^tel:\+?[0-9][0-9 ()-]{4,28}$/i.test(u);
}
export const isEmail = (s) => /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(String(s || "").trim()) && String(s).length <= 254;

/** All string values in a JSON-ish value (for placeholder scanning). */
export function collectStrings(value, out = []) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}
export function placeholderHits(value) {
  return collectStrings(value).flatMap((s) => findPlaceholders(s));
}
export const PLACEHOLDER_MESSAGE = "Contains unconfirmed claims ([CONFIRM or [TODO). Replace them with confirmed text before saving.";

// ---------------------------------------------------------------- marquee and announcement guard
const SALE_RE = /\bsale\b|%\s*off|\bpercent\s+off\b|\bclearance\b|\bdiscount\b/i;
/** True when a message claims a sale or a discount. */
export const claimsSale = (text) => SALE_RE.test(String(text || ""));
/** The marquee items (or other strings) that claim a sale: these need "A genuine sale is running" ticked. */
export const saleItems = (items) => (items || []).filter((t) => claimsSale(t));

export const MARQUEE_PAGES = [
  { id: "home", label: "Home" },
  { id: "product", label: "Product pages" },
  { id: "collection", label: "Collections" },
  { id: "cart", label: "Cart and checkout" },
];
export const MARQUEE_COLOURS = [
  { value: "red", label: "Red" },
  { value: "yellow", label: "Yellow" },
  { value: "ink", label: "Black" },
  { value: "cyan", label: "Cyan" },
];
export const MARQUEE_LIMITS = { maxItems: 20, maxLength: 80, minSpeed: 10, maxSpeed: 120 };

export function marqueeProblems(m, { genuineSale = false } = {}) {
  const p = [];
  const items = (m.items || []).map((t) => String(t).trim());
  if (m.enabled && !items.filter(Boolean).length) p.push("Add at least one message, or switch the marquee off.");
  if (items.length > MARQUEE_LIMITS.maxItems) p.push(`At most ${MARQUEE_LIMITS.maxItems} messages.`);
  items.forEach((t, i) => {
    if (!t) p.push(`Message ${i + 1} is empty.`);
    else if (t.length > MARQUEE_LIMITS.maxLength) p.push(`Message ${i + 1} is longer than ${MARQUEE_LIMITS.maxLength} characters.`);
  });
  const speed = Number(m.speedSeconds);
  if (!Number.isFinite(speed) || speed < MARQUEE_LIMITS.minSpeed || speed > MARQUEE_LIMITS.maxSpeed) p.push(`Speed must be between ${MARQUEE_LIMITS.minSpeed} and ${MARQUEE_LIMITS.maxSpeed} seconds per loop.`);
  if (saleItems(items).length && !genuineSale) p.push('A message claims a sale or a discount. Tick "A genuine sale is running" to confirm, or remove it.');
  const hits = placeholderHits(items);
  if (hits.length) p.push(PLACEHOLDER_MESSAGE);
  return p;
}
export function announcementProblems(a, { genuineSale = false } = {}) {
  const p = [];
  const text = String(a.text || "").trim();
  if (a.enabled && !text) p.push("The announcement bar is on but has no text.");
  if (text.length > 200) p.push("Announcement text is longer than 200 characters.");
  if (a.url && !isSafeLink(a.url)) p.push("The announcement link must start with /, https:// or mailto:.");
  if (claimsSale(text) && !genuineSale) p.push('The announcement claims a sale or a discount. Tick "A genuine sale is running" to confirm, or reword it.');
  if (placeholderHits([text]).length) p.push(PLACEHOLDER_MESSAGE);
  return p;
}

// ---------------------------------------------------------------- homepage sections
// Field names follow packages/api/src/content/schemas.ts (HomeSectionsSchema). The server is the authority; this only stops the obvious mistakes early.
export const SECTION_TYPES = {
  hero: { label: "Hero", desc: "Headline, subhead, one button, one image" },
  trust_strip: { label: "Trust strip", desc: "Short reassurance badges under the hero" },
  collections: { label: "Categories", desc: "Cards linking to your categories" },
  product_row: { label: "Featured products", desc: "Pick 3 to 6 products" },
  delivery_steps: { label: "Delivery steps", desc: "How ordering and delivery work, in steps" },
  header: { label: "Header", desc: "A title and some text on their own, to introduce what comes next" },
  feature: { label: "Feature block", desc: "A video or picture band, a picture or video beside text, or text on its own" },
  email_signup: { label: "Email signup", desc: "Collect email addresses" },
  faq: { label: "FAQ", desc: "Questions and answers" },
  text: { label: "Text", desc: "A heading, a block of text and optional points" },
};
export const SECTION_ORDER = Object.keys(SECTION_TYPES);
/** A section's name and description, the theme's own ones included. */
export const sectionMeta = (type) => SECTION_TYPES[type] || (isThemeType(type) ? themeTypeMeta(type) : { label: type, desc: "" });
/** What the Add section list of the home page offers: the theme's own sections first. */
export const homeTypes = () => [...themeTypesFor("home"), ...SECTION_ORDER];
/** Standard is first because an empty value means standard (the select shows the first option when nothing is set). */
export const VIDEO_HEIGHTS = [
  { value: "standard", label: "Standard" },
  { value: "short", label: "Short (about 320 px)" },
  { value: "tall", label: "Tall (about 720 px)" },
  { value: "screen", label: "Fill the screen" },
];
export const VIDEO_FOCUS = [
  { value: "center", label: "Centre" },
  { value: "top", label: "Top" },
  { value: "bottom", label: "Bottom" },
];
export const TEXT_TONES = [
  { value: "plain", label: "Plain" },
  { value: "red", label: "Red promise band" },
];
/** What the colours are called for themes that pick their own: each has an accent, a soft and a dark band. */
export const BANDS = [
  { value: "white", label: "None" },
  { value: "cream", label: "Soft" },
  { value: "yellow", label: "Accent" },
  { value: "ink", label: "Dark" },
];
/** The list for this store, with the saved value in it even when it has no name of its own. */
export const tonesFor = (now) => (hasOwnDesign() ? TONES : [...BANDS, ...(now === "red" || now === "cyan" ? [{ value: now, label: "Accent (as saved)" }] : [])]);
export const TONES = [
  { value: "yellow", label: "Yellow" },
  { value: "red", label: "Red" },
  { value: "cream", label: "Cream" },
  { value: "white", label: "White" },
  { value: "ink", label: "Black" },
  { value: "cyan", label: "Cyan" },
];
/** Feature block layouts (FEATURE_LAYOUTS in packages/api/src/content/schemas.ts). */
export const FEATURE_LAYOUTS = [
  { value: "band", label: "Full-width band", desc: "A big video or picture across the page" },
  { value: "media_left", label: "Media left", desc: "Picture or video on the left, text on the right" },
  { value: "media_right", label: "Media right", desc: "Text on the left, picture or video on the right" },
  { value: "text", label: "Text only", desc: "Centred text on a coloured ground" },
  { value: "cards", label: "Cards", desc: "A row of small cards, no media" },
];
export const FEATURE_WIDTHS = [
  { value: "half", label: "Half" },
  { value: "narrow", label: "Narrow media (40%)" },
  { value: "wide", label: "Wide media (60%)" },
];
export const FEATURE_SHAPES = [
  { value: "auto", label: "Automatic (4:3, YouTube 16:9)" },
  { value: "wide", label: "Wide (16:9)" },
  { value: "standard", label: "Standard (4:3)" },
  { value: "square", label: "Square (1:1)" },
  { value: "tall", label: "Tall (3:4)" },
];
export const FEATURE_FRAMES = [
  { value: "auto", label: "Automatic (sticker, or none if borders are off)" },
  { value: "sticker", label: "Sticker: border and shadow (as cards)" },
  { value: "small", label: "Small shadow: border and small shadow (as thumbnails)" },
  { value: "red", label: "Red shadow: border and red shadow" },
  { value: "outline", label: "Outline: border only" },
  { value: "none", label: "None: no border or shadow" },
];
export const FEATURE_CORNERS = [
  { value: "round", label: "Rounded (as cards)" },
  { value: "small", label: "Slightly rounded (as thumbnails)" },
  { value: "square", label: "Square" },
];
export const FEATURE_SPACES = [
  { value: "standard", label: "Standard" },
  { value: "none", label: "None" },
  { value: "small", label: "Small" },
  { value: "large", label: "Large" },
];
/** Width of a Header, About this product or Specifications section. */
export const SECTION_WIDTHS = [
  { value: "reading", label: "Reading width (narrow column, as About this product is now)" },
  { value: "full", label: "Full width (in line with feature blocks)" },
];
export const FEATURE_MOBILE_ORDER = [
  { value: "media_first", label: "Media first" },
  { value: "text_first", label: "Text first" },
];
/** The layout a saved Feature block uses: its own choice, else the original behaviour (video band, or cards). */
export function featureLayout(d) {
  const l = d && d.layout;
  if (FEATURE_LAYOUTS.some((x) => x.value === l)) return l;
  if (d && (d.youtubeId || d.videoUrl || (d.videoFile && d.videoFile.r2Key))) return "band";
  if (d && Array.isArray(d.items) && d.items.length) return "cards";
  return "media_left";
}
export const SOURCES = [
  { value: "featured", label: "Products marked featured" },
  { value: "collection", label: "A category" },
  { value: "slugs", label: "Products I pick" },
  { value: "all", label: "Newest products" },
];
/** Trust icons the storefront knows (TRUST_ICONS in packages/api/src/content/schemas.ts). */
export const TRUST_ICONS = ["shipping", "warranty", "support", "secure", "controller", "returns", "box", "clock", "star", "mail", "phone", "pin", "document"].map((v) => ({ value: v, label: v.charAt(0).toUpperCase() + v.slice(1) }));
export const LIMITS = { sections: 30, steps: 6, faq: 20, textItems: 6, trustItems: 6, footerColumns: 4, footerLinks: 12, navHeader: 12, navFooter: 30 };

/** A default word of the first store's own design, or the plain one for every other theme. */
const classic = (word, plain = "") => (hasOwnDesign() ? word : plain);
export const emptyMedia = () => ({ r2Key: null, externalUrl: null, alt: "" });
export function defaultSectionData(type) {
  if (isThemeType(type)) { const d = themeSection(type); return d ? emptyGroup(d.fields) : {}; }
  switch (type) {
    case "hero": return { kicker: "", headline: "", body: "", primaryCta: null, secondaryCta: null, image: null, themePicture: true, badgeText: null, featuredProductSlug: null };
    case "trust_strip": return {};
    case "collections": return { kicker: classic("LEVEL SELECT"), title: "Shop by category", slugs: [] };
    case "product_row": return { kicker: "", title: "", source: "featured", collectionSlug: null, productSlugs: [], limit: 4, cta: null };
    case "delivery_steps": return { kicker: "", title: "How delivery works", steps: [{ label: "", title: "", body: "" }] };
    case "feature": return { layout: "media_left", kicker: "", title: "", bodyHtml: "", cta: null, tone: "cream", chip: null, youtubeId: null, videoFile: null, autoplay: false, dots: false, borders: true, poster: null, height: null, focus: null, mediaWidth: "half", mediaShape: "auto", mediaFrame: "auto", mediaCorners: "round", paddingTop: "standard", paddingBottom: "standard", mobileOrder: "media_first", items: [] };
    case "header": return { kicker: "", title: "", bodyHtml: "", width: "reading" };
    case "email_signup": return { title: "", body: "", buttonLabel: classic("SIGN ME UP", "Sign up"), successText: null, errorText: null };
    case "faq": return { kicker: "", title: "Quick answers", items: [{ question: "", answer: "" }] };
    case "text": return { tone: "plain", kicker: "", title: "", quote: "", body: "", cta: null, note: "" };
    default: return {};
  }
}
export function newSection(type) {
  return { id: uid("sec"), type, enabled: true, data: defaultSectionData(type) };
}
/** A short summary line for the section list (falls back to the type description). */
export function describeSection(s) {
  if (isThemeType(s.type)) return describeThemeSection(s);
  const d = s.data || {};
  const n = (k) => (Array.isArray(d[k]) ? d[k].length : 0);
  const plural = (c, one, many) => `${c} ${c === 1 ? one : many}`;
  switch (s.type) {
    case "delivery_steps": if (n("steps")) return plural(n("steps"), "step", "steps"); break;
    case "faq": if (n("items")) return plural(n("items"), "question", "questions"); break;
    case "collections": if (n("slugs")) return plural(n("slugs"), "category", "categories"); break;
    case "product_row":
      if (d.source === "slugs" && n("productSlugs")) return plural(n("productSlugs"), "product picked", "products picked");
      if (d.source === "collection" && d.collectionSlug) return `From category: ${d.collectionSlug}`;
      break;
    case "hero": if (d.headline) return String(d.headline).replace(/\s*\n\s*/g, " ").slice(0, 70); break;
    case "feature": {
      const lay = FEATURE_LAYOUTS.find((x) => x.value === featureLayout(d));
      return `${lay ? lay.label : "Feature"}${d.title ? `: ${String(d.title).slice(0, 56)}` : ""}`;
    }
    case "text": case "email_signup": case "header": if (d.title) return String(d.title).slice(0, 70); break;
    default:
  }
  return (SECTION_TYPES[s.type] || {}).desc || "";
}

const req = (v) => String(v ?? "").trim().length > 0;
/** A button is `null` or { label, url }; a half-filled one is a mistake. */
export function ctaProblems(cta, what) {
  const p = [];
  if (!cta) return p;
  const l = req(cta.label), u = req(cta.url);
  if (l && !u) p.push(`${what}: add a link for the button, or clear its label.`);
  if (!l && u) p.push(`${what}: add a label for the button, or clear its link.`);
  if (u && !isSafeLink(cta.url)) p.push(`${what}: the link must be a site path (/collections/all), an https:// URL or a mailto: link.`);
  return p;
}
/** Empty button -> null, as the schema expects. */
export const normCta = (cta) => (cta && (req(cta.label) || req(cta.url)) ? { label: String(cta.label || "").trim(), url: String(cta.url || "").trim() } : null);
const mediaOk = (img, what, p) => {
  if (img && (img.r2Key || img.externalUrl) && !req(img.alt)) p.push(`${what}: the image needs alt text.`);
};
const YT_RE = /^[A-Za-z0-9_-]{11}$/;
/** A YouTube video id from an id or a watch/embed/short URL, else null. */
export function parseYoutubeId(text) {
  const t = String(text || "").trim();
  if (!t) return null;
  if (YT_RE.test(t)) return t;
  const m = /^https?:\/\/(?:www\.|m\.)?(?:youtube(?:-nocookie)?\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/i.exec(t);
  return m ? m[1] : null;
}

/** Problems that block saving one section (an empty array means valid). Disabled sections are not validated. */
export function sectionProblems(s) {
  const d = s.data || {};
  const p = [];
  if (isThemeType(s.type)) return s.enabled === false ? [] : [...themeSectionProblems(s, isSafeLink), ...(placeholderHits(d).length ? [`${sectionMeta(s.type).label}: ${PLACEHOLDER_MESSAGE}`] : [])];
  if (!SECTION_TYPES[s.type]) return [`Unknown section type "${s.type}".`];
  const label = SECTION_TYPES[s.type].label;
  if (s.enabled === false) return p;
  const w = (m) => p.push(`${label}: ${m}`);
  switch (s.type) {
    case "hero":
      if (!req(d.headline)) w("add a headline.");
      p.push(...ctaProblems(d.primaryCta, `${label} button`), ...ctaProblems(d.secondaryCta, `${label} second button`));
      mediaOk(d.image, label, p);
      break;
    case "product_row": {
      if (!req(d.title)) w("add a title.");
      const limit = Number(d.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 12) w("the number of products must be between 1 and 12.");
      if (d.source === "collection" && !req(d.collectionSlug)) w("choose which category to show.");
      if (d.source === "slugs" && !(d.productSlugs || []).length) w("pick at least one product.");
      p.push(...ctaProblems(d.cta, `${label} button`));
      break;
    }
    case "delivery_steps":
      if (!(d.steps || []).length) w("add at least one step.");
      if ((d.steps || []).length > LIMITS.steps) w(`at most ${LIMITS.steps} steps.`);
      (d.steps || []).forEach((st, i) => { if (!req(st.title)) w(`step ${i + 1} needs a title.`); });
      break;
    case "feature": {
      const lay = featureLayout(d);
      const hasFile = !!(d.videoFile && d.videoFile.r2Key);
      const hasYoutube = req(d.youtubeId);
      const hasVideo = hasYoutube || hasFile;
      const hasPic = !!(d.poster && (d.poster.r2Key || d.poster.externalUrl));
      const hasText = req(d.title) || req(d.bodyHtml) || req(d.body);
      if (hasYoutube && !YT_RE.test(d.youtubeId)) w("that is not a valid YouTube video id.");
      if (lay === "band") {
        if (!hasVideo && !hasPic) w("add a picture, a video from the media library, or a YouTube video with a poster picture.");
        if (hasYoutube && !hasPic) w("a YouTube video needs a poster picture.");
      } else if (lay === "media_left" || lay === "media_right") {
        if (!hasPic && !hasFile) w("add a picture or a video (a YouTube video needs a poster picture too).");
        if (!hasText && !req(d.kicker) && !d.cta) w("add a title or some text to sit beside the media.");
      } else if (lay === "text") {
        if (!hasText) w("add a title or some text.");
      } else {
        if (!req(d.title) && !(d.items || []).length) w("add a title or some cards.");
        (d.items || []).forEach((it, i) => {
          if (!req(it.title)) w(`card ${i + 1} needs a title.`);
          if (req(it.url) && !isSafeLink(it.url)) w(`card ${i + 1}: the link must be a site path (/policies/shipping-policy), an https:// URL, a mailto: link or a tel: number.`);
        });
      }
      // A picture with no video is content, so it needs alt text. A video poster is decorative (the play button carries the label).
      if (lay !== "cards" && hasPic && !hasVideo && !req(d.poster.alt)) w("describe the picture (alt text) for people who can't see it.");
      if (lay !== "band" && lay !== "cards") p.push(...ctaProblems(d.cta, `${label} button`));
      break;
    }
    case "header":
      if (!req(d.kicker) && !req(d.title) && !req(d.bodyHtml)) w("add a title or some text.");
      break;
    case "email_signup":
      if (!req(d.title)) w("add a title.");
      break;
    case "faq":
      if (!(d.items || []).length) w("add at least one question.");
      if ((d.items || []).length > LIMITS.faq) w(`at most ${LIMITS.faq} questions.`);
      (d.items || []).forEach((it, i) => { if (!req(it.question) || !req(it.answer)) w(`question ${i + 1} needs both a question and an answer.`); });
      break;
    case "text":
      if (!req(d.title) && !req(d.body) && !req(d.quote)) w("add a title or some text.");
      p.push(...ctaProblems(d.cta, `${label} button`));
      break;
    default:
  }
  if (placeholderHits(d).length) p.push(`${label}: ${PLACEHOLDER_MESSAGE}`);
  return p;
}
export function sectionsProblems(sections) {
  const p = [];
  if (sections.length > LIMITS.sections) p.push(`A homepage can have at most ${LIMITS.sections} sections.`);
  sections.forEach((s) => p.push(...sectionProblems(s)));
  return p;
}

/**
 * Cleans a section for sending: empty optional strings become null where the schema wants null, buttons collapse to null,
 * list rows that are completely empty are dropped. Does not invent values.
 */
export function cleanSection(s) {
  if (isThemeType(s.type)) return { id: s.id, type: s.type, enabled: s.enabled !== false, data: cleanThemeData(s) };
  const d = { ...(s.data || {}) };
  const nz = (v) => (req(v) ? String(v).trim() : null);
  const media = (m) => (m && (m.r2Key || m.externalUrl) ? { r2Key: m.r2Key || null, externalUrl: m.r2Key ? null : m.externalUrl || null, alt: String(m.alt || "").trim() } : null);
  switch (s.type) {
    case "hero":
      d.primaryCta = normCta(d.primaryCta); d.secondaryCta = normCta(d.secondaryCta); d.image = media(d.image);
      d.badgeText = nz(d.badgeText); d.featuredProductSlug = nz(d.featuredProductSlug);
      d.backgroundImage = media(d.backgroundImage);
      d.themePicture = d.themePicture !== false;
      if (d.backgroundMode !== "arcade" && d.backgroundMode !== "image") d.backgroundMode = null;
      d.backgroundOverlay = Number.isInteger(d.backgroundOverlay) ? Math.min(90, Math.max(0, d.backgroundOverlay)) : null;
      if (!Array.isArray(d.effects)) d.effects = null;
      break;
    case "trust_strip":
      if (!req(d.title)) delete d.title; else d.title = String(d.title).trim();
      break;
    case "product_row":
      d.cta = normCta(d.cta); d.limit = Number(d.limit);
      d.collectionSlug = d.source === "collection" ? nz(d.collectionSlug) : null;
      if (d.source !== "slugs") d.productSlugs = [];
      break;
    case "feature":
      d.layout = FEATURE_LAYOUTS.some((x) => x.value === d.layout) ? d.layout : null;
      d.bodyHtml = String(d.bodyHtml || "").trim();
      d.cta = normCta(d.cta);
      d.tone = TONES.some((x) => x.value === d.tone) ? d.tone : "cream";
      d.mediaWidth = ["narrow", "wide"].includes(d.mediaWidth) ? d.mediaWidth : null;
      d.mobileOrder = d.mobileOrder === "text_first" ? "text_first" : null;
      d.mediaShape = ["wide", "standard", "square", "tall"].includes(d.mediaShape) ? d.mediaShape : null;
      d.mediaFrame = ["sticker", "small", "red", "outline", "none"].includes(d.mediaFrame) ? d.mediaFrame : null;
      d.mediaCorners = ["small", "square"].includes(d.mediaCorners) ? d.mediaCorners : null;
      d.paddingTop = ["none", "small", "large"].includes(d.paddingTop) ? d.paddingTop : null;
      d.paddingBottom = ["none", "small", "large"].includes(d.paddingBottom) ? d.paddingBottom : null;
      d.poster = media(d.poster); d.youtubeId = nz(d.youtubeId);
      // A library video replaces a YouTube link; autoplay applies to the library video only.
      d.videoFile = d.videoFile && d.videoFile.r2Key ? { r2Key: d.videoFile.r2Key, externalUrl: null, alt: "" } : null;
      if (d.videoFile) { d.youtubeId = null; d.videoUrl = null; }
      d.autoplay = d.autoplay === true && !!d.videoFile;
      d.dots = d.dots === true;
      d.borders = d.borders !== false;
      d.chip = nz(d.chip);
      d.items = (d.items || []).filter((x) => req(x.title) || req(x.body)).map((x) => ({ icon: x.icon || null, title: x.title, body: x.body || "", url: nz(x.url), linkLabel: nz(x.url) ? String(x.linkLabel || "").trim() : "" }));
      d.cardsTone = TONES.some((x) => x.value === d.cardsTone) ? d.cardsTone : null;
      d.height = ["short", "standard", "tall", "screen"].includes(d.height) ? d.height : null;
      d.focus = ["center", "top", "bottom"].includes(d.focus) ? d.focus : null;
      break;
    case "delivery_steps":
      d.steps = (d.steps || []).filter((x) => req(x.title) || req(x.body) || req(x.label));
      break;
    case "faq":
      d.items = (d.items || []).filter((x) => req(x.question) || req(x.answer));
      break;
    case "text":
      d.tone = d.tone === "red" ? "red" : "plain"; d.cta = normCta(d.cta);
      break;
    case "header":
      d.bodyHtml = String(d.bodyHtml || "").trim();
      d.width = d.width === "full" ? "full" : "reading";
      break;
    case "email_signup":
      d.successText = nz(d.successText); d.errorText = nz(d.errorText);
      break;
    default:
  }
  return { id: s.id, type: s.type, enabled: s.enabled !== false, data: d };
}

// ---------------------------------------------------------------- product and category page layouts
// Mirrors packages/api/src/content/page-layouts.ts. Generic types (header, text, feature, email_signup, faq, delivery_steps) reuse the homepage helpers.
export const GENERIC_PAGE_TYPES = ["header", "text", "feature", "email_signup", "faq", "delivery_steps"];
export const PAGE_TYPES = {
  p_about: { label: "About this product", desc: "The product description, with its own heading" },
  p_specs: { label: "Specifications", desc: "The spec list, as a table or an accordion" },
  p_questions: { label: "Questions", desc: "This product's questions and answers (edit them in the Product editor)" },
  p_related: { label: "Pairs well with", desc: "Related products: this product's own list, or ones you pick here" },
  c_products: { label: "Products", desc: "The product grid with category pills and sort" },
};
/** Section types the Add section menu offers, per kind. The grid is not addable: a category has exactly one grid. */
export const PAGE_ADD_ORDER = {
  product: ["p_about", "p_specs", "p_questions", "p_related", ...GENERIC_PAGE_TYPES],
  collection: [...GENERIC_PAGE_TYPES],
  /** Pages (Content > Pages, type Page): the generic blocks only. */
  page: [...GENERIC_PAGE_TYPES],
};
export const pageTypeMeta = (type) => PAGE_TYPES[type] || sectionMeta(type);
/** What the Add section list of a product, category or designed page offers. */
export const pageAddTypes = (kind) => [...themeTypesFor(kind === "collection" ? "category" : kind), ...PAGE_ADD_ORDER[kind]];
export const SPEC_DISPLAYS = [{ value: "table", label: "Table (always shown)" }, { value: "accordion", label: "Accordion (the visitor opens it)" }];
export const RELATED_SOURCES = [{ value: "product", label: "This product's related list" }, { value: "slugs", label: "Products I pick here" }];
export const RELATED_MAX = 4;

export function defaultPageSectionData(type) {
  switch (type) {
    case "p_about": return { kicker: classic("OVERVIEW"), title: "About this product", width: "reading" };
    case "p_specs": return { kicker: classic("STATS"), title: "Specifications", display: "table", open: false, width: "reading" };
    case "p_questions": return { kicker: classic("HELP"), title: "Questions" };
    case "p_related": return { kicker: classic("NEXT LEVEL"), title: "Pairs well with", source: "product", slugs: [] };
    case "c_products": return { kicker: classic("LEVEL SELECT"), emptyTitle: classic("NO LOOT HERE YET", "Nothing here yet"), emptyText: "Nothing is listed in this category right now.", showSignup: true, signupTitle: classic("PRESS F FOR EARLY ACCESS", "Get updates"), signupText: classic("New drops and launch offers, straight to your inbox. Unsubscribe anytime.", "New products by email. Unsubscribe any time.") };
    default: return defaultSectionData(type);
  }
}
export function newPageSection(type, data) {
  return { id: uid("sec"), type, enabled: true, data: { ...defaultPageSectionData(type), ...(data || {}) } };
}
/** Normalises server sections: fills missing fields with defaults so editors never see undefined. */
export function normPageSections(list) {
  return (list || []).map((x) => ({ id: x.id, type: x.type, enabled: x.enabled !== false, data: { ...defaultPageSectionData(x.type), ...(x.data || {}) } }));
}
export function describePageSection(s) {
  const d = s.data || {};
  switch (s.type) {
    case "p_specs": return `${d.display === "accordion" ? `Accordion${d.open ? ", open" : ", closed"}` : "Table"}${d.width === "full" ? ", full width" : ""}`;
    case "p_related": return d.source === "slugs" ? `${(d.slugs || []).length} picked` : "This product's related list";
    case "p_about": case "p_questions": return `${String(d.title || "").slice(0, 60) || pageTypeMeta(s.type).desc}${s.type === "p_about" && d.width === "full" ? " (full width)" : ""}`;
    case "c_products": return "The product grid";
    default: return describeSection(s);
  }
}
export function pageSectionProblems(s) {
  if (s.enabled === false) return [];
  const d = s.data || {};
  const label = pageTypeMeta(s.type).label;
  switch (s.type) {
    case "p_related": return d.source === "slugs" && !(d.slugs || []).length ? [`${label}: pick at least one product, or use the product's own list.`] : (d.slugs || []).length > RELATED_MAX ? [`${label}: at most ${RELATED_MAX} products.`] : [];
    case "p_about": case "p_specs": case "p_questions": case "c_products": return placeholderHits(d).length ? [`${label}: ${PLACEHOLDER_MESSAGE}`] : [];
    default: return sectionProblems(s);
  }
}
export function pageLayoutProblems(kind, sections) {
  const p = [];
  if (sections.length > LIMITS.sections) p.push(`A page can have at most ${LIMITS.sections} sections.`);
  if (kind === "collection" && sections.filter((x) => x.type === "c_products").length !== 1) p.push("A category page needs its Products section (the product grid).");
  for (const x of sections) p.push(...pageSectionProblems(x));
  return p;
}
export function cleanPageSection(s) {
  if (GENERIC_PAGE_TYPES.includes(s.type)) return cleanSection(s);
  const d = { ...(s.data || {}) };
  if (s.type === "p_related") { d.source = d.source === "slugs" ? "slugs" : "product"; d.slugs = d.source === "slugs" ? (d.slugs || []).slice(0, RELATED_MAX) : []; }
  if (s.type === "p_about" || s.type === "p_specs") d.width = d.width === "full" ? "full" : "reading";
  if (s.type === "p_specs") { d.display = d.display === "accordion" ? "accordion" : "table"; d.open = d.display === "accordion" && d.open === true; }
  if (s.type === "c_products") d.showSignup = d.showSignup !== false;
  return { id: s.id, type: s.type, enabled: s.enabled !== false, data: d };
}

// ---------------------------------------------------------------- footer, trust strip, policy copy
export function trustProblems(t) {
  const p = [];
  const items = t.items || [];
  if (items.length > LIMITS.trustItems) p.push(`At most ${LIMITS.trustItems} trust items.`);
  if (String(t.title || "").length > 60) p.push("The trust strip title is longer than 60 characters.");
  items.forEach((it, i) => { if (!req(it.label)) p.push(`Trust item ${i + 1} needs a label.`); else if (String(it.label).length > 60) p.push(`Trust item ${i + 1} is longer than 60 characters.`); });
  if (placeholderHits(items).length) p.push(PLACEHOLDER_MESSAGE);
  return p;
}
export function footerProblems(f) {
  const p = [];
  if (!req(f.disclaimer)) p.push("The footer disclaimer is required (it appears on every page).");
  if (String(f.disclaimer || "").length > 1500) p.push("The disclaimer is longer than 1500 characters.");
  if ((f.columns || []).length > LIMITS.footerColumns) p.push(`At most ${LIMITS.footerColumns} footer columns.`);
  (f.columns || []).forEach((c, i) => {
    if (!req(c.title)) p.push(`Footer column ${i + 1} needs a title.`);
    (c.links || []).forEach((l, k) => {
      if (!req(l.label)) p.push(`Footer column ${i + 1}, link ${k + 1} needs a label.`);
      if (!isSafeLink(l.url)) p.push(`Footer column ${i + 1}, link ${k + 1}: the link must be a site path (/collections/all), an https:// URL or a mailto: link.`);
    });
  });
  if (placeholderHits(f).length) p.push(PLACEHOLDER_MESSAGE);
  return p;
}
export const POLICY_FIELDS = [
  { key: "dispatch", label: "Dispatch and delivery", hint: "Shown on product pages, the cart and checkout. Include the * when the estimate needs the footnote.", rows: 3, max: 300 },
  { key: "deliveryFootnote", label: "Delivery footnote", optional: true, hint: "Optional. The text a * in the dispatch line points to. Leave empty if your delivery text has no *.", rows: 3, max: 300 },
  { key: "warranty", label: "Warranty", hint: "Say exactly what the warranty covers and for how long.", rows: 2, max: 300 },
  { key: "returns", label: "Returns", hint: "Must match the returns policy page.", rows: 3, max: 300 },
  { key: "shipping", label: "Shipping", hint: "For example whether shipping is included in the price.", rows: 2, max: 100 },
];
export function policyProblems(c) {
  const p = [];
  for (const f of POLICY_FIELDS) {
    if (!req(c[f.key])) { if (!f.optional) p.push(`${f.label} is required.`); }
    else if (String(c[f.key]).length > f.max) p.push(`${f.label} is longer than ${f.max} characters.`);
  }
  if (/\*/.test(c.dispatch || "") && !req(c.deliveryFootnote)) p.push("The dispatch text has a * but there is no delivery footnote.");
  if (placeholderHits(c).length) p.push(PLACEHOLDER_MESSAGE);
  return p;
}

// ---------------------------------------------------------------- pages and navigation
export function pageProblems(pg, { isNew = false } = {}) {
  const p = [];
  if (!req(pg.title)) p.push("Add a title.");
  if (!isSlug(String(pg.slug || "").trim())) p.push("The address may contain lowercase letters, numbers and hyphens, and must start with a letter or number.");
  // A designed page (type Page) keeps its text in blocks, so only Markdown pages need text here.
  if (pg.kind !== "page" && !req(pg.bodyMd)) p.push("Add some text.");
  const hits = findPlaceholders(`${pg.title}\n${pg.bodyMd}`);
  if (hits.length) p.push(`Contains unconfirmed claims (${hits.slice(0, 3).join(", ")}${hits.length > 3 ? ", ..." : ""}). Replace them before publishing.`);
  return p;
}
/** [CONFIRM / [TODO block publishing a page but not saving it as unpublished. */
export const blocksPublishing = (pg) => findPlaceholders(`${pg.title}\n${pg.bodyMd}`).length > 0;

/** Parse pasted/uploaded markdown files into page drafts. Title = first "# " heading, else the file name. */
export function parseImportedPage(fileName, text) {
  const body = String(text || "").replace(/\r\n?/g, "\n");
  const base = String(fileName || "page").replace(/\.(md|markdown|txt)$/i, "");
  const m = /^\s*#\s+(.+?)\s*#*\s*$/m.exec(body);
  const title = m ? m[1].trim() : base.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const bodyMd = m ? body.replace(m[0], "").replace(/^\s*\n/, "").trim() : body.trim();
  const slug = slugify(base) || slugify(title);
  const kind = /polic|terms|privacy|refund|return|shipping/i.test(slug) ? "policy" : "page";
  return { slug, title, kind, bodyMd, published: false };
}
/** Split one pasted blob into several pages when it contains `<!-- file: name.md -->` separators or "---page---" lines. */
export function splitPastedPages(text) {
  const parts = String(text || "").split(/^\s*(?:<!--\s*file:\s*([^\s>]+?)\s*-->|---page(?::\s*([^\s-][^\n]*?))?---)\s*$/m);
  if (parts.length === 1) return [{ name: "", text: parts[0] }];
  const out = [];
  if (parts[0].trim()) out.push({ name: "", text: parts[0] });
  for (let i = 1; i < parts.length; i += 3) out.push({ name: parts[i] || parts[i + 1] || "", text: parts[i + 2] || "" });
  return out.filter((x) => x.text.trim());
}

export function navProblems(menus) {
  const p = [];
  const max = { header: LIMITS.navHeader, footer: LIMITS.navFooter };
  for (const [name, items] of Object.entries(menus)) {
    if (items.length > (max[name] || 12)) p.push(`The ${name} menu can have at most ${max[name] || 12} links.`);
    items.forEach((it, i) => {
      if (!req(it.label)) p.push(`${cap(name)} link ${i + 1} needs a label.`);
      else if (it.label.trim().length > 60) p.push(`${cap(name)} link ${i + 1}: the label is longer than 60 characters.`);
      if (!isSafeLink(it.url)) p.push(`${cap(name)} link ${i + 1}: the address must be a site path (/collections/all), an https:// URL or a mailto: link.`);
    });
  }
  return p;
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------- settings
/** "10", "7.5", "10%" -> basis points (1000, 750), or null when invalid. Integer arithmetic only. */
export function parsePercentToBp(text) {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*%?\s*$/.exec(String(text));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0);
}
export const bpToPercentText = (bp) => { const w = Math.floor(bp / 100), f = bp % 100; return f ? `${w}.${String(f).padStart(2, "0").replace(/0$/, "")}` : String(w); };
/** Tax portion of a tax-inclusive amount (integer minor units): amount * rate / (10000 + rate), rounded half up. Same formula as the server. */
export function inclusiveTaxPortion(minor, rateBp) {
  if (!rateBp) return 0;
  return Math.floor((minor * rateBp * 2 + (10000 + rateBp)) / ((10000 + rateBp) * 2));
}
/** ABN check digit test (display-only field; a failed check is a warning, never a blocker). */
export function abnValid(text) {
  const d = String(text || "").replace(/\s+/g, "");
  if (!/^\d{11}$/.test(d)) return false;
  const w = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
  const digits = d.split("").map(Number);
  digits[0] -= 1;
  return digits.reduce((s, v, i) => s + v * w[i], 0) % 89 === 0;
}
export const abnWarning = (text) => (req(text) && !abnValid(text) ? "That ABN doesn't pass the check-digit test. Double-check it (11 digits)." : "");
export function brandProblems(b) {
  const p = [];
  if (!req(b.name)) p.push("Store name is required.");
  if (!isEmail(b.supportEmail)) p.push("Enter a valid support email.");
  return p;
}
export function marketsProblems(m) {
  const p = [];
  const n = (m.allowedCountries || []).length;
  if (!n) p.push("Allow at least one country.");
  if (n > 60) p.push("At most 60 countries.");
  if (!req(m.defaultCurrency)) p.push("Choose a default currency.");
  return p;
}
export function taxProblems(t) {
  const p = [];
  if (t.mode === "gst_inclusive") {
    const bp = parsePercentToBp(t.ratePercent);
    if (bp === null || bp <= 0 || bp > 5000) p.push("Enter a tax rate between 0.01% and 50%.");
  }
  return p;
}
export function checkoutProblems(c, hardMax = 10) {
  const q = Number(c.maxQty);
  return Number.isInteger(q) && q >= 1 && q <= hardMax ? [] : [`Maximum quantity per line must be a whole number from 1 to ${hardMax}.`];
}
/** Empty means no limit. */
export function downloadsProblems(c) {
  const ok = (v, max) => v === "" || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= max);
  return [ok(c.limit, 1000) ? "" : "Downloads per file must be a whole number from 1 to 1000, or empty.", ok(c.days, 3650) ? "" : "Days to download must be a whole number from 1 to 3650, or empty."].filter(Boolean);
}
export function emailsProblems(templates) {
  const p = [];
  Object.entries(templates).forEach(([k, t]) => {
    const name = t.label || k;
    if (!req(t.subject)) p.push(`${name}: add a subject.`); else if (t.subject.length > 200) p.push(`${name}: the subject is longer than 200 characters.`);
    if (!req(t.body)) p.push(`${name}: add the message text.`); else if (t.body.length > 5000) p.push(`${name}: the text is longer than 5000 characters.`);
    if (placeholderHits([t.subject, t.body]).length) p.push(`${name}: ${PLACEHOLDER_MESSAGE}`);
  });
  return p;
}

/** Region codes the browser can name, as [{ code, name }] sorted by name. No hard-coded country list: names come from Intl.DisplayNames. */
const NOT_COUNTRIES = new Set("EU UN EZ AC CP DG EA IC TA XA XB ZZ QO AN BU CS DD FX NT SU TP YD YU ZR".split(" "));
export function regionOptions(locale = "en") {
  let dn;
  try { dn = new Intl.DisplayNames([locale], { type: "region", fallback: "none" }); } catch { return []; }
  const out = [];
  const A = 65;
  for (let i = 0; i < 26; i++) for (let j = 0; j < 26; j++) {
    const code = String.fromCharCode(A + i, A + j);
    if (NOT_COUNTRIES.has(code)) continue;
    let name;
    try { name = dn.of(code); } catch { name = undefined; }
    if (name && name !== code) out.push({ code, name });
  }
  return out.sort((x, y) => x.name.localeCompare(y.name, locale));
}
export function filterRegions(options, query) {
  const q = String(query || "").trim().toLowerCase();
  return q ? options.filter((o) => o.name.toLowerCase().includes(q) || o.code.toLowerCase() === q) : options;
}

// ---------------------------------------------------------------- CSV (formula-injection safe)
export function csvCell(v) {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(columns, rows) {
  return [columns.map((c) => csvCell(c.label)).join(","), ...rows.map((r) => columns.map((c) => csvCell(typeof c.get === "function" ? c.get(r) : r[c.key])).join(","))].join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- audit diff
export const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export function showValue(v) {
  if (v === null || v === undefined) return "(empty)";
  if (typeof v === "string") return v === "" ? "(empty)" : v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v, null, 1);
}
const SECRET_KEY = /secret|token|password|api[_-]?key|authorization/i;
/**
 * Turns whatever an audit row stored into rows { path, before, after, kind } where kind is "added" | "removed" | "changed" | "info".
 * Understands { before, after }, { field: { from, to } } / { field: { before, after } } and flat { field: value } snapshots.
 * Values of keys that look like secrets are masked.
 */
export function diffRows(diff) {
  if (diff === null || diff === undefined || diff === "") return [];
  if (!isPlainObject(diff)) return [{ path: "", before: undefined, after: diff, kind: "info" }];
  const rows = [];
  const mask = (path, v) => (SECRET_KEY.test(path.split(".").pop()) && v !== undefined && v !== null ? "••••" : v);
  const walk = (a, b, path) => {
    const keys = [...new Set([...(isPlainObject(a) ? Object.keys(a) : []), ...(isPlainObject(b) ? Object.keys(b) : [])])];
    for (const k of keys) {
      const p = path ? `${path}.${k}` : k;
      const av = isPlainObject(a) ? a[k] : undefined;
      const bv = isPlainObject(b) ? b[k] : undefined;
      if (isPlainObject(av) && isPlainObject(bv)) walk(av, bv, p);
      else if (JSON.stringify(av) !== JSON.stringify(bv)) rows.push({ path: p, before: mask(p, av), after: mask(p, bv), kind: av === undefined ? "added" : bv === undefined ? "removed" : "changed" });
    }
  };
  if ("before" in diff || "after" in diff) {
    walk(isPlainObject(diff.before) ? diff.before : { value: diff.before }, isPlainObject(diff.after) ? diff.after : { value: diff.after }, "");
    return rows.map((r) => (r.path === "value" ? { ...r, path: "" } : r));
  }
  const entries = Object.entries(diff);
  if (entries.length && entries.every(([, v]) => isPlainObject(v) && (("from" in v && "to" in v) || ("before" in v && "after" in v)))) {
    for (const [k, v] of entries) {
      const b = "from" in v ? v.from : v.before, a = "from" in v ? v.to : v.after;
      rows.push({ path: k, before: mask(k, b), after: mask(k, a), kind: b === undefined || b === null ? "added" : a === undefined || a === null ? "removed" : "changed" });
    }
    return rows;
  }
  const flat = (o, path) => {
    for (const [k, v] of Object.entries(o)) {
      const p = path ? `${path}.${k}` : k;
      if (isPlainObject(v)) flat(v, p);
      else rows.push({ path: p, before: undefined, after: mask(p, v), kind: "info" });
    }
  };
  flat(diff, "");
  return rows;
}
/** Word-ish line diff for long text (page bodies): returns [{ kind: "same"|"add"|"del", text }] using an LCS over lines. */
export function lineDiff(a, b, max = 400) {
  const A = String(a ?? "").split("\n"), B = String(b ?? "").split("\n");
  if (A.length > max || B.length > max) return [{ kind: "del", text: `(${A.length} lines)` }, { kind: "add", text: `(${B.length} lines)` }];
  const dp = Array.from({ length: A.length + 1 }, () => new Array(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) { out.push({ kind: "same", text: A[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ kind: "del", text: A[i++] });
    else out.push({ kind: "add", text: B[j++] });
  }
  while (i < A.length) out.push({ kind: "del", text: A[i++] });
  while (j < B.length) out.push({ kind: "add", text: B[j++] });
  return out;
}

/** Local-day boundaries to the UTC "YYYY-MM-DD HH:MM:SS" text D1 stores. */
export function dayStartUtc(dateText) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText || "");
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0);
  return d.toISOString().slice(0, 19).replace("T", " ");
}
export function dayEndUtc(dateText) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText || "");
  if (!m) return "";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1, 0, 0, 0);
  return d.toISOString().slice(0, 19).replace("T", " ");
}

// ---------------------------------------------------------------- cross-screen links
const BLOCK_PAGE = { home_sections: "/store/design?page=home", announcement: "/store/design?page=everywhere", marquee: "/store/design?page=everywhere", trust_strip: "/store/design?page=everywhere&at=trust-strip", footer: "/store/menus?part=footer", policy_copy: "/store/policies" };
/** Where a use of a Media Library file is edited, so "Used by" is a way to get there. null = no screen for it (shown as plain text). */
export function mediaUsageHref(u) {
  const e = encodeURIComponent;
  const layout = /: page layout$/.test(u.title || "");
  if (u.type === "product") return `#/products/${e(u.id)}${layout ? "?sec=layout" : ""}`;
  if (u.type === "collection") return layout ? `#/store/design?page=category&item=${e(u.id)}` : null;
  if (u.type === "brand") return "#/settings/store";
  if (u.type === "content") return `#${BLOCK_PAGE[u.id] || "/store/design"}`;
  if (u.type === "page") return `#/store/pages?page=${e(u.id)}`;
  return null;
}
/** The Inbox order field is typed by the customer: link it to the Orders search only when it looks like an order number (a prefix and number, #1003, 1003). */
export const looksLikeOrderRef = (text) => /^\s*#?(?:[A-Za-z]{1,6}-?)?\d{1,9}\s*$/.test(String(text || ""));

