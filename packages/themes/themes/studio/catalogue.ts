import { digitalSummary, esc, jsonForScript, maxQuantity, mediaUrl, stockData, stockText } from "@shopiflare/shared";
import type { CollectionData, HomeData, PageSectionView, ProductCardView, ProductPageData, SiteContext } from "@shopiflare/shared";
import { accordion, band, collectionsSection, gallery, genericSection, hero, productRow, trustStrip, youtubeEmbed } from "./sections.ts";
import { fit, img, money, rec, str, wall } from "./ui.ts";

// ---------------------------------------------------------------------------------------------------------------------
// Home

export function homeMain(ctx: SiteContext, data: HomeData): string {
  const parts: string[] = [];
  let hasH1 = false;
  for (const s of data.sections) {
    const section: Pick<PageSectionView, "id" | "type" | "data"> = s;
    switch (s.type) {
      case "hero": parts.push(hero(ctx, section, data)); hasH1 = true; break;
      case "trust_strip": parts.push(trustStrip(section)); break;
      case "collections": parts.push(collectionsSection(ctx, section, data.collections)); break;
      case "product_row": parts.push(productRow(ctx, section, data.productRows[s.id] ?? [])); break;
      default: parts.push(genericSection(ctx, section) ?? "");
    }
  }
  return `${hasH1 ? "" : `<h1 class="sf-sr-only">${esc(ctx.store.name)}</h1>`}${parts.join("\n")}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Collection

export function sortLabel(sort: string): string {
  return ({ featured: "Featured", price_asc: "Price, low to high", price_desc: "Price, high to low", title: "Name, A to Z" } as Record<string, string>)[sort] ?? sort;
}
const SORTS = ["featured", "price_asc", "price_desc", "title"] as const;

/** `/collections/<slug>?sort=..&cursor=..` with the engine's own parameters. The default sort is left out. */
export function collectionHref(slug: string, sort: string, cursor?: string): string {
  const q: string[] = [];
  if (sort && sort !== "featured") q.push(`sort=${encodeURIComponent(sort)}`);
  if (cursor) q.push(`cursor=${encodeURIComponent(cursor)}`);
  return `/collections/${encodeURIComponent(slug)}${q.length ? `?${q.join("&")}` : ""}`;
}

function collectionProducts(ctx: SiteContext, d: CollectionData, section: Record<string, unknown>): string {
  const c = d.collection;
  const pills = d.collections.length > 1 ? `<nav class="pills" aria-label="Collections">${d.collections.map((x) => `<a class="pill" href="${esc(collectionHref(x.slug, d.sort))}"${x.slug === c.slug ? ' aria-current="page"' : ""}>${esc(x.title)} <span class="muted">${x.productCount}</span></a>`).join("")}</nav>` : "";
  const sort = `<form class="sort" method="get" action="/collections/${esc(encodeURIComponent(c.slug))}" data-sf-sort-form><label for="sort">Sort by</label><select class="field field--select" id="sort" name="sort" data-sf-autosubmit>${SORTS.map((s) => `<option value="${s}"${s === d.sort ? " selected" : ""}>${esc(sortLabel(s))}</option>`).join("")}</select><noscript><button class="btn btn--quiet" type="submit">Apply</button></noscript></form>`;
  const empty = str(section["emptyText"]) || "Nothing is listed here right now.";
  const body = d.products.length ? `${wall(ctx, d.products, { set: !d.nextCursor && d.products.length <= 12, attrs: "data-sf-grid" })}${d.nextCursor ? `<div class="more" data-sf-more><a class="btn btn--quiet" rel="next" data-sf-load-more href="${esc(collectionHref(c.slug, d.sort, d.nextCursor))}">Load more</a></div>` : ""}` : `<p class="wrap empty">${esc(empty)}</p>`;
  return `<section class="catalogue" aria-labelledby="products-h"><h2 class="sf-sr-only" id="products-h">Products</h2><div class="wrap tools">${pills}${sort}</div>${body}</section>`;
}

export function collectionMain(ctx: SiteContext, d: CollectionData): string {
  const c = d.collection;
  const picture = img(ctx, c.image, { cls: "head__img", eager: true });
  const words = `<div class="wrap fit"><h1 class="head__h"${fit(c.title)}>${esc(c.title)}</h1>${c.descriptionHtml ? `<div class="prose head__p">${c.descriptionHtml}</div>` : ""}<p class="head__n">${c.productCount} ${c.productCount === 1 ? "product" : "products"}</p></div>`;
  const head = picture ? `<header class="head head--pic"><div class="head__media">${picture}</div><div class="head__words veil--up">${words}</div></header>` : `<header class="head">${words}</header>`;
  const layout = d.layout;
  if (!layout) return `<div data-sf-collection>${head}${collectionProducts(ctx, d, {})}</div>`;
  const body = layout.map((s) => (s.type === "c_products" ? collectionProducts(ctx, d, rec(s.data)) : (genericSection(ctx, s) ?? ""))).join("\n");
  return `<div data-sf-collection>${head}${body}</div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Product

/** One value per option group, for a variant. Products with several variants and no option names get one synthetic group made of the variant titles. */
export function optionGroupsOf(d: ProductPageData): { name: string; values: string[]; valuesOf: (variantIndex: number) => string }[] {
  if (d.optionGroups.length) return d.optionGroups.map((g) => ({ name: g.name, values: g.values, valuesOf: (i: number) => d.variants[i]?.options.find((o) => o.name === g.name)?.value ?? "" }));
  if (d.variants.length > 1) return [{ name: "Option", values: d.variants.map((v) => v.title), valuesOf: (i: number) => d.variants[i]?.title ?? "" }];
  return [];
}

type Media = ProductPageData["media"][number];
/** The media the page can actually draw (a missing file or YouTube id is skipped), in order. The scripts index into this same list. */
const drawable = (ctx: SiteContext, d: ProductPageData): Media[] =>
  d.media.filter((m) => (m.kind === "video_youtube" ? !!m.youtubeId : !!mediaUrl(ctx, m)));

function pictures(ctx: SiteContext, d: ProductPageData): string {
  const media = drawable(ctx, d);
  if (!media.length) return `<div class="pdp__media"><div class="pdp__blank" aria-hidden="true"></div></div>`;
  let firstImage = true;
  // Wide screens: the first picture and every video take the whole width, the rest go two by two, and an odd one out is wide again.
  let half = 0;
  const wide = media.map((m, i) => { if (i === 0 || m.kind !== "image") { half = 0; return true; } half = 1 - half; const next = media[i + 1]; return half === 1 && (!next || next.kind !== "image"); });
  const items = media.map((m, i) => {
    const w = wide[i] ? " is-wide" : "";
    if (m.kind === "video_youtube") return `<figure class="pdp__item pdp__item--video is-wide" data-sf-media>${youtubeEmbed(ctx, m.youtubeId ?? "", m.alt || d.product.title, m.poster ?? null)}</figure>`;
    if (m.kind === "video_r2") {
      const src = mediaUrl(ctx, m);
      const poster = mediaUrl(ctx, m.poster ?? null);
      return `<figure class="pdp__item pdp__item--video is-wide" data-sf-media><video class="media-video" controls preload="none" playsinline${poster ? ` poster="${esc(poster)}"` : ""} src="${esc(src)}"><a href="${esc(src)}">Open the video</a></video></figure>`;
    }
    const html = img(ctx, m, { cls: "photo", eager: firstImage });
    firstImage = false;
    return `<figure class="pdp__item${w}" data-sf-media>${html}</figure>`;
  });
  return `<div class="pdp__media"><div class="pdp__strip${media.length > 1 ? "" : " pdp__strip--one"}" data-sf-gallery role="region" aria-label="Product images" tabindex="0">${items.join("")}</div></div>`;
}

function buyBox(ctx: SiteContext, d: ProductPageData): string {
  const p = d.product;
  const groups = optionGroupsOf(d);
  const start = Math.max(0, d.variants.findIndex((v) => v.inStock));
  const cur = d.variants[start];
  const chosen = groups.map((g) => g.valuesOf(start));
  const available = (gi: number, value: string): boolean => d.variants.some((v, vi) => v.inStock && groups.every((g, i) => (i === gi ? value : chosen[i]) === g.valuesOf(vi)));
  const pickers = groups.map((g, gi) => `<fieldset class="opt"><legend>${esc(g.name)}</legend><div class="opt__list">${g.values.map((v) => `<label class="pill pill--opt"${available(gi, v) ? "" : " data-out"}><input type="radio" name="opt-${gi}" value="${esc(v)}" data-sf-option="${gi}"${v === chosen[gi] ? " checked" : ""}><span>${esc(v)}</span></label>`).join("")}</div></fieldset>`).join("");
  const shown = drawable(ctx, d);
  const mediaIndex = (variantId: string): number => shown.findIndex((m) => m.variantId === variantId);
  const json = jsonForScript({
    variants: d.variants.map((v, vi) => ({ id: v.id, sku: v.sku, options: groups.map((g) => g.valuesOf(vi)), inStock: v.inStock, price: money(ctx, v.amountMinor), media: mediaIndex(v.id), ...stockData(v) })),
    maxQty: 10,
  });
  const crumb = p.collection ? `<nav class="crumb" aria-label="Breadcrumb"><a href="/collections/all">Shop</a><span aria-hidden="true">/</span><a href="/collections/${esc(encodeURIComponent(p.collection.slug))}">${esc(p.collection.title)}</a></nav>` : "";
  const inStock = !!cur && cur.inStock;
  // A file is not delivered: say what it is instead of how it is sent.
  const files = digitalSummary(d);
  const facts = [
    ...(d.digital?.giftCard ? [["Gift card", "The code appears after you pay. Each one is a card of its own."]] : d.digital ? [["Digital download", `${files ? `${files}. ` : ""}The download link appears after you pay.`]] : [["Delivery", ctx.policy.dispatch], ["Shipping", ctx.policy.shipping]]), ["Warranty", ctx.policy.warranty], ["Returns", ctx.policy.returns],
  ].filter(([, v]) => v);
  return `<div class="pdp__buy">${crumb}<div class="fit"><h1 class="pdp__h${p.title.length > 60 ? " pdp__h--s" : p.title.length > 32 ? " pdp__h--m" : ""}"${fit(p.title)}>${esc(p.title)}</h1></div>${p.subtitle ? `<p class="pdp__sub">${esc(p.subtitle)}</p>` : ""}${d.addons?.underTitle ?? ""}
<p class="pdp__price"><span class="tag__dot" aria-hidden="true"></span><span data-sf-price>${cur ? esc(money(ctx, cur.amountMinor)) : ""}</span></p>
${p.highlights.length ? `<ul class="pdp__highlights">${p.highlights.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>` : ""}
<div class="pdp__form">${pickers}
<div class="pdp__buyrow"><div class="qty"><label for="qty">Quantity</label><div class="qty__ctl"><button type="button" data-sf-qty-step="-1" aria-label="Decrease quantity">&minus;</button><input id="qty" type="number" min="1" max="${maxQuantity(cur)}" value="1" inputmode="numeric" data-sf-qty><button type="button" data-sf-qty-step="1" aria-label="Increase quantity">+</button></div></div>
<button class="btn btn--accent btn--wide" type="button" data-sf-add data-sf-variant-id="${esc(cur?.id ?? "")}" data-label-add="Add to cart" data-label-soldout="Sold out"${inStock ? "" : " disabled"}>${inStock ? "Add to cart" : "Sold out"}</button></div>
<p class="pdp__meta"><span data-sf-availability data-state="${inStock ? "in" : "out"}">${stockText(cur)}</span>${cur?.sku ? ` <span class="muted" data-sf-sku-wrap>&middot; SKU <span data-sf-sku>${esc(cur.sku)}</span></span>` : ""}</p>
<p class="sf-sr-only" data-sf-status role="status" aria-live="polite"></p></div>
${d.addons?.underBuy ?? ""}<noscript><p class="small muted">Adding to the cart needs JavaScript.</p></noscript>
${p.deliveryNote && !d.digital ? `<p class="pdp__note">${esc(p.deliveryNote)}</p>` : ""}
${facts.length ? `<dl class="plain-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${ctx.policy.deliveryFootnote && !d.digital ? `<p class="small muted">${esc(ctx.policy.deliveryFootnote)}</p>` : ""}` : ""}
<script type="application/json" data-sf-product-data>${json}</script></div>`;
}

function about(d: ProductPageData, id: string, title: string): string {
  const inBox = d.content.inBox.length ? `<h3 class="sub">In the box</h3><ul class="facts facts--box">${d.content.inBox.map((i) => `<li><h4>${esc(i.title)}</h4><div class="prose">${i.bodyHtml}</div></li>`).join("")}</ul>` : "";
  const more = d.content.accordion.length ? accordion(d.content.accordion) : "";
  return band(id, title, `<div class="prose prose--lede">${d.product.descriptionHtml}</div>${inBox}${more}`);
}

function specs(d: ProductPageData, s: { id: string; data: Record<string, unknown> }): string {
  if (!d.product.specs.length) return "";
  const rows = d.product.specs.map((x) => `<div><dt>${esc(x.label)}</dt><dd>${esc(x.value)}</dd></div>`).join("");
  const title = str(s.data["title"]) || "Specifications";
  if (s.data["display"] === "accordion") return band(s.id, "", `<details class="acc__item"${s.data["open"] === true ? " open" : ""}><summary>${esc(title)}</summary><dl class="specs">${rows}</dl></details>`);
  return band(s.id, title, `<dl class="specs">${rows}</dl>`);
}

function related(ctx: SiteContext, cards: ProductCardView[], id: string, title: string): string {
  return cards.length ? gallery(id, title, wall(ctx, cards.slice(0, 4), { set: true })) : "";
}

export function productMain(ctx: SiteContext, d: ProductPageData): string {
  const layout: PageSectionView[] = d.layout ?? [
    { id: "about", type: "p_about", data: {} }, { id: "specs", type: "p_specs", data: {} }, { id: "questions", type: "p_questions", data: {} }, { id: "related", type: "p_related", data: {} },
  ];
  const sections = layout.map((s) => {
    const data = rec(s.data);
    switch (s.type) {
      case "p_about": return about(d, s.id, str(data["title"]) || "About this product");
      case "p_specs": return specs(d, { id: s.id, data });
      case "p_questions": return d.content.faq.length ? band(s.id, str(data["title"]) || "Questions", accordion(d.content.faq)) : "";
      case "p_related": return related(ctx, (d.relatedBySection?.[s.id] ?? d.related), s.id, str(data["title"]) || "You may also like");
      default: return genericSection(ctx, s) ?? "";
    }
  });
  return `<article class="pdp"><div class="pdp__grid" data-sf-product>${pictures(ctx, d)}${buyBox(ctx, d)}</div>${sections.join("\n")}${d.addons?.sections ?? ""}</article>`;
}

