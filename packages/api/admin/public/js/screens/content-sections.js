// Per-type form editors for the homepage sections. Each editor writes straight into `section.data` and calls env.touch().
// Field names follow packages/api/src/content/schemas.ts (home_sections).
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { button, checkbox, field, input, select } from "../lib/ui.js";
import { ctaFields, mediaField, nullableText, numberField, repeater, selectField, textField, videoField } from "./ops-kit.js";
import { FEATURE_LAYOUTS, FEATURE_MOBILE_ORDER, FEATURE_CORNERS, FEATURE_FRAMES, FEATURE_SHAPES, FEATURE_SPACES, FEATURE_WIDTHS, SECTION_WIDTHS, SECTION_TYPES, SOURCES, tonesFor, TRUST_ICONS, LIMITS, TEXT_TONES, VIDEO_FOCUS, VIDEO_HEIGHTS, featureLayout, parseYoutubeId } from "./ops-logic.js";
import { emptyGroup, hasOwnDesign, isThemeType, themePicture, themeSection, themeTypeMeta } from "../lib/theme-sections.js";
import { richEditor } from "./rich-text.js";
import { heroBackgroundFields } from "./hero-background.js";

// ---------------------------------------------------------------- ADAPTERS (assumed endpoints, see the report)
/** GET /api/admin/collections -> { items: [{ slug, title }] } (catalogue admin). */
export async function listCollections() {
  const r = await api.get("/api/admin/collections");
  return (Array.isArray(r) ? r : r.items || r.collections || []).filter((c) => c.slug).map((c) => ({ slug: c.slug, title: c.title || c.name || c.slug }));
}
/** GET /api/admin/products?q=...&limit=20 -> { items: [{ slug, title, status }] } (catalogue admin). */
export async function searchProducts(q) {
  const r = await api.get("/api/admin/products", { q, search: q, limit: 20 });
  return (Array.isArray(r) ? r : r.items || r.products || []).filter((p) => p.slug).map((p) => ({ slug: p.slug, title: p.title || p.name || p.slug, status: p.status || "" }));
}

let collectionsPromise;
const getCollections = () => (collectionsPromise ||= listCollections().catch(() => null));
const productTitles = new Map();

// ---------------------------------------------------------------- reusable pieces
/** Ordered list of product slugs with a search box to add more. `list` is edited in place. */
export function productPicker(list, touch, { max = 12, noun = "product" } = {}) {
  const selected = h("div");
  const results = h("div", { class: "pp-results", "aria-live": "polite" });
  const q = input({ placeholder: "Search products by name", "aria-label": "Search products to add", autocomplete: "off" });
  let timer;
  const drawSelected = () => { clear(selected).append(repeater(list, { noun, empty: "No products picked yet.", max, onChange: touch, render: (slug) => h("div", { class: "pp-item" }, h("b", null, productTitles.get(slug) || slug), productTitles.has(slug) && h("span", { class: "mu pp-slug" }, slug)), make: () => "" , addLabel: "" })); selected.querySelector(".rp-foot")?.remove(); };
  async function run() {
    const term = q.value.trim();
    clear(results);
    if (!term) return;
    results.append(h("p", { class: "mu" }, "Searching…"));
    try {
      const found = await searchProducts(term);
      clear(results);
      if (!found.length) { results.append(h("p", { class: "mu" }, "No products match.")); return; }
      for (const p of found) {
        productTitles.set(p.slug, p.title);
        const has = list.includes(p.slug);
        results.append(h("div", { class: "pp-hit" }, h("div", { class: "grow" }, h("b", null, p.title), " ", p.status && p.status !== "active" && h("span", { class: "bd y" }, p.status)), button(has ? "Added" : "Add", { small: true, disabled: has || list.length >= max, onClick: () => { list.push(p.slug); drawSelected(); touch(); run(); } })));
      }
    } catch (err) {
      clear(results).append(h("p", { class: "fld-err" }, `Couldn't search products: ${err.message}. Type a product address instead.`), manualAdd());
    }
  }
  const manualAdd = () => {
    const i = input({ placeholder: "product-address", "aria-label": "Product address" });
    return h("div", { class: "row" }, i, button("Add", { small: true, onClick: () => { const v = i.value.trim().toLowerCase(); if (/^[a-z0-9][a-z0-9-]{0,99}$/.test(v) && !list.includes(v) && list.length < max) { list.push(v); drawSelected(); touch(); i.value = ""; } } }));
  };
  q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(run, 300); });
  drawSelected();
  return h("div", { class: "pp" }, selected, field("Add a product", q, { hint: list.length >= max ? `At most ${max}.` : undefined }), results);
}

function collectionSelect(label, obj, key, touch, { allowEmpty = true } = {}) {
  const host = h("div");
  const draw = (cols) => {
    clear(host);
    if (!cols) {
      host.append(textField(label, obj, key, touch, { max: 100, hint: "The category's web address, for example all." }));
      return;
    }
    const opts = [...(allowEmpty ? [{ value: "", label: "Choose a category…" }] : []), ...cols.map((c) => ({ value: c.slug, label: c.title }))];
    if (obj[key] && !cols.some((c) => c.slug === obj[key])) opts.push({ value: obj[key], label: `${obj[key]} (not found)` });
    host.append(field(label, select(opts, obj[key] || "", (e) => { obj[key] = e.target.value || null; touch(); })));
  };
  draw(undefined);
  getCollections().then(draw);
  return host;
}

/** The fields most owners never need, folded away. They keep working as they are, and open by themselves when one is in use. */
const more = (nodes, open = false) => h("details", { class: "sec-more", open }, h("summary", null, "More options"), h("div", { class: "c-form" }, nodes));
/** Options only a design of the store's own can draw (see hasOwnDesign). Every other theme gets a form without them. */
const ownOnly = (...nodes) => (hasOwnDesign() ? nodes : []);
const smallLabel = (d, t, max = 40, hint) => ownOnly(textField("Kicker", d, "kicker", t, { max, ...(hint ? { hint } : {}) }));
const sectionNote = (text) => h("p", { class: "hint mu sec-note" }, text);
export const PLACEHOLDER_NOTE = "Text can include {storeName}, {shipping}, {dispatch}, {warranty} and {returns}. They are replaced with your store name and the approved policy copy, so claims stay in one place.";

// ---------------------------------------------------------------- editors
const EDITORS = {
  hero(d, env) {
    const t = env.touch;
    return [
      sectionNote(PLACEHOLDER_NOTE),
      ...smallLabel(d, t, 60, "Small label above the headline. Optional."),
      textField("Headline", d, "headline", t, { max: 160, multiline: true, rows: 3, required: true, hint: "A new line starts a new line in the headline." }),
      textField("Subhead", d, "body", t, { max: 400, multiline: true, rows: 3, hint: "One or two sentences. Delivery, warranty and returns wording must match your policy copy." }),
      ctaFields("Main button", d, "primaryCta", t),
      ctaFields("Second button", d, "secondaryCta", t),
      ...(hasOwnDesign() ? [mediaField("Hero image", d, "image", t, { hint: "Product photo or collage. Add alt text." })] : [heroPicture(d, t)]),
      more([
      ...ownOnly(nullableText("Sticker text", d, "badgeText", t, { max: 30, hint: "Short sticker on the image. Only state something that is true everywhere, such as what your policy copy says. Never SALE unless a real sale is running." })),
      nullableText("Price tag label", d, "priceLabel", t, { max: 40, hint: "Words on the price tag, above the price. Empty: the product's short name." }),
      productSlugField(d, "featuredProductSlug", t, { label: "Featured product", hint: "Shows this product's live price on the picture, with a link to it." }),
      ...ownOnly(
        nullableText("Score bar, left", d, "hudLeft", t, { max: 30, hint: "Shown when the Score bar overlay is on. Empty: 1UP ♥♥♥." }),
        nullableText("Score bar, right", d, "hudRight", t, { max: 30, hint: "Empty: CREDIT 01." })),
      ], Boolean(d.priceLabel || d.featuredProductSlug || (hasOwnDesign() && d.badgeText))),
      ...(hasOwnDesign() ? [heroBackgroundFields(d, t)] : []),
    ];
  },
  trust_strip(d, env) {
    const host = h("div", { class: "ts-list" }, h("p", { class: "mu" }, "Loading trust items…"));
    env.loadTrust().then((ts) => {
      clear(host);
      const items = (ts && ts.items) || [];
      host.append(h("b", { class: "lb" }, ts && ts.title ? ts.title : "Trust strip"), items.length ? h("ul", { class: "ts-items" }, items.map((i) => h("li", null, hasOwnDesign() && [h("span", { class: "bd" }, i.icon), " "], i.label))) : h("p", { class: "mu" }, "No trust items yet."));
    }).catch(() => { clear(host).append(h("p", { class: "mu" }, "Couldn't load the trust items.")); });
    return [
      sectionNote("The badges themselves are shared across the site and edited under On every page."),
      nullableText("Heading override", d, "title", env.touch, { max: 60, hint: "Leave empty to use the trust strip's own title." }),
      host,
      button("Edit trust items", { small: true, onClick: () => env.goToTab("footer") }),
    ];
  },
  collections(d, env) {
    const t = env.touch;
    d.slugs ||= [];
    const host = h("div");
    const addHost = h("div");
    const draw = (cols) => {
      clear(host).append(repeater(d.slugs, { noun: "category", empty: "No categories picked: add at least one.", max: 12, onChange: t, make: () => "", addLabel: "", render: (slug) => h("b", null, cols ? ((cols.find((c) => c.slug === slug) || {}).title || slug) : slug) }));
      host.querySelector(".rp-foot")?.remove();
      clear(addHost);
      if (cols) {
        const avail = cols.filter((c) => !d.slugs.includes(c.slug));
        const sel = select([{ value: "", label: avail.length ? "Add a category…" : "All categories added" }, ...avail.map((c) => ({ value: c.slug, label: c.title }))], "", (e) => { if (e.target.value) { d.slugs.push(e.target.value); t(); draw(cols); } }, { disabled: !avail.length || d.slugs.length >= 12 });
        addHost.append(field("Add a category", sel));
      } else {
        const i = input({ placeholder: "category-address", "aria-label": "Category address" });
        addHost.append(h("div", { class: "row" }, i, button("Add", { small: true, onClick: () => { const v = i.value.trim().toLowerCase(); if (/^[a-z0-9][a-z0-9-]{0,99}$/.test(v) && !d.slugs.includes(v)) { d.slugs.push(v); t(); i.value = ""; draw(cols); } } })));
      }
    };
    draw(null);
    getCollections().then((c) => draw(c));
    return [
      ...smallLabel(d, t, 40),
      textField("Title", d, "title", t, { max: 80, required: true }),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Categories shown (in this order)"), host),
      addHost,
      sectionNote("Leave the list empty to show every category."),
    ];
  },
  product_row(d, env) {
    const t = env.touch;
    d.productSlugs ||= [];
    const cond = h("div");
    const drawCond = () => {
      clear(cond);
      if (d.source === "collection") cond.append(collectionSelect("Category", d, "collectionSlug", t));
      else if (d.source === "slugs") cond.append(h("div", { class: "fld" }, h("span", { class: "lb" }, "Products shown (in this order)"), productPicker(d.productSlugs, t, { max: 12 })));
    };
    drawCond();
    return [
      ...smallLabel(d, t, 40),
      textField("Title", d, "title", t, { max: 80, required: true }),
      selectField("Which products", SOURCES, d, "source", t, { onChange: drawCond }),
      cond,
      numberField("How many to show", d, "limit", t, { min: 1, max: 12, hint: "3 to 6 looks best on the homepage." }),
      ctaFields("View-all button", d, "cta", t),
    ];
  },
  delivery_steps(d, env) {
    const t = env.touch;
    d.steps ||= [];
    return [
      sectionNote(`${PLACEHOLDER_NOTE} Delivery times shown to customers must match your policy copy: use {dispatch} instead of typing your own estimate.`),
      ...smallLabel(d, t, 40),
      textField("Title", d, "title", t, { max: 80 }),
      ...ownOnly(nullableText("Progress bar label", d, "progressLabel", t, { max: 40, hint: "Text above the progress bar. Empty: DELIVERY PROGRESS." })),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Steps"), repeater(d.steps, { noun: "step", min: 1, max: LIMITS.steps, onChange: t, make: () => ({ label: "", title: "", body: "" }),
        render: (s, i) => h("div", { class: "rp-fields" }, ...ownOnly(textField("Label", s, "label", t, { max: 30, placeholder: `LEVEL 0${i + 1}`, hint: "Empty: LEVEL 0" + (i + 1) + "." })), textField("Title", s, "title", t, { max: 80, required: true }), textField("Text", s, "body", t, { max: 300, multiline: true, rows: 2, hint: "Empty: the approved wording from your policy copy. Use {dispatch} rather than typing your own delivery estimate." })) })),
    ];
  },
  feature(d, env) {
    const t = env.touch;
    d.items ||= [];
    const host = h("div", { class: "fx" });
    const layoutNow = () => featureLayout(d);
    const icons = [{ value: "", label: "No icon" }, ...TRUST_ICONS];
    const escapeHtml = (x) => String(x).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const legacyBody = () => String(d.body || "").split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).map((x) => `<p>${escapeHtml(x)}</p>`).join("");

    const picker = () => h("div", { class: "fld" }, h("span", { class: "lb" }, "Layout"),
      h("div", { class: "fx-layouts", role: "radiogroup", "aria-label": "Layout" }, FEATURE_LAYOUTS.map((l) => {
        const on = layoutNow() === l.value;
        return h("button", { type: "button", role: "radio", "aria-checked": String(on), class: `fx-opt${on ? " on" : ""}`, onclick: () => { d.layout = l.value; t(); draw(); } }, h("b", null, l.label), h("span", { class: "mu" }, l.desc));
      })));

    const youtube = () => {
      const i = input({ value: d.youtubeId || "", maxlength: 200, placeholder: "Paste a YouTube link or video id", onInput: (e) => { const id = parseYoutubeId(e.target.value); d.youtubeId = id || (e.target.value.trim() === "" ? null : e.target.value.trim()); if (id) { d.videoFile = null; d.autoplay = false; } t(); }, onChange: () => draw() });
      return field("Or a YouTube video (optional)", i, { hint: "Plays right on the page when clicked, and loads nothing from YouTube until then. It needs a poster picture. Choosing a library video above replaces it." });
    };
    const media = () => {
      const hasFile = !!(d.videoFile && d.videoFile.r2Key);
      const hasYoutube = !!d.youtubeId;
      const hasVideo = hasFile || hasYoutube;
      return [
        mediaField(hasYoutube ? "Poster picture" : hasFile ? "Poster picture (optional)" : "Picture", d, "poster", t, { noAlt: hasVideo, hint: hasYoutube ? "Shown with a play button until the video is played. No alt text needed." : hasFile ? "Shown before the video starts. Without one, the first frame of the video is shown. No alt text needed." : "Add alt text: a short description for people who can't see it." }),
        videoField("Video from the media library (optional)", d, "videoFile", t, {
          hint: "Upload MP4 files in the media library (up to 50 MB). Plays on your own page, with the browser's controls. Choosing one replaces a YouTube link.",
          onChange: () => { if (d.videoFile && d.videoFile.r2Key) { d.youtubeId = null; d.videoUrl = null; } else d.autoplay = false; draw(); },
        }),
        ...(hasFile && hasOwnDesign() ? [h("div", { class: "fld" }, h("span", { class: "lb" }, "Autoplay"),
          checkbox(!!d.autoplay, (on) => { d.autoplay = on; t(); }, "Play automatically, muted and on a loop"),
          h("p", { class: "hint mu" }, "Starts by itself when it scrolls into view, with a pause button for visitors. Browsers only autoplay video without sound, so the sound stays off. It fills the frame, so the edges may be cropped. Keep clips short and small (a few MB): every visitor's phone downloads them."))] : []),
        youtube(),
        ...ownOnly(...(hasVideo ? [nullableText("Video label", d, "chip", t, { max: 40, hint: "A small white label in the corner of the video. Optional." })] : []),
          selectField("Picture focus", VIDEO_FOCUS, d, "focus", t, { hint: "Which part of the picture or video stays in view when it is cropped." })),
      ];
    };
    const words = (titleHint) => [
      sectionNote(PLACEHOLDER_NOTE),
      ...smallLabel(d, t, 40, "Small label above the title. Optional."),
      textField("Title", d, "title", t, { max: 100, hint: titleHint || "Optional." }),
      richEditor({ value: d.bodyHtml || legacyBody(), label: "Text", id: `fx-body-${Math.random().toString(36).slice(2, 7)}`, rows: 6, hint: "Bold, italic, links and bullet lists are supported. Press Enter for a new paragraph.", onChange: (html) => { d.bodyHtml = html; t(); } }),
      ctaFields("Button", d, "cta", t),
    ];
    const look = (split) => [more([
      selectField("Background", tonesFor(d.tone), d, "tone", t, { hint: "The colour behind the text." }),
      ...ownOnly(h("div", { class: "fld" }, h("span", { class: "lb" }, "Background dots"),
        checkbox(!!d.dots, (on) => { d.dots = on; t(); }, "Show the site's dot grid over the colour"),
        h("p", { class: "hint mu" }, "The same small dots as the page background. Works on every colour: dark dots on light colours, light dots on red and black.")),
        ...spacing(),
        borders()),
      ...(split ? [
        ...ownOnly(
          selectField("Media width", FEATURE_WIDTHS, d, "mediaWidth", t, { hint: "How much of the width the picture or video takes on a computer." }),
          selectField("Media frame", FEATURE_FRAMES, d, "mediaFrame", t, { hint: "The border and shadow round the picture or video, in the styles used for images across the site. Automatic follows the Black borders switch below." }),
          selectField("Media corners", FEATURE_CORNERS, d, "mediaCorners", t, { hint: "How round the corners of the picture or video are." }),
          selectField("Media shape", FEATURE_SHAPES, d, "mediaShape", t, { hint: "The shape of the box round the picture or video. Pictures and library videos are 4:3 automatically, so they match. A video is cropped to fill the box when it plays automatically, and shown whole (with bars if needed) otherwise." })),
        selectField("On a phone", FEATURE_MOBILE_ORDER, d, "mobileOrder", t, { hint: "Phones show one thing above the other: choose which comes first." }),
      ] : []),
    ])];
    const borders = () => h("div", { class: "fld" }, h("span", { class: "lb" }, "Black borders"),
      checkbox(d.borders !== false, (on) => { d.borders = on; t(); }, "Show the black borders"),
      h("p", { class: "hint mu" }, "The black line under this block (on a full-width band, the lines above and below), and the frame round the picture or video unless you choose a Media frame. Turn off for a cleaner, flatter look."));
    const spacing = () => [
      selectField("Space above", FEATURE_SPACES, d, "paddingTop", t, { hint: "Empty room above the content. Standard is the block's normal spacing." }),
      selectField("Space below", FEATURE_SPACES, d, "paddingBottom", t, { hint: "Empty room below the content. None joins blocks together, but a picture frame with a shadow will then touch the next block." }),
    ];
    const cards = () => [
      sectionNote("A row of small cards with a title and a sentence each. No picture or video. Give a card a link and the whole card becomes a button to that page."),
      ...smallLabel(d, t, 40, "Small label above the title."),
      textField("Title", d, "title", t, { max: 100, hint: "The heading above the cards." }),
      field(hasOwnDesign() ? "Band colour" : "Background", select([{ value: "", label: hasOwnDesign() ? "Page cream (default)" : "Automatic" }, ...tonesFor(d.cardsTone)], d.cardsTone || "", (e) => { d.cardsTone = e.target.value || null; t(); }), { hint: "The colour behind the cards." }),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Cards"), repeater(d.items, { noun: "card", max: LIMITS.textItems, onChange: t, make: () => ({ icon: null, title: "", body: "", url: null, linkLabel: "" }),
        render: (it) => h("div", { class: "rp-fields" }, ...ownOnly(field("Icon", select(icons, it.icon || "", (e) => { it.icon = e.target.value || null; t(); }))), textField("Title", it, "title", t, { max: 80, required: true }), textField("Text", it, "body", t, { max: 400, multiline: true, rows: 2 }),
          field("Link (optional)", input({ value: it.url || "", maxlength: 500, placeholder: "/policies/shipping-policy", onInput: (e) => { it.url = e.target.value; t(); } }), { hint: "A site path, an https:// URL, a mailto: link or a tel: number. With a link the whole card is clickable." }),
          field("Link label", input({ value: it.linkLabel || "", maxlength: 30, placeholder: "Read more", "aria-label": "Link label", onInput: (e) => { it.linkLabel = e.target.value; t(); } }), { hint: "The small button at the bottom of the card." })) })),
      ...ownOnly(...spacing()),
    ];
    function draw() {
      const l = layoutNow();
      clear(host).append(
        picker(),
        ...(l === "band" ? [
          sectionNote("A picture or video across the full width of the page. With a YouTube video it plays in place when clicked."),
          ...media(),
          ...ownOnly(selectField("Band height", VIDEO_HEIGHTS, d, "height", t, { hint: "Standard is 560 px on a computer. Phones use a smaller version of each." }), borders()),
          ...(hasOwnDesign() ? [textField("Title", d, "title", t, { max: 100, hint: "Not shown on the page. It names the band for screen readers." })] : words("Shown under the picture. Optional.")),
        ] : l === "media_left" || l === "media_right" ? [
          h("h3", { class: "fx-h" }, "Picture or video"), ...media(),
          h("h3", { class: "fx-h" }, "Text"), ...words(),
          h("h3", { class: "fx-h" }, "Look"), ...look(true),
        ] : l === "text" ? [
          h("h3", { class: "fx-h" }, "Text"), ...words(),
          h("h3", { class: "fx-h" }, "Look"), ...look(false),
        ] : cards()),
      );
    }
    draw();
    return [host];
  },
  header(d, env) {
    const t = env.touch;
    return [
      sectionNote(PLACEHOLDER_NOTE),
      ...smallLabel(d, t, 40, "Small label above the title. Optional."),
      textField("Title", d, "title", t, { max: 100, hint: "Optional." }),
      richEditor({ value: d.bodyHtml || "", label: "Text", id: `hd-body-${Math.random().toString(36).slice(2, 7)}`, rows: 5, hint: "Bold, italic, links and bullet lists are supported. Press Enter for a new paragraph. Optional.", onChange: (html) => { d.bodyHtml = html; t(); } }),
      ...ownOnly(selectField("Width", SECTION_WIDTHS, d, "width", t, { hint: "Reading width lines up with About this product and Specifications. Full width spans the page like a feature block." })),
    ];
  },
  email_signup(d, env) {
    const t = env.touch;
    return [
      textField("Title", d, "title", t, { max: 80, required: true }),
      textField("Text", d, "body", t, { max: 300, multiline: true, rows: 2, hint: "Say what people will get. Don't promise offers you can't deliver." }),
      textField("Button label", d, "buttonLabel", t, { max: 30 }),
      nullableText("Thank-you message", d, "successText", t, { max: 120, hint: "Shown after someone signs up. Empty: Thanks, you are on the list." }),
      nullableText("Error message", d, "errorText", t, { max: 120, hint: "Shown if signing up fails. Empty: Something went wrong. Please try again." }),
    ];
  },
  faq(d, env) {
    const t = env.touch;
    d.items ||= [];
    return [
      sectionNote(PLACEHOLDER_NOTE),
      ...smallLabel(d, t, 40),
      textField("Title", d, "title", t, { max: 80 }),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Questions"), repeater(d.items, { noun: "question", min: 1, max: LIMITS.faq, onChange: t, make: () => ({ question: "", answer: "" }),
        render: (it) => h("div", { class: "rp-fields" }, textField("Question", it, "question", t, { max: 200, required: true }), textField("Answer", it, "answer", t, { max: 2000, multiline: true, rows: 3, required: true, hint: "Markdown is supported." })) })),
    ];
  },
  text(d, env) {
    const t = env.touch;
    return [
      sectionNote(PLACEHOLDER_NOTE),
      selectField("Style", hasOwnDesign() ? TEXT_TONES : [{ value: "plain", label: "Plain" }, { value: "red", label: "Accent band" }], d, "tone", t, { hint: "Plain is a column for reading. The other puts it on a band of colour." }),
      ...smallLabel(d, t, 40),
      textField("Title", d, "title", t, { max: 100 }),
      textField("Quote", d, "quote", t, { max: 200, hint: "Optional pull quote shown under the title." }),
      textField("Text", d, "body", t, { max: 4000, multiline: true, rows: 6, hint: "A blank line starts a new paragraph." }),
      ctaFields("Button", d, "cta", t),
      textField("Small print", d, "note", t, { max: 300, multiline: true, rows: 2, hint: "Small text under the button, for example a legal line. Optional." }),
    ];
  },
};

/** The opening picture. Until the owner picks one, the picture that comes with the theme is shown, so its thumbnail is here too. */
function heroPicture(d, t) {
  // An older hero may hold its picture as the background. It stays where it is: themes draw either.
  const has = (m) => !!(m && (m.r2Key || m.externalUrl));
  const key = has(d.backgroundImage) && !has(d.image) ? "backgroundImage" : "image";
  const own = themePicture();
  const box = h("div", { class: "hero-own" });
  const draw = () => {
    clear(box);
    if (!own || has(d[key])) return;
    const on = d.themePicture !== false;
    box.append(h("div", { class: "media-row" }, h("img", { class: `media-thumb wide${on ? "" : " off"}`, src: own.src, alt: own.alt }),
      h("div", { class: "media-side" }, checkbox(on, (v) => { d.themePicture = v; t(); draw(); }, "Show the picture that comes with the theme"), h("p", { class: "hint mu" }, "Each theme has its own. Your picture takes its place."))));
  };
  draw();
  return h("div", null, mediaField("Your picture", d, key, () => { t(); draw(); }, { hint: "A wide picture works best, at least 1600 pixels." }), box);
}

function productSlugField(d, key, touch, o = {}) {
  const host = h("div");
  const list = d[key] ? [d[key]] : [];
  const sync = () => { d[key] = list[0] || null; touch(); };
  clear(host).append(h("div", { class: "fld" }, h("span", { class: "lb" }, o.label || "Hero product (optional)"), productPicker(list, sync, { max: 1 }), h("p", { class: "hint mu" }, o.hint || "Shows one product card beside the headline.")));
  return host;
}

/** The form for a section the theme brings itself, from its own list of fields. */
function themeEditor(section, t) {
  const def = themeSection(section.type);
  if (!def) return [sectionNote(themeTypeMeta(section.type).desc)];
  const fields = (list, d) => list.map((f) => {
    const o = { hint: f.help };
    switch (f.type) {
      case "text": return textField(f.label, d, f.key, t, { ...o, max: f.max || 6000, required: f.required, multiline: (f.rows || 1) > 1, rows: f.rows });
      case "rich": return richEditor({ value: d[f.key] || "", label: f.label, id: `ts-${f.key}-${Math.random().toString(36).slice(2, 7)}`, rows: 5, hint: f.help || "Bold, italic, links and bullet lists are supported.", onChange: (html) => { d[f.key] = html; t(); } });
      case "link": return ctaFields(f.label, d, f.key, t, o);
      case "image": return mediaField(f.label, d, f.key, t, o);
      case "choice": return selectField(f.label, f.options, d, f.key, t, o);
      case "switch": return h("div", { class: "fld" }, checkbox(Boolean(d[f.key]), (on) => { d[f.key] = on; t(); }, f.label), f.help ? h("p", { class: "hint mu" }, f.help) : null);
      case "list": {
        const rows = (d[f.key] ||= []);
        rows.forEach((row, i) => { rows[i] = { ...emptyGroup(f.fields), ...row }; });
        return h("div", { class: "fld" }, h("span", { class: "lb" }, f.label), f.help ? h("p", { class: "hint mu" }, f.help) : null,
          repeater(rows, { noun: f.noun, max: f.max || 40, onChange: t, make: () => emptyGroup(f.fields), render: (row, i) => foldable(f, row, i, () => fields(f.fields, row)) }));
      }
      default: return h("p", { class: "mu" }, `No field for "${f.type}".`);
    }
  });
  section.data = Object.assign(section.data, { ...emptyGroup(def.fields), ...section.data });
  return fields(def.fields, section.data);
}
/** Entries with many fields are folded to their name, so a long list can still be read and reordered. */
function foldable(f, row, i, make) {
  if (f.fields.length < 4) return h("div", { class: "rp-fields" }, make());
  const nameOf = () => { const k = f.fields.find((x) => x.type === "text"); return (k && String(row[k.key] || "").trim().slice(0, 60)) || `${f.noun.charAt(0).toUpperCase()}${f.noun.slice(1)} ${i + 1}`; };
  const isNew = !f.fields.some((x) => x.type === "text" && row[x.key]);
  const name = h("summary", null, nameOf());
  const box = h("div", { class: "rp-fields" });
  const el = h("details", { class: "sec-more ts-item", open: isNew }, name, box);
  const fill = () => { if (el.open && !box.childNodes.length) box.append(...make()); };
  el.addEventListener("toggle", fill);
  box.addEventListener("input", () => { name.textContent = nameOf(); });
  fill();
  return el;
}

/** Builds the form for one section. env = { touch(), loadTrust(), goToTab(tab) }. Returns an array of nodes. */
export function sectionEditor(section, env) {
  if (isThemeType(section.type)) return themeEditor(section, env.touch);
  const make = EDITORS[section.type];
  if (!make) return [h("p", { class: "mu" }, `No editor for "${section.type}".`)];
  return make(section.data, env);
}
export { SECTION_TYPES };
