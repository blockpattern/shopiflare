// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, STORAGE, TEXT } from "../../shared/public/js/contract.js";
import { beaconBody, campaignParams, initAnalytics, shouldTrack } from "../../shared/public/js/analytics.js";
import { initCollection } from "../../shared/public/js/collection.js";
import { carryCurrency, currencyPlan, initCurrency, initMenus } from "../../shared/public/js/nav.js";
import { exactVariant, initEmbeds, initProduct, nextVariant, optionAvailable, readProductData } from "../../shared/public/js/product.js";
import { flush, mockFetch, res, stubBrowser, trackListeners } from "./helpers.mjs";

let cleanup;
beforeEach(() => { localStorage.clear(); stubBrowser(); cleanup = trackListeners(); window.history.replaceState(null, "", "/"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

// ---------------------------------------------------------------------------------------------------------------------
describe("product variants", () => {
  const variants = [
    { id: "a", sku: "A", options: ["Red", "S"], inStock: true, price: "$10.00", media: 0 },
    { id: "b", sku: "B", options: ["Red", "L"], inStock: false, price: "$12.00", media: 1 },
    { id: "c", sku: "C", options: ["Blue", "S"], inStock: true, price: "$11.00", media: -1 },
  ];
  it("exact match, closest match and availability", () => {
    expect(exactVariant(variants, ["Red", "L"]).id).toBe("b");
    expect(exactVariant(variants, ["Blue", "L"])).toBeNull();
    expect(nextVariant(variants, ["Red", "L"], 0, "Blue").id).toBe("c"); // no Blue/L: keep Blue, take the in-stock one
    expect(nextVariant(variants, ["Red", "S"], 0, "Green")).toBeNull();
    expect(optionAvailable(variants, ["Red", "S"], 1, "L")).toBe(false);
    expect(optionAvailable(variants, ["Red", "S"], 1, "S")).toBe(true);
  });

  const html = `
    <section data-sf-product>
      <script type="application/json" data-sf-product-data>${JSON.stringify({ variants, maxQty: 3 })}</script>
      <div data-sf-gallery><img data-sf-media><img data-sf-media></div>
      <p data-sf-price>$10.00</p>
      <fieldset><label><input type="radio" name="o0" value="Red" data-sf-option="0" checked>Red</label><label><input type="radio" name="o0" value="Blue" data-sf-option="0">Blue</label></fieldset>
      <fieldset><label><input type="radio" name="o1" value="S" data-sf-option="1" checked>S</label><label><input type="radio" name="o1" value="L" data-sf-option="1">L</label></fieldset>
      <button type="button" data-sf-qty-step="-1">-</button><input data-sf-qty value="1"><button type="button" data-sf-qty-step="1">+</button>
      <p><span data-sf-availability>In stock</span><span data-sf-sku-wrap><span data-sf-sku>A</span></span></p>
      <button type="button" data-sf-add data-sf-variant-id="a" data-label-add="Add to cart" data-label-soldout="Sold out">Add to cart</button>
      <p data-sf-status role="status"></p>
    </section>`;
  const radio = (g, v) => document.querySelector(`[data-sf-option="${g}"][value="${v}"]`);
  const pick = (g, v) => { const r = radio(g, v); r.checked = true; r.dispatchEvent(new Event("change", { bubbles: true })); };

  it("reads the product data defensively", () => {
    document.body.innerHTML = '<div data-sf-product><script type="application/json" data-sf-product-data>{oops</script></div>';
    expect(readProductData(document.querySelector("[data-sf-product]"))).toBeNull();
    expect(initProduct(document.querySelector("[data-sf-product]"))).toBeNull();
    document.body.innerHTML = `<div data-sf-product><script type="application/json" data-sf-product-data>${JSON.stringify({ variants: [{ id: "a", options: ["x"], inStock: 1 }, { id: 5 }], maxQty: 0 })}</script></div>`;
    const d = readProductData(document.querySelector("[data-sf-product]"));
    expect(d.variants).toHaveLength(1);
    expect(d.variants[0].inStock).toBe(false); // only a real `true` counts as in stock
    expect(d.maxQty).toBe(10);
  });

  it("changing an option updates price, stock, sku, button, URL and the live status", async () => {
    document.body.innerHTML = html;
    initProduct(document.querySelector("[data-sf-product]"));
    pick(1, "L");
    expect(document.querySelector("[data-sf-price]").textContent).toBe("$12.00");
    expect(document.querySelector("[data-sf-availability]").textContent).toBe(TEXT.soldOut);
    expect(document.querySelector("[data-sf-availability]").getAttribute("data-state")).toBe("out");
    expect(document.querySelector("[data-sf-sku]").textContent).toBe("B");
    const add = document.querySelector("[data-sf-add]");
    expect(add.disabled).toBe(true);
    expect(add.textContent).toBe("Sold out");
    expect(add.getAttribute("data-sf-variant-id")).toBe("b");
    expect(window.location.search).toBe("?variant=b");
    await vi.waitFor(() => expect(document.querySelector("[data-sf-status]").textContent).toBe(`Red / L. $12.00. ${TEXT.soldOut}`));
    pick(1, "S");
    expect(add.disabled).toBe(false);
    expect(add.textContent).toBe("Add to cart");
  });

  it("choosing a combination that does not exist moves to the closest in-stock variant and marks unavailable options", () => {
    document.body.innerHTML = html;
    initProduct(document.querySelector("[data-sf-product]"));
    pick(0, "Blue");
    expect(radio(1, "S").checked).toBe(true);
    expect(document.querySelector("[data-sf-add]").getAttribute("data-sf-variant-id")).toBe("c");
    expect(radio(1, "L").closest("label").hasAttribute("data-out")).toBe(true);
    expect(radio(1, "S").closest("label").hasAttribute("data-out")).toBe(false);
  });

  it("opens on the variant named in ?variant= and ignores unknown ones", () => {
    window.history.replaceState(null, "", "/products/x?variant=c");
    document.body.innerHTML = html;
    initProduct(document.querySelector("[data-sf-product]"));
    expect(document.querySelector("[data-sf-price]").textContent).toBe("$11.00");
    expect(radio(0, "Blue").checked).toBe(true);
    window.history.replaceState(null, "", "/products/x?variant=zzz");
    document.body.innerHTML = html;
    initProduct(document.querySelector("[data-sf-product]"));
    expect(document.querySelector("[data-sf-price]").textContent).toBe("$10.00");
  });

  it("quantity is clamped to the maximum and add sends variant and quantity to the cart", () => {
    document.body.innerHTML = html;
    initProduct(document.querySelector("[data-sf-product]"));
    const qty = document.querySelector("[data-sf-qty]");
    const [minus, plus] = document.querySelectorAll("[data-sf-qty-step]");
    minus.click();
    expect(qty.value).toBe("1");
    for (let i = 0; i < 6; i++) plus.click();
    expect(qty.value).toBe("3");
    qty.value = "99"; qty.dispatchEvent(new Event("change"));
    expect(qty.value).toBe("3");
    qty.value = "abc"; qty.dispatchEvent(new Event("change"));
    expect(qty.value).toBe("1");
    const seen = vi.fn();
    document.addEventListener(EVENTS.add, seen);
    qty.value = "2";
    document.querySelector("[data-sf-add]").click();
    expect(seen).toHaveBeenCalledOnce();
    expect(seen.mock.calls[0][0].detail).toEqual({ variantId: "a", quantity: 2 });
  });

  it("does not add a sold-out variant", () => {
    document.body.innerHTML = html;
    initProduct(document.querySelector("[data-sf-product]"));
    pick(1, "L");
    const seen = vi.fn();
    document.addEventListener(EVENTS.add, seen);
    document.querySelector("[data-sf-add]").click();
    expect(seen).not.toHaveBeenCalled();
  });

  it("YouTube loads only after a click, from youtube-nocookie.com", () => {
    document.body.innerHTML = '<div data-sf-embed><a href="https://www.youtube.com/watch?v=abcdefghijk" data-sf-youtube="abcdefghijk" data-title="Clip">Play</a></div><div data-sf-embed><a href="#" data-sf-youtube="bad id!">x</a></div>';
    initEmbeds(document);
    expect(document.querySelector("iframe")).toBeNull();
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.querySelector("a").dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    const frame = document.querySelector("iframe");
    expect(frame.src).toMatch(/^https:\/\/www\.youtube-nocookie\.com\/embed\/abcdefghijk\?/);
    expect(frame.title).toBe("Clip");
    document.querySelectorAll("a")[1].click(); // an invalid id never loads anything
    expect(document.querySelectorAll("iframe")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("collection load more and sort", () => {
  const card = (n) => `<li><a href="/products/p${n}">P${n}</a></li>`;
  const html = `<div data-sf-collection>
    <form data-sf-sort-form method="get"><select name="sort" data-sf-autosubmit><option value="featured">Featured</option><option value="price_asc">Low</option></select><noscript><button>Sort</button></noscript></form>
    <ul data-sf-grid>${card(1)}${card(2)}</ul>
    <div data-sf-more><a href="/collections/all?sort=featured&cursor=abc" data-sf-load-more>Load more</a></div></div>`;
  const nextPage = (more) => `<html><body><ul data-sf-grid>${card(3)}${card(4)}</ul>${more ? `<div data-sf-more><a href="/collections/all?cursor=def" data-sf-load-more>More</a></div>` : ""}</body></html>`;

  it("fetches the next server page, appends its products, moves the link on, and announces", async () => {
    document.body.innerHTML = html + "<div data-sf-live></div>";
    const f = mockFetch({ "/collections/all": res(nextPage(true)) });
    initCollection(document.querySelector("[data-sf-collection]"), { fetch: f });
    document.querySelector("[data-sf-load-more]").click();
    await vi.waitFor(() => expect(document.querySelectorAll("[data-sf-grid] > li")).toHaveLength(4));
    expect(f.calls[0].url).toContain("/collections/all?sort=featured&cursor=abc");
    expect(document.querySelector("[data-sf-load-more]").getAttribute("href")).toBe("/collections/all?cursor=def");
    expect(document.activeElement.getAttribute("href")).toBe("/products/p3");
    await vi.waitFor(() => expect(document.querySelector("[data-sf-live]").textContent).toBe(TEXT.loadedMore(2)));
  });

  it("removes the button when there are no more pages", async () => {
    document.body.innerHTML = html;
    initCollection(document.querySelector("[data-sf-collection]"), { fetch: mockFetch({ "/collections/all": res(nextPage(false)) }) });
    document.querySelector("[data-sf-load-more]").click();
    await vi.waitFor(() => expect(document.querySelector("[data-sf-more]")).toBeNull());
  });

  it("on failure it says so, keeps the link, and the second click follows the link", async () => {
    document.body.innerHTML = html;
    initCollection(document.querySelector("[data-sf-collection]"), { fetch: mockFetch({ "/collections/all": res("nope", 500) }) });
    const link = document.querySelector("[data-sf-load-more]");
    link.click();
    await vi.waitFor(() => expect(document.querySelector("[data-sf-more-error]")).not.toBeNull());
    expect(document.querySelector("[data-sf-more-error]").textContent).toBe(TEXT.loadMoreFailed);
    expect(document.querySelectorAll("[data-sf-grid] > li")).toHaveLength(2);
    const second = new MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(second);
    expect(second.defaultPrevented).toBe(false);
  });

  it("a page with no grid in the response counts as a failure, and modified clicks are left to the browser", async () => {
    document.body.innerHTML = html;
    initCollection(document.querySelector("[data-sf-collection]"), { fetch: mockFetch({ "/collections/all": res("<html><body>hi</body></html>") }) });
    const link = document.querySelector("[data-sf-load-more]");
    const ctrl = new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true });
    link.dispatchEvent(ctrl);
    expect(ctrl.defaultPrevented).toBe(false);
    link.click();
    await vi.waitFor(() => expect(document.querySelector("[data-sf-more-error]")).not.toBeNull());
  });

  it("changing the sort submits the form", () => {
    document.body.innerHTML = html;
    initCollection(document.querySelector("[data-sf-collection]"), { fetch: mockFetch({}) });
    const form = document.querySelector("form");
    form.requestSubmit = vi.fn();
    const s = document.querySelector("select");
    s.value = "price_asc";
    s.dispatchEvent(new Event("change", { bubbles: true }));
    expect(form.requestSubmit).toHaveBeenCalledOnce();
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("currency switching", () => {
  const offered = ["USD", "GBP", "NZD"];
  it("plans store, redirect or nothing, and never trusts a currency the page does not offer", () => {
    expect(currencyPlan({ search: "?currency=gbp", pageCurrency: "GBP", preferred: "", offered })).toEqual({ action: "store", currency: "GBP" });
    expect(currencyPlan({ search: "?currency=GBP", pageCurrency: "USD", preferred: "", offered })).toEqual({ action: "none" }); // the server did not honour it
    expect(currencyPlan({ search: "?currency=XXX", pageCurrency: "XXX", preferred: "", offered })).toEqual({ action: "none" });
    expect(currencyPlan({ search: "", pageCurrency: "USD", preferred: "GBP", offered })).toEqual({ action: "redirect", currency: "GBP" });
    expect(currencyPlan({ search: "", pageCurrency: "GBP", preferred: "GBP", offered })).toEqual({ action: "none" });
    expect(currencyPlan({ search: "", pageCurrency: "USD", preferred: "EUR", offered })).toEqual({ action: "none" });
    expect(currencyPlan({ search: "", pageCurrency: "USD", preferred: "<b>", offered })).toEqual({ action: "none" });
  });

  const nav = `<nav data-sf-currency-switch><a href="?currency=USD" data-sf-currency-option="USD">USD</a><a href="?currency=GBP" data-sf-currency-option="GBP">GBP</a></nav>
    <a href="/collections/all">Shop</a><a href="/products/x?variant=1#top">P</a><a href="/api/health">api</a><a href="https://elsewhere.test/">out</a><a href="//cdn.test/x">proto</a><a href="/already?currency=NZD">keep</a>
    <form action="/search" method="get"><input name="q"></form><form action="/track" method="post"></form>`;

  it("carries the currency on internal links and GET forms only", () => {
    document.body.innerHTML = nav;
    carryCurrency(document, "GBP");
    const hrefs = [...document.querySelectorAll("a:not([data-sf-currency-option])")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/collections/all?currency=GBP", "/products/x?variant=1&currency=GBP#top", "/api/health", "https://elsewhere.test/", "//cdn.test/x", "/already?currency=NZD"]);
    expect(document.querySelector('form[method=get] input[name=currency]').value).toBe("GBP");
    expect(document.querySelector("form[method=post] input[name=currency]")).toBeNull();
    carryCurrency(document, "bad");
    carryCurrency(document, "GBP"); // idempotent
    expect(document.querySelectorAll('input[name="currency"]')).toHaveLength(1);
  });

  it("remembers a choice, and redirects to it when another page arrives in a different currency", () => {
    document.body.setAttribute("data-sf-currency", "USD");
    document.body.innerHTML = nav;
    document.body.setAttribute("data-sf-currency", "USD");
    const replace = vi.fn();
    expect(initCurrency({ window: { location: { search: "", href: "https://shop.example/collections/all", replace } }, storage: localStorage })).toBe(false);
    document.querySelector('[data-sf-currency-option="GBP"]').click();
    expect(localStorage.getItem(STORAGE.currency)).toBe("GBP");
    expect(initCurrency({ window: { location: { search: "", href: "https://shop.example/collections/all?sort=title", replace } }, storage: localStorage })).toBe(true);
    expect(replace).toHaveBeenCalledWith("https://shop.example/collections/all?sort=title&currency=GBP");
  });

  it("stores a currency that arrived in the URL and the page really is in", () => {
    document.body.innerHTML = nav;
    document.body.setAttribute("data-sf-currency", "GBP");
    initCurrency({ window: { location: { search: "?currency=GBP", href: "https://shop.example/?currency=GBP", replace: vi.fn() } }, storage: localStorage });
    expect(localStorage.getItem(STORAGE.currency)).toBe("GBP");
    expect(document.querySelector('a[href^="/collections/all"]').getAttribute("href")).toBe("/collections/all?currency=GBP");
  });

  it("does nothing when storage is blocked, and on pages without a switcher", () => {
    document.body.innerHTML = nav;
    document.body.setAttribute("data-sf-currency", "USD");
    expect(() => initCurrency({ window: { location: { search: "", href: "https://shop.example/", replace: vi.fn() } }, storage: { getItem() { throw new Error("x"); }, setItem() { throw new Error("x"); } } })).not.toThrow();
    document.body.innerHTML = "<p>none</p>";
    expect(initCurrency({ window: { location: { search: "", href: "https://shop.example/", replace: vi.fn() } }, storage: localStorage })).toBe(false);
  });
});

describe("menus", () => {
  it("opens one at a time, closes on Escape with focus back on the summary, and on an outside click", () => {
    document.body.innerHTML = '<details data-sf-menu id="a"><summary>A</summary><a href="/x">x</a></details><details data-sf-menu id="b"><summary>B</summary></details><p id="out">out</p>';
    initMenus();
    const a = document.getElementById("a"); const b = document.getElementById("b");
    a.open = true; a.dispatchEvent(new Event("toggle"));
    b.open = true; b.dispatchEvent(new Event("toggle"));
    expect(a.open).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(b.open).toBe(false);
    expect(document.activeElement).toBe(b.querySelector("summary"));
    a.open = true;
    document.getElementById("out").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(a.open).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
describe("analytics beacon", () => {
  const env = (over = {}) => ({ pathname: "/products/x", search: "", doNotTrack: null, gpc: undefined, ignoreFlag: null, ...over });

  it("respects Do Not Track, Global Privacy Control, the owner flag, previews and non-storefront paths", () => {
    expect(shouldTrack(env())).toBe(true);
    expect(shouldTrack(env({ doNotTrack: "1" }))).toBe(false);
    expect(shouldTrack(env({ doNotTrack: "yes" }))).toBe(false);
    expect(shouldTrack(env({ doNotTrack: "0" }))).toBe(true);
    expect(shouldTrack(env({ gpc: true }))).toBe(false);
    expect(shouldTrack(env({ ignoreFlag: "1" }))).toBe(false);
    expect(shouldTrack(env({ search: "?preview=draft" }))).toBe(false);
    for (const p of ["/api/health", "/_admin/x", "/media/media/a.svg", "/s/themes/clean/theme.css"]) expect(shouldTrack(env({ pathname: p }))).toBe(false);
  });

  it("sends only the path and campaign parameters; click ids only as presence", () => {
    expect(campaignParams("?utm_source=news&utm_medium=email&utm_campaign=x&gclid=SECRET&fbclid=SECRET2&other=1")).toEqual({ utm_source: "news", utm_medium: "email", utm_campaign: "x", gclid: "1", fbclid: "1" });
    expect(campaignParams("?utm_source=" + "a".repeat(300)).utm_source).toHaveLength(100);
    expect(campaignParams("")).toEqual({});
    expect(JSON.parse(beaconBody("pv", { pathname: "/p", referrer: "", q: {}, width: 390, language: "en-AU", engagedMs: undefined }))).toEqual({ e: "pv", p: "/p", r: "", q: {}, w: 390, l: "en-AU" });
  });

  const run = (opts = {}) => {
    const sent = [];
    const result = initAnalytics({ send: (b) => sent.push(JSON.parse(b)), ...opts });
    return { sent, result };
  };

  it("sends one page view with the path only (no query string)", () => {
    window.history.replaceState(null, "", "/products/x?utm_source=n&email=a%40b.co");
    const { sent, result } = run();
    expect(result.tracking).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ e: "pv", p: "/products/x", q: { utm_source: "n" } });
    expect(JSON.stringify(sent)).not.toContain("a@b.co");
  });

  it("sends nothing under DNT or GPC", () => {
    window.history.replaceState(null, "", "/");
    expect(run({ navigator: { doNotTrack: "1", language: "en", sendBeacon: vi.fn() } })).toMatchObject({ sent: [], result: { tracking: false } });
    expect(run({ navigator: { globalPrivacyControl: true, language: "en", sendBeacon: vi.fn() } }).sent).toEqual([]);
  });

  it("owner switch: ?analytics=ignore sets the flag and counts nothing, ?analytics=track clears it", () => {
    window.history.replaceState(null, "", "/?analytics=ignore");
    expect(run().sent).toEqual([]);
    expect(localStorage.getItem(STORAGE.ignoreAnalytics)).toBe("1");
    window.history.replaceState(null, "", "/");
    expect(run().sent).toEqual([]);
    window.history.replaceState(null, "", "/?analytics=track");
    run();
    expect(localStorage.getItem(STORAGE.ignoreAnalytics)).toBeNull();
    window.history.replaceState(null, "", "/");
    expect(run().sent).toHaveLength(1);
  });

  it("one cart beacon per page load, only for real adds; a failing sender never throws", () => {
    window.history.replaceState(null, "", "/");
    const { sent } = run();
    const added = (status) => document.dispatchEvent(new CustomEvent(EVENTS.added, { detail: { status } }));
    added("invalid"); added("full");
    expect(sent.map((s) => s.e)).toEqual(["pv"]);
    added("added"); added("capped");
    expect(sent.map((s) => s.e)).toEqual(["pv", "cart"]);
    expect(() => initAnalytics({ send: () => { throw new Error("x"); } })).not.toThrow();
  });

  it("falls back to fetch when sendBeacon is missing and posts to /api/t as text/plain", async () => {
    window.history.replaceState(null, "", "/");
    const fetched = [];
    const win = { location: window.location, innerWidth: 800, performance, addEventListener: () => {}, localStorage, fetch: (u, i) => { fetched.push([u, i]); return Promise.resolve(); } };
    initAnalytics({ window: win, document, navigator: { language: "en", sendBeacon: undefined } });
    expect(fetched[0][0]).toBe("/api/t");
    expect(fetched[0][1]).toMatchObject({ method: "POST", keepalive: true, credentials: "omit" });
    expect(JSON.parse(fetched[0][1].body).e).toBe("pv");
  });
});
