// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, STORAGE, STRIPE_JS, TEXT } from "../../shared/public/js/contract.js";
import { appearanceFrom, initCheckout, initConfirmation, loadStripeJs } from "../../shared/public/js/checkout.js";
import { blockedStorage, flush, mockFetch, res, stubBrowser, trackListeners } from "./helpers.mjs";

let cleanup;

function page({ pk = "pk_test_abcdefghij1234", support = "help@example.com" } = {}) {
  document.body.setAttribute("data-sf-currency", "USD");
  document.body.setAttribute("data-sf-symbol", "$");
  document.body.innerHTML = `
    <main data-sf-checkout data-sf-pk="${pk}" data-sf-support="${support}">
      <div data-sf-checkout-lines></div>
      <div data-sf-checkout-totals hidden><span data-sf-checkout-subtotal></span></div>
      <p data-sf-checkout-status></p>
      <div data-sf-checkout-error hidden></div>
      <div data-sf-checkout-embed data-state="idle"><div data-sf-checkout-mount></div><p data-sf-checkout-note></p></div>
    </main>`;
  return document.querySelector("[data-sf-checkout]");
}
const seed = (lines) => localStorage.setItem(STORAGE.cart, JSON.stringify({ currency: "USD", lines }));
const quote = (call, over = {}) => res({
  currency: "USD", currencySymbol: "$", subtotalMinor: 0, allAvailable: true, maxQuantityPerLine: 10,
  lines: call.body.items.map((i) => ({ ...i, productSlug: "p", title: "Thing", variantTitle: "", unitAmountMinor: 2000, lineTotalMinor: 2000 * i.quantity, available: i.variantId !== "gone", reason: i.variantId === "gone" ? "removed" : null, image: null })),
  ...over,
});
const state = () => document.querySelector("[data-sf-checkout-embed]").getAttribute("data-state");
const note = () => document.querySelector("[data-sf-checkout-note]").textContent;
const errorText = () => { const e = document.querySelector("[data-sf-checkout-error]"); return e.hidden ? "" : e.textContent; };

/** A stand-in for Stripe.js recording the calls checkout.js makes. */
function fakeStripe({ loadResult = { type: "success" }, throwOn } = {}) {
  const rec = { ctor: [], init: [], create: [], mount: [], on: {}, confirm: [] };
  const form = { mount: (s) => { if (throwOn === "mount") throw new Error("boom"); rec.mount.push(s); }, on: (n, fn) => { rec.on[n] = fn; } };
  const checkout = { createForm: (o) => { rec.create.push(o); return form; }, loadActions: async () => ({ ...loadResult, actions: { confirm: async (a) => { rec.confirm.push(a); } } }) };
  const ctor = (key, opts) => { rec.ctor.push([key, opts]); return { initCheckoutFormSdk: (o) => { rec.init.push(o); return checkout; } }; };
  return { ctor, rec };
}

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); stubBrowser(); cleanup = trackListeners(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("a signed-in customer's saved address", () => {
  const contact = { name: "Sam", address: { line1: "1 St", city: "Town", postal_code: "1", country: "US" } };
  const run = async (stripe) => {
    seed([{ variantId: "v1", quantity: 1 }]);
    initCheckout(page(), { fetch: mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ clientSecret: "cs_test_secret_abcdefghij", contact }) }), loadStripe: async () => stripe.ctor });
    await vi.waitFor(() => expect(state()).toBe("ready"));
  };
  it("goes to Stripe's form as a contact", async () => {
    const stripe = fakeStripe();
    await run(stripe);
    expect(stripe.rec.create).toEqual([{ layout: "expanded", contacts: [contact] }]);
  });
  it.each(["createForm", "loadActions"])("never stands in the way: when %s fails with it, the form starts without it", async (where) => {
    const stripe = fakeStripe();
    const ctor = (k, o) => ({ initCheckoutFormSdk: (x) => {
      const sdk = stripe.ctor(k, o).initCheckoutFormSdk(x);
      let used = false;
      return { createForm: (f) => { used = Boolean(f.contacts); if (used && where === "createForm") throw new Error("no"); return sdk.createForm(f); }, loadActions: async () => (used ? { type: "error" } : sdk.loadActions()) };
    } });
    await run({ ctor });
    expect(stripe.rec.create.at(-1)).toEqual({ layout: "expanded" });
    expect(errorText()).toBe("");
  });
  it("is left out after a payment that failed with it", async () => {
    const stripe = fakeStripe();
    const ctor = (k, o) => ({ initCheckoutFormSdk: (x) => ({ ...stripe.ctor(k, o).initCheckoutFormSdk(x), loadActions: async () => ({ type: "success", actions: { confirm: async () => { throw new Error("address"); } } }) }) });
    await run({ ctor });
    await stripe.rec.on.confirm({});
    expect(errorText()).toContain("Reload the page");
    await run(stripe);
    expect(stripe.rec.create.at(-1)).toEqual({ layout: "expanded" });
  });
});

describe("checkout page", () => {
  it("quotes the cart, then starts the embedded form with the secret from the engine", async () => {
    seed([{ variantId: "v1", quantity: 2 }]);
    const root = page();
    root.style.setProperty("--sf-accent", "#1b5e48");
    const stripe = fakeStripe();
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ clientSecret: "cs_test_secret_abcdefghij" }) });
    initCheckout(root, { fetch: f, loadStripe: async () => stripe.ctor });
    await vi.waitFor(() => expect(state()).toBe("ready"));
    expect(f.calls.map((c) => c.url)).toEqual(["/api/cart/quote", "/api/checkout"]);
    expect(f.calls[1].body).toEqual({ currency: "USD", items: [{ variantId: "v1", quantity: 2 }] });
    expect(document.querySelector("[data-sf-checkout-subtotal]").textContent).toBe("$40.00");
    expect(document.querySelector("[data-sf-checkout-totals]").hidden).toBe(false);
    // Stripe.js call shapes (docs.stripe.com/checkout/form/quickstart; VERIFY against a real test-mode session)
    expect(stripe.rec.ctor).toEqual([["pk_test_abcdefghij1234", { developerTools: { assistant: { enabled: false } } }]]);
    expect(stripe.rec.init[0].clientSecret).toBe("cs_test_secret_abcdefghij");
    expect(stripe.rec.init[0].appearance).toMatchObject({ theme: "stripe", variables: { colorPrimary: "#1b5e48" } });
    expect(stripe.rec.create).toEqual([{ layout: "expanded" }]);
    expect(stripe.rec.mount).toEqual(["#sf-checkout-mount"]);
    // confirming passes Stripe's own event back
    await stripe.rec.on.confirm({ id: "evt" });
    expect(stripe.rec.confirm).toEqual([{ formConfirmEvent: { id: "evt" } }]);
  });

  it("with no publishable key it says checkout is not available and asks for nothing but prices", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c) });
    initCheckout(page({ pk: "" }), { fetch: f, loadStripe: async () => { throw new Error("must not load Stripe"); } });
    await vi.waitFor(() => expect(state()).toBe("off"));
    expect(note()).toBe(TEXT.ckNotConfigured("help@example.com"));
    expect(f.calls.map((c) => c.url)).toEqual(["/api/cart/quote"]);
  });

  it("an empty cart sends nobody to Stripe", async () => {
    const f = mockFetch({});
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe().ctor });
    await flush();
    expect(f.calls).toHaveLength(0);
    expect(document.querySelector("[data-sf-checkout-lines]").textContent).toContain(TEXT.ckEmpty);
    expect(state()).toBe("idle");
  });

  it("when the engine says checkout is not configured it explains, once, and does not loop", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ error: "checkout_not_configured" }, 500) });
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe().ctor });
    await vi.waitFor(() => expect(errorText()).toContain("help@example.com"));
    expect(note()).toBe(TEXT.ckPaymentOff);
    await new Promise((r) => setTimeout(r, 50));
    expect(f.calls.filter((c) => c.url === "/api/checkout")).toHaveLength(1);
  });

  it.each([
    ["currency_not_available", 400, /currency/i],
    ["store_unavailable", 503, /not taking orders/],
    ["stripe_error", 502, /payment provider/],
    ["internal_error", 500, /Something went wrong/],
  ])("shows a clear message for %s", async (code, status, pattern) => {
    seed([{ variantId: "v1", quantity: 1 }]);
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ error: code }, status) });
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe().ctor });
    await vi.waitFor(() => expect(errorText()).toMatch(pattern));
    expect(errorText()).toContain(TEXT.ckStartFailed);
    expect(state()).toBe("idle");
    expect(document.querySelector("[data-sf-checkout-error] button").textContent).toBe(TEXT.retry);
  });

  it("unavailable_item re-checks the cart and then shows what is unavailable", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    let quotes = 0;
    const f = mockFetch({
      "/api/cart/quote": (_u, _i, c) => { quotes += 1; return quote(c); },
      "/api/checkout": res({ error: "unavailable_item" }, 409),
    });
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe().ctor });
    await vi.waitFor(() => expect(quotes).toBe(2));
    expect(errorText()).toMatch(/no longer available/);
  });

  it("retry after a failed start tries again", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    let ok = false;
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": () => (ok ? res({ clientSecret: "cs_test_secret_abcdefghij" }) : res({ error: "stripe_error" }, 502)) });
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe().ctor });
    await vi.waitFor(() => expect(errorText()).not.toBe(""));
    ok = true;
    document.querySelector("[data-sf-checkout-error] button").click();
    await vi.waitFor(() => expect(state()).toBe("ready"));
    expect(errorText()).toBe("");
  });

  it("when Stripe.js cannot load it says so and says nothing was charged", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ clientSecret: "cs_test_secret_abcdefghij" }) });
    initCheckout(page(), { fetch: f, loadStripe: async () => null });
    await vi.waitFor(() => expect(errorText()).toContain(TEXT.ckStripeBlocked));
    expect(note()).toBe(TEXT.ckPaymentNotLoaded);
  });

  it("when mounting or loading the form fails it asks for a reload instead of hanging", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ clientSecret: "cs_test_secret_abcdefghij" }) });
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe({ loadResult: { type: "error" } }).ctor });
    await vi.waitFor(() => expect(errorText()).toContain(TEXT.ckMountFailed));
    expect(document.querySelector("[data-sf-checkout-error] button").textContent).toBe(TEXT.ckReload);
  });

  it("a failed confirm shows a message and lets the shopper try again", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    const stripe = fakeStripe();
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ clientSecret: "cs_test_secret_abcdefghij" }) });
    initCheckout(page(), { fetch: f, loadStripe: async () => stripe.ctor });
    await vi.waitFor(() => expect(state()).toBe("ready"));
    // make actions.confirm throw on the next call
    stripe.rec.confirm.push = () => { throw new Error("declined"); };
    await stripe.rec.on.confirm({});
    expect(errorText()).toContain(TEXT.ckConfirmFailed);
  });

  it("never starts payment while a line is unavailable", async () => {
    seed([{ variantId: "v1", quantity: 1 }, { variantId: "gone", quantity: 1 }]);
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ clientSecret: "cs_test_secret_abcdefghij" }) });
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe().ctor });
    await vi.waitFor(() => expect(note()).toBe(TEXT.ckPaymentWaitUnavailable));
    expect(f.calls.some((c) => c.url === "/api/checkout")).toBe(false);
    // removing the unavailable line unblocks it
    document.querySelector("[data-remove=gone]").click();
    await vi.waitFor(() => expect(state()).toBe("ready"));
    expect(JSON.parse(localStorage.getItem(STORAGE.cart)).lines).toEqual([{ variantId: "v1", quantity: 1 }]);
  });

  it("does not start payment when prices could not be checked", async () => {
    seed([{ variantId: "v1", quantity: 1 }]);
    const f = mockFetch({ "/api/cart/quote": res({ error: "x" }, 500), "/api/checkout": res({ clientSecret: "cs_test_secret_abcdefghij" }) });
    initCheckout(page(), { fetch: f, loadStripe: async () => fakeStripe().ctor });
    await vi.waitFor(() => expect(note()).toBe(TEXT.ckPaymentWaitError));
    expect(document.querySelector("[data-sf-checkout-lines] [role=alert]").textContent).toContain(TEXT.quoteFailedTitle);
    expect(document.querySelector("[data-sf-checkout-subtotal]").textContent).toBe("\u2014");
    expect(f.calls.some((c) => c.url === "/api/checkout")).toBe(false);
  });

  it("works with storage blocked (empty cart) and returns null on a page without the hooks", () => {
    page();
    expect(initCheckout(document.querySelector("[data-sf-checkout]"), { fetch: mockFetch({}), storage: blockedStorage })).not.toBeNull();
    document.body.innerHTML = "<main data-sf-checkout></main>";
    expect(initCheckout(document.querySelector("main"), {})).toBeNull();
  });

  it("appearanceFrom reads only literal colours from the page's tokens", () => {
    const el = document.createElement("div");
    el.style.setProperty("--sf-accent", "#112233");
    el.style.setProperty("--sf-bg", "var(--x)");
    el.style.setProperty("--sf-font", "Georgia, serif");
    document.body.append(el);
    expect(appearanceFrom(el)).toEqual({ theme: "stripe", labels: "above", variables: { colorPrimary: "#112233", fontFamily: "Georgia, serif" } });
  });

  it("loads Stripe.js once from js.stripe.com and resolves null when blocked", async () => {
    delete window.Stripe;
    const p = loadStripeJs();
    const script = document.head.querySelector(`script[src="${STRIPE_JS}"]`);
    expect(script).not.toBeNull();
    expect(loadStripeJs()).toBe(p);
    script.onerror();
    expect(await p).toBeNull();
    const again = loadStripeJs(); // after a failure it may try again
    expect(again).not.toBe(p);
    window.Stripe = () => {};
    script.remove(); document.head.querySelectorAll("script").forEach((s) => s.remove());
    expect(await loadStripeJs()).toBe(window.Stripe);
    delete window.Stripe;
  });
});

describe("confirmation page", () => {
  const confirmation = (kind, extra = "") => {
    document.body.setAttribute("data-sf-currency", "USD");
    document.body.innerHTML = `<main data-sf-confirmation="${kind}" ${extra}><h1>Heading</h1><p data-sf-confirmation-message>Waiting</p><p data-sf-confirmation-timeout hidden>Contact us</p></main>`;
    return document.querySelector("main");
  };
  const at = (query) => window.history.replaceState(null, "", `/checkout/success${query}`);

  it("paid: empties the cart and tells the rest of the page", () => {
    seed([{ variantId: "v1", quantity: 2 }]);
    const sync = vi.fn();
    document.addEventListener(EVENTS.sync, sync);
    initConfirmation(confirmation("paid", "data-sf-clear-cart"), {});
    expect(JSON.parse(localStorage.getItem(STORAGE.cart)).lines).toEqual([]);
    expect(sync).toHaveBeenCalledOnce();
  });

  it("paid without the clear-cart flag leaves the cart alone", () => {
    seed([{ variantId: "v1", quantity: 2 }]);
    initConfirmation(confirmation("paid"), {});
    expect(JSON.parse(localStorage.getItem(STORAGE.cart)).lines).toHaveLength(1);
  });

  it("pending: polls order-status and reloads once it is paid", async () => {
    at("?session_id=cs_test_abcdefghij");
    const states = ["pending", "pending", "paid"];
    const f = mockFetch({ "/api/order-status": () => res({ state: states.shift() }) });
    const reload = vi.fn();
    const root = confirmation("pending");
    initConfirmation(root, { fetch: f, everyMs: 5, limitMs: 5000, reload });
    expect(root.getAttribute("aria-busy")).toBe("true");
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(f.calls.map((c) => c.url)).toEqual(Array(3).fill("/api/order-status?session_id=cs_test_abcdefghij"));
  });

  it("pending: gives up after the time limit with an honest message", async () => {
    at("?session_id=cs_test_abcdefghij");
    const f = mockFetch({ "/api/order-status": res({ state: "pending" }) });
    const root = confirmation("pending");
    initConfirmation(root, { fetch: f, everyMs: 5, limitMs: 30, reload: vi.fn() });
    await vi.waitFor(() => expect(root.querySelector("h1").textContent).toBe(TEXT.cfStillConfirming));
    expect(root.querySelector("[data-sf-confirmation-timeout]").hidden).toBe(false);
    expect(root.querySelector("[data-sf-confirmation-message]").textContent).toBe(TEXT.cfSlow);
    expect(root.hasAttribute("aria-busy")).toBe(false);
  });

  it("pending: survives network errors and gives up on not_found", async () => {
    at("?session_id=cs_test_abcdefghij");
    const answers = [new Error("offline"), res({ state: "not_found" })];
    const f = mockFetch({ "/api/order-status": () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; } });
    const root = confirmation("pending");
    initConfirmation(root, { fetch: f, everyMs: 5, limitMs: 5000, reload: vi.fn() });
    await vi.waitFor(() => expect(root.querySelector("h1").textContent).toBe(TEXT.cfStillConfirming));
    expect(f.calls).toHaveLength(2);
  });

  it("pending with a malformed session id does not call the API", async () => {
    at("?session_id=%3Cscript%3E");
    const f = mockFetch({});
    const root = confirmation("pending");
    initConfirmation(root, { fetch: f, everyMs: 5, reload: vi.fn() });
    expect(root.querySelector("[data-sf-confirmation-timeout]").hidden).toBe(false);
    await flush();
    expect(f.calls).toHaveLength(0);
  });
});
