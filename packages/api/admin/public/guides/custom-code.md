# Build a custom design for a Shopiflare store

This file is a prompt. Give it to a coding assistant that can open your store's folder and run commands (Claude Code, Codex, Cursor and
similar), together with a description of the look you want. Everything below is written for the assistant.

---

You are building the storefront design of an online store that runs on **Shopiflare**, an open-source store engine for Cloudflare Workers.
The owner may not be a developer: explain what you do in plain words, and ask when a choice is theirs.

The design is called a **theme**. It is TypeScript that turns data into HTML, plus a stylesheet. You may change everything a visitor sees. The
engine keeps doing the rest: products, prices, currencies, stock, cart rules, Stripe checkout, orders, emails, the admin.

If the owner has not described the look, ask first: what the store sells, three words for the mood, colours or a logo, and one or two sites they
like. Take the feeling from those sites, never their code, pictures or text.

## Rules that do not bend

1. **Never edit the engine**: nothing in `node_modules`, `vendor/`, `core/` or `packages/`. If something seems impossible without that, stop and say so.
2. **Never write a promise.** No delivery times, warranty, returns, "free shipping", "sale", discounts, ratings, reviews or "official" in the
   theme. Those words come only from `ctx.policy`, which the owner writes in the admin. Never invent products or prices either.
3. **Escape every value** with `esc()`. The only raw HTML allowed in is a field whose name ends in `Html`: the engine has cleaned it.
4. **Prices**: `formatMoney(minor, ctx.currencySymbol)`. Amounts are whole cents. Never calculate or convert a price.
5. **Pure functions.** Same input, same HTML: no clock, no random numbers, no network, no database.
6. **No outside files.** No CDN, web-font service, tracker or analytics script. Put fonts and images in the theme's `public/` folder, and only ones
   the owner may use. Stripe and the privacy-enhanced YouTube player are the only exceptions.
7. **Import only `@shopiflare/shared`** and the theme's own files.
8. **Never ask for, print or commit a secret key**, and never run a command against the live database.
9. **Do not publish.** In most stores a push to `main` changes the live site. Work on a branch, show the owner, and push only when they say so.

## Step 1. Find out where you are

Open the folder that has `wrangler.jsonc`, then read `worker/index.ts`.

| You see | The store has | Do this |
|---|---|---|
| `createWorker({ theme })` | its own custom theme already, usually in `site/theme/` | Change that theme. Read all of it first and keep its structure. Its files are served from `/s`. |
| `createWorker({ themes: [...], defaultThemeId })` | ready-made themes the owner picks from | Add yours beside them in `site/themes/<id>/`. Visitors see nothing new until the owner chooses it in the admin. |
| a `packages/` folder and a `demo/` folder | the Shopiflare source itself, not a store | Try the theme in the demo: `demo/site/themes/<id>/`, added in `demo/worker/index.ts`. Start it with `pnpm demo`. |
| none of these | no store yet | Stop. Tell the owner they need a store folder first, or the Shopiflare source to try a design in its demo. |

Then check these two:

- The contract, with a comment on every field: `node_modules/@shopiflare/shared/src/theme.ts` (in the source: `packages/shared/src/theme.ts`).
  **It wins over this file if they differ.**
- The shared scripts: is there a `node_modules/@shopiflare/themes` folder (in the source: `packages/themes`)? They run the cart, checkout, product
  options and forms. If it is there, use them as below, and look at its `themes/clean` for a full example. If it is not, the store has scripts of its
  own (usually `site/theme/public/js`): keep using those and the markup they expect. Do not write a new checkout.

Make a branch: `git checkout -b new-design`.

## Step 2. The pages

A theme is one object with an `id` and ten functions. Each returns a whole HTML document. Each gets `ctx` (the store, menus, footer, currency, policy
wording) and the data of its page.

| Function | Address | Must have |
|---|---|---|
| `home` | `/` | every section in `data.sections`, in that order |
| `collection` | `/collections/<slug>` | product cards, sorting, "load more" when `nextCursor` is set, an empty state |
| `product` | `/products/<slug>` | pictures, price, options, quantity, add to cart, description, details, policy lines |
| `checkout` | `/checkout` | the cart lines, the total, the box Stripe's form goes in |
| `confirmation` | `/checkout/success` | three states: `paid`, `pending`, `not_found` |
| `trackForm`, `trackResult` | `/track`, `/order/<token>` | the form and its error; the order with its progress |
| `contact` | `/contact` | the form, its error and its "sent" state |
| `page` | `/pages/<slug>`, `/policies/<slug>` | `bodyHtml`, or the sections in `data.layout` when it is set |
| `notFound` | any wrong address | a way back |

**The owner edits the home page in the admin**, so draw every section type, not only the ones in use today: `hero`, `header`, `text`, `feature`,
`trust_strip`, `collections`, `product_row`, `delivery_steps`, `email_signup`, `faq`. Their fields are listed in
`node_modules/@shopiflare/api/src/content/schemas.ts`. `data.layout` on product, collection and page works the same way
(`.../content/page-layouts.ts`); `null` means your own standard order.

**Customer accounts.** When `ctx.account` is set, put a link to it (`{ label, url }`) in the header and in the phone menu. The page itself needs nothing: your `page` function draws it.

**An opening picture.** `picture: { file: "hero.webp", alt: "…", width: 1920, height: 1080 }` in the manifest, with the file in `public/`, is shown by the hero until the owner chooses
their own. It arrives as the hero's `image`.

**Sections of your own.** When the design has a block the list above does not (coloured tiles, a big number, a comparison), do not hard-code its words.
Describe it in the manifest and the admin builds the form for it, so the owner can add it to any page, reorder it and change every word:

```js
sections: [{
  id: "tiles", name: "Tiles", description: "Coloured tiles with a picture", // on: ["home", "page"] limits where it may be added
  fields: [
    { key: "title", label: "Title", type: "text", max: 80 },                 // rows: 4 for longer text
    { key: "button", label: "Button", type: "link" },                        // { label, url } or null
    { key: "items", label: "Tiles", type: "list", noun: "tile", max: 12, fields: [
      { key: "name", label: "Name", type: "text", required: true },
      { key: "picture", label: "Picture", type: "image" },                   // a MediaRef or null
      { key: "colour", label: "Colour", type: "choice", default: "sun", options: [{ value: "sun", label: "Yellow" }, { value: "ink", label: "Black" }] },
    ] },
  ],
}]
```

It arrives with the other sections as `{ type: "x_tiles", data }`. Every field is present and of its type; `rich` is safe HTML to print raw, `switch` is a
boolean, everything else must be escaped. Never write a claim or a price into a section: they are the owner's words. `productColours: [{ value, label }]`
in the manifest lets the owner give each product one of your colours; it arrives as `card.colour` and `product.colour`.

Every page needs: one `<h1>`, a `<main>`, `headTags(ctx, meta)` in the head, `alt` on every image, visible keyboard focus, text contrast of at least
4.5 to 1, and no sideways scrolling at 320 px wide. Respect `prefers-reduced-motion`. A page must be readable with scripts off.

## Step 3. The starter

This is a small, complete theme that passes every check. For a new theme, copy both files, rename `my-shop`, make sure it runs, and **then** design. Split
it into more files as it grows. It is plain on purpose: do not hand it over looking like this.

The `data-sf-*` attributes are how the shared scripts find things. Move them and restyle around them, but keep every one.

`site/themes/my-shop/index.ts`

```ts
import { esc, formatMoney, headTags, jsonForScript, mediaUrl, themeStyleTag } from "@shopiflare/shared";
import type { MediaRef, NavLink, OrderPublicView, PageMeta, ProductCardView, ProductPageData, SiteContext, Theme, ThemeManifest } from "@shopiflare/shared";

// ---- what the owner can change in the admin (Online store > Design > Style). Each one becomes a CSS variable: accent is --set-accent, onAccent is --set-on-accent.
const manifest: ThemeManifest = {
  id: "my-shop",
  name: "My shop",
  description: "Describe the look in one sentence.",
  settings: [
    { key: "accent", label: "Accent colour", type: "color", default: "#1f4fd8" },
    { key: "onAccent", label: "Text on the accent colour", type: "color", default: "#ffffff" },
    { key: "text", label: "Text colour", type: "color", default: "#16181d" },
    { key: "muted", label: "Secondary text colour", type: "color", default: "#565d68" },
    { key: "background", label: "Page background", type: "color", default: "#ffffff" },
    { key: "surface", label: "Panel background", type: "color", default: "#f3f4f6" },
  ],
  // Every pair drawn as text on a background. The admin refuses colours that make one of them hard to read.
  contrast: [
    { fg: "text", bg: "background" }, { fg: "text", bg: "surface" }, { fg: "muted", bg: "background" }, { fg: "muted", bg: "surface" },
    { fg: "accent", bg: "background" }, { fg: "onAccent", bg: "accent" },
  ],
};

// ---- small helpers
type Data = Record<string, unknown>;
const SHARED = "/s/themes/_shared";
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const rec = (v: unknown): Data => (v && typeof v === "object" && !Array.isArray(v) ? (v as Data) : {});
const list = (v: unknown): Data[] => (Array.isArray(v) ? v.map(rec) : []);
const href = (u: unknown): string => (/^(\/(?!\/)|https:\/\/|mailto:|tel:|#|\?)/i.test(str(u)) ? esc(str(u)) : "#");
const money = (ctx: SiteContext, minor: number): string => formatMoney(minor, ctx.currencySymbol);
const link = (l: NavLink): string => `<a href="${href(l.url)}">${esc(l.label)}</a>`;
const cta = (v: unknown): string => { const c = rec(v); return str(c["label"]) ? `<p><a class="btn" href="${href(c["url"])}">${esc(str(c["label"]))}</a></p>` : ""; };
function img(ctx: SiteContext, ref: MediaRef | null | undefined, eager = false): string {
  const src = ref ? mediaUrl(ctx, ref) : "";
  if (!ref || !src) return `<span class="noimg" aria-hidden="true"></span>`;
  return `<img src="${esc(src)}" alt="${esc(ref.alt)}"${ref.width && ref.height ? ` width="${Number(ref.width)}" height="${Number(ref.height)}"` : ""} loading="${eager ? "eager" : "lazy"}">`;
}
/** The owner's own delivery, warranty and returns wording. The only place such words may come from. */
function policies(ctx: SiteContext): string {
  const p = ctx.policy;
  const rows = [["Delivery", p.dispatch], ["Shipping", p.shipping], ["Warranty", p.warranty], ["Returns", p.returns]].filter(([, v]) => v);
  return rows.length ? `<dl class="facts">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${p.deliveryFootnote ? `<p class="small">${esc(p.deliveryFootnote)}</p>` : ""}` : "";
}

// ---- the frame round every page
function shell(ctx: SiteContext, meta: PageMeta, kind: string, main: string): string {
  const v = Number(ctx.contentVersion) || 0;
  const s = ctx.store;
  const brand = `<a class="brand" href="/">${s.logoUrl ? `<img src="${esc(s.logoUrl)}" alt="${esc(s.name)}" height="36">` : esc(s.name)}</a>`;
  const bar = ctx.announcement?.enabled && ctx.announcement.text
    ? (ctx.announcement.url ? `<a href="${href(ctx.announcement.url)}">${esc(ctx.announcement.text)}</a>` : esc(ctx.announcement.text))
    : ctx.marquee?.enabled ? ctx.marquee.items.map((i) => `<span>${esc(i)}</span>`).join("") : "";
  const outside = ctx.outsideMarkets && s.allowedCountries.length ? `<p class="bar">We do not ship to your country yet. We ship to: ${esc(s.allowedCountries.join(", "))}.</p>` : "";
  const currencies = s.currencies.length > 1
    ? `<p class="cur" data-sf-currency-switch>${s.currencies.map((c) => `<a href="?currency=${esc(encodeURIComponent(c.currency))}" data-sf-currency-option="${esc(c.currency)}"${c.currency === ctx.currency ? ' aria-current="true"' : ""}>${esc(c.currency)}</a>`).join("")}</p>` : "";
  const columns = ctx.footer.columns.length ? ctx.footer.columns : [{ title: "Links", links: ctx.nav.footer }];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${headTags(ctx, meta)}
<link rel="stylesheet" href="${SHARED}/shared.css?v=${v}">
<link rel="stylesheet" href="${esc(ctx.assetBase)}/theme.css?v=${v}">
${themeStyleTag(manifest, ctx.themeSettings)}
</head>
<body data-sf-page="${kind}" data-sf-currency="${esc(ctx.currency)}" data-sf-symbol="${esc(ctx.currencySymbol)}" data-sf-media-base="${esc(ctx.mediaBase)}">
<a class="skip" href="#main">Skip to content</a>
${bar ? `<p class="bar">${bar}</p>` : ""}${outside}
<header class="top wrap">${brand}<nav aria-label="Main">${ctx.nav.header.map(link).join("")}</nav>
<a class="cart" href="/checkout" data-sf-cart-open aria-haspopup="dialog">Cart <span data-sf-cart-count>0</span></a></header>
<main id="main" class="wrap" tabindex="-1">${main}</main>
<footer class="foot"><div class="wrap"><p>${esc(ctx.footer.tagline)}</p>
${columns.map((c) => `<nav aria-label="${esc(c.title)}"><h2>${esc(c.title)}</h2>${c.links.map(link).join("")}</nav>`).join("")}${currencies}
<p class="small">&copy; ${esc(s.legalName || s.name)}${s.abn ? ` &middot; ${esc(s.abn)}` : ""}${s.supportEmail ? ` &middot; <a href="mailto:${esc(s.supportEmail)}">${esc(s.supportEmail)}</a>` : ""}</p>
<p class="small">${esc(ctx.footer.disclaimer)}</p></div></footer>
<div class="sf-sr-only" data-sf-live role="status" aria-live="polite" aria-atomic="true"></div>
<div data-sf-cart-root data-sf-shipping="${esc(ctx.policy.shipping)}" data-sf-note="${esc(ctx.policy.deliveryFootnote)}"></div>
<noscript><p class="wrap">Adding to the cart and paying need JavaScript.</p></noscript>
<script type="module" src="${SHARED}/js/storefront.js?v=${v}"></script>
</body>
</html>`;
}

// ---- products
const card = (ctx: SiteContext, p: ProductCardView): string => `<li class="card"><a href="/products/${esc(encodeURIComponent(p.slug))}">${img(ctx, p.image)}<h3>${esc(p.title)}</h3></a>
${p.subtitle ? `<p class="small">${esc(p.subtitle)}</p>` : ""}<p class="price">${esc(money(ctx, p.fromAmountMinor))}${p.badge ? ` <span class="tag">${esc(p.badge)}</span>` : ""}${p.inStock ? "" : ' <span class="tag">Sold out</span>'}</p>
${p.quickAddVariantId ? `<button class="btn" type="button" data-sf-add-variant="${esc(p.quickAddVariantId)}" aria-label="Add ${esc(p.title)} to cart">Add to cart</button>` : ""}</li>`;
const grid = (ctx: SiteContext, items: ProductCardView[], hook = ""): string => `<ul class="grid"${hook}>${items.map((p) => card(ctx, p)).join("")}</ul>`;

// ---- sections: the parts the owner arranges in the admin. `level` 1 is the page's one <h1>.
type Extra = { rows: Record<string, ProductCardView[]>; collections: { slug: string; title: string; image: MediaRef | null }[] };
function section(ctx: SiteContext, s: { id: string; type: string; data: Data }, x: Extra, level = 2): string {
  const d = s.data;
  const title = str(d["headline"]) || str(d["title"]) || str(d["heading"]);
  const h = title ? `<h${level}>${esc(title).replace(/\n/g, "<br>")}</h${level}>` : "";
  const text = str(d["bodyHtml"]) || (str(d["body"]) ? `<p>${esc(str(d["body"]))}</p>` : "");
  const items = list(d["items"]);
  const picture = d["image"] ? img(ctx, d["image"] as MediaRef, level === 1) : "";
  let inner = "";
  switch (s.type) {
    case "trust_strip": inner = items.length ? `<ul class="row">${items.map((i) => `<li>${esc(str(i["label"]))}</li>`).join("")}</ul>` : ""; break;
    case "collections": {
      const wanted = Array.isArray(d["slugs"]) ? (d["slugs"] as string[]) : [];
      const shown = wanted.length ? x.collections.filter((c) => wanted.includes(c.slug)) : x.collections;
      inner = shown.length ? `<ul class="grid">${shown.map((c) => `<li class="card"><a href="/collections/${esc(encodeURIComponent(c.slug))}">${img(ctx, c.image)}<h3>${esc(c.title)}</h3></a></li>`).join("")}</ul>` : "";
      break;
    }
    case "product_row": inner = x.rows[s.id]?.length ? grid(ctx, x.rows[s.id]!) : ""; break;
    case "delivery_steps": inner = `<ol class="row">${list(d["steps"]).map((i) => `<li><h3>${esc(str(i["title"]))}</h3><p>${esc(str(i["body"]))}</p></li>`).join("")}</ol>`; break;
    case "faq": inner = items.map((i) => `<details><summary>${esc(str(i["question"]))}</summary>${str(i["answerHtml"]) || `<p>${esc(str(i["answer"]))}</p>`}</details>`).join(""); break;
    case "email_signup": inner = `<form class="form" method="post" action="/api/signup" data-sf-signup-form novalidate><div data-sf-form-error role="alert" hidden></div>
<label for="su-${esc(s.id)}">Email address</label><input id="su-${esc(s.id)}" name="email" type="email" required autocomplete="email" data-sf-field="email"><p class="err" data-sf-error="email" hidden></p>
<p data-sf-form-status role="status"></p><button class="btn" type="submit" data-sf-submit>${esc(str(d["button"]) || "Sign up")}</button></form>`; break;
    default: {
      const video = rec(d["videoFile"]); // a video from the media library
      const film = d["videoFile"] ? `<video controls preload="none" playsinline src="${esc(mediaUrl(ctx, video as unknown as MediaRef))}"></video>` : str(d["youtubeId"]) ? `<p><a href="https://www.youtube.com/watch?v=${esc(str(d["youtubeId"]))}" rel="noopener">Watch the video</a></p>` : "";
      const quote = str(d["quote"]) ? `<blockquote>${esc(str(d["quote"]))}</blockquote>` : "";
      inner = `${film}${quote}${items.length ? `<ul class="row">${items.map((i) => `<li><h3>${esc(str(i["title"]))}</h3><p>${esc(str(i["body"]))}</p>${str(i["url"]) ? cta({ label: str(i["linkLabel"]) || "Read more", url: i["url"] }) : ""}</li>`).join("")}</ul>` : ""}${str(d["note"]) ? `<p class="small">${esc(str(d["note"]))}</p>` : ""}`;
    }
  }
  if (["trust_strip", "collections", "product_row"].includes(s.type) && !inner) return "";
  return `<section class="sec ${esc(s.type)}">${h}${text}${picture}${inner}${cta(d["primaryCta"] ?? d["cta"])}${cta(d["secondaryCta"])}</section>`;
}
const NONE: Extra = { rows: {}, collections: [] };

function productMain(ctx: SiteContext, d: ProductPageData): string {
  const p = d.product;
  // One value per option group. Several variants without option names get one group made of their titles.
  const groups = d.optionGroups.length
    ? d.optionGroups.map((g) => ({ name: g.name, values: g.values, of: (i: number) => d.variants[i]?.options.find((o) => o.name === g.name)?.value ?? "" }))
    : d.variants.length > 1 ? [{ name: "Option", values: d.variants.map((v) => v.title), of: (i: number) => d.variants[i]?.title ?? "" }] : [];
  const start = Math.max(0, d.variants.findIndex((v) => v.inStock));
  const now = d.variants[start];
  const media = d.media.filter((m) => (m.kind === "video_youtube" ? m.youtubeId : mediaUrl(ctx, m)));
  const figure = (m: (typeof media)[number], i: number): string => m.kind === "image" ? img(ctx, m, i === 0)
    : m.kind === "video_r2" ? `<video controls preload="none" playsinline src="${esc(mediaUrl(ctx, m))}"></video>`
      : `<div data-sf-embed><a href="https://www.youtube.com/watch?v=${esc(m.youtubeId)}" data-sf-youtube="${esc(m.youtubeId)}" rel="noopener">Play video: ${esc(m.alt || p.title)}</a></div>`;
  const json = jsonForScript({ maxQty: 10, variants: d.variants.map((v, i) => ({ id: v.id, sku: v.sku, options: groups.map((g) => g.of(i)), inStock: v.inStock, price: money(ctx, v.amountMinor), media: media.findIndex((m) => m.variantId === v.id) })) });
  const more = (items: { title: string; bodyHtml: string }[]): string => items.map((i) => `<details><summary>${esc(i.title)}</summary>${i.bodyHtml}</details>`).join("");
  const layout = d.layout ?? ["p_about", "p_specs", "p_questions", "p_related"].map((type) => ({ id: type, type, data: {} as Data }));
  const block = (title: string, html: string): string => (html ? `<section class="sec"><h2>${esc(title)}</h2>${html}</section>` : "");
  const below = layout.map((s) => {
    const title = str(s.data["title"]);
    if (s.type === "p_about") return block(title || "About this product", p.descriptionHtml + more(d.content.inBox) + more(d.content.accordion));
    if (s.type === "p_specs") return block(title || "Specifications", p.specs.length ? `<dl class="facts">${p.specs.map((x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`).join("")}</dl>` : "");
    if (s.type === "p_questions") return block(title || "Questions", more(d.content.faq));
    if (s.type === "p_related") { const r = d.relatedBySection?.[s.id] ?? d.related; return block(title || "You may also like", r.length ? grid(ctx, r) : ""); }
    return section(ctx, s, NONE);
  }).join("");
  return `<div class="pdp" data-sf-product>
<div class="pics" data-sf-gallery role="region" aria-label="Product images" tabindex="0">${media.map((m, i) => `<figure data-sf-media>${figure(m, i)}</figure>`).join("")}</div>
<div><h1>${esc(p.title)}</h1>${p.subtitle ? `<p>${esc(p.subtitle)}</p>` : ""}<p class="price" data-sf-price>${now ? esc(money(ctx, now.amountMinor)) : ""}</p>
${p.highlights.length ? `<ul>${p.highlights.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
${groups.map((g, gi) => `<fieldset><legend>${esc(g.name)}</legend>${g.values.map((v) => `<label class="opt"><input type="radio" name="opt-${gi}" value="${esc(v)}" data-sf-option="${gi}"${v === g.of(start) ? " checked" : ""}> ${esc(v)}</label>`).join("")}</fieldset>`).join("")}
<p class="qty"><label for="qty">Quantity</label> <button type="button" data-sf-qty-step="-1" aria-label="Decrease quantity">&minus;</button><input id="qty" type="number" min="1" max="10" value="1" data-sf-qty><button type="button" data-sf-qty-step="1" aria-label="Increase quantity">+</button></p>
<button class="btn" type="button" data-sf-add data-sf-variant-id="${esc(now?.id ?? "")}" data-label-add="Add to cart" data-label-soldout="Sold out"${now?.inStock ? "" : " disabled"}>${now?.inStock ? "Add to cart" : "Sold out"}</button>
<p class="small"><span data-sf-availability data-state="${now?.inStock ? "in" : "out"}">${now?.inStock ? "In stock" : "Sold out"}</span> <span data-sf-sku-wrap>SKU <span data-sf-sku>${esc(now?.sku ?? "")}</span></span></p>
<p class="sf-sr-only" data-sf-status role="status"></p>${p.deliveryNote ? `<p>${esc(p.deliveryNote)}</p>` : ""}${policies(ctx)}
<script type="application/json" data-sf-product-data>${json}</script></div></div>${below}`;
}

// ---- orders and forms
function orderView(ctx: SiteContext, o: OrderPublicView): string {
  // An order keeps the currency it was paid in, which may not be the page's.
  const m = (n: number): string => esc(formatMoney(n, ctx.store.currencies.find((c) => c.currency === o.currency)?.symbol ?? `${o.currency} `));
  const t = o.tracking;
  return `<p>Order <strong>${esc(o.reference)}</strong>, delivering to ${esc(o.shipTo.city)}, ${esc(o.shipTo.country)}.</p>
<ul>${o.items.map((i) => `<li>${esc(i.title)} (${esc(i.variantTitle)}), quantity ${Number(i.quantity)}: ${m(i.unitPriceMinor * i.quantity)}</li>`).join("")}</ul>${(o.giftCards ?? []).map((c) => `<p>Gift card ${m(c.amountMinor)}: <strong>${esc(c.code ?? "")}</strong> ${esc(c.note ?? "")}</p>`).join("")}${(o.adjustments ?? []).map((a) => `<p>${esc(a.label)}: ${m(a.amountMinor)}</p>`).join("")}<p>Total: <strong>${m(o.totalMinor)}</strong> ${esc(o.currency)}</p>
<ol>${o.timeline.map((x) => `<li${x.current ? ' aria-current="step"' : ""}>${esc(x.label)}${x.done ? " (done)" : ""}</li>`).join("")}</ol>
${t && (t.number || t.url) ? `<p>Tracking: ${esc(t.carrier ?? "")} ${t.url ? `<a href="${href(t.url)}" rel="noopener">${esc(t.number || "Track the parcel")}</a>` : esc(t.number)}</p>` : ""}`;
}
const field = (name: string, label: string, attrs: string, tag = "input"): string => `<label for="f-${name}">${esc(label)}</label><${tag} id="f-${name}" name="${name}" data-sf-field="${name}" aria-describedby="f-${name}-e" ${attrs}>${tag === "textarea" ? "</textarea>" : ""}<p class="err" id="f-${name}-e" data-sf-error="${name}" hidden></p>`;

export const myShop: Theme = {
  id: manifest.id,
  manifest,
  home: (ctx, d) => {
    const x: Extra = { rows: d.productRows, collections: d.collections };
    const first = d.sections.findIndex((s) => s.type === "hero");
    return shell(ctx, d.meta, "home", (first < 0 ? `<h1>${esc(ctx.store.name)}</h1>` : "") + d.sections.map((s, i) => section(ctx, s, x, i === first ? 1 : 2)).join(""));
  },
  collection: (ctx, d) => {
    const here = `/collections/${encodeURIComponent(d.collection.slug)}`;
    const sorts = [["featured", "Featured"], ["price_asc", "Price, low to high"], ["price_desc", "Price, high to low"], ["title", "Name"]] as const;
    const products = `<div data-sf-collection><form method="get" action="${esc(here)}" data-sf-sort-form><label for="sort">Sort by</label> <select id="sort" name="sort" data-sf-autosubmit>${sorts.map(([v, l]) => `<option value="${v}"${v === d.sort ? " selected" : ""}>${l}</option>`).join("")}</select><noscript><button>Apply</button></noscript></form>
${d.products.length ? grid(ctx, d.products, " data-sf-grid") : "<p>There are no products here yet.</p>"}
${d.nextCursor ? `<div data-sf-more><a class="btn" rel="next" href="${esc(`${here}?sort=${d.sort}&cursor=${encodeURIComponent(d.nextCursor)}`)}" data-sf-load-more>Load more</a></div>` : ""}</div>`;
    const body = d.layout ? d.layout.map((s) => (s.type === "c_products" ? products : section(ctx, s, NONE))).join("") : products;
    return shell(ctx, d.meta, "collection", `<h1>${esc(d.collection.title)}</h1>${d.collection.descriptionHtml ?? ""}${body}`);
  },
  product: (ctx, d) => shell(ctx, d.meta, "product", productMain(ctx, d)),
  checkout: (ctx, d) => shell(ctx, d.meta, "checkout", `<h1>Checkout</h1>
<div class="pdp" data-sf-checkout data-sf-pk="${esc(d.stripePublishableKey ?? "")}" data-sf-support="${esc(ctx.store.supportEmail)}">
<section><h2>Your order</h2><div data-sf-checkout-lines></div><p data-sf-checkout-totals hidden>Subtotal <strong data-sf-checkout-subtotal></strong></p>${d.codes ? `<div data-sf-checkout-codes></div>` : ""}<p class="sf-sr-only" data-sf-checkout-status role="status"></p>${policies(ctx)}</section>
<section><h2>Payment</h2><div data-sf-checkout-error role="alert" hidden></div>
<div data-sf-checkout-embed data-state="${d.stripePublishableKey ? "idle" : "off"}"><p data-sf-checkout-note>${d.stripePublishableKey ? "Checking your cart." : "Checkout is not available yet."}</p><div id="sf-checkout-mount" data-sf-checkout-mount></div></div>
<p class="small">Delivery addresses are accepted in: ${esc(d.allowedCountries.join(", "))}.</p></section></div>`),
  confirmation: (ctx, d) => shell(ctx, d.meta, "confirmation", d.state === "paid" && d.order
    ? `<div data-sf-confirmation="paid" data-sf-clear-cart><h1>Thank you for your order</h1>${orderView(ctx, d.order)}</div>`
    : d.state === "pending"
      ? `<div data-sf-confirmation="pending"><h1>Confirming your payment</h1><p data-sf-confirmation-message role="status">Keep this page open while your payment is confirmed.</p><div data-sf-confirmation-timeout hidden><p>You can look your order up on the <a href="/track">tracking page</a>.</p></div></div>`
      : `<div data-sf-confirmation="not_found"><h1>We could not find that order</h1><p><a href="/track">Look it up with your order number</a></p></div>`),
  trackForm: (ctx, d) => shell(ctx, d.meta, "track", `<h1>Track your order</h1>${d.error ? `<p class="err" role="alert">${esc(d.error)}</p>` : ""}
<form class="form" method="post" action="/track" data-sf-track-form novalidate>${field("reference", "Order number", `required value="${esc(d.reference)}"`)}${field("email", "Email address used at checkout", 'type="email" required autocomplete="email"')}
<p data-sf-form-status role="status"></p><button class="btn" type="submit" data-sf-submit>Track order</button></form>`),
  trackResult: (ctx, d) => shell(ctx, d.meta, "track", `<h1>Your order</h1><p>Hello ${esc(d.order.customerFirstName)}.</p>${orderView(ctx, d.order)}`),
  contact: (ctx, d) => shell(ctx, d.meta, "contact", `<h1>Contact us</h1><div data-sf-contact-sent${d.state === "sent" ? "" : " hidden"} tabindex="-1"><p>Thank you. We have your message.</p></div>
${d.state === "sent" ? "" : `<form class="form" method="post" action="/contact" data-sf-contact-form novalidate><div class="err" data-sf-form-error role="alert"${d.errorMessage ? "" : " hidden"}>${esc(d.errorMessage ?? "")}</div>
${field("name", "Your name", 'required autocomplete="name"')}${field("email", "Email address", 'type="email" required autocomplete="email"')}
<label for="f-topic">What is it about?</label><select id="f-topic" name="topic" required data-sf-field="topic" aria-describedby="f-topic-e"><option value="">Choose a topic</option>${d.topics.map((t) => `<option value="${esc(t.value)}">${esc(t.label)}</option>`).join("")}</select><p class="err" id="f-topic-e" data-sf-error="topic" hidden></p>
${field("order", "Order number (optional)", "")}${field("message", "Message", 'rows="6" required minlength="10"', "textarea")}
<div class="sf-hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off" data-sf-field="website"></label></div>
<p data-sf-form-status role="status"></p><button class="btn" type="submit" data-sf-submit>Send message</button></form>`}
${ctx.store.businessAddress ? `<p>${esc(ctx.store.businessAddress)}</p>` : ""}${ctx.store.phone ? `<p>${esc(ctx.store.phone)}</p>` : ""}`),
  page: (ctx, d) => shell(ctx, d.meta, "page", `<h1>${esc(d.title)}</h1>${d.layout ? d.layout.map((s) => section(ctx, s, NONE)).join("") : d.bodyHtml}`),
  notFound: (ctx, meta) => shell(ctx, meta, "notfound", `<h1>Page not found</h1><p><a href="/collections/all">See all products</a></p>`),
};
```

`site/themes/my-shop/public/css-src/00-theme.css` (every `.css` file in `css-src` is joined, in name order, into `theme.css`)

```css
:root {
  /* the cart drawer and checkout, which the shared scripts draw, take their colours from these */
  --sf-bg: var(--set-background); --sf-fg: var(--set-text); --sf-muted: var(--set-muted); --sf-surface: var(--set-surface);
  --sf-accent: var(--set-accent); --sf-on-accent: var(--set-on-accent); --sf-font: system-ui, sans-serif;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--set-background); color: var(--set-text); font: 1rem/1.6 var(--sf-font); overflow-wrap: break-word; }
img, video { max-width: 100%; height: auto; display: block; }
a { color: inherit; }
:focus-visible { outline: 3px solid var(--set-accent); outline-offset: 2px; }
h1, h2, h3 { line-height: 1.2; }
.wrap { width: min(72rem, 100% - 2rem); margin-inline: auto; }
.skip { position: absolute; left: -999rem; }
.skip:focus { left: 1rem; top: 1rem; z-index: 200; background: var(--set-background); padding: .5rem 1rem; }
.bar { margin: 0; padding: .5rem 1rem; background: var(--set-surface); display: flex; flex-wrap: wrap; gap: .25rem 2rem; justify-content: center; }
.top { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem 1.5rem; padding-block: 1rem; }
.top nav { display: flex; flex-wrap: wrap; gap: .5rem 1.25rem; flex: 1; }
.top a { min-height: 2.75rem; display: inline-flex; align-items: center; gap: .35rem; }
.brand { font-weight: 700; font-size: 1.25rem; text-decoration: none; }
.sec { padding-block: 2rem; }
.grid, .row { list-style: none; margin: 0; padding: 0; display: grid; gap: 1.5rem; grid-template-columns: repeat(auto-fill, minmax(min(15rem, 100%), 1fr)); }
.card img, .noimg { width: 100%; aspect-ratio: 1; object-fit: cover; background: var(--set-surface); display: block; }
.card h3 { margin: .75rem 0 .25rem; font-size: 1rem; }
.price { font-weight: 700; }
.small, .tag { color: var(--set-muted); font-size: .875rem; }
.btn { display: inline-flex; align-items: center; min-height: 2.75rem; padding: .5rem 1.25rem; border: 0; background: var(--set-accent); color: var(--set-on-accent); font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
.btn:disabled { opacity: .55; cursor: not-allowed; }
.pdp { display: grid; gap: 2rem; grid-template-columns: repeat(auto-fit, minmax(min(20rem, 100%), 1fr)); padding-block: 2rem; }
.pics { display: grid; gap: 1rem; align-content: start; }
.pics figure { margin: 0; }
.opt { display: inline-flex; align-items: center; gap: .35rem; min-height: 2.75rem; margin-right: 1rem; }
.qty button, .qty input { min-width: 2.75rem; min-height: 2.75rem; font: inherit; }
.facts div { display: flex; flex-wrap: wrap; gap: .25rem 1rem; padding: .5rem 0; border-top: 1px solid var(--set-surface); }
.facts dt { min-width: 7rem; font-weight: 600; }
.facts dd { margin: 0; flex: 1 1 12rem; }
.form { display: grid; gap: .5rem; max-width: 32rem; }
.form input, .form select, .form textarea, #sort { font: inherit; min-height: 2.75rem; padding: .5rem; width: 100%; border: 1px solid var(--set-muted); background: var(--set-background); color: inherit; }
.err { color: #b3261e; margin: 0; }
.foot { background: var(--set-surface); margin-top: 4rem; padding-block: 2rem; }
.foot h2 { font-size: 1rem; }
.foot nav { display: grid; gap: .25rem; justify-items: start; }
.cur { display: flex; gap: 1rem; }
```

Then add it to `worker/index.ts`, keeping what is there:

```text
import { myShop } from "../site/themes/my-shop/index.ts";
createWorker({ themes: [...the themes already listed, myShop], defaultThemeId: "...leave as it is..." })
```

## Step 4. Design it

Now make it look like the owner's store and not like a template. Decide the type, colours, spacing and one memorable idea first, write them down in two
or three sentences, and show those to the owner before building all ten pages. Then: home, collection, product, checkout, and the rest.

- Design for a phone first. Most visitors are on one.
- Write CSS with the `--set-*` variables, so the owner can change the colours in the admin.
- Expect real content: long product names, no picture, one product, forty products, sold out, an empty menu, six currencies.
- The checkout should be the calmest page. Stripe draws the payment form; give it room.
- Add your own script only for looks, as an ES module in the theme's `public/js/`. Nothing may stop working without it.

## Step 5. Check it

Add this test next to the theme and run it (`npx vitest run`). An empty list means the rules a machine can check are met.

```js
import { checkTheme } from "@shopiflare/shared";
import { expect, it } from "vitest";
import { myShop } from "./index.ts";

it("follows the theme rules", () => {
  expect(checkTheme(myShop, { storefrontScripts: true })).toEqual([]);
});
```

For a store with one theme served from `/s`, use `checkTheme(theme, { assetBase: "/s" })`, and add `storefrontScripts: true` only if it uses the shared scripts.

Then build the files and look at the store in a browser:

```bash
pnpm build:assets        # or: node node_modules/@shopiflare/api/scripts/build-assets.mjs
pnpm check               # the store's own checks, if it has them
npx wrangler dev         # only the local database is used
```

An empty local database needs the tables and the store's content first: `npx wrangler d1 migrations apply DB --local`, then
`npx wrangler d1 execute DB --local --file <file>` for each file in `site/seed` and `site/content`, in name order. Always `--local`, never `--remote`.

Go through this list yourself, at 390 px and at 1440 px wide, and fix what you find:

- [ ] Every page in the Step 2 table opens and has no error in the browser console.
- [ ] Add to cart from a card and from a product; change the quantity; remove it; open the checkout.
- [ ] Choose each option of a product: price, picture and stock follow.
- [ ] Use the whole store with the keyboard only. You can always see where you are.
- [ ] Nothing scrolls sideways, at 320 px either.
- [ ] Read every word on every page. Delete any promise that did not come from the owner.

Say plainly what you could not check. The payment form needs Stripe test keys, which the owner sets themselves.

## Step 6. Hand it over

Show the owner pictures of the home page, a product and the checkout, on a phone and on a computer. Then explain how it goes live, and wait for a yes:

- **Ready-made themes store:** after the push, nothing changes for visitors. The owner opens **Online store > Themes** in the admin, presses
  **Preview** on the new theme, and then **Use this theme**. Going back is the same button on the old one.
- **Store with its own single theme:** the push itself changes the live site. Do it at a quiet time. `npx wrangler rollback` brings the previous
  version back; then undo the commit too, or the next push publishes it again.

Finish with three lines: what you built, what you checked, and what is still open.
