import { esc, formatMoney, headTags } from "./html.ts";
import type {
  CheckoutPageData, CollectionData, CollectionSummary, ConfirmationData, ContactData, HomeData, MediaRef, OrderPublicView, PageData, PageMeta,
  ProductCardView, ProductPageData, SiteContext, Theme, TrackFormData, TrackResultData,
} from "./theme.ts";
import { manifestProblems, themeStyleTag } from "./theme-settings.ts";

// Conformance checks for a theme. `checkTheme(theme)` renders every page type from neutral fixtures and returns a list of problems
// (empty = the theme follows the contract). It is plain code with no test framework, so the engine's own tests, an install's tests
// and an AI-built custom theme can all run the same check:  expect(checkTheme(myTheme)).toEqual([]).
//
// What it can and cannot prove. It proves the mechanical rules in the Theme contract: full documents, escaping, SEO tags, prices only
// in the page currency, no store-made delivery/warranty/returns promises, no third-party requests, asset paths that follow
// `ctx.assetBase`, customisation applied, repeatable output. The claims check is a lint for the common promises, not a proof that
// no claim of any kind exists; reading the theme's text is still part of reviewing it.

export interface CheckOptions {
  /** Default `/s/themes/<theme.id>`. A single-theme install that serves from `/s` passes `/s`. */
  assetBase?: string;
  /**
   * Also check the DOM contract of the shared storefront scripts (docs/themes.md, "Storefront scripts and the DOM contract"): the script
   * tag, the cart hooks on every page and the hooks of each interactive page. Off by default, because a theme may bring its own scripts;
   * every theme that ships with Shopiflare turns it on.
   */
  storefrontScripts?: boolean;
}

/** The shared scripts' URL, and the hooks a page must carry for them to work. Kept in step with `ATTR` in themes/shared/public/js/contract.js by a test. */
export const STOREFRONT_SCRIPT = "/s/themes/_shared/js/storefront.js";
export const STOREFRONT_HOOKS: { all: string[]; byPage: Partial<Record<string, string[]>> } = {
  all: ["data-sf-cart-root", "data-sf-cart-open", "data-sf-cart-count", "data-sf-live", "data-sf-currency", "data-sf-symbol"],
  byPage: {
    collection: ["data-sf-collection", "data-sf-grid", "data-sf-load-more", "data-sf-autosubmit"],
    product: ["data-sf-product", "data-sf-product-data", "data-sf-add", "data-sf-price", "data-sf-availability", "data-sf-qty", "data-sf-option"],
    checkout: ["data-sf-checkout", "data-sf-checkout-lines", "data-sf-checkout-totals", "data-sf-checkout-subtotal", "data-sf-checkout-error", "data-sf-checkout-embed", "data-sf-checkout-mount", "data-sf-checkout-note"],
    confirmation: ["data-sf-confirmation"],
    trackForm: ["data-sf-track-form", "data-sf-field", "data-sf-error"],
    contact: ["data-sf-contact-form", "data-sf-field", "data-sf-error", "data-sf-contact-sent"],
  },
};

function storefrontProblems(name: string, html: string, variantIds: string[]): string[] {
  const out: string[] = [];
  const has = (attr: string): boolean => new RegExp(`\\s${attr}(?=[\\s=>/])`, "i").test(html);
  const loadsScripts = (html.match(/<script\b[^>]*>/gi) ?? []).some((tag) => /\stype=["']module["']/i.test(tag) && new RegExp(`\\ssrc=["']${STOREFRONT_SCRIPT}(\\?[^"']*)?["']`, "i").test(tag));
  if (!loadsScripts) out.push(`storefront scripts: load <script type="module" src="${STOREFRONT_SCRIPT}"> on every page`);
  for (const attr of [...STOREFRONT_HOOKS.all, ...(STOREFRONT_HOOKS.byPage[name] ?? [])]) if (!has(attr)) out.push(`storefront scripts: the page needs a ${attr} attribute (see the DOM contract in docs/themes.md)`);
  if (name === "product") {
    const m = /<script\b[^>]*\sdata-sf-product-data[^>]*>([\s\S]*?)<\/script>/i.exec(html);
    try {
      const data = JSON.parse(m?.[1] ?? "") as { variants?: { id?: unknown }[] };
      const ids = (data.variants ?? []).map((v) => v.id);
      for (const id of variantIds) if (!ids.includes(id)) out.push(`storefront scripts: data-sf-product-data has no variant ${id}`);
    } catch { out.push("storefront scripts: data-sf-product-data must be a <script type=\"application/json\"> holding valid JSON {variants, maxQty}"); }
  }
  return out;
}

const PROBE = '"><x-probe-7f3a>\'</script><x-probe-7f3a>&amp;';
const PROBE_TAG = "<x-probe-7f3a>";
/** Strings the policy copy carries in the fixtures. The claims lint removes them before it looks for promises the theme made up. */
const POLICY = {
  dispatch: "POLICY-DISPATCH-TEXT",
  deliveryFootnote: "POLICY-FOOTNOTE-TEXT",
  warranty: "POLICY-WARRANTY-TEXT",
  returns: "POLICY-RETURNS-TEXT",
  shipping: "POLICY-SHIPPING-TEXT",
};
const PRICE_MINOR = 123456;
const CURRENCY = { code: "XTS", symbol: "T$" };

const img = (alt: string): MediaRef => ({ r2Key: "fixture/image.jpg", externalUrl: null, alt, width: 800, height: 600 });
const card = (id: string, probe: string): ProductCardView => ({ id, slug: `item-${id}`, title: `Item ${id} ${probe}`, subtitle: `Sub ${probe}`, fromAmountMinor: PRICE_MINOR, inStock: true, image: img(`Alt ${probe}`), badge: "NEW", quickAddVariantId: `var_${id}` });
const summary = (slug: string, probe: string): CollectionSummary => ({ slug, title: `Collection ${slug} ${probe}`, descriptionHtml: "<p>Collection text.</p>", image: img(`Alt ${probe}`), productCount: 3 });

export function conformanceContext(theme: Theme, options: CheckOptions = {}, probe = ""): SiteContext {
  const assetBase = options.assetBase ?? `/s/themes/${theme.id}`;
  const settings = theme.manifest ? Object.fromEntries(theme.manifest.settings.map((s) => [s.key, s.default])) : undefined;
  return {
    store: {
      name: `Example Shop ${probe}`, domain: "shop.example", supportEmail: "help@shop.example", legalName: `Example Pty ${probe}`, abn: "00 000 000 000",
      businessAddress: `1 Example Street ${probe}`, phone: "+0 000 000", allowedCountries: ["US", "GB"],
      currencies: [{ currency: CURRENCY.code, symbol: CURRENCY.symbol }], defaultCurrency: CURRENCY.code, logoUrl: null,
    },
    currency: CURRENCY.code,
    currencySymbol: CURRENCY.symbol,
    visitorCountry: "US",
    outsideMarkets: false,
    nav: { header: [{ label: `Shop ${probe}`, url: "/collections/all" }, { label: "Contact", url: "/contact" }], footer: [{ label: `Footer ${probe}`, url: "/pages/about" }] },
    marquee: { enabled: true, items: [`Marquee ${probe}`, "Second"], speedSeconds: 30 },
    announcement: { enabled: true, text: `Announcement ${probe}`, url: "/pages/about" },
    footer: { tagline: `Tagline ${probe}`, columns: [{ title: `Column ${probe}`, links: [{ label: `Link ${probe}`, url: "/pages/about" }] }], disclaimer: `Disclaimer ${probe}` },
    policy: { ...POLICY },
    canonicalUrl: "https://shop.example/",
    assetBase,
    ...(settings ? { themeSettings: settings } : {}),
    mediaBase: "/media",
    contentVersion: 1,
    preview: false,
  };
}

const meta = (path: string, probe: string, noindex = false): PageMeta => ({
  title: `Title ${probe}`, description: `Description ${probe}`, canonicalUrl: `https://shop.example${path}`, image: "https://shop.example/media/fixture/image.jpg", noindex,
  jsonLd: [{ "@context": "https://schema.org", "@type": "Thing", name: `Name ${probe}` }],
});

const order = (probe: string): OrderPublicView => ({
  number: 1001, reference: "EX-1001", token: "tok_fixture", createdAt: "2026-01-01T00:00:00Z", currency: CURRENCY.code, subtotalMinor: PRICE_MINOR, totalMinor: PRICE_MINOR,
  customerFirstName: `Sam ${probe}`, emailMasked: "s***@shop.example", shipTo: { city: `City ${probe}`, country: "US" },
  items: [{ title: `Item ${probe}`, variantTitle: `Variant ${probe}`, quantity: 2, unitPriceMinor: PRICE_MINOR, image: img(`Alt ${probe}`) }],
  fulfillment: "shipped",
  timeline: [{ key: "paid", label: `Paid ${probe}`, done: true, current: false, at: "2026-01-01T00:00:00Z" }, { key: "shipped", label: "Shipped", done: true, current: true, at: null }],
  tracking: { number: "TRACK123", carrier: `Carrier ${probe}`, url: "https://tracking.example/TRACK123" },
});

export type PageName = "home" | "collection" | "product" | "checkout" | "confirmation" | "trackForm" | "trackResult" | "contact" | "page" | "notFound";
export const PAGE_NAMES: PageName[] = ["home", "collection", "product", "checkout", "confirmation", "trackForm", "trackResult", "contact", "page", "notFound"];

/** Renders one page of the theme from fixtures. `probe` is put into every dynamic string. */
export function renderFixture(theme: Theme, name: PageName, options: CheckOptions = {}, probe = ""): string {
  const ctx = conformanceContext(theme, options, probe);
  const m = (path: string, noindex = false): PageMeta => meta(path, probe, noindex);
  switch (name) {
    case "home": {
      const data: HomeData = {
        meta: m("/"),
        sections: [
          { id: "s1", type: "hero", data: { heading: `Hero ${probe}`, subheading: "Sub", ctaLabel: "Shop", ctaUrl: "/collections/all" } },
          { id: "s2", type: "product_row", data: { heading: `Row ${probe}`, collection: "all", limit: 4 } },
          { id: "s3", type: "collections", data: { heading: "Collections" } },
          { id: "s4", type: "email_signup", data: { heading: `Signup ${probe}` } },
        ],
        productRows: { s2: [card("1", probe), card("2", probe)] },
        collections: [summary("all", probe), summary("more", probe)],
      };
      return theme.home(ctx, data);
    }
    case "collection": {
      const data: CollectionData = { meta: m("/collections/all"), collection: summary("all", probe), collections: [summary("all", probe), summary("more", probe)], products: [card("1", probe), card("2", probe)], nextCursor: "cursor", sort: "featured", layout: null };
      return theme.collection(ctx, data);
    }
    case "product": {
      const data: ProductPageData = {
        meta: m("/products/item-1"),
        product: { id: "1", slug: "item-1", title: `Item ${probe}`, subtitle: `Sub ${probe}`, descriptionHtml: "<p>Product text.</p>", specs: [{ label: `Spec ${probe}`, value: `Value ${probe}` }], highlights: [`Highlight ${probe}`], deliveryNote: null, collection: { slug: "all", title: `All ${probe}` } },
        variants: [{ id: "var_1", sku: "SKU-1", title: `Variant ${probe}`, options: [{ name: "Size", value: `Large ${probe}` }], inStock: true, amountMinor: PRICE_MINOR }, { id: "var_2", sku: "SKU-2", title: "Small", options: [{ name: "Size", value: "Small" }], inStock: false, amountMinor: PRICE_MINOR }],
        optionGroups: [{ name: "Size", values: [`Large ${probe}`, "Small"] }],
        media: [{ ...img(`Alt ${probe}`), kind: "image", variantId: null, youtubeId: null }, { ...img(`Alt2 ${probe}`), kind: "video_youtube", variantId: null, youtubeId: "dQw4w9WgXcQ" }],
        content: { faq: [{ title: `Question ${probe}`, bodyHtml: "<p>Answer.</p>" }], inBox: [{ title: `Box ${probe}`, bodyHtml: "<p>Box.</p>" }], accordion: [{ title: `Acc ${probe}`, bodyHtml: "<p>Acc.</p>" }] },
        related: [card("2", probe)],
        layout: null,
      };
      return theme.product(ctx, data);
    }
    case "checkout": {
      const data: CheckoutPageData = { meta: m("/checkout", true), allowedCountries: ["US", "GB"], stripePublishableKey: "pk_test_fixture0000000000" };
      return theme.checkout(ctx, data);
    }
    case "confirmation": {
      const data: ConfirmationData = { meta: m("/checkout/success", true), order: order(probe), state: "paid" };
      return theme.confirmation(ctx, data);
    }
    case "trackForm": {
      const data: TrackFormData = { meta: m("/track", true), error: `Error ${probe}`, reference: `EX-${probe}` };
      return theme.trackForm(ctx, data);
    }
    case "trackResult": {
      const data: TrackResultData = { meta: m("/order/tok_fixture", true), order: order(probe) };
      return theme.trackResult(ctx, data);
    }
    case "contact": {
      const data: ContactData = { meta: m("/contact"), topics: [{ value: "order", label: `Order ${probe}` }, { value: "other", label: "Other" }], state: "error", errorMessage: `Message ${probe}` };
      return theme.contact(ctx, data);
    }
    case "page": {
      const data: PageData = { meta: m("/pages/about"), slug: "about", title: `About ${probe}`, kind: "page", bodyHtml: "<p>About text.</p>", layout: null, updatedAt: "2026-01-01" };
      return theme.page(ctx, data);
    }
    case "notFound":
      return theme.notFound(ctx, m("/missing", true));
  }
}

const ALLOWED_RESOURCE_HOSTS = ["shop.example", "js.stripe.com", "www.youtube-nocookie.com", "i.ytimg.com"];
const CLAIM_PATTERNS: [RegExp, string][] = [
  [/free (shipping|delivery|returns)/i, '"free shipping/delivery/returns"'],
  [/money[- ]?back/i, '"money back"'],
  [/guarantee/i, '"guarantee"'],
  [/\b\d+[- ]days?\b/i, 'a number of days (for example a "30-day" promise)'],
  [/\bsale\b/i, '"sale"'],
  [/\d+ ?% ?off/i, '"% off"'],
  [/(was|now|save)\s*[A-Za-z$€£]*\s*\d/i, 'a "was/now/save" price'],
  [/\b(official|authorised|authorized|certified)\b/i, '"official/authorised/certified"'],
];

function resourceUrls(html: string): string[] {
  const urls: string[] = [];
  for (const m of html.matchAll(/<(script|img|iframe|source|video|audio|embed)\b[^>]*?\s(?:src|poster)=["']([^"']+)["']/gi)) urls.push(m[2]!);
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = /\brel=["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase() ?? "";
    const href = /\bhref=["']([^"']+)["']/i.exec(tag)?.[1];
    if (href && /stylesheet|preload|prefetch|preconnect|dns-prefetch|icon|modulepreload|manifest/.test(rel)) urls.push(href);
  }
  for (const m of html.matchAll(/\bsrcset=["']([^"']+)["']/gi)) for (const part of m[1]!.split(",")) urls.push(part.trim().split(/\s+/)[0]!);
  for (const m of html.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/gi)) urls.push(m[1]!);
  for (const m of html.matchAll(/@import\s+(?:url\()?["']([^"']+)["']/gi)) urls.push(m[1]!);
  return urls;
}

/** Checks a theme. Returns the problems found (empty when it conforms). Never throws for a theme that throws: that is reported. */
export function checkTheme(theme: Theme, options: CheckOptions = {}): string[] {
  const out: string[] = [];
  const assetBase = options.assetBase ?? `/s/themes/${theme.id}`;
  const fail = (page: string, msg: string): void => void out.push(`${page}: ${msg}`);
  if (theme.manifest && theme.manifest.id !== theme.id) out.push(`manifest id "${theme.manifest.id}" differs from theme id "${theme.id}"`);
  if (theme.manifest) out.push(...manifestProblems(theme.manifest).map((p) => `manifest: ${p}`));

  for (const name of PAGE_NAMES) {
    let html: string;
    let again: string;
    let probed: string;
    try {
      html = renderFixture(theme, name, options);
      again = renderFixture(theme, name, options);
      probed = renderFixture(theme, name, options, PROBE);
    } catch (err) {
      fail(name, `threw while rendering: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    if (typeof html !== "string") { fail(name, "did not return a string"); continue; }

    // Document shape
    if (!/^\s*<!doctype html>/i.test(html)) fail(name, "must start with <!doctype html>");
    if (!/<html[^>]*\slang=["'][a-z]{2}/i.test(html)) fail(name, "<html> needs a lang attribute");
    if (!/<meta[^>]*name=["']viewport["']/i.test(html)) fail(name, "missing the viewport meta tag");
    if (!/<main[\s>]/i.test(html)) fail(name, "missing a <main> landmark");
    const h1s = (html.match(/<h1[\s>]/gi) ?? []).length;
    if (h1s !== 1) fail(name, `needs exactly one <h1> (found ${h1s})`);
    for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) if (!/\salt=/i.test(tag)) { fail(name, "an <img> has no alt attribute"); break; }
    if (html.length > 150_000) fail(name, `HTML is ${html.length} bytes; keep pages under 150 KB`);

    if (options.storefrontScripts) for (const p of storefrontProblems(name, html, name === "product" ? ["var_1", "var_2"] : [])) fail(name, p);

    // Repeatable
    if (html !== again) fail(name, "output differs between two identical renders (use no clock, randomness or counters)");

    // SEO
    if (!/<link rel="canonical" href="https:\/\/shop\.example\//.test(html)) fail(name, "missing the canonical link (render headTags(ctx, meta) in <head>)");
    if (!/property="og:title"/.test(html)) fail(name, "missing Open Graph tags (render headTags(ctx, meta) in <head>)");
    const noindexPage = ["checkout", "confirmation", "trackForm", "trackResult", "notFound"].includes(name);
    if (noindexPage && !/name="robots" content="noindex/.test(html)) fail(name, "a page marked noindex by its meta must carry the robots tag (use headTags)");

    // Escaping
    if (probed.includes(PROBE_TAG)) fail(name, "a dynamic value reached the HTML unescaped (wrap it in esc())");
    if (!probed.includes("x-probe-7f3a") && name !== "notFound" && name !== "checkout" && name !== "page") fail(name, "none of the fixture values appeared in the page, so escaping could not be checked");

    // Money: shown only in the page currency
    if (name === "product" || name === "collection" || name === "home") {
      if (!html.includes(formatMoney(PRICE_MINOR, CURRENCY.symbol))) fail(name, `prices must be shown with formatMoney(minor, ctx.currencySymbol); expected ${formatMoney(PRICE_MINOR, CURRENCY.symbol)}`);
    }
    if (/\b(USD|EUR|GBP|NZD)\b/.test(stripScriptsAndStyles(html))) fail(name, "a currency code is written in the markup; use ctx.currency / ctx.currencySymbol");

    // Claims: promises not taken from the policy copy
    let text = stripScriptsAndStyles(html);
    for (const v of Object.values(POLICY)) text = text.split(v).join("");
    for (const [re, label] of CLAIM_PATTERNS) {
      const hit = re.exec(text.replace(/<[^>]+>/g, " "));
      if (hit) fail(name, `contains ${label} ("${hit[0]}"); promises about delivery, warranty, returns and prices come only from ctx.policy and real data`);
    }

    // No third-party requests, and asset paths follow ctx.assetBase
    for (const url of resourceUrls(html)) {
      if (/^(https?:)?\/\//i.test(url)) {
        const host = new URL(url.startsWith("//") ? `https:${url}` : url).hostname;
        if (!ALLOWED_RESOURCE_HOSTS.includes(host)) fail(name, `loads "${url}" from ${host}; themes may only load from the store, Stripe and the privacy-enhanced YouTube player`);
      } else if (url.startsWith("/s/") && !url.startsWith(`${assetBase}/`) && !url.startsWith("/s/themes/_shared/")) {
        fail(name, `"${url}" is a hard-coded asset path; build it from ctx.assetBase (${assetBase})`);
      }
    }

    // Customisation
    if (theme.manifest?.settings.length) {
      const tag = themeStyleTag(theme.manifest, conformanceContext(theme, options).themeSettings);
      if (!html.includes(tag)) fail(name, "customisation not applied: put themeStyleTag(theme.manifest, ctx.themeSettings) in <head>");
    }
  }
  return out;
}

function stripScriptsAndStyles(html: string): string {
  return html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<style\b[\s\S]*?<\/style>/gi, "");
}

/**
 * A minimal theme that passes every check. Used to test the checker, and by the demo store so there is something to look at before
 * the first designed themes exist. It is deliberately plain: a header, the page, a footer, and a stylesheet driven by the
 * `--set-*` variables (see `referenceCss`). Pass `dark` for a second look with different defaults.
 */
export function referenceTheme(id = "reference", name = "Reference", dark = false): Theme {
  const doc = (ctx: SiteContext, meta: PageMeta, body: string, themeRef: Theme): string =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${headTags(ctx, meta)}<link rel="stylesheet" href="${esc(ctx.assetBase)}/theme.css">${themeStyleTag(themeRef.manifest, ctx.themeSettings)}</head><body><header class="rf-h"><a class="rf-brand" href="/">${esc(ctx.store.name)}</a><nav>${ctx.nav.header.map((n) => `<a href="${esc(n.url)}">${esc(n.label)}</a>`).join("")}</nav></header><main><h1>${esc(meta.title)}</h1>${body}</main><footer class="rf-f">${ctx.nav.footer.map((n) => `<a href="${esc(n.url)}">${esc(n.label)}</a>`).join("")}<p>${esc(ctx.footer.tagline)}</p></footer></body></html>`;
  const price = (ctx: SiteContext, n: number): string => esc(formatMoney(n, ctx.currencySymbol));
  const cards = (ctx: SiteContext, list: ProductCardView[]): string => `<div class="rf-grid">${list.map((c) => `<a class="rf-card" href="/products/${esc(c.slug)}"><strong>${esc(c.title)}</strong><span>${esc(c.subtitle ?? "")}</span><em>${price(ctx, c.fromAmountMinor)}</em></a>`).join("")}</div>`;
  const text = (v: unknown): string => (typeof v === "string" ? esc(v) : "");
  const self: Theme = {
    id,
    manifest: {
      id, name, description: dark ? "A plain dark look. Used by the demo store." : "A plain light look. Used by the demo store and the checker's tests.",
      settings: [
        { key: "accent", label: "Accent colour", type: "color", default: dark ? "#ffb703" : "#1a4d8f" },
        { key: "text", label: "Text colour", type: "color", default: dark ? "#f2f2f2" : "#111111" },
        { key: "background", label: "Background colour", type: "color", default: dark ? "#151515" : "#ffffff" },
        { key: "font", label: "Font", type: "choice", default: "sans", options: [{ value: "sans", label: "Sans-serif", css: "system-ui, sans-serif" }, { value: "serif", label: "Serif", css: "Georgia, serif" }, { value: "mono", label: "Monospace", css: "ui-monospace, Menlo, monospace" }] },
      ],
      contrast: [{ fg: "text", bg: "background" }],
    },
    home: (ctx, d) => {
      const hero = d.sections.find((s) => s.type === "hero");
      const heroData = (hero?.data ?? {}) as Record<string, unknown>;
      const intro = hero ? `<section class="rf-hero"><p>${text(heroData["body"])}</p></section>` : "";
      return doc(ctx, d.meta, intro + Object.values(d.productRows).map((r) => cards(ctx, r)).join(""), self);
    },
    collection: (ctx, d) => doc(ctx, d.meta, cards(ctx, d.products), self),
    product: (ctx, d) => doc(ctx, d.meta, `<h2>${esc(d.product.title)}</h2><div>${d.product.descriptionHtml}</div>${d.variants.map((v) => `<p>${esc(v.title)} ${price(ctx, v.amountMinor)}</p>`).join("")}<p>${esc(ctx.policy.warranty)}</p>`, self),
    checkout: (ctx, d) => doc(ctx, d.meta, "<p>Checkout is not part of the reference theme.</p>", self),
    confirmation: (ctx, d) => doc(ctx, d.meta, `<p>${esc(d.order?.reference ?? "")}</p>`, self),
    trackForm: (ctx, d) => doc(ctx, d.meta, `<p>${esc(d.error ?? "")}</p>`, self),
    trackResult: (ctx, d) => doc(ctx, d.meta, `<p>${esc(d.order.reference)}</p>`, self),
    contact: (ctx, d) => doc(ctx, d.meta, `<p>${esc(d.errorMessage ?? "")}</p>`, self),
    page: (ctx, d) => doc(ctx, d.meta, d.bodyHtml, self),
    notFound: (ctx, m) => doc(ctx, m, "<p>Not found</p>", self),
  };
  return self;
}

/** Stylesheet for the reference theme. It only reads the `--set-*` variables, so changing a setting in the admin changes the page. */
export const referenceCss = `body{margin:0;background:var(--set-background,#fff);color:var(--set-text,#111);font-family:var(--set-font,system-ui,sans-serif);line-height:1.5}
a{color:var(--set-accent,#1a4d8f)}
.rf-h,.rf-f{display:flex;gap:1.25rem;align-items:center;flex-wrap:wrap;padding:1rem 1.5rem;border-bottom:3px solid var(--set-accent,#1a4d8f)}
.rf-f{border-bottom:0;border-top:1px solid color-mix(in srgb,var(--set-text,#111) 20%,transparent);margin-top:3rem}
.rf-f p{flex-basis:100%;margin:0;opacity:.7}
.rf-brand{font-weight:700;font-size:1.25rem;text-decoration:none}
.rf-h nav{display:flex;gap:1rem}
main{max-width:60rem;margin:0 auto;padding:1.5rem}
.rf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(14rem,1fr));gap:1rem}
.rf-card{display:flex;flex-direction:column;gap:.35rem;padding:1rem;border:1px solid color-mix(in srgb,var(--set-text,#111) 25%,transparent);border-radius:.5rem;text-decoration:none;color:inherit}
.rf-card em{font-style:normal;color:var(--set-accent,#1a4d8f);font-weight:700}
.rf-hero{padding:1rem 0 1.5rem;font-size:1.15rem}
`;
