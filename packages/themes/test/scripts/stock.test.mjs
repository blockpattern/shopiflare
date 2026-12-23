// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, STORAGE, TEXT } from "../../shared/public/js/contract.js";
import { buildView, normalizeQuote, problemText } from "../../shared/public/js/cart-store.js";
import { initCart } from "../../shared/public/js/cart.js";
import { initCheckout } from "../../shared/public/js/checkout.js";
import { initProduct } from "../../shared/public/js/product.js";
import { mockFetch, res, stubBrowser, trackListeners } from "./helpers.mjs";

// A store that counts its stock: "few" has two left, everything else as many as you like.
const line = (i) => ({ variantId: i.variantId, productSlug: "thing", title: `Thing ${i.variantId}`, variantTitle: "", quantity: i.quantity, unitAmountMinor: 1000, lineTotalMinor: 1000 * i.quantity, image: null, ...(i.variantId === "few" ? { left: 2 } : {}), ...(i.variantId === "few" && i.quantity > 2 ? { available: false, reason: "not_enough" } : i.variantId === "gone" ? { available: false, reason: "removed" } : { available: true, reason: null }) });
const quote = (call) => res({ currency: "USD", currencySymbol: "$", subtotalMinor: 0, allAvailable: true, maxQuantityPerLine: 10, lines: call.body.items.map(line) });
const stored = () => JSON.parse(localStorage.getItem(STORAGE.cart)).lines;
const seed = (lines) => localStorage.setItem(STORAGE.cart, JSON.stringify({ currency: "USD", lines }));

let cleanup;
beforeEach(() => { localStorage.clear(); stubBrowser(); cleanup = trackListeners(); document.body.setAttribute("data-sf-currency", "USD"); window.history.replaceState(null, "", "/"); });
afterEach(() => { cleanup(); document.documentElement.className = ""; });

describe("not enough left", () => {
  it("the cart says how many there are and one press puts it right", async () => {
    document.body.innerHTML = '<div data-sf-live></div><div data-sf-cart-root></div>';
    initCart({ fetch: mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c) }) });
    document.dispatchEvent(new CustomEvent(EVENTS.add, { detail: { variantId: "few", quantity: 5 } }));
    await vi.waitFor(() => expect(document.querySelector(".sf-cart__reason")?.textContent).toContain("Only 2 left"));
    expect(document.querySelector(".sf-cart__panel [role=alert]").textContent).toBe(`${TEXT.shortOne} ${TEXT.changeToContinue}`);
    const fit = document.querySelector('[data-act="fit"]');
    expect(fit.textContent).toBe("Change to 2");
    fit.click();
    expect(stored()).toEqual([{ variantId: "few", quantity: 2 }]);
    await vi.waitFor(() => expect(document.querySelector('[data-act="inc"]')).not.toBeNull());
    expect(document.querySelector('[data-act="inc"]').disabled).toBe(true); // two is all there is
  });

  it("checkout waits, offers the same, and then starts", async () => {
    seed([{ variantId: "few", quantity: 3 }]);
    document.body.innerHTML = '<div data-sf-checkout data-sf-pk="pk_test_x"><div data-sf-checkout-lines></div><div data-sf-checkout-error hidden></div><div data-sf-checkout-embed><p data-sf-checkout-note></p><div data-sf-checkout-mount></div></div></div>';
    const f = mockFetch({ "/api/cart/quote": (_u, _i, c) => quote(c), "/api/checkout": res({ error: "not_enough_stock" }, 409) });
    initCheckout(document.querySelector("[data-sf-checkout]"), { fetch: f, loadStripe: async () => null });
    await vi.waitFor(() => expect(document.querySelector("[data-fit]")).not.toBeNull());
    expect(f.calls.some((c) => c.url === "/api/checkout")).toBe(false);
    document.querySelector("[data-fit]").click();
    expect(stored()).toEqual([{ variantId: "few", quantity: 2 }]);
    // Somebody was faster: the refusal says so and the cart is asked for again.
    await vi.waitFor(() => expect(document.querySelector("[data-sf-checkout-error]").textContent).toMatch(/fewer left than you want/));
    await vi.waitFor(() => expect(f.calls.filter((c) => c.url === "/api/cart/quote").length).toBeGreaterThanOrEqual(3));
  });

  it("words fit what is wrong, and a reason without a number is taken as sold out", () => {
    const view = (items) => buildView({ currency: "USD", lines: items }, normalizeQuote({ lines: items.map(line) }), "ok");
    const few = { variantId: "few", quantity: 3 };
    const gone = { variantId: "gone", quantity: 1 };
    expect(problemText(view([few]))[0]).toBe(TEXT.shortOne);
    expect(problemText(view([gone]))).toEqual([TEXT.unavailableOne, TEXT.removeToContinue]);
    expect(problemText(view([few, gone]))).toEqual([TEXT.mixedProblem, TEXT.changeOrRemove]);
    expect(normalizeQuote({ lines: [{ ...line(few), left: undefined }] }).byId.get("few").reason).toBe("sold_out");
  });
});

describe("product page", () => {
  it("caps the quantity at what is left of the chosen variant and says how many when told to", () => {
    const variants = [
      { id: "a", sku: "A", options: ["Red"], inStock: true, price: "$1.00", media: -1 },
      { id: "b", sku: "B", options: ["Blue"], inStock: true, price: "$1.00", media: -1, max: 2, left: 2 },
      { id: "c", sku: "C", options: ["Green"], inStock: true, price: "$1.00", media: -1, backorder: true },
    ];
    document.body.innerHTML = `<section data-sf-product><script type="application/json" data-sf-product-data>${JSON.stringify({ variants, maxQty: 10 })}</script>
      <select data-sf-option="0"><option>Red</option><option>Blue</option><option>Green</option></select><input data-sf-qty value="1"><button data-sf-qty-step="1">+</button>
      <span data-sf-availability></span><button data-sf-add data-sf-variant-id="a">Add</button></section>`;
    initProduct(document.querySelector("[data-sf-product]"));
    const qty = document.querySelector("[data-sf-qty]");
    const words = () => document.querySelector("[data-sf-availability]").textContent;
    const pick = (x) => { const s = document.querySelector("select"); s.value = x; s.dispatchEvent(new Event("change", { bubbles: true })); };
    expect([qty.max, words()]).toEqual(["10", TEXT.inStock]);
    qty.value = "7";
    pick("Blue");
    expect([qty.value, qty.max, words()]).toEqual(["2", "2", "Only 2 left"]);
    document.querySelector("[data-sf-qty-step]").click();
    expect(qty.value).toBe("2");
    pick("Green");
    expect([qty.max, words()]).toEqual(["10", TEXT.backorder]);
  });
});
