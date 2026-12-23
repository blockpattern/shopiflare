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

/** About how wide a word is in the headline face, in ems. Only a guide: a word that is wider after all breaks instead of leaving the page. */
const ems = (word: string): number => [...word].reduce((w, c) => w + (/[iljI.,:;'!|]/.test(c) ? 0.26 : /[frt()-]/.test(c) ? 0.38 : /[mwMWQ@%]/.test(c) ? 0.92 : /[A-Z]/.test(c) ? 0.7 : /[ -~]/.test(c) ? 0.57 : 0.8), 0);

/** The width of the longest word, for headlines that must fit their column whatever the owner types (`.fit` in 10-base.css). `whole`: keep a short text on one line. */
export const fit = (text: string, whole = false): string => ` style="--n:${Math.min(30, Math.max(1.6, ...(whole ? [ems(text)] : text.split(/\s+/).map(ems)))).toFixed(2)}"`;
export const fitsOneLine = (text: string): boolean => ems(text) <= 9;

/** A tag pinned to a picture: a dot, and a label on the page colour so it reads on any photograph. */
export const tagInner = (ctx: SiteContext, minor: number, label = ""): string => `<span class="tag__dot" aria-hidden="true"></span><span class="tag__in">${label ? `<span class="tag__t">${esc(label)}</span> ` : ""}${price(ctx, minor)}</span>`;

/**
 * Product card: the photograph fills its tile, the price is a tag on it, the name is below on the page colour. The whole card is one link
 * (the title's ::after); the round add button sits above it.
 */
export function card(ctx: SiteContext, c: ProductCardView, cls = ""): string {
  const add = c.quickAddVariantId ? `<button class="card__add" type="button" data-sf-add-variant="${esc(c.quickAddVariantId)}" aria-label="Add ${esc(c.title)} to cart">${icons.plus}</button>` : "";
  return `<li class="card${cls ? ` ${cls}` : ""}"><div class="card__media">${img(ctx, c.image, { cls: "photo" }) || '<span class="card__blank" aria-hidden="true"></span>'}${c.badge ? `<span class="card__badge">${esc(c.badge)}</span>` : ""}<p class="tag">${tagInner(ctx, c.fromAmountMinor)}${c.inStock ? "" : '<span class="tag__out">Sold out</span>'}</p>${add}</div>
<div class="card__body"><h3 class="card__title"><a class="card__link" href="/products/${esc(encodeURIComponent(c.slug))}">${esc(c.title)}</a></h3>${c.subtitle ? `<p class="card__sub">${esc(c.subtitle)}</p>` : ""}${c.addonHtml ?? ""}</div></li>`;
}

/** How wide each of n tiles is, in twelfths, so every row of a wall is full: rows of two, three or four, the bigger tiles first. */
export function spans(n: number): number[] {
  if (n <= 4) return Array.from({ length: n }, () => 12 / n);
  if (n === 5) return [6, 6, 4, 4, 4];
  const threes = (4 - (n % 4)) % 4; // rows of three; the rest are rows of four
  return Array.from({ length: n }, (_, i) => (i < threes * 3 ? 4 : 3));
}

/** Class for tile i of n: its width on a wide screen, and on a phone (two columns) the first of an odd number takes the whole row. */
export const tileClass = (n: number, i: number): string => `s${spans(n)[i]}${i === 0 && n % 2 ? " s-row" : ""}`;

/** A wall of product tiles from edge to edge. `set`: this is the whole list, so the tiles are sized to fill every row. */
export function wall(ctx: SiteContext, cards: ProductCardView[], opts: { set?: boolean; attrs?: string } = {}): string {
  return `<ul class="wall${opts.set ? " wall--set" : ""}${opts.set && cards.length === 1 ? " wall--one" : ""}"${opts.attrs ? ` ${opts.attrs}` : ""}>${cards.map((c, i) => card(ctx, c, opts.set ? tileClass(cards.length, i) : "")).join("")}</ul>`;
}

/** Country names for the shipping list. Falls back to the code when the runtime has no names. */
export function countryNames(codes: string[]): string {
  let names: { of(code: string): string | undefined } | null = null;
  try { names = new Intl.DisplayNames(["en"], { type: "region" }); } catch { names = null; }
  const out = codes.map((c) => { try { return names?.of(c) ?? c; } catch { return c; } });
  return out.length <= 2 ? out.join(" and ") : `${out.slice(0, -1).join(", ")} and ${out[out.length - 1]}`;
}

export const icons = {
  plus: '<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  play: '<svg aria-hidden="true" width="28" height="28" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.5v13l11-6.5-11-6.5Z"/></svg>',
};
