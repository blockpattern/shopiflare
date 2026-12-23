import { esc, headTags, themeStyleTag } from "@shopiflare/shared";
import type { NavLink, PageMeta, SiteContext, ThemeManifest } from "@shopiflare/shared";
import { SHARED, countryNames, href, icons } from "./ui.ts";

export type PageKind = "home" | "collection" | "product" | "checkout" | "confirmation" | "track" | "contact" | "page" | "notfound";

const link = (l: NavLink, current = ""): string => `<a href="${esc(href(l.url))}"${current && l.url === current ? ' aria-current="page"' : ""}>${esc(l.label)}</a>`;

function brand(ctx: SiteContext): string {
  const logo = ctx.store.logoUrl ? `<img class="brand__logo" src="${esc(ctx.store.logoUrl)}" alt="${esc(ctx.store.name)}" height="32">` : `<span class="brand__name">${esc(ctx.store.name)}</span>`;
  return `<a class="brand" href="/">${logo}</a>`;
}

/** One bar at the very top: the owner's announcement when there is one, else the static marquee items (no scrolling). */
function topBar(ctx: SiteContext): string {
  const a = ctx.announcement;
  if (a && a.enabled && a.text.trim()) return `<div class="topbar"><div class="wrap">${a.url ? `<a href="${esc(href(a.url))}">${esc(a.text)}</a>` : `<span>${esc(a.text)}</span>`}</div></div>`;
  const m = ctx.marquee;
  if (m && m.enabled && m.items.length) return `<div class="topbar"><div class="wrap"><ul class="topbar__list">${m.items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul></div></div>`;
  return "";
}

/** For a visitor whose country the store does not ship to. They can browse; the payment form only accepts addresses in the listed countries. */
export function outsideNotice(ctx: SiteContext): string {
  if (!ctx.outsideMarkets || ctx.store.allowedCountries.length === 0) return "";
  return `<div class="notice" role="region" aria-label="Where we ship"><div class="wrap"><p><strong>We do not ship to your country yet.</strong> We currently ship to ${esc(countryNames(ctx.store.allowedCountries))}. You can look around, but the payment form only accepts delivery addresses there.</p></div></div>`;
}

function currencySwitch(ctx: SiteContext): string {
  if (ctx.store.currencies.length < 2) return "";
  return `<details class="menu cur" data-sf-menu data-sf-currency-switch><summary aria-label="Currency: ${esc(ctx.currency)}"><span>${esc(ctx.currency)}</span></summary>
<ul class="menu__panel">${ctx.store.currencies.map((c) => `<li><a href="?currency=${esc(encodeURIComponent(c.currency))}" data-sf-currency-option="${esc(c.currency)}"${c.currency === ctx.currency ? ' aria-current="true"' : ""}>${esc(c.currency)} <span class="muted">${esc(c.symbol)}</span></a></li>`).join("")}</ul></details>`;
}

function header(ctx: SiteContext): string {
  return `<header class="hdr"><div class="wrap hdr__in">${brand(ctx)}
<nav class="hdr__nav" aria-label="Main">${ctx.nav.header.map((l) => link(l)).join("")}</nav>
<div class="hdr__tools">${ctx.account ? `<a class="acct" href="${esc(href(ctx.account.url))}">${esc(ctx.account.label)}</a>` : ""}${currencySwitch(ctx)}
<a class="cart-btn" href="/checkout" data-sf-cart-open aria-haspopup="dialog" aria-label="Cart, 0 items">${icons.bag}<span class="cart-btn__t">Cart</span><span class="cart-btn__n" data-sf-cart-count>0</span></a>
<details class="menu menu--nav" data-sf-menu><summary aria-label="Menu">${icons.menu}<span class="menu__t">Menu</span></summary><nav class="menu__panel" aria-label="Menu">${[...ctx.nav.header, ...(ctx.account ? [ctx.account] : [])].map((l) => link(l)).join("")}</nav></details>
</div></div></header>`;
}

function footer(ctx: SiteContext): string {
  const f = ctx.footer;
  const cols = f.columns.length ? f.columns : ctx.nav.footer.length ? [{ title: "Links", links: ctx.nav.footer }] : [];
  const legal = [`&copy; ${esc(ctx.store.legalName || ctx.store.name)}`, ctx.store.abn ? `Business number ${esc(ctx.store.abn)}` : "", ctx.store.supportEmail ? `<a href="mailto:${esc(ctx.store.supportEmail)}">${esc(ctx.store.supportEmail)}</a>` : ""].filter(Boolean).join(" &middot; ");
  return `<footer class="ftr"><div class="wrap">
<div class="ftr__top"><div class="ftr__brand"><a class="ftr__name" href="/">${esc(ctx.store.name)}</a>${f.tagline ? `<p>${esc(f.tagline)}</p>` : ""}</div>
${cols.length ? `<div class="ftr__cols">${cols.map((c) => `<nav class="ftr__col" aria-label="${esc(c.title)}"><h2>${esc(c.title)}</h2><ul>${c.links.map((l) => `<li>${link(l)}</li>`).join("")}</ul></nav>`).join("")}</div>` : ""}</div>
<div class="ftr__legal"><p>${legal}</p>${f.disclaimer ? `<p>${esc(f.disclaimer)}</p>` : ""}</div></div></footer>`;
}

/** The whole document: head, skip link, landmarks, the cart mount and the shared scripts. `main` is the page's own HTML (it holds the one h1). */
export function shell(ctx: SiteContext, meta: PageMeta, manifest: ThemeManifest, kind: PageKind, main: string): string {
  const a = esc(ctx.assetBase);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${headTags(ctx, meta)}
<link rel="stylesheet" href="${SHARED}/shared.css?v=${Number(ctx.contentVersion) || 0}">
<link rel="stylesheet" href="${a}/theme.css?v=${Number(ctx.contentVersion) || 0}">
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
<div data-sf-cart-root data-sf-shipping="${esc(ctx.policy.shipping)}" data-sf-note="${esc(ctx.policy.deliveryFootnote)}"></div>
<noscript><p class="noscript">Adding to the cart and paying need JavaScript. Browsing works without it.</p></noscript>
<script type="module" src="${SHARED}/js/storefront.js?v=${Number(ctx.contentVersion) || 0}"></script>
</body>
</html>`;
}
