import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkTheme, conformanceContext, contrastRatio, renderFixture, themeStyleTag, validateThemeSettings } from "@shopiflare/shared";
import type { CollectionSummary, HomeSection, OrderPublicView, ProductCardView, SiteContext } from "@shopiflare/shared";
import { describe, expect, it } from "vitest";
import studio from "../themes/studio/index.ts";
import { fit, spans } from "../themes/studio/ui.ts";

// Studio-specific behaviour. The generic conformance (escaping, claims, SEO, contrast defaults) is in bundled.test.ts.
const m = studio.manifest!;
const defaults = Object.fromEntries(m.settings.map((s) => [s.key, s.default]));
const ctx = (over: Partial<SiteContext> = {}): SiteContext => ({ ...conformanceContext(studio), ...over });
const pic = { r2Key: "fixture/a.jpg", externalUrl: null, alt: "Alt text", width: null, height: null };
const card = (n: string, over: Partial<ProductCardView> = {}): ProductCardView => ({ id: n, slug: `item-${n}`, title: `Item ${n}`, subtitle: null, fromAmountMinor: 1999, inStock: true, image: pic, badge: null, quickAddVariantId: `var_${n}`, ...over });
const cat = (slug: string, image: typeof pic | null): CollectionSummary => ({ slug, title: slug, descriptionHtml: null, image, productCount: 1 });
const meta = { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] };
const home = (sections: HomeSection[], rows: Record<string, ProductCardView[]> = {}, collections = [cat("all", pic)], c = ctx()): string => studio.home(c, { meta, sections, productRows: rows, collections });
const hero = (data: Record<string, unknown>): HomeSection => ({ id: "h", type: "hero", data: { headline: "After hours", primaryCta: { label: "Shop now", url: "/collections/all" }, ...data } });
const css = (): string => { const d = fileURLToPath(new URL("../themes/studio/public/css-src/", import.meta.url)); return readdirSync(d).sort().map((f) => readFileSync(d + f, "utf8")).join("\n"); };

describe("Studio: home", () => {
  it("renders every section type the engine has", () => {
    const html = home([
      hero({ body: "Hero body", image: pic }),
      { id: "t", type: "trust_strip", data: { title: "Trust title", items: [{ label: "Fact one" }] } },
      { id: "c", type: "collections", data: { title: "Browse" } },
      { id: "p", type: "product_row", data: { title: "Row title", ctaLabel: "See all", ctaUrl: "/collections/all" } },
      { id: "d", type: "delivery_steps", data: { title: "How it works", steps: [{ title: "Step A", body: "Body A" }] } },
      { id: "f", type: "feature", data: { title: "Half title", bodyHtml: "<p>Half body</p>", layout: "media_left", image: pic } },
      { id: "f1", type: "feature", data: { title: "Band title", layout: "band", height: "tall", focus: "top", image: pic } },
      { id: "f2", type: "feature", data: { title: "Cards title", items: [{ title: "Card one", body: "x", url: "/a", linkLabel: "Read it" }] } },
      { id: "f3", type: "feature", data: { title: "Video title", youtubeId: "dQw4w9WgXcQ", layout: "band" } },
      { id: "e", type: "email_signup", data: { title: "Signup title", button: "Join" } },
      { id: "q", type: "faq", data: { title: "FAQ title", items: [{ question: "Q one?", answerHtml: "<p>A one</p>" }] } },
      { id: "x", type: "text", data: { title: "Text title", bodyHtml: "<p>Text body</p>", quote: "A quote", note: "A note" } },
      { id: "hd", type: "header", data: { title: "Header title", bodyHtml: "<p>Header body</p>" } },
    ], { p: [card("1"), card("2")] });
    for (const needle of ["After hours", "Hero body", "Shop now", "Fact one", "Browse", "Row title", "See all", "Item 1", "Step A", "Half title", "Half body", "Band title", "show--tall show--top", "Card one", "Read it", "Signup title", "Q one?", "A one", "Text title", "A quote", "A note", "Header title", "Header body"]) expect(html, needle).toContain(needle);
    expect(html).toContain('data-sf-youtube="dQw4w9WgXcQ"');
    expect(html).not.toMatch(/<iframe/);
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it("draws nothing for sections without content, and still has one h1", () => {
    const out = home([{ id: "p", type: "product_row", data: {} }, { id: "f", type: "faq", data: { items: [] } }, { id: "d", type: "delivery_steps", data: {} }, { id: "t", type: "trust_strip", data: { items: [] } }]);
    expect(out).not.toMatch(/class="(acc|steps|trust|wall)/);
    expect(out.match(/<h1[\s>]/g)).toHaveLength(1);
  });

  it("the price tag on the picture is the featured product with its live price, and is absent without one", () => {
    const withTag = home([hero({ image: pic, priceTag: { product: "item-1", label: "The lamp" } })], { h: [card("1")] });
    expect(withTag).toMatch(/<a class="tag tag--hero" href="\/products\/item-1">.*The lamp.*T\$19\.99/);
    expect(home([hero({ image: pic })])).not.toContain("tag--hero");
  });

  it("the label turns to the other side when the subject is on the right", () => {
    const c = ctx({ themeSettings: { ...defaults, focus: "right" } });
    expect(home([hero({ image: pic })], { h: [card("1")] }, [], c)).toContain("tag--flip");
  });

  it("without a picture: the featured product's photograph, or only words", () => {
    const side = home([hero({})], { h: [card("1")] });
    expect(side).toContain("hero--type");
    expect(side).toContain('class="hero__side"><img');
    const words = home([hero({})]);
    expect(words).toContain("hero--type");
    expect(words).not.toMatch(/hero__side|hero__pic/);
  });

  it("categories without any picture become a list of names", () => {
    const section: HomeSection = { id: "c", type: "collections", data: { title: "Browse" } };
    expect(home([section], {}, [cat("a", null), cat("b", null)])).toContain('<ul class="names">');
    expect(home([section], {}, [cat("a", pic), cat("b", null)])).toContain('class="cats');
  });

  it("escapes text and keeps unsafe link schemes out", () => {
    const out = home([hero({ headline: "<script>x</script>", primaryCta: { label: "Go", url: "javascript:alert(1)" } })]);
    expect(out).not.toContain("<script>x</script>");
    expect(out).not.toContain("javascript:");
  });
});

describe("Studio: walls and headlines", () => {
  it("fills every row of a wall for any number of tiles", () => {
    for (let n = 1; n <= 24; n++) {
      const s = spans(n);
      expect(s, String(n)).toHaveLength(n);
      let row = 0;
      for (const w of s) { row += w; expect(row, String(n)).toBeLessThanOrEqual(12); if (row === 12) row = 0; }
      expect(row, String(n)).toBe(0);
    }
  });
  it("the size hint is a plain number whatever the text is", () => {
    for (const t of ["", "After hours", 'x"onload="y', "W".repeat(300), "\u{1F600}"]) expect(fit(t)).toMatch(/^ style="--n:\d+\.\d\d"$/);
  });
  it("a sold-out card says so and has no add button", () => {
    const html = home([{ id: "p", type: "product_row", data: { title: "Row" } }], { p: [card("1", { inStock: false, quickAddVariantId: null })] });
    expect(html).toContain("Sold out");
    expect(html).not.toContain("data-sf-add-variant");
  });
});

describe("Studio: orders", () => {
  const order = (over: Partial<OrderPublicView> = {}): OrderPublicView => ({
    number: 1, reference: "EX-1", token: "tok", createdAt: "2026-01-01T00:00:00Z", currency: "XTS", subtotalMinor: 500, totalMinor: 500, customerFirstName: "Sam", shipTo: { city: "Leeds", country: "GB" },
    items: [{ title: "Guide", variantTitle: "Default", quantity: 1, unitPriceMinor: 500, image: null }], fulfillment: "unfulfilled",
    timeline: [{ key: "paid", label: "Paid step", done: true, current: true, at: null }], tracking: { number: "TRACK1", carrier: null, url: null }, ...over,
  });
  const pages = (o: OrderPublicView): string[] => [studio.confirmation(ctx(), { meta, order: o, state: "paid" }), studio.trackResult(ctx(), { meta, order: o })];

  it("lists the files with name, size and link, or the note when there is no link", () => {
    for (const html of pages(order({ downloads: [{ name: "guide<1>.pdf", sizeBytes: 4_812_330, url: "/x/f?t=a&b", note: null }, { name: "old.zip", sizeBytes: 812, url: null, note: "This link has run out." }] }))) {
      expect(html).toContain("Your files");
      expect(html).toContain("guide&lt;1&gt;.pdf");
      expect(html).toContain("4.6 MB");
      expect(html).toContain('href="/x/f?t=a&amp;b"');
      expect(html).toContain("This link has run out.");
      expect(html.match(/>Download<\/a>/g)).toHaveLength(1);
    }
  });
  it("an order of files only has no address, parcel steps or tracking; a posted order has them and no files", () => {
    for (const html of pages(order({ digitalOnly: true }))) expect(html).not.toMatch(/Leeds|Paid step|TRACK1/);
    for (const html of pages(order())) { expect(html).toContain("Leeds"); expect(html).toContain("Paid step"); expect(html).toContain("TRACK1"); expect(html).not.toContain("Your files"); }
  });
});

describe("Studio: colours and type", () => {
  it("defaults pass; low contrast is refused; text on the page needs 7:1", () => {
    expect(validateThemeSettings(m, {}).problems).toEqual([]);
    expect(validateThemeSettings(m, { accent: "#0c3b2d" }).problems.join(" ")).toMatch(/hard to read/);
    expect(validateThemeSettings(m, { text: "#9fb0a2" }).problems.join(" ")).toMatch(/at least 7:1/);
  });

  it("a light palette is accepted, and turns the error red round", () => {
    const light = { background: "#ffffff", text: "#1d1a16", muted: "#5d574e", surface: "#f1ece4", accent: "#1f4fd8", onAccent: "#ffffff" };
    expect(validateThemeSettings(m, light).problems).toEqual([]);
    expect(home([], {}, [], ctx({ themeSettings: { ...defaults, ...light } }))).toContain('<html lang="en" class="is-light">');
    expect(home([])).toContain('<html lang="en">');
  });

  it("words on the 88% veil reach 4.5:1 over a white and over a black photograph, at the lowest contrast the theme accepts", () => {
    expect(css()).toContain("--veil: color-mix(in srgb, var(--bg) 88%, transparent)");
    const hex = (n: number[]): string => `#${n.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;
    const rgb = (h: string): number[] => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
    // the defaults, and pairs that sit just above 7:1 on dark, light and coloured pages
    const pairs = [[defaults["text"]!, defaults["background"]!], ["#9b9b9b", "#0a0a0a"], ["#595959", "#ffffff"], ["#ffffff", "#595959"], ["#ffffff", "#8a1c5c"], ["#5a1030", "#f3c9b8"]];
    for (const [fg, bg] of pairs) {
      expect(contrastRatio(fg!, bg!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(7);
      for (const photo of [0, 255]) expect(contrastRatio(fg!, hex(rgb(bg!).map((c) => c * 0.88 + photo * 0.12))), `${fg} on ${bg} over ${photo}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("every setting reaches the stylesheet", () => {
    const tag = themeStyleTag(m, defaults); const sheet = css();
    for (const name of [...tag.matchAll(/(--set-[a-z-]+):/g)].map((x) => x[1]!)) expect(sheet, name).toContain(`var(${name}`);
  });

  it("serves its own font with the licence beside it, and does not ask for it when a device typeface is picked", () => {
    const pub = fileURLToPath(new URL("../themes/studio/public/", import.meta.url));
    expect(existsSync(`${pub}funnel-display.woff2`)).toBe(true);
    expect(readFileSync(`${pub}funnel-display-OFL.txt`, "utf8")).toContain("SIL Open Font License, Version 1.1");
    expect(renderFixture(studio, "home")).toContain('<link rel="preload" href="/s/themes/studio/funnel-display.woff2" as="font"');
    expect(home([], {}, [], ctx({ themeSettings: { ...defaults, font: "serif" } }))).not.toContain("funnel-display.woff2");
    expect(css()).not.toMatch(/https?:/);
  });

  it("moves only for people who point at something and have not asked for less motion", () => {
    const sheet = css().replace(/@media \(hover: hover\) and \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/, "");
    expect(sheet).not.toMatch(/transition:|animation:|@keyframes/);
  });

  it("passes the full checker including the shared-script contract", () => {
    expect(checkTheme(studio, { storefrontScripts: true })).toEqual([]);
  });
});
