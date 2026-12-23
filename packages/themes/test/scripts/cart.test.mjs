// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EVENTS, STORAGE, TEXT } from "../../shared/public/js/contract.js";
import { initCart } from "../../shared/public/js/cart.js";
import { blockedStorage, flush, mockFetch, res, stubBrowser, trackListeners } from "./helpers.mjs";

const quoteBody = (lines, over = {}) => ({
  currency: "USD", currencySymbol: "$", subtotalMinor: 0, allAvailable: true, maxQuantityPerLine: 10, ...over,
  lines: lines.map((l) => ({ productSlug: "thing", title: "Thing " + l.variantId, variantTitle: "", unitAmountMinor: 1250, available: true, reason: null, image: null, ...l, lineTotalMinor: 1250 * l.quantity })),
});
// The quote the fake server gives: every line priced at 12.50, unless the id is "gone" or "sold".
const server = () => mockFetch({
  "/api/cart/quote": (_u, _i, call) => res(quoteBody(call.body.items.map((i) => ({ ...i, variantId: i.variantId, ...(i.variantId === "gone" ? { available: false, reason: "removed", unitAmountMinor: null } : {}), ...(i.variantId === "sold" ? { available: false, reason: "sold_out" } : {}) })))),
});

let cleanup;
const events = [];
const record = (e) => events.push([e.type, e.detail]);

function page() {
  document.body.setAttribute("data-sf-currency", "USD");
  document.body.setAttribute("data-sf-symbol", "$");
  document.body.innerHTML = `
    <a href="/checkout" data-sf-cart-open id="opener">Cart <span data-sf-cart-count>0</span></a>
    <main id="main"><button id="quick" data-sf-add-variant="v1">Quick add</button></main>
    <div data-sf-live></div>
    <div data-sf-cart-root data-sf-shipping="Shipping is worked out later." data-sf-note="Prices include what the store says they include."></div>`;
}
const add = (variantId, quantity, open) => document.dispatchEvent(new CustomEvent(EVENTS.add, { detail: { variantId, quantity, open } }));
const panel = () => document.querySelector(".sf-cart__panel");
const names = () => [...document.querySelectorAll(".sf-cart__name")].map((n) => n.textContent);
const stored = () => JSON.parse(localStorage.getItem(STORAGE.cart));

beforeEach(() => {
  localStorage.clear();
  events.length = 0;
  stubBrowser();
  page();
  cleanup = trackListeners();
  for (const t of [EVENTS.added, EVENTS.changed]) document.addEventListener(t, record);
});
afterEach(() => { cleanup(); document.documentElement.className = ""; });

describe("cart drawer", () => {
  it("starts closed and empty: count 0, nothing built until needed, no request made", () => {
    const f = server();
    initCart({ fetch: f });
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("0");
    expect(panel()).toBeNull();
    expect(f.calls).toHaveLength(0);
  });

  it("add event: stores ids and quantities, opens a modal dialog, shows server prices, announces", async () => {
    const f = server();
    initCart({ fetch: f });
    add("v1", 2);
    expect(stored()).toEqual({ currency: "USD", lines: [{ variantId: "v1", quantity: 2 }] });
    expect(panel().getAttribute("role")).toBe("dialog");
    expect(panel().getAttribute("aria-modal")).toBe("true");
    expect(panel().inert).toBe(false);
    expect(document.activeElement).toBe(panel());
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("2");
    expect(document.getElementById("opener").getAttribute("aria-label")).toBe("Cart, 2 items");
    await flush(); // quote request
    await flush();
    expect(f.calls.map((c) => c.url)).toEqual(["/api/cart/quote"]);
    expect(f.calls[0].body).toEqual({ currency: "USD", items: [{ variantId: "v1", quantity: 2 }] });
    expect(document.querySelector(".sf-cart__subtotal").textContent).toBe("$25.00");
    expect(document.querySelector(".sf-cart__price").textContent).toBe("$25.00");
    expect(document.querySelector(".sf-cart__each").textContent).toBe("$12.50 each");
    expect(document.querySelector(".sf-cart__shipping").textContent).toBe("Shipping is worked out later.");
    expect(document.querySelector(".sf-cart__note").textContent).toContain("Prices include");
    expect(document.querySelector("a.sf-cart__go").getAttribute("aria-disabled")).toBeNull();
    const added = events.find(([t]) => t === EVENTS.added)[1];
    expect(added).toMatchObject({ variantId: "v1", status: "added", count: 2, message: TEXT.added });
  });

  it("makes the page behind it inert while open, and restores it, with focus returning to the opener", async () => {
    initCart({ fetch: server() });
    const opener = document.getElementById("opener");
    opener.focus();
    opener.click();
    expect(document.getElementById("main").inert).toBe(true);
    expect(document.querySelector("[data-sf-live]").inert).toBeFalsy(); // announcements keep working
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(document.getElementById("main").inert).toBe(false);
    expect(panel().inert).toBe(true);
    expect(document.activeElement).toBe(opener);
    expect(document.documentElement.classList.contains("sf-cart-lock")).toBe(false);
  });

  it("closes from the close button, the backdrop and Continue shopping", async () => {
    initCart({ fetch: server() });
    for (const pick of [".sf-cart__close", ".sf-cart__backdrop"]) {
      document.getElementById("opener").click();
      expect(panel().hasAttribute("data-open")).toBe(true);
      document.querySelector(pick).click();
      expect(panel().hasAttribute("data-open")).toBe(false);
    }
    add("v1", 1);
    await flush();
    document.querySelector(".sf-cart__more").click();
    expect(panel().hasAttribute("data-open")).toBe(false);
  });

  it("an empty cart shows a way back to the shop", () => {
    initCart({ fetch: server() });
    document.getElementById("opener").click();
    expect(panel().textContent).toContain(TEXT.cartEmpty);
    expect(panel().querySelector("a.sf-cart__browse").getAttribute("href")).toBe("/collections/all");
  });

  it("plus, minus and remove change the stored cart and re-ask for prices", async () => {
    const f = server();
    initCart({ fetch: f });
    add("v1", 1);
    await flush(); await flush();
    document.querySelector('[data-act="inc"]').click();
    expect(stored().lines[0].quantity).toBe(2);
    document.querySelector('[data-act="dec"]').click();
    document.querySelector('[data-act="dec"]').click(); // below 1 removes the line
    expect(stored().lines).toEqual([]);
    expect(panel().textContent).toContain(TEXT.cartEmpty);
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("0");
    add("v2", 1);
    await flush();
    document.querySelector('[data-act="rm"]').click();
    expect(stored().lines).toEqual([]);
  });

  it("stops at the per-line maximum the server reports", async () => {
    const f = mockFetch({ "/api/cart/quote": (_u, _i, call) => res(quoteBody(call.body.items, { maxQuantityPerLine: 3 })) });
    initCart({ fetch: f });
    add("v1", 3);
    await flush(); await flush();
    expect(document.querySelector('[data-act="inc"]').disabled).toBe(true);
    add("v1", 1);
    expect(stored().lines[0].quantity).toBe(3);
    expect(events.filter(([t]) => t === EVENTS.added).pop()[1].status).toBe("capped");
  });

  it("flags unavailable lines, pauses checkout, and lets the shopper remove them", async () => {
    initCart({ fetch: server() });
    add("v1", 1, false);
    add("gone", 1, false);
    document.getElementById("opener").click();
    await flush(); await flush();
    expect(panel().querySelector("[role=alert]").textContent).toContain(TEXT.unavailableOne);
    expect(document.querySelector("a.sf-cart__go").getAttribute("aria-disabled")).toBe("true");
    const blocked = new MouseEvent("click", { bubbles: true, cancelable: true });
    document.querySelector("a.sf-cart__go").dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true); // a disabled checkout link does not navigate
    expect(panel().textContent).toContain(TEXT.reasonRemoved);
    document.querySelector('.sf-cart__line.is-unavailable [data-act="rm"]').click();
    expect(names()).toEqual(["Thing v1"]);
    // Checkout stays paused until the server has priced the new cart (the re-quote is debounced by 250 ms).
    expect(document.querySelector("a.sf-cart__go").getAttribute("aria-disabled")).toBe("true");
    await vi.waitFor(() => expect(document.querySelector("a.sf-cart__go").getAttribute("aria-disabled")).toBeNull());
  });

  it("when prices cannot be fetched it says so, keeps the cart, offers retry and never enables checkout", async () => {
    let up = false;
    const f = mockFetch({ "/api/cart/quote": (_u, _i, call) => (up ? res(quoteBody(call.body.items)) : res({ error: "x" }, 500)) });
    initCart({ fetch: f });
    add("v1", 1);
    await flush(); await flush();
    expect(panel().querySelector("[role=alert]").textContent).toContain(TEXT.quoteFailedTitle);
    expect(document.querySelector(".sf-cart__subtotal").textContent).toBe("\u2014");
    expect(document.querySelector(".sf-cart__price")).toBeNull();
    expect(document.querySelector("a.sf-cart__go").getAttribute("aria-disabled")).toBe("true");
    expect(stored().lines).toHaveLength(1);
    up = true;
    document.querySelector('[data-act="retry"]').click();
    await flush(); await flush();
    expect(document.querySelector(".sf-cart__subtotal").textContent).toBe("$12.50");
  });

  it("quick add and a quiet add (open:false) do not open the drawer", async () => {
    initCart({ fetch: server() });
    document.getElementById("quick").click();
    expect(stored().lines[0].variantId).toBe("v1");
    expect(panel()).not.toBeNull(); // quick add opens it
    document.querySelector(".sf-cart__close").click();
    add("v2", 1, false);
    expect(panel().hasAttribute("data-open")).toBe(false);
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("2");
  });

  it("ignores an add with a bad id and says so", () => {
    initCart({ fetch: server() });
    add("bad id!", 1);
    add("v1", 0);
    expect(localStorage.getItem(STORAGE.cart)).toBeNull();
    expect(events.filter(([t]) => t === EVENTS.added).map(([, d]) => d.status)).toEqual(["invalid", "invalid"]);
  });

  it("traps Tab inside the open drawer", async () => {
    initCart({ fetch: server() });
    add("v1", 1);
    await flush(); await flush();
    const items = [...panel().querySelectorAll("a[href],button:not([disabled])")].filter((e) => e.getAttribute("aria-disabled") !== "true");
    items.at(-1).focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(items[0]);
    items[0].focus();
    const back = new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true });
    document.dispatchEvent(back);
    expect(document.activeElement).toBe(items.at(-1));
  });

  it("survives corrupt storage and picks up a cart from another tab", async () => {
    localStorage.setItem(STORAGE.cart, "{{ nope");
    initCart({ fetch: server() });
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("0");
    localStorage.setItem(STORAGE.cart, JSON.stringify({ currency: "USD", lines: [{ variantId: "v9", quantity: 4 }] }));
    window.dispatchEvent(new StorageEvent("storage", { key: STORAGE.cart }));
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("4");
  });

  it("works for the page when storage is blocked (the cart lives in memory)", () => {
    initCart({ fetch: server(), storage: blockedStorage });
    add("v1", 2);
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("2");
  });

  it("uses the page's currency, not a stale stored one", () => {
    localStorage.setItem(STORAGE.cart, JSON.stringify({ currency: "GBP", lines: [{ variantId: "v1", quantity: 1 }] }));
    const f = server();
    initCart({ fetch: f });
    document.getElementById("opener").click();
    return flush().then(flush).then(() => expect(f.calls[0].body.currency).toBe("USD"));
  });

  it("builds its own root when the theme has none", () => {
    document.querySelector("[data-sf-cart-root]").remove();
    initCart({ fetch: server() });
    expect(document.querySelector("[data-sf-cart-root]")).not.toBeNull();
  });

  it("puts text from the API in as text, never as markup", async () => {
    const f = mockFetch({ "/api/cart/quote": (_u, _i, call) => res(quoteBody(call.body.items.map((i) => ({ ...i, title: '<img src=x onerror="window.pwned=1">' })))) });
    initCart({ fetch: f });
    add("v1", 1);
    await flush(); await flush();
    expect(panel().querySelector("img[src=x]")).toBeNull();
    expect(names()[0]).toBe('<img src=x onerror="window.pwned=1">');
  });
});
