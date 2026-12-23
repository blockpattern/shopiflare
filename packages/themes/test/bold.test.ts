import { STOREFRONT_HOOKS, checkTheme, conformanceContext, renderFixture, themeStyleTag, validateThemeSettings } from "@shopiflare/shared";
import type { HomeData, HomeSection, ProductCardView, SiteContext } from "@shopiflare/shared";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import bold from "../themes/bold/index.ts";

// Bold-specific behaviour. The generic conformance (escaping, claims, SEO, contrast defaults) is in bundled.test.ts.
const ctx = (probe = "", over: Partial<SiteContext> = {}): SiteContext => ({ ...conformanceContext(bold, {}, probe), ...over });
const img = { r2Key: "fixture/a.jpg", externalUrl: null, alt: "Alt text", width: null, height: null };
const card = (n: string): ProductCardView => ({ id: n, slug: `item-${n}`, title: `Item ${n}`, subtitle: null, fromAmountMinor: 1999, inStock: true, image: img, badge: null, quickAddVariantId: `var_${n}` });

const SECTIONS: HomeSection[] = [
  { id: "h", type: "hero", data: { headline: "A loud shop\nfor big desks", body: "Hero body", primaryCta: { label: "Shop all", url: "/collections/all" }, secondaryCta: { label: "Desk", url: "/collections/desk" }, image: img } },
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
  return bold.home(c, data);
};

describe("Bold: home sections", () => {
  const html = home(SECTIONS);

  it("renders every section type", () => {
    for (const needle of ["A loud shop", "Hero body", "Shop all", "Fact one", "Browse", "Row title", "Item 1", "Step A", "Feature title", "Feature body", "Card one", "Signup title", "Q one?", "A one", "Text title", "A quote", "Header title", "Header body"]) {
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

describe("Bold: page layouts", () => {
  it("product: gallery, buy box, options, JSON for the script, policy facts straight from ctx.policy", () => {
    const html = renderFixture(bold, "product");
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
    const html = renderFixture(bold, "product", {}, "</script><b>x</b>");
    expect(html).not.toContain("</script><b>");
  });

  it("collection: grid, sort, load-more link carrying the engine's cursor and sort", () => {
    const html = renderFixture(bold, "collection");
    expect(html).toContain("data-sf-collection");
    expect(html).toContain("data-sf-grid");
    expect(html).toMatch(/data-sf-load-more[^>]*href="\/collections\/all\?cursor=cursor"|href="\/collections\/all\?cursor=cursor"[^>]*data-sf-load-more/);
    for (const v of ["featured", "price_asc", "price_desc", "title"]) expect(html).toContain(`value="${v}"`);
  });

  it("checkout carries the publishable key and support address for the script, and no secrets", () => {
    const html = renderFixture(bold, "checkout");
    expect(html).toContain('data-sf-pk="pk_test_fixture0000000000"');
    expect(html).toContain('data-sf-support="help@shop.example"');
    expect(html).not.toMatch(/sk_(test|live)_/);
  });

  it("track and contact are real forms that post without JavaScript", () => {
    expect(renderFixture(bold, "trackForm")).toMatch(/<form[^>]*method="post"[^>]*action="\/track"|<form[^>]*action="\/track"[^>]*method="post"/);
    expect(renderFixture(bold, "contact")).toMatch(/<form[^>]*action="\/contact"/);
  });

  it("every page has a skip link to the main landmark, a live region, and a noscript note", () => {
    for (const name of ["home", "collection", "product", "checkout", "confirmation", "trackForm", "trackResult", "contact", "page", "notFound"] as const) {
      const html = renderFixture(bold, name);
      expect(html, name).toMatch(/<a class="skip" href="#main">/);
      expect(html, name).toMatch(/<main[^>]*id="main"/);
      expect(html, name).toContain("data-sf-live");
      expect(html, name).toContain("<noscript>");
    }
  });

  it("loads fonts only from the device: no web-font or third-party requests", () => {
    for (const name of ["home", "product", "checkout"] as const) {
      const html = renderFixture(bold, name);
      expect(html).not.toMatch(/fonts\.(googleapis|gstatic)|@font-face/);
      expect(html).toContain("/s/themes/bold/theme.css");
      expect(html).toContain("/s/themes/_shared/shared.css");
    }
  });

  it("shows the outside-markets notice only when the visitor is outside them", () => {
    const inside = bold.home(ctx(), { meta: { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections: [], productRows: {}, collections: [] });
    const outside = bold.home(ctx("", { outsideMarkets: true, visitorCountry: "FR" }), { meta: { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections: [], productRows: {}, collections: [] });
    expect(outside.length).toBeGreaterThan(inside.length);
    expect(outside).toContain("We do not ship to your country yet.");
    expect(inside).not.toContain("We do not ship to your country yet.");
  });
});

describe("Bold: settings", () => {
  const m = bold.manifest!;
  const style = (values: Record<string, string>): string => themeStyleTag(m, { ...Object.fromEntries(m.settings.map((s) => [s.key, s.default])), ...values });

  it("every setting reaches the page as a CSS variable", () => {
    const base = style({});
    expect(base).toContain("--set-accent:#ff6a1a");
    expect(style({ accent: "#7a1f1f" })).toContain("--set-accent:#7a1f1f");
    expect(style({ background: "#fafafa" })).toContain("--set-background:#fafafa");
    expect(style({ surface: "#eeeeee" })).toContain("--set-surface:#eeeeee");
    expect(style({ text: "#000000" })).toContain("--set-text:#000000");
    expect(style({ muted: "#444444" })).toContain("--set-muted:#444444");
    expect(style({ onAccent: "#fefefe" })).toContain("--set-on-accent:#fefefe");
    expect(style({ font: "mono" })).toMatch(/--set-font:[^;]*ui-monospace/);
    expect(style({ headingCase: "normal" })).toContain("--set-heading-case:none");
    expect(style({ headingCase: "upper" })).toContain("--set-heading-case:uppercase");
    expect(style({ shadow: "none" })).toContain("--set-shadow:0px");
    expect(style({})).toContain("--set-shadow:6px");
    expect(style({ radius: "square" })).toContain("--set-radius:0px");
    expect(style({ radius: "round" })).toContain("--set-radius:20px");
    expect(style({ imageFit: "fit" })).toContain("--set-image-fit:contain");
  });

  it("a rendered page carries the style tag for the chosen values", () => {
    const c = ctx("", { themeSettings: { ...Object.fromEntries(m.settings.map((s) => [s.key, s.default])), accent: "#7a1f1f" } });
    const html = bold.home(c, { meta: { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections: [], productRows: {}, collections: [] });
    expect(html).toContain("--set-accent:#7a1f1f");
  });

  it("defaults pass the contrast rules, and a low-contrast accent is refused", () => {
    expect(validateThemeSettings(m, {}).problems).toEqual([]);
    expect(validateThemeSettings(m, { accent: "#0c1060" }).problems.join(" ")).toMatch(/hard to read/); // accent as dark as the text: the on-accent labels vanish
    expect(validateThemeSettings(m, { onAccent: "#ff6a1a" }).problems.length).toBeGreaterThan(0);
    expect(validateThemeSettings(m, { text: "#ffffff" }).problems.length).toBeGreaterThan(0);
  });

  it("a dark palette that keeps contrast is accepted", () => {
    expect(validateThemeSettings(m, { background: "#0b0d2e", surface: "#1a1e57", text: "#f2f3ff", muted: "#b4b9f0", accent: "#c2410c", onAccent: "#ffffff" }).problems).toEqual([]);
  });

  it("covers every text/background pairing with a contrast rule", () => {
    const pairs = (m.contrast ?? []).map((p) => `${p.fg}/${p.bg}`);
    for (const p of ["text/background", "text/surface", "muted/background", "muted/surface", "onAccent/accent", "background/text", "accent/text"]) expect(pairs).toContain(p);
  });

  it("passes the full checker including the shared-script contract", () => {
    expect(checkTheme(bold, { storefrontScripts: true })).toEqual([]);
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


describe("Bold: what makes it Bold", () => {
  const html = home(SECTIONS);

  it("colour-blocks its sections: steps are a dark block, the signup an accent block, the collections a light block", () => {
    expect(html).toMatch(/<section class="sec sec--ink"[^>]*><div class="wrap"><div class="sec__head"><h2 class="sec__h" id="d-h">How it works/);
    expect(html).toMatch(/<section class="sec sec--accent sec--signup"/);
    expect(html).toMatch(/<section class="sec sec--surface"[^>]*aria-labelledby="c-h"/);
  });

  it("a product card without a quick add still ends in a full-width row, and sold out says so", () => {
    const sold: ProductCardView = { ...card("9"), inStock: false, quickAddVariantId: null };
    const multi: ProductCardView = { ...card("8"), quickAddVariantId: null };
    const out = bold.home(ctx(), { meta: { title: "t", description: "d", canonicalUrl: "https://shop.example/", image: null, noindex: false, jsonLd: [] }, sections: [{ id: "p", type: "product_row", data: { title: "Row" } }], productRows: { p: [sold, multi] }, collections: [] });
    expect(out).toContain(">Choose options<");
    expect(out).toContain(">Sold out<");
    expect(out.match(/class="card__add card__add--ghost" aria-hidden="true"/g)).toHaveLength(2);
    expect(out).not.toContain("data-sf-add-variant"); // nothing to quick-add
  });

  it("the hero's featured product shows only the price the engine gave", () => {
    expect(html).toMatch(/class="hero__tag"><a href="\/products\/item-1">Item 1<\/a> <span class="price">T\$19\.99<\/span>/);
  });

  it("makes no claims of its own: no urgency, no discounts, no ratings", () => {
    const all = ["home", "collection", "product", "checkout", "confirmation", "trackForm", "trackResult", "contact", "page", "notFound"] as const;
    for (const name of all) {
      const out = renderFixture(bold, name).replace(/<script[\s\S]*?<\/script>/g, "");
      expect(out, name).not.toMatch(/only \d+ left|selling fast|limited time|hurry|% off|was \$|compare|best seller|rated|stars?\b|free shipping|guarantee/i);
    }
  });

  it("ships a stylesheet that asks for no fonts, no imports and no other host, and reads every setting through a fallback", () => {
    const dir = fileURLToPath(new URL("../themes/bold/public/css-src/", import.meta.url));
    const css = readdirSync(dir).filter((f) => f.endsWith(".css")).sort().map((f) => readFileSync(dir + f, "utf8")).join("\n");
    expect(css).not.toMatch(/@font-face|@import|url\(|https?:\/\//);
    for (const k of ["background", "text", "muted", "surface", "accent", "on-accent", "radius", "font", "image-fit", "shadow", "heading-case"]) expect(css, k).toContain(`var(--set-${k},`);
    expect(css).toMatch(/prefers-reduced-motion/);
    expect(css).toMatch(/:focus-visible/);
  });

  it("the page can be turned loud or quiet from the settings alone", () => {
    const m = bold.manifest!;
    const withValues = (values: Record<string, string>): string => themeStyleTag(m, { ...Object.fromEntries(m.settings.map((s) => [s.key, s.default])), ...values });
    const tag = withValues({ shadow: "none", headingCase: "normal", radius: "square" });
    for (const v of ["--set-heading-case:none", "--set-shadow:0px", "--set-radius:0px"]) expect(tag).toContain(v);
    expect(validateThemeSettings(m, { shadow: "none", headingCase: "normal", radius: "square", font: "mono" }).problems).toEqual([]);
  });
});
