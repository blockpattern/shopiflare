import { describe, expect, it } from "vitest";
import { STOREFRONT_HOOKS, checkTheme, contrastRatio, esc, referenceTheme, validateThemeSettings } from "../src/index.ts";
import type { Theme } from "../src/index.ts";

// The checker must pass a good theme and catch each kind of bad one. Each broken theme below is the reference theme with one fault.
const ref = (): Theme => referenceTheme("probe-theme");
const withHome = (fn: Theme["home"]): Theme => ({ ...ref(), home: fn });
const problems = (t: Theme, o = {}): string => checkTheme(t, o).join("\n");

describe("checkTheme", () => {
  it("passes the reference theme", () => {
    expect(checkTheme(ref())).toEqual([]);
  });

  it("passes when the install serves one theme from /s, if it says so", () => {
    const base = ref();
    const t: Theme = { ...base, home: (ctx, d) => base.home({ ...ctx, assetBase: ctx.assetBase }, d) };
    expect(checkTheme(t, { assetBase: "/s" })).toEqual([]);
  });

  it("catches a value printed without esc()", () => {
    const base = ref();
    const t = withHome((ctx, d) => base.home(ctx, d).replace("</main>", `<p>${ctx.store.name}</p></main>`));
    expect(problems(t)).toContain("home: a dynamic value reached the HTML unescaped");
  });

  it("catches a missing document shape: doctype, lang, viewport, main, a single h1, alt text", () => {
    const base = ref();
    expect(problems(withHome((c, d) => base.home(c, d).replace("<!doctype html>", "")))).toContain("must start with <!doctype html>");
    expect(problems(withHome((c, d) => base.home(c, d).replace(' lang="en"', "")))).toContain("needs a lang attribute");
    expect(problems(withHome((c, d) => base.home(c, d).replace(/<meta name="viewport"[^>]*>/, "")))).toContain("viewport");
    expect(problems(withHome((c, d) => base.home(c, d).replace(/<\/?main>/g, "")))).toContain("<main> landmark");
    expect(problems(withHome((c, d) => base.home(c, d).replace("</main>", "<h1>second</h1></main>")))).toContain("exactly one <h1> (found 2)");
    expect(problems(withHome((c, d) => base.home(c, d).replace("</main>", '<img src="/media/a.jpg"></main>')))).toContain("<img> has no alt");
  });

  it("catches a theme that leaves out the SEO tags or the noindex tag", () => {
    const base = ref();
    expect(problems(withHome((c, d) => base.home(c, d).replace(/<link rel="canonical"[^>]*>/, "")))).toContain("missing the canonical link");
    const noRobots: Theme = { ...base, checkout: (c, d) => base.checkout(c, d).replace(/<meta name="robots"[^>]*>/, "") };
    expect(problems(noRobots)).toContain("checkout: a page marked noindex");
  });

  it("catches prices that are not shown in the page currency", () => {
    const base = ref();
    const t: Theme = { ...base, product: (c, d) => base.product(c, d).replaceAll(c.currencySymbol, "$") };
    expect(problems(t)).toContain("product: prices must be shown with formatMoney");
    const code = withHome((c, d) => base.home(c, d).replace("</main>", "<p>USD</p></main>"));
    expect(problems(code)).toContain("a currency code is written in the markup");
  });

  it("catches made-up promises, but allows the policy copy", () => {
    const base = ref();
    for (const claim of ["Free shipping on everything", "30-day returns", "Money back guarantee", "SALE now on", "Save 20% off today", "Official store"]) {
      expect(problems(withHome((c, d) => base.home(c, d).replace("</main>", `<p>${claim}</p></main>`))), claim).toContain("promises about delivery");
    }
    const policyOnly = withHome((c, d) => base.home(c, d).replace("</main>", `<p>${esc(c.policy.returns)} ${esc(c.policy.dispatch)}</p></main>`));
    expect(checkTheme(policyOnly)).toEqual([]);
  });

  it("catches third-party requests and hard-coded asset paths", () => {
    const base = ref();
    const font = withHome((c, d) => base.home(c, d).replace("</head>", '<link rel="stylesheet" href="https://fonts.googleapis.com/css?family=X"></head>'));
    expect(problems(font)).toContain("fonts.googleapis.com");
    const cdn = withHome((c, d) => base.home(c, d).replace("</body>", '<script src="https://cdn.example.net/x.js"></script></body>'));
    expect(problems(cdn)).toContain("cdn.example.net");
    const css = withHome((c, d) => base.home(c, d).replace("</head>", '<style>body{background:url(https://img.example.net/a.png)}</style></head>'));
    expect(problems(css)).toContain("img.example.net");
    const hard = withHome((c, d) => base.home(c, d).replace(`${c.assetBase}/theme.css`, "/s/theme.css"));
    expect(problems(hard)).toContain("hard-coded asset path");
    const stripe = withHome((c, d) => base.home(c, d).replace("</body>", '<script src="https://js.stripe.com/v3/"></script></body>'));
    expect(checkTheme(stripe)).toEqual([]);
    const shared = withHome((c, d) => base.home(c, d).replace("</body>", '<script src="/s/themes/_shared/cart.js"></script></body>'));
    expect(checkTheme(shared)).toEqual([]);
  });

  it("catches customisation that is not applied, and output that changes between renders", () => {
    const base = ref();
    expect(problems(withHome((c, d) => base.home(c, d).replace(/<style id="theme-settings">.*?<\/style>/, "")))).toContain("customisation not applied");
    let n = 0;
    expect(problems(withHome((c, d) => `${base.home(c, d)}<!-- ${n++} -->`))).toContain("differs between two identical renders");
  });

  it("reports a theme that throws instead of throwing itself", () => {
    const t = withHome(() => {
      throw new Error("boom");
    });
    expect(problems(t)).toContain("home: threw while rendering: boom");
  });

  it("rejects an oversized page", () => {
    const base = ref();
    expect(problems(withHome((c, d) => base.home(c, d).replace("</main>", `<p>${"x".repeat(160_000)}</p></main>`)))).toContain("keep pages under 150 KB");
  });
});

describe("checkTheme, storefront scripts option", () => {
  it("is off by default: a theme with its own scripts is not asked for the shared hooks", () => {
    expect(checkTheme(ref())).toEqual([]);
  });

  it("asks for the script tag and the hooks of every page when switched on", () => {
    const out = checkTheme(ref(), { storefrontScripts: true });
    expect(out.join("\n")).toContain('home: storefront scripts: load <script type="module" src="/s/themes/_shared/js/storefront.js">');
    for (const attr of STOREFRONT_HOOKS.all) expect(out.join("\n")).toContain(`home: storefront scripts: the page needs a ${attr} attribute`);
    expect(out.join("\n")).toContain("checkout: storefront scripts: the page needs a data-sf-checkout-mount attribute");
    expect(out.join("\n")).toContain("product: storefront scripts: data-sf-product-data must be");
  });

  it("passes a page that has the script tag and every hook, and checks the product data lists the variants", () => {
    const base = ref();
    const hooks = (name: string): string => [...STOREFRONT_HOOKS.all, ...(STOREFRONT_HOOKS.byPage[name] ?? [])].map((a) => `<i ${a}></i>`).join("");
    const script = '<script type="module" src="/s/themes/_shared/js/storefront.js?v=1"></script>';
    const wrap = (name: string, html: string, extra = ""): string => html.replace("</main>", `${hooks(name)}${extra}${script}</main>`);
    const t: Theme = {
      ...base,
      home: (c, d) => wrap("home", base.home(c, d)),
      collection: (c, d) => wrap("collection", base.collection(c, d)),
      product: (c, d) => wrap("product", base.product(c, d), `<script type="application/json" data-sf-product-data>${JSON.stringify({ variants: d.variants.map((v) => ({ id: v.id })), maxQty: 10 })}</script>`),
      checkout: (c, d) => wrap("checkout", base.checkout(c, d)),
      confirmation: (c, d) => wrap("confirmation", base.confirmation(c, d)),
      trackForm: (c, d) => wrap("trackForm", base.trackForm(c, d)),
      trackResult: (c, d) => wrap("trackResult", base.trackResult(c, d)),
      contact: (c, d) => wrap("contact", base.contact(c, d)),
      page: (c, d) => wrap("page", base.page(c, d)),
      notFound: (c, m) => wrap("notFound", base.notFound(c, m)),
    };
    expect(checkTheme(t, { storefrontScripts: true })).toEqual([]);
    const missing: Theme = { ...t, product: (c, d) => wrap("product", base.product(c, d), `<script type="application/json" data-sf-product-data>${JSON.stringify({ variants: [{ id: "var_1" }] })}</script>`) };
    expect(problems(missing, { storefrontScripts: true })).toContain("data-sf-product-data has no variant var_2");
    const wrongTag: Theme = { ...t, home: (c, d) => wrap("home", base.home(c, d)).replace("type=\"module\" ", "") };
    expect(problems(wrongTag, { storefrontScripts: true })).toContain("home: storefront scripts: load");
  });
});

describe("contrast", () => {
  it("computes the WCAG ratio", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(contrastRatio("#767676", "#ffffff")).toBeGreaterThan(4.5);
    expect(contrastRatio("#777777", "#ffffff")).toBeLessThan(4.6);
  });

  it("refuses a customisation that makes text unreadable, with a plain message", () => {
    const m = ref().manifest!;
    const bad = validateThemeSettings(m, { text: "#f0f0f0", background: "#ffffff" });
    expect(bad.problems).toHaveLength(1);
    expect(bad.problems[0]).toMatch(/Text colour on Background colour is hard to read \(contrast 1\.\d:1, needs at least 4\.5:1\)/);
    expect(validateThemeSettings(m, { text: "#202020", background: "#fafafa" }).problems).toEqual([]);
  });

  it("checks a manifest's defaults and its pair keys", () => {
    const base = ref().manifest!;
    const weak = { ...base, settings: base.settings.map((s) => (s.key === "text" ? { ...s, default: "#eeeeee" } : s)) };
    expect(checkTheme({ ...ref(), manifest: weak }).join("\n")).toContain("manifest: defaults: Text colour on Background colour is hard to read");
    const badKey = { ...base, contrast: [{ fg: "nope", bg: "background" }] };
    expect(checkTheme({ ...ref(), manifest: badKey }).join("\n")).toContain('contrast pair uses "nope"');
  });
});
