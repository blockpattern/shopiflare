import { esc, mediaUrl } from "@shopiflare/shared";
import type { CollectionSummary, HomeData, PageSectionView, ProductCardView, SiteContext } from "@shopiflare/shared";
import { button, cta, fit, href, icons, img, lines, list, mediaRef, rec, str, tagInner, tileClass, wall } from "./ui.ts";

// Sections shared by the home page, product pages, collection pages and designed pages. Pictures run from edge to edge; words on a picture
// always sit on a veil of the page colour (`.veil`). The engine's `kicker` fields and the numbered "level" labels are not drawn: the
// heading says what the section is. Text that is a claim comes only from the section's own data (the owner's words) or ctx.policy.

type Section = Pick<PageSectionView, "id" | "type" | "data">;
/** plain: the page. surface: a quiet band. accent: a band of the accent colour. inv: a light sheet (the page's two colours turned round). */
type Tone = "plain" | "surface" | "accent" | "inv";

const heading = (title: string, id: string): string => (title ? `<div class="fit"><h2 class="sec__h" id="${esc(id)}-h"${fit(title)}>${esc(title)}</h2></div>` : "");
const labelled = (title: string, id: string): string => (title ? ` aria-labelledby="${esc(id)}-h"` : "");
const toneClass = (t: Tone): string => (t === "inv" ? "inv" : `sec--${t}`);

/** A band of words: a large heading on the left on wide screens, `body` to the right. */
export function band(id: string, title: string, body: string, tone: Tone = "plain", cls = ""): string {
  return `<section class="sec ${toneClass(tone)}${cls ? ` ${cls}` : ""}"${labelled(title, id)}><div class="wrap${title ? " sec__grid" : ""}">${heading(title, id)}<div class="sec__body">${body}</div></div></section>`;
}

/** A band of pictures: the heading (and a link) above, the pictures from edge to edge. */
export function gallery(id: string, title: string, body: string, more: { label: string; url: string } | null = null): string {
  const link = more ? `<a class="sec__more" href="${esc(href(more.url))}">${esc(more.label)}</a>` : "";
  return `<section class="sec sec--wall"${labelled(title, id)}>${title || link ? `<div class="wrap sec__top">${heading(title, id)}${link}</div>` : ""}${body}</section>`;
}

const toneOf = (t: unknown): Tone => {
  switch (t) {
    case "red": case "yellow": case "cyan": return "accent";
    case "cream": return "inv";
    case "ink": return "surface";
    default: return "plain";
  }
};

function ctaLink(v: unknown): string {
  const c = cta(v);
  return c ? `<p class="sec__cta">${button(c.label, c.url)}</p>` : "";
}

/** A YouTube id from a stored watch URL (the engine saves `https://www.youtube.com/watch?v=<id>` for a youtubeId). */
function youtubeId(d: Record<string, unknown>): string | null {
  const direct = str(d["youtubeId"]);
  if (/^[A-Za-z0-9_-]{11}$/.test(direct)) return direct;
  const m = /[?&]v=([A-Za-z0-9_-]{11})/.exec(str(d["videoUrl"])) ?? /youtu\.be\/([A-Za-z0-9_-]{11})/.exec(str(d["videoUrl"]));
  return m ? m[1]! : null;
}

/** Click-to-load video: nothing is requested from YouTube until the visitor presses play (the script swaps in the privacy-enhanced player). */
export function youtubeEmbed(ctx: SiteContext, id: string, title: string, poster: ReturnType<typeof mediaRef>): string {
  const posterHtml = img(ctx, poster, { cls: "embed__poster" });
  return `<div class="embed" data-sf-embed><a class="embed__play" href="https://www.youtube.com/watch?v=${esc(id)}" data-sf-youtube="${esc(id)}" data-title="${esc(title || "Video")}">${posterHtml}<span class="embed__btn">${icons.play}<span class="${posterHtml ? "sf-sr-only" : "embed__label"}">Play video${title ? `: ${esc(title)}` : ""}</span></span></a></div>`;
}

function videoOrImage(ctx: SiteContext, d: Record<string, unknown>, title: string): string {
  const file = mediaRef(d["videoFile"]);
  const poster = mediaRef(d["poster"]) ?? mediaRef(d["image"]);
  if (file) {
    const src = mediaUrl(ctx, file);
    const p = mediaUrl(ctx, poster);
    if (src) return `<video class="media-video" controls preload="none" playsinline${p ? ` poster="${esc(p)}"` : ""} src="${esc(src)}"><a href="${esc(src)}">Open the video</a></video>`;
  }
  const yt = youtubeId(d);
  if (yt) return youtubeEmbed(ctx, yt, title, poster);
  return img(ctx, mediaRef(d["image"]), { cls: "media-img" });
}

function cards(items: Record<string, unknown>[]): string {
  return `<ul class="facts">${items.map((i) => {
    const url = str(i["url"]);
    const body = str(i["body"]) ? `<p>${esc(str(i["body"]))}</p>` : "";
    const more = url && str(i["linkLabel"]) ? `<p><a class="hit" href="${esc(href(url))}">${esc(str(i["linkLabel"]))}</a></p>` : "";
    return `<li><h3>${esc(str(i["title"]))}</h3>${body}${more}</li>`;
  }).join("")}</ul>`;
}

const quoteHtml = (q: string): string => (q ? `<blockquote class="quote"><p>${esc(q)}</p></blockquote>` : "");

function feature(ctx: SiteContext, s: Section): string {
  const d = s.data;
  const title = str(d["title"]);
  const bodyHtml = str(d["bodyHtml"]);
  const items = list(d["items"]);
  const hasVideo = !!(mediaRef(d["videoFile"]) || youtubeId(d));
  const layout = str(d["layout"]) || (hasVideo ? "band" : items.length ? "cards" : "text");
  const text = `${quoteHtml(str(d["quote"]))}${bodyHtml ? `<div class="prose">${bodyHtml}</div>` : ""}${ctaLink(d["cta"])}`;
  if (layout === "cards") return band(s.id, title, items.length ? cards(items) : text, toneOf(d["cardsTone"]));
  const media = layout === "text" ? "" : videoOrImage(ctx, d, title);
  if (!media) return band(s.id, title, text, layout === "band" ? "plain" : toneOf(d["tone"]));
  if (layout === "band") {
    const size = `${d["height"] === "short" || d["height"] === "tall" || d["height"] === "screen" ? ` show--${d["height"]}` : ""}${d["focus"] === "top" || d["focus"] === "bottom" ? ` show--${d["focus"]}` : ""}`;
    // A video keeps its controls clear: the words go below it. A picture carries them.
    if (hasVideo) return `<section class="show"${labelled(title, s.id)}><div class="show__video">${media}</div>${title || text ? `<div class="wrap sec__grid show__below">${heading(title, s.id)}<div class="sec__body">${text}</div></div>` : ""}</section>`;
    return `<section class="show show--pic${size}"${labelled(title, s.id)}>${media}${title || text ? `<div class="show__words veil--up"><div class="wrap sec__grid">${heading(title, s.id)}<div class="sec__body">${text}</div></div></div>` : ""}</section>`;
  }
  // media_left / media_right: the picture fills its half of the screen
  return `<section class="half ${toneClass(toneOf(d["tone"]))}${layout === "media_left" ? "" : " half--rev"}${d["mobileOrder"] === "text_first" ? " half--text-first" : ""}"${labelled(title, s.id)}><div class="half__media">${media}</div><div class="half__text">${heading(title, s.id)}${text}</div></section>`;
}

const faqItems = (items: { q: string; html: string }[]): string => `<div class="acc">${items.map((i) => `<details class="acc__item"><summary>${esc(i.q)}</summary><div class="prose">${i.html}</div></details>`).join("")}</div>`;
export const accordion = (items: { title: string; bodyHtml: string }[]): string => faqItems(items.map((i) => ({ q: i.title, html: i.bodyHtml })));

function faq(s: Section): string {
  const items = list(s.data["items"]);
  return items.length ? band(s.id, str(s.data["title"]), faqItems(items.map((i) => ({ q: str(i["question"]), html: str(i["answerHtml"]) || `<p>${esc(str(i["answer"]))}</p>` })))) : "";
}

function steps(s: Section): string {
  const items = list(s.data["steps"]);
  if (!items.length) return "";
  const title = str(s.data["title"]);
  return `<section class="sec sec--surface"${labelled(title, s.id)}><div class="wrap">${heading(title, s.id)}<ol class="steps">${items.map((i) => `<li><h3>${esc(str(i["title"]))}</h3>${str(i["body"]) ? `<p>${esc(str(i["body"]))}</p>` : ""}</li>`).join("")}</ol></div></section>`;
}

function signup(s: Section): string {
  const d = s.data;
  const id = `su-${s.id}`;
  const form = `<form class="signup" method="post" action="/api/signup" data-sf-signup-form data-sf-ok="${esc(str(d["ok"]))}" data-sf-err="${esc(str(d["err"]))}" novalidate>
<label class="sf-sr-only" for="${esc(id)}">Email address</label>
<input class="field" id="${esc(id)}" name="email" type="email" required autocomplete="email" inputmode="email" placeholder="Email address" data-sf-field="email" aria-describedby="${esc(id)}-e ${esc(id)}-s">
<input type="hidden" name="source" value="home">
<div class="sf-hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off" data-sf-field="website"></label></div>
<button class="btn" type="submit" data-sf-submit>${esc(str(d["button"]) || "Sign up")}</button>
<p class="signup__msg" id="${esc(id)}-e" data-sf-error="email" hidden></p><p class="signup__msg" id="${esc(id)}-s" data-sf-form-status role="status"></p></form>`;
  return band(s.id, str(d["title"]), `${str(d["body"]) ? `<p class="lede">${esc(str(d["body"]))}</p>` : ""}${form}`, "accent");
}

function header(s: Section): string {
  const body = str(s.data["bodyHtml"]);
  return band(s.id, str(s.data["title"]), body ? `<div class="prose prose--lede">${body}</div>` : "", "plain", "sec--intro");
}

function textSection(s: Section): string {
  const d = s.data;
  const items = list(d["items"]);
  const body = str(d["bodyHtml"]);
  const note = str(d["note"]);
  const inner = `${quoteHtml(str(d["quote"]))}${body ? `<div class="prose">${body}</div>` : ""}${items.length ? cards(items) : ""}${ctaLink(d["cta"])}${note ? `<p class="small note">${esc(note)}</p>` : ""}`;
  return band(s.id, str(d["title"]), inner, d["tone"] === "red" ? "accent" : "plain");
}

/** The sections that mean the same everywhere (home, product, collection and designed pages). Returns null for types that need page data. */
export function genericSection(ctx: SiteContext, s: Section): string | null {
  switch (s.type) {
    case "header": return header(s);
    case "text": return textSection(s);
    case "feature": return feature(ctx, s);
    case "email_signup": return signup(s);
    case "faq": return faq(s);
    case "delivery_steps": return steps(s);
    default: return null;
  }
}

export function productRow(ctx: SiteContext, s: Section, cardsIn: ProductCardView[]): string {
  const d = s.data;
  if (!cardsIn.length) return "";
  return gallery(s.id, str(d["title"]), wall(ctx, cardsIn, { set: true }), cta({ label: str(d["ctaLabel"]), url: str(d["ctaUrl"]) }));
}

export function collectionsSection(ctx: SiteContext, s: Section, all: CollectionSummary[]): string {
  if (!all.length) return "";
  // With no category pictures at all, the names themselves are the picture: a list of very large links.
  const pics = all.some((c) => !!mediaUrl(ctx, c.image));
  const items = all.map((c, i) => {
    const name = `<h3 class="cat__h"><a class="cat__link" href="/collections/${esc(encodeURIComponent(c.slug))}">${esc(c.title)}</a></h3><p class="cat__n">${c.productCount} ${c.productCount === 1 ? "product" : "products"}</p>`;
    return pics ? `<li class="cat ${tileClass(all.length, i)}"><div class="cat__media">${img(ctx, c.image, { cls: "photo" })}</div>${name}</li>` : `<li class="cat">${name}</li>`;
  }).join("");
  return gallery(s.id, str(s.data["title"]), `<ul class="${pics ? "cats wall--set" : "names"}">${items}</ul>`);
}

export function trustStrip(s: Section): string {
  const items = list(s.data["items"]).map((i) => str(i["label"])).filter(Boolean);
  if (!items.length) return "";
  const title = str(s.data["title"]);
  return `<section class="trust"${title ? ` aria-label="${esc(title)}"` : ""}><ul class="wrap trust__list">${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul></section>`;
}

/**
 * The opening picture. The words sit at the top on a veil that is solid page colour where the picture starts, so the picture seems to rise out
 * of the page. The section's featured product becomes a tag on the picture; the owner sets where it points (settings `focus` and
 * `tagHeight`), because the engine does not store where a product is in a photograph. Without a picture: the featured product's own
 * photograph beside the words, or just the words.
 */
export function hero(ctx: SiteContext, s: Section, data: HomeData): string {
  const d = s.data;
  const headline = str(d["headline"]);
  const body = str(d["body"]);
  const primary = cta(d["primaryCta"]); const secondary = cta(d["secondaryCta"]);
  const featured = (data.productRows[s.id] ?? [])[0];
  const picture = img(ctx, mediaRef(d["backgroundImage"]) ?? mediaRef(d["image"]), { cls: "hero__img", eager: true });
  const photo = !picture && featured ? img(ctx, featured.image, { cls: "photo", eager: true }) : "";
  const focus = ctx.themeSettings?.["focus"] ?? "";
  const tag = featured ? `<a class="tag tag--hero${picture && focus.startsWith("right") ? " tag--flip" : ""}" href="/products/${esc(encodeURIComponent(featured.slug))}">${tagInner(ctx, featured.fromAmountMinor, str(rec(d["priceTag"])["label"]) || featured.title)}</a>` : "";
  const n = headline.length;
  const size = n <= 16 ? "" : n <= 34 ? " hero--m" : n <= 70 ? " hero--l" : " hero--xl";
  const words = `<div class="hero__text fit"><h1 class="hero__h"${fit(headline)}>${lines(headline)}</h1>${body ? `<p class="hero__p">${esc(body)}</p>` : ""}</div>
${primary || secondary ? `<p class="hero__cta">${primary ? button(primary.label, primary.url) : ""}${secondary ? button(secondary.label, secondary.url, "quiet") : ""}</p>` : ""}`;
  if (picture) return `<section class="hero hero--pic${size}"><div class="hero__head">${words}</div><div class="hero__pic"><div class="hero__spot">${picture}${tag}</div></div></section>`;
  return `<section class="hero hero--type${size}"><div class="hero__head">${words}</div>${photo ? `<div class="hero__side">${photo}${tag}</div>` : tag ? `<p class="hero__tag">${tag}</p>` : ""}</section>`;
}
