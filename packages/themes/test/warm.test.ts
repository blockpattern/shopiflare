import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STOREFRONT_HOOKS, checkTheme, conformanceContext, renderFixture, themeStyleTag, validateThemeSettings } from "@shopiflare/shared";
import type { HomeData, HomeSection, ProductCardView, SiteContext } from "@shopiflare/shared";
import { describe, expect, it } from "vitest";
import warm from "../themes/warm/index.ts";

// Warm-specific behaviour. The generic conformance (escaping, claims, SEO, contrast defaults) is in bundled.test.ts.
const ctx = (probe = "", over: Partial<SiteContext> = {}): SiteContext => ({ ...conformanceContext(warm, {}, probe), ...over });
const img = { r2Key: "fixture/a.jpg", externalUrl: null, alt: "Alt text", width: null, height: null };
const card = (n: string): ProductCardView => ({ id: n, slug: `item-${n}`, title: `Item ${n}`, subtitle: null, fromAmountMinor: 1999, inStock: true, image: img, badge: null, quickAddVariantId: `var_${n}` });

const SECTIONS: HomeSection[] = [
  { id: "h", type: "hero", data: { headline: "A friendly shop\nfor tidy desks", body: "Hero body", primaryCta: { label: "Shop all", url: "/collections/all" }, secondaryCta: { label: "Desk", url: "/collections/desk" }, image: img } },
  { id: "t", type: "trust_strip", data: { title: "Trust title", items: [{ label: "Fact one" }, { label: "Fact two" }] } },
  { id: "c", type: "collections", data: { title: "Browse" } },
  { id: "p", type: "product_row", data: { title: "Row title", collection: "all", limit: 4, ctaLabel: "See all", ctaUrl: "/collections/all" } },
  { id: "d", type: "delivery_steps", data: { title: "How it works", steps: [{ title: "Step A", body: "Body A" }, { title: "Step B" }] } },
  { id: "f", type: "feature", data: { title: "Feature title", bodyHtml: "<p>Feature body</p>", layout: "media_left", image: img } },
  { id: "f2", type: "feature", data: { title: "Cards title", items: [{ title: "Card one", body: "x" }] } },
  { id: "f3", type: "feature", data: { title: "Video title", youtubeId: "dQw4w9WgXcQ", layout: "band" } },
  { id: "e", type: "email_signup", data: { title: "Signup title", body: "Signup body", button: "Join" } },
  { id: "q", type: "faq", data: { title: "FAQ title", items: [{ question: "Q one?", answerHtml: "<p>A one</p>" }] } },
  { id: "x", type: "text", data: { title: "Text title", bodyHtml: "<p>Text body</p>", quote: "A quote" } },
  { id: "hd", type: "header", data: { title: "Header title", bodyHtml: "<p>Header body</p>" } },
];

const home = (sections: HomeSection[], c = ctx()): string => {
  const data: HomeData = { meta: { title: "Home", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections, productRows: { p: [card("1"), card("2")], h: [card("1")] }, collections: [{ slug: "all", title: "All", descriptionHtml: null, image: img, productCount: 3 }] };
  return warm.home(c, data);
};

describe("Warm: home sections", () => {
  const html = home(SECTIONS);

  it("renders every section type", () => {
    for (const needle of ["A friendly shop", "Hero body", "Shop all", "Fact one", "Browse", "Row title", "Item 1", "Step A", "Feature title", "Feature body", "Card one", "Signup title", "Q one?", "A one", "Text title", "A quote", "Header title", "Header body"]) {
      expect(html, needle).toContain(needle);
    }
    expect(html).toContain('data-sf-youtube="dQw4w9WgXcQ"'); // click-to-load video
    expect(html).not.toMatch(/<iframe/); // nothing is loaded from YouTube until a click
    expect(html).toContain("data-sf-signup-form");
  });

  it("covers every section type the engine defines", () => {
    const types: HomeSection["type"][] = ["hero", "header", "trust_strip", "collections", "product_row", "delivery_steps", "feature", "email_signup", "faq", "text"];
    for (const t of types) expect(SECTIONS.some((s) => s.type === t), t).toBe(true);
  });

  it("has exactly one h1 whether or not there is a hero, and the hero image loads eagerly", () => {
    expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
    expect(home([SECTIONS[2]!]).match(/<h1[\s>]/g)).toHaveLength(1);
    expect(html).toMatch(/<img[^>]*class="hero__img"[^>]*>/);
    expect(html.match(/<img\b[^>]*\bloading="eager"[^>]*>/g)?.length ?? 0).toBeLessThanOrEqual(2);
  });

  it("does not render the engine's marketing kickers, labels or empty-state titles", () => {
    const withKickers = home(SECTIONS.map((s) => ({ ...s, data: { ...s.data, kicker: "LEVEL SELECT", label: "QUEST LOG", emptyTitle: "NO LOOT HERE YET" } })));
    expect(withKickers).not.toMatch(/LEVEL SELECT|QUEST LOG|NO LOOT/);
  });

  it("trust strip shows its facts but uses the title only as a label for assistive tech", () => {
    expect(html).toMatch(/<section class="trust" aria-label="Trust title">/);
    expect(html).not.toMatch(/>Trust title</);
  });

  it("renders sections with no content as nothing rather than an empty box", () => {
    const out = home([{ id: "p", type: "product_row", data: {} }, { id: "f", type: "faq", data: { items: [] } }, { id: "d", type: "delivery_steps", data: { steps: [] } }, { id: "t", type: "trust_strip", data: { items: [] } }] as HomeSection[]);
    expect(out).not.toMatch(/class="acc"|class="steps"|class="trust"/);
  });

  it("escapes text from the engine and keeps unsafe link schemes out of buttons", () => {
    const out = home([{ id: "h", type: "hero", data: { headline: "<script>x</script>", primaryCta: { label: "Go", url: "javascript:alert(1)" } } }]);
    expect(out).not.toContain("<script>x</script>");
    expect(out).not.toContain("javascript:");
  });
});

describe("Warm: page layouts", () => {
  it("product: gallery, buy box, options, JSON for the script, policy facts straight from ctx.policy", () => {
    const html = renderFixture(warm, "product");
    expect(html).toContain("data-sf-gallery");
    expect(html).toContain("data-sf-add");
    expect(html).toMatch(/data-sf-option="0"/);
    for (const p of ["POLICY-DISPATCH-TEXT", "POLICY-WARRANTY-TEXT", "POLICY-RETURNS-TEXT", "POLICY-SHIPPING-TEXT"]) expect(html, p).toContain(p);
    const json = /<script type="application\/json" data-sf-product-data>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const data = JSON.parse(json) as { variants: { id: string; price: string; inStock: boolean; options: string[] }[]; maxQty: number };
    expect(data.variants.map((v) => v.id)).toEqual(["var_1", "var_2"]);
    expect(data.variants[0]!.price).toBe("T$1,234.56"); // formatted by the Worker's formatMoney, the script computes no money
    expect(data.variants[1]!.inStock).toBe(false);
  });

  it("product JSON cannot break out of its script tag", () => {
    const html = renderFixture(warm, "product", {}, "</script><b>x</b>");
    expect(html).not.toContain("</script><b>");
  });

  it("collection: grid, sort, load-more link carrying the engine's cursor and sort", () => {
    const html = renderFixture(warm, "collection");
    expect(html).toContain("data-sf-collection");
    expect(html).toContain("data-sf-grid");
    expect(html).toMatch(/data-sf-load-more[^>]*href="\/collections\/all\?cursor=cursor"|href="\/collections\/all\?cursor=cursor"[^>]*data-sf-load-more/);
    for (const v of ["featured", "price_asc", "price_desc", "title"]) expect(html).toContain(`value="${v}"`);
  });

  it("checkout carries the publishable key and support address for the script, and no secrets", () => {
    const html = renderFixture(warm, "checkout");
    expect(html).toContain('data-sf-pk="pk_test_fixture0000000000"');
    expect(html).toContain('data-sf-support="help@shop.example"');
    expect(html).not.toMatch(/sk_(test|live)_/);
  });

  it("track and contact are real forms that post without JavaScript", () => {
    expect(renderFixture(warm, "trackForm")).toMatch(/<form[^>]*method="post"[^>]*action="\/track"|<form[^>]*action="\/track"[^>]*method="post"/);
    expect(renderFixture(warm, "contact")).toMatch(/<form[^>]*action="\/contact"/);
  });

  it("every page has a skip link to the main landmark, a live region, and a noscript note", () => {
    for (const name of ["home", "collection", "product", "checkout", "confirmation", "trackForm", "trackResult", "contact", "page", "notFound"] as const) {
      const html = renderFixture(warm, name);
      expect(html, name).toMatch(/<a class="skip" href="#main">/);
      expect(html, name).toMatch(/<main[^>]*id="main"/);
      expect(html, name).toContain("data-sf-live");
      expect(html, name).toContain("<noscript>");
    }
  });

  it("loads fonts only from the device: no web-font or third-party requests", () => {
    for (const name of ["home", "product", "checkout"] as const) {
      const html = renderFixture(warm, name);
      expect(html).not.toMatch(/fonts\.(googleapis|gstatic)|@font-face/);
      expect(html).toContain("/s/themes/warm/theme.css");
      expect(html).toContain("/s/themes/_shared/shared.css");
    }
  });

  it("shows the outside-markets notice only when the visitor is outside them", () => {
    const inside = warm.home(ctx(), { meta: { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections: [], productRows: {}, collections: [] });
    const outside = warm.home(ctx("", { outsideMarkets: true, visitorCountry: "FR" }), { meta: { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections: [], productRows: {}, collections: [] });
    expect(outside.length).toBeGreaterThan(inside.length);
    expect(outside).toContain("We do not ship to your country yet.");
    expect(inside).not.toContain("We do not ship to your country yet.");
  });
});

describe("Warm: settings", () => {
  const m = warm.manifest!;
  const style = (values: Record<string, string>): string => themeStyleTag(m, { ...Object.fromEntries(m.settings.map((s) => [s.key, s.default])), ...values });

  it("every setting reaches the page as a CSS variable", () => {
    const base = style({});
    expect(base).toContain("--set-accent:#9f4526");
    expect(style({ accent: "#7a1f1f" })).toContain("--set-accent:#7a1f1f");
    expect(style({ background: "#fafafa" })).toContain("--set-background:#fafafa");
    expect(style({ surface: "#eeeeee" })).toContain("--set-surface:#eeeeee");
    expect(style({ tint: "#e6eedd" })).toContain("--set-tint:#e6eedd");
    expect(style({ text: "#000000" })).toContain("--set-text:#000000");
    expect(style({ muted: "#444444" })).toContain("--set-muted:#444444");
    expect(style({ onAccent: "#fefefe" })).toContain("--set-on-accent:#fefefe");
    expect(base).toMatch(/--set-font:[^;]*Georgia/);
    expect(style({ font: "sans" })).toMatch(/--set-font:ui-rounded[^;]*system-ui/);
    expect(base).toContain("--set-radius:20px");
    expect(style({ radius: "gentle" })).toContain("--set-radius:12px");
    expect(style({ radius: "round" })).toContain("--set-radius:30px");
    expect(base).toContain("--set-image-frame:1");
    expect(style({ imageFrame: "plain" })).toContain("--set-image-frame:0");
    expect(base).toContain("--set-section-tint:1");
    expect(style({ sectionTint: "off" })).toContain("--set-section-tint:0");
  });

  it("a rendered page carries the style tag for the chosen values", () => {
    const c = ctx("", { themeSettings: { ...Object.fromEntries(m.settings.map((s) => [s.key, s.default])), accent: "#7a1f1f" } });
    const html = warm.home(c, { meta: { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections: [], productRows: {}, collections: [] });
    expect(html).toContain("--set-accent:#7a1f1f");
  });

  it("defaults pass the contrast rules, and a low-contrast accent is refused", () => {
    expect(validateThemeSettings(m, {}).problems).toEqual([]);
    expect(validateThemeSettings(m, { accent: "#ffffff" }).problems.join(" ")).toMatch(/hard to read/);
    expect(validateThemeSettings(m, { accent: "#dddddd" }).problems.length).toBeGreaterThan(0);
    // muted text on the sage panel is where warm palettes usually fail
    expect(validateThemeSettings(m, { muted: "#9a8878" }).problems.join(" ")).toMatch(/Secondary text colour on Second panel background/);
    expect(validateThemeSettings(m, { tint: "#9fb08a" }).problems.length).toBeGreaterThan(0);
    expect(validateThemeSettings(m, { text: "#ffffff" }).problems.length).toBeGreaterThan(0);
  });

  it("a dark palette that keeps contrast is accepted", () => {
    expect(validateThemeSettings(m, { background: "#1f1712", surface: "#2c2119", tint: "#25301f", text: "#f5ebdd", muted: "#cdbba6", accent: "#e8a57f", onAccent: "#2a1408" }).problems).toEqual([]);
  });

  it("covers every text/background pairing with a contrast rule", () => {
    const pairs = (m.contrast ?? []).map((p) => `${p.fg}/${p.bg}`);
    for (const p of ["text/background", "text/surface", "text/tint", "muted/background", "muted/surface", "muted/tint", "accent/background", "accent/surface", "accent/tint", "onAccent/accent", "accent/onAccent", "background/text"]) expect(pairs).toContain(p);
  });

  it("passes the full checker including the shared-script contract", () => {
    expect(checkTheme(warm, { storefrontScripts: true })).toEqual([]);
  });
});

describe("DOM contract constants", () => {
  it("the checker's hook list only names attributes the scripts define", async () => {
    // @ts-expect-error plain browser JavaScript with no declarations
    const { ATTR } = (await import("../shared/public/js/contract.js")) as { ATTR: Record<string, string> };
    const known = new Set(Object.values(ATTR));
    for (const attr of [...STOREFRONT_HOOKS.all, ...Object.values(STOREFRONT_HOOKS.byPage).flat()]) expect(known.has(attr as string), attr).toBe(true);
  });
});


describe("Warm: look, not claims", () => {
  const SIX = ["home", "collection", "product", "checkout", "confirmation", "trackForm", "trackResult", "contact", "page", "notFound"] as const;

  it("writes no story or promise of its own on any page", () => {
    for (const name of SIX) {
      const text = renderFixture(warm, name).replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, "");
      expect(text, name).not.toMatch(/handmade|hand-made|handcrafted|family[- ]run|our story|since \d{4}|made with love|only \d+ left|selling fast|best[- ]seller|sale\b|% off|free shipping|money[- ]back|guarantee/i);
    }
  });

  it("the quick-add button is a labelled round control carrying the contract hook", () => {
    const html = home(SECTIONS);
    expect(html).toMatch(/<button class="card__add" type="button" data-sf-add-variant="var_1" aria-label="Add Item 1 to cart">/);
  });

  it("maps the engine's colour tones to Warm's grounds", () => {
    const tone = (t: string): string => home([{ id: "f", type: "feature", data: { title: "T", bodyHtml: "<p>b</p>", layout: "text", tone: t } }]);
    expect(tone("red")).toContain("sec--accent");
    expect(tone("yellow")).toContain("sec--surface");
    expect(tone("cyan")).toContain("sec--tint");
    expect(tone("ink")).toContain("sec--ink");
    expect(tone("white")).toContain("sec--plain");
  });

  it("a media feature whose picture is missing becomes a text band, not an empty frame", () => {
    const out = home([{ id: "f", type: "feature", data: { title: "No picture", bodyHtml: "<p>words</p>", layout: "media_left" } }]);
    expect(out).toContain("No picture");
    expect(out).not.toContain("split__media");
  });

  it("the stylesheet reads only settings the manifest defines, and requests nothing from elsewhere", () => {
    const dir = fileURLToPath(new URL("../themes/warm/public/css-src/", import.meta.url));
    const css = readdirSync(dir).filter((n) => n.endsWith(".css")).sort().map((n) => readFileSync(join(dir, n), "utf8")).join("\n");
    const keys = new Set(warm.manifest!.settings.map((s) => `--set-${s.key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`));
    for (const m of css.matchAll(/var\((--set-[a-z-]+)/g)) expect(keys.has(m[1]!), m[1]).toBe(true);
    for (const k of keys) expect(css, k).toContain(`var(${k}`);
    expect(css).not.toMatch(/@import|@font-face|url\(["']?https?:/);
    expect(css).toContain("prefers-reduced-motion");
    expect(css).toContain(":focus-visible");
  });
});
