import { esc, mediaUrl } from "@shopiflare/shared";
import type { CollectionSummary, HomeData, PageSectionView, ProductCardView, SiteContext } from "@shopiflare/shared";
import { button, cta, grid, href, icons, img, lines, list, mediaRef, price, rec, str } from "./ui.ts";

// Sections shared by the home page, product pages, collection pages and designed pages. A band is a heading centred above its content.
// Bands with a ground colour (oat, sage, clay, cocoa) are soft rounded panels inset from the page edge, not full-width stripes, which is
// what gives Warm its rhythm. The engine's `kicker` fields and the "level" labels are not drawn: the heading says what the section is.
// Text that is a claim comes only from the section's own data (the owner's words) or ctx.policy.

type Section = Pick<PageSectionView, "id" | "type" | "data">;

const heading = (title: string, id: string): string => (title ? `<h2 class="sec__h" id="${esc(id)}-h">${esc(title)}</h2>` : "");
const labelled = (title: string, id: string): string => (title ? ` aria-labelledby="${esc(id)}-h"` : "");

type Tone = "plain" | "surface" | "tint" | "accent" | "ink";

/** A band: optional centred heading, `body` below it. `tone` picks the ground. */
export function band(id: string, title: string, body: string, opts: { cls?: string; tone?: Tone; head?: string } = {}): string {
  const tone = opts.tone ?? "plain";
  return `<section class="sec sec--${tone}${opts.cls ? ` ${opts.cls}` : ""}"${labelled(title, id)}><div class="wrap"><div class="sec__head">${heading(title, id)}${opts.head ?? ""}</div><div class="sec__body">${body}</div></div></section>`;
}

/** The engine's feature tones are game-flavoured colour names. They map to Warm's grounds: oat, sage, clay and cocoa. */
const toneOf = (t: unknown): Tone => {
  switch (t) {
    case "red": return "accent";
    case "yellow": case "cream": return "surface";
    case "cyan": return "tint";
    case "ink": return "ink";
    default: return "plain";
  }
};

function ctaLink(v: unknown, kind: "primary" | "quiet" = "primary"): string {
  const c = cta(v);
  return c ? `<p class="sec__cta">${button(c.label, c.url, kind)}</p>` : "";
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
  return `<ul class="facts facts--cards">${items.map((i) => {
    const url = str(i["url"]);
    const title = esc(str(i["title"]));
    const body = str(i["body"]) ? `<p>${esc(str(i["body"]))}</p>` : "";
    const more = url && str(i["linkLabel"]) ? `<p><a href="${esc(href(url))}">${esc(str(i["linkLabel"]))}</a></p>` : "";
    return `<li><h3>${title}</h3>${body}${more}</li>`;
  }).join("")}</ul>`;
}

function feature(ctx: SiteContext, s: Section): string {
  const d = s.data;
  const title = str(d["title"]);
  const bodyHtml = str(d["bodyHtml"]);
  const quote = str(d["quote"]);
  const items = list(d["items"]);
  const hasVideo = !!(mediaRef(d["videoFile"]) || youtubeId(d));
  const layout = str(d["layout"]) || (hasVideo ? "band" : items.length ? "cards" : "text");
  const text = `${quote ? `<blockquote class="quote"><p>${esc(quote)}</p></blockquote>` : ""}${bodyHtml ? `<div class="prose">${bodyHtml}</div>` : ""}${ctaLink(d["cta"])}`;
  if (layout === "cards") return band(s.id, title, items.length ? cards(items) : text, { tone: toneOf(d["cardsTone"]) });
  if (layout === "text") return band(s.id, title, text, { tone: toneOf(d["tone"]) });
  const media = videoOrImage(ctx, d, title);
  // No usable picture (none chosen, or its file is missing): say it in words, in a plain band, rather than leave a blank frame.
  if (!media) return band(s.id, title, text, { tone: toneOf(d["tone"]) });
  if (layout === "band") return `<section class="sec sec--plain"${labelled(title, s.id)}><div class="wrap"><div class="band-media">${media}</div>${title || text ? `<div class="band-copy"><div class="sec__head">${heading(title, s.id)}</div><div class="sec__body">${text}</div></div>` : ""}</div></section>`;
  // media_left / media_right
  const left = layout === "media_left";
  const first = d["mobileOrder"] === "text_first";
  return `<section class="sec sec--${toneOf(d["tone"])}"${labelled(title, s.id)}><div class="wrap split${left ? "" : " split--rev"}${first ? " split--text-first" : ""}"><div class="split__media">${media}</div><div class="split__text">${heading(title, s.id)}${text}</div></div></section>`;
}

function faq(s: Section): string {
  const items = list(s.data["items"]);
  if (!items.length) return "";
  return band(s.id, str(s.data["title"]), `<div class="acc">${items.map((i) => `<details class="acc__item"><summary>${esc(str(i["question"]))}</summary><div class="prose">${str(i["answerHtml"]) || `<p>${esc(str(i["answer"]))}</p>`}</div></details>`).join("")}</div>`);
}

function steps(s: Section): string {
  const items = list(s.data["steps"]);
  if (!items.length) return "";
  return band(s.id, str(s.data["title"]), `<ol class="steps">${items.map((i) => `<li><h3>${esc(str(i["title"]))}</h3>${str(i["body"]) ? `<p>${esc(str(i["body"]))}</p>` : ""}</li>`).join("")}</ol>`, { tone: "surface" });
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
  return band(s.id, str(d["title"]), `${str(d["body"]) ? `<p class="lede">${esc(str(d["body"]))}</p>` : ""}${form}`, { tone: "tint", cls: "sec--signup" });
}

function header(s: Section): string {
  const d = s.data;
  const body = str(d["bodyHtml"]);
  return band(s.id, str(d["title"]), body ? `<div class="prose">${body}</div>` : "", { cls: "sec--intro" });
}

function textSection(s: Section): string {
  const d = s.data;
  const items = list(d["items"]);
  const quote = str(d["quote"]);
  const body = str(d["bodyHtml"]);
  const note = str(d["note"]);
  const inner = `${quote ? `<blockquote class="quote"><p>${esc(quote)}</p></blockquote>` : ""}${body ? `<div class="prose">${body}</div>` : ""}${items.length ? cards(items) : ""}${ctaLink(d["cta"])}${note ? `<p class="muted small">${esc(note)}</p>` : ""}`;
  return band(s.id, str(d["title"]), inner, { tone: d["tone"] === "red" ? "accent" : "plain", cls: quote && !body && !items.length ? "sec--quote" : "" });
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
  const more = cta({ label: str(d["ctaLabel"]), url: str(d["ctaUrl"]) });
  const feat = d["layout"] === "feature" || (d["layout"] !== "compact" && cardsIn.length <= 2);
  return band(s.id, str(d["title"]), `${grid(ctx, cardsIn, feat ? "grid grid--feature" : "grid")}${more ? `<p class="sec__more">${button(more.label, more.url, "quiet")}</p>` : ""}`);
}

export function collectionsSection(ctx: SiteContext, s: Section, all: CollectionSummary[]): string {
  if (!all.length) return "";
  const items = all.map((c) => `<li class="tile"><div class="tile__media">${img(ctx, c.image, { cls: "tile__img" }) || '<span class="tile__blank" aria-hidden="true"></span>'}</div><h3 class="tile__title"><a class="tile__link" href="/collections/${esc(encodeURIComponent(c.slug))}">${esc(c.title)}</a></h3><p class="tile__n">${c.productCount} ${c.productCount === 1 ? "product" : "products"}</p></li>`).join("");
  return band(s.id, str(s.data["title"]), `<ul class="tiles">${items}</ul>`, { tone: "tint", cls: "sec--tiles" });
}

export function trustStrip(s: Section): string {
  const items = list(s.data["items"]).map((i) => str(i["label"])).filter(Boolean);
  if (!items.length) return "";
  const title = str(s.data["title"]);
  return `<section class="trust"${title ? ' aria-label="' + esc(title) + '"' : ""}><div class="wrap"><ul class="trust__list">${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div></section>`;
}

export function hero(ctx: SiteContext, s: Section, data: HomeData): string {
  const d = s.data;
  const headline = str(d["headline"]);
  const body = str(d["body"]);
  const image = mediaRef(d["image"]) ?? mediaRef(d["backgroundImage"]);
  const primary = cta(d["primaryCta"]); const secondary = cta(d["secondaryCta"]);
  const featured = (data.productRows[s.id] ?? [])[0];
  const tag = featured ? `<p class="hero__tag"><a href="/products/${esc(encodeURIComponent(featured.slug))}">${esc(str(rec(d["priceTag"])["label"]) || featured.title)}</a> ${price(ctx, featured.fromAmountMinor)}</p>` : "";
  const photo = image ? img(ctx, image, { cls: "hero__img", eager: true }) : "";
  return `<section class="hero"><div class="wrap"><div class="hero__panel${photo ? "" : " hero__panel--solo"}"><div class="hero__text"><h1 class="hero__h">${lines(headline)}</h1>${body ? `<p class="hero__p">${esc(body)}</p>` : ""}
${primary || secondary ? `<p class="hero__cta">${primary ? button(primary.label, primary.url) : ""}${secondary ? button(secondary.label, secondary.url, "quiet") : ""}</p>` : ""}${tag}</div>
${photo ? `<div class="hero__media">${photo}</div>` : ""}</div></div></section>`;
}
