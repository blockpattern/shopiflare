import { esc, formatMoney, mediaUrl } from "@shopiflare/shared";
import type { MediaRef, ProductCardView, SiteContext } from "@shopiflare/shared";

/** Where the shared storefront scripts and styles are served (packages/themes/shared/public). */
export const SHARED = "/s/themes/_shared";

export const str = (v: unknown): string => (typeof v === "string" ? v : "");
export const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
export const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);

/** A link target the engine would have accepted: a site path, https, mailto or tel. Anything else becomes "#". */
export function href(u: unknown): string {
  const s = str(u).trim();
  return (s.startsWith("/") && !s.startsWith("//") && !s.includes("\\")) || /^https:\/\/\S+$/i.test(s) || /^mailto:\S+$/i.test(s) || /^tel:[+0-9][0-9 ()-]{4,28}$/i.test(s) ? s : "#";
}

export function mediaRef(v: unknown): MediaRef | null {
  const o = rec(v);
  const r2Key = typeof o["r2Key"] === "string" && o["r2Key"] ? o["r2Key"] : null;
  const externalUrl = typeof o["externalUrl"] === "string" && o["externalUrl"] ? o["externalUrl"] : null;
  if (!r2Key && !externalUrl) return null;
  const w = o["width"]; const h = o["height"];
  return { r2Key, externalUrl, alt: str(o["alt"]), width: typeof w === "number" ? w : null, height: typeof h === "number" ? h : null };
}

const dim = (n: number | null | undefined): number | null => (typeof n === "number" && Number.isInteger(n) && n > 0 && n < 20000 ? n : null);

/** <img> with the media's own alt and size (so the page does not shift while it loads), or "" when there is no usable URL. */
export function img(ctx: SiteContext, ref: MediaRef | null | undefined, opts: { cls?: string; eager?: boolean; alt?: string } = {}): string {
  const src = mediaUrl(ctx, ref);
  if (!ref || !src) return "";
  const w = dim(ref.width); const h = dim(ref.height);
  const attrs = [
    opts.cls ? `class="${esc(opts.cls)}"` : "",
    `src="${esc(src)}"`,
    `alt="${esc(opts.alt ?? ref.alt)}"`,
    w && h ? `width="${w}" height="${h}"` : "",
    opts.eager ? 'fetchpriority="high" decoding="async"' : 'loading="lazy" decoding="async"',
  ].filter(Boolean);
  return `<img ${attrs.join(" ")}>`;
}

export const money = (ctx: SiteContext, minor: number): string => formatMoney(minor, ctx.currencySymbol);
export const price = (ctx: SiteContext, minor: number, cls = "price"): string => `<span class="${cls}">${esc(money(ctx, minor))}</span>`;

/** Symbol for an order's own currency (it may differ from the page's): the store's configured one, the page's, or the code. */
export function symbolFor(ctx: SiteContext, currency: string): string {
  const found = ctx.store.currencies.find((c) => c.currency === currency);
  if (found) return found.symbol;
  return currency === ctx.currency ? ctx.currencySymbol : `${currency} `;
}

/** Escaped text where "\n" becomes a line break. */
export const lines = (text: string): string => esc(text).replace(/\r?\n/g, "<br>");

export function button(label: string, url: string, kind: "primary" | "quiet" = "primary"): string {
  return `<a class="btn${kind === "quiet" ? " btn--quiet" : ""}" href="${esc(href(url))}">${esc(label)}</a>`;
}

export function cta(v: unknown): { label: string; url: string } | null {
  const o = rec(v);
  const label = str(o["label"]).trim(); const url = str(o["url"]).trim();
  return label && url ? { label, url } : null;
}

/**
 * Product card: a photograph in a softly rounded frame (square, so every card is the same shape), the title in the display face, the
 * price in the interface face. The whole card is one link (the title's ::after); the round "add" button sits above it.
 */
export function card(ctx: SiteContext, c: ProductCardView): string {
  const image = img(ctx, c.image);
  const add = c.quickAddVariantId ? `<button class="card__add" type="button" data-sf-add-variant="${esc(c.quickAddVariantId)}" aria-label="Add ${esc(c.title)} to cart">${icons.plus}</button>` : "";
  return `<li class="card"><div class="card__media">${image || '<span class="card__blank" aria-hidden="true"></span>'}${c.badge ? `<span class="card__badge">${esc(c.badge)}</span>` : ""}${add}</div>
<div class="card__body"><h3 class="card__title"><a class="card__link" href="/products/${esc(encodeURIComponent(c.slug))}">${esc(c.title)}</a></h3>${c.subtitle ? `<p class="card__sub">${esc(c.subtitle)}</p>` : ""}
<p class="card__price">${c.inStock ? price(ctx, c.fromAmountMinor) : `${price(ctx, c.fromAmountMinor)} <span class="card__out">Sold out</span>`}</p>${c.addonHtml ?? ""}</div></li>`;
}

export const grid = (ctx: SiteContext, cards: ProductCardView[], cls = "grid", attrs = ""): string => `<ul class="${cls}"${attrs ? ` ${attrs}` : ""}>${cards.map((c) => card(ctx, c)).join("")}</ul>`;

/** Country names for the shipping list. Falls back to the code when the runtime has no names. */
export function countryNames(codes: string[]): string {
  let names: { of(code: string): string | undefined } | null = null;
  try { names = new Intl.DisplayNames(["en"], { type: "region" }); } catch { names = null; }
  const out = codes.map((c) => { try { return names?.of(c) ?? c; } catch { return c; } });
  return out.length <= 2 ? out.join(" and ") : `${out.slice(0, -1).join(", ")} and ${out[out.length - 1]}`;
}

export const icons = {
  bag: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-1 12H6L5 8Z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>',
  menu: '<svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 8h16M4 16h16"/></svg>',
  plus: '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  play: '<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5-11-6.5Z"/></svg>',
};
