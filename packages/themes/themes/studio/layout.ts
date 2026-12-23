import { contrastRatio, esc, headTags, themeStyleTag } from "@shopiflare/shared";
import type { NavLink, PageMeta, SiteContext, ThemeManifest } from "@shopiflare/shared";
import { SHARED, countryNames, fit, fitsOneLine, href } from "./ui.ts";

export type PageKind = "home" | "collection" | "product" | "checkout" | "confirmation" | "track" | "contact" | "page" | "notfound";

const link = (l: NavLink, current = ""): string => `<a href="${esc(href(l.url))}"${current && l.url === current ? ' aria-current="page"' : ""}>${esc(l.label)}</a>`;
const TRACK: NavLink = { label: "Track order", url: "/track" };

function brand(ctx: SiteContext): string {
  const logo = ctx.store.logoUrl ? `<img class="brand__logo" src="${esc(ctx.store.logoUrl)}" alt="${esc(ctx.store.name)}" height="32">` : `<span class="brand__name${ctx.store.name.length > 20 ? " brand__name--long" : ""}">${esc(ctx.store.name)}</span>`;
  return `<a class="brand" href="/">${logo}</a>`;
}

/** One bar at the very top: the owner's announcement when there is one, else the static marquee items (no scrolling). */
function topBar(ctx: SiteContext): string {
  const a = ctx.announcement;
  if (a && a.enabled && a.text.trim()) return `<div class="topbar">${a.url ? `<a href="${esc(href(a.url))}">${esc(a.text)}</a>` : `<span>${esc(a.text)}</span>`}</div>`;
  const m = ctx.marquee;
  if (m && m.enabled && m.items.length) return `<div class="topbar"><ul class="topbar__list">${m.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul></div>`;
  return "";
}

/** For a visitor whose country the store does not ship to. They can browse; the payment form only accepts addresses in the listed countries. */
function outsideNotice(ctx: SiteContext): string {
  if (!ctx.outsideMarkets || ctx.store.allowedCountries.length === 0) return "";
  return `<div class="notice" role="region" aria-label="Where we ship"><div class="wrap"><p><strong>We do not ship to your country yet.</strong> We currently ship to ${esc(countryNames(ctx.store.allowedCountries))}. You can look around, but the payment form only accepts delivery addresses there.</p></div></div>`;
}

const currencyLinks = (ctx: SiteContext): string => ctx.store.currencies.map((c) => `<li><a href="?currency=${esc(encodeURIComponent(c.currency))}" data-sf-currency-option="${esc(c.currency)}"${c.currency === ctx.currency ? ' aria-current="true"' : ""}>${esc(c.currency)} <span class="muted">${esc(c.symbol)}</span></a></li>`).join("");

/** In the bar on wide screens; inside the menu on small ones. */
function currencySwitch(ctx: SiteContext): string {
  if (ctx.store.currencies.length < 2) return "";
  return `<details class="cur" data-sf-menu data-sf-currency-switch><summary aria-label="Currency: ${esc(ctx.currency)}">${esc(ctx.currency)}</summary><ul class="cur__panel">${currencyLinks(ctx)}</ul></details>`;
}

/** Links beside a centred name have half the bar at most. An estimate of their width decides from which screen size they fit; otherwise the menu holds them. */
function navClass(links: NavLink[]): string {
  const rem = links.reduce((w, l) => w + l.label.length * 0.62 + 1.75, 0);
  return rem <= 21 ? "" : rem <= 30 ? " hdr--wide" : " hdr--menu";
}

function header(ctx: SiteContext): string {
  const links = ctx.nav.header;
  const track = [...(links.some((l) => l.url === TRACK.url) ? [] : [TRACK]), ...(ctx.account ? [ctx.account] : [])];
  const nav = links.map((l) => link(l)).join("");
  const small = ctx.store.currencies.length > 1 ? `<div class="menu__cur" data-sf-currency-switch><p id="menu-cur">Currency</p><ul aria-labelledby="menu-cur">${currencyLinks(ctx)}</ul></div>` : "";
  return `<header class="hdr${navClass(links)}">
<nav class="hdr__nav" aria-label="Main">${nav}</nav>
<details class="menu" data-sf-menu><summary>Menu</summary><nav class="menu__panel" aria-label="Menu"><div class="menu__links">${nav}${track.map((l) => link(l)).join("")}</div>${small}</nav></details>
${brand(ctx)}
<div class="hdr__tools">${track.map((l) => link(l)).join("")}${currencySwitch(ctx)}<a class="cart-btn" href="/checkout" data-sf-cart-open aria-haspopup="dialog" aria-label="Cart, 0 items">Cart <span class="cart-btn__n">(<span data-sf-cart-count>0</span>)</span></a></div></header>`;
}

function footer(ctx: SiteContext): string {
  const f = ctx.footer;
  const cols = f.columns.length ? f.columns : ctx.nav.footer.length ? [{ title: "Links", links: ctx.nav.footer }] : [];
  const legal = [`&copy; ${esc(ctx.store.legalName || ctx.store.name)}`, ctx.store.abn ? `Business number ${esc(ctx.store.abn)}` : ""].filter(Boolean).join(" &middot; ");
  const email = ctx.store.supportEmail ? `<a class="ftr__mail" href="mailto:${esc(ctx.store.supportEmail)}">${esc(ctx.store.supportEmail)}</a>` : "";
  // The store's name, as wide as the page. A store with a logo shows the logo instead.
  const sign = ctx.store.logoUrl ? `<p class="ftr__logo">${brand(ctx)}</p>` : `<p class="ftr__sign"${fit(ctx.store.name, fitsOneLine(ctx.store.name))}><a href="/">${esc(ctx.store.name)}</a></p>`;
  return `<footer class="ftr"><div class="wrap">
<div class="ftr__top"><div class="ftr__brand">${f.tagline ? `<p class="ftr__tag">${esc(f.tagline)}</p>` : ""}${email}</div>
${cols.map((c) => `<nav class="ftr__col" aria-label="${esc(c.title)}"><h2>${esc(c.title)}</h2><ul>${c.links.map((l) => `<li>${link(l)}</li>`).join("")}</ul></nav>`).join("")}</div>
<div class="fit">${sign}</div>
<div class="ftr__legal"><p>${legal}</p>${f.disclaimer ? `<p>${esc(f.disclaimer)}</p>` : ""}</div></div></footer>`;
}

/** Which of the two red tones (one for dark pages, one for light) reads on the owner's page colour. Plain values, so Stripe's form can use them. */
function isLight(settings: Record<string, string> | undefined): boolean {
  const bg = settings?.["background"] ?? "";
  return /^#[0-9a-f]{6}$/i.test(bg) && contrastRatio("#ffb3a6", bg) < contrastRatio("#9b1c15", bg);
}

/** The whole document: head, skip link, landmarks, the cart mount and the shared scripts. `main` is the page's own HTML (it holds the one h1). */
export function shell(ctx: SiteContext, meta: PageMeta, manifest: ThemeManifest, kind: PageKind, main: string): string {
  const a = esc(ctx.assetBase); const v = Number(ctx.contentVersion) || 0;
  const ownFont = (ctx.themeSettings?.["font"] ?? "funnel") === "funnel";
  return `<!doctype html>
<html lang="en"${isLight(ctx.themeSettings) ? ' class="is-light"' : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${headTags(ctx, meta)}${ownFont ? `\n<link rel="preload" href="${a}/funnel-display.woff2" as="font" type="font/woff2" crossorigin>` : ""}
<link rel="stylesheet" href="${SHARED}/shared.css?v=${v}">
<link rel="stylesheet" href="${a}/theme.css?v=${v}">
${themeStyleTag(manifest, ctx.themeSettings)}
</head>
<body data-sf-page="${kind}" data-sf-currency="${esc(ctx.currency)}" data-sf-symbol="${esc(ctx.currencySymbol)}" data-sf-media-base="${esc(ctx.mediaBase)}">
<a class="skip" href="#main">Skip to content</a>
${topBar(ctx)}
${outsideNotice(ctx)}
${header(ctx)}
<main id="main" tabindex="-1">
${main}
</main>
${footer(ctx)}
<div class="sf-sr-only" data-sf-live role="status" aria-live="polite" aria-atomic="true"></div>
<div class="inv" data-sf-cart-root data-sf-shipping="${esc(ctx.policy.shipping)}" data-sf-note="${esc(ctx.policy.deliveryFootnote)}"></div>
<noscript><p class="noscript">Adding to the cart and paying need JavaScript. Browsing works without it.</p></noscript>
<script type="module" src="${SHARED}/js/storefront.js?v=${v}"></script>
</body>
</html>`;
}
