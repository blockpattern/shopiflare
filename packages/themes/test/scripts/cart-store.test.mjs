// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { STORAGE } from "../../shared/public/js/contract.js";
import {
  addToCart, buildView, cartSignature, checkoutErrorMessage, clearCart, createCheckout, emptyCart, fetchQuote, formatMoney, itemCount, loadCart,
  normalizeCart, normalizeOrderStatus, normalizeQuote, parseCart, removeLine, requestBody, saveCart, serializeCart, setCurrency, setQuantity,
} from "../../shared/public/js/cart-store.js";
import { blockedStorage, mockFetch, res } from "./helpers.mjs";

const cart = (lines, currency = "USD") => ({ currency, lines });

describe("cart state", () => {
  it("adds, merges and counts", () => {
    let c = addToCart(emptyCart("USD"), "v1", 2).cart;
    c = addToCart(c, "v2").cart;
    c = addToCart(c, "v1", 3).cart;
    expect(c.lines).toEqual([{ variantId: "v1", quantity: 5 }, { variantId: "v2", quantity: 1 }]);
    expect(itemCount(c)).toBe(6);
  });

  it("caps a line at the per-line maximum and says so", () => {
    const r = addToCart(cart([{ variantId: "v1", quantity: 9 }]), "v1", 5);
    expect(r.status).toBe("capped");
    expect(r.cart.lines[0].quantity).toBe(10);
    expect(addToCart(emptyCart("USD"), "v1", 50, 4)).toMatchObject({ status: "capped", cart: { lines: [{ quantity: 4 }] } });
  });

  it("refuses a 21st different line", () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({ variantId: `v${i}`, quantity: 1 }));
    expect(addToCart(cart(lines), "extra").status).toBe("full");
    expect(addToCart(cart(lines), "v3").status).toBe("added"); // an existing line can still grow
  });

  it("rejects bad ids and quantities without changing the cart", () => {
    const c = cart([{ variantId: "v1", quantity: 1 }]);
    for (const [id, q] of [["", 1], ["a b", 1], ["v1", 0], ["v1", -2], ["v1", Number.NaN], [42, 1], ["x".repeat(65), 1]]) {
      const r = addToCart(c, id, q);
      expect(r.status).toBe("invalid");
      expect(r.cart).toBe(c);
    }
  });

  it("truncates fractional quantities (never rounds up to a float)", () => {
    expect(addToCart(emptyCart("USD"), "v1", 2.9).cart.lines[0].quantity).toBe(2);
  });

  it("sets, clamps and removes quantities; never mutates", () => {
    const c = cart([{ variantId: "v1", quantity: 2 }]);
    expect(setQuantity(c, "v1", 4).lines[0].quantity).toBe(4);
    expect(setQuantity(c, "v1", 99).lines[0].quantity).toBe(10);
    expect(setQuantity(c, "v1", 99, 3).lines[0].quantity).toBe(3);
    expect(setQuantity(c, "v1", 0).lines).toEqual([]);
    expect(removeLine(c, "v1").lines).toEqual([]);
    expect(clearCart(c)).toEqual({ currency: "USD", lines: [] });
    expect(c.lines[0].quantity).toBe(2);
  });

  it("only accepts a three-letter upper-case currency", () => {
    expect(setCurrency(emptyCart("USD"), "GBP").currency).toBe("GBP");
    expect(setCurrency(emptyCart("USD"), "gbp").currency).toBe("USD");
    expect(setCurrency(emptyCart("USD"), "<script>").currency).toBe("USD");
  });

  it("signature changes with lines and currency", () => {
    const a = cart([{ variantId: "v1", quantity: 1 }]);
    expect(cartSignature(a)).toBe(cartSignature(cart([{ variantId: "v1", quantity: 1 }])));
    expect(cartSignature(a)).not.toBe(cartSignature(cart([{ variantId: "v1", quantity: 2 }])));
    expect(cartSignature(a)).not.toBe(cartSignature(cart([{ variantId: "v1", quantity: 1 }], "GBP")));
  });
});

describe("stored carts (corrupt input)", () => {
  it("returns an empty cart for anything that is not a cart", () => {
    for (const raw of [null, undefined, "", "not json", "{", "null", "42", "[]", '"str"', '{"lines":"x"}', '{"lines":null}']) {
      expect(parseCart(raw, "USD").lines).toEqual([]);
    }
  });

  it("keeps good lines and drops bad ones", () => {
    const raw = JSON.stringify({ currency: "AUD1", lines: [{ variantId: "ok", quantity: 2 }, { variantId: "bad id", quantity: 1 }, { variantId: "z", quantity: 0 }, { variantId: "n", quantity: "x" }, null, 7, { quantity: 3 }, { variantId: "ok", quantity: 20 }] });
    const c = parseCart(raw, "USD");
    expect(c.currency).toBe("USD"); // an invalid stored currency falls back to the page's
    expect(c.lines).toEqual([{ variantId: "ok", quantity: 10 }]); // merged, then capped
  });

  it("never keeps more than 20 lines", () => {
    const lines = Array.from({ length: 40 }, (_, i) => ({ variantId: `v${i}`, quantity: 1 }));
    expect(normalizeCart({ currency: "USD", lines }).lines).toHaveLength(20);
  });

  it("does not store anything but ids and quantities (no prices)", () => {
    const c = normalizeCart({ currency: "USD", lines: [{ variantId: "v1", quantity: 1, price: 1, unitAmountMinor: 5 }] });
    expect(JSON.parse(serializeCart(c))).toEqual({ currency: "USD", lines: [{ variantId: "v1", quantity: 1 }] });
  });

  it("round-trips through storage and survives blocked or missing storage", () => {
    localStorage.clear();
    const c = cart([{ variantId: "v1", quantity: 3 }]);
    expect(saveCart(localStorage, c)).toBe(true);
    expect(loadCart(localStorage, "USD")).toEqual(c);
    localStorage.setItem(STORAGE.cart, "{{{");
    expect(loadCart(localStorage, "USD")).toEqual({ currency: "USD", lines: [] });
    expect(saveCart(blockedStorage, c)).toBe(false);
    expect(loadCart(blockedStorage, "USD")).toEqual({ currency: "USD", lines: [] });
    expect(saveCart(null, c)).toBe(false);
    expect(loadCart(null, "USD").lines).toEqual([]);
  });
});

describe("money", () => {
  it("formats integer minor units with grouping and no floats", () => {
    expect(formatMoney(0, "$")).toBe("$0.00");
    expect(formatMoney(5, "$")).toBe("$0.05");
    expect(formatMoney(1999, "$")).toBe("$19.99");
    expect(formatMoney(123456789, "£")).toBe("£1,234,567.89");
    expect(formatMoney(-250, "$")).toBe("-$2.50");
    expect(formatMoney(10, "A$")).toBe("A$0.10");
  });

  it("sums line totals from integer unit prices", () => {
    const quote = normalizeQuote({ currency: "USD", currencySymbol: "$", lines: [
      { variantId: "a", title: "A", quantity: 3, unitAmountMinor: 1999, lineTotalMinor: 5997, available: true, reason: null },
      { variantId: "b", title: "B", quantity: 1, unitAmountMinor: 1, lineTotalMinor: 1, available: true, reason: null },
    ] });
    const view = buildView(cart([{ variantId: "a", quantity: 3 }, { variantId: "b", quantity: 7 }]), quote, "ok");
    expect(view.subtotalMinor).toBe(3 * 1999 + 7);
    expect(Number.isInteger(view.subtotalMinor)).toBe(true);
    expect(view.canCheckout).toBe(true);
  });
});

describe("quote handling", () => {
  const line = (over = {}) => ({ variantId: "a", productSlug: "p", title: "Thing", variantTitle: "Red", quantity: 1, unitAmountMinor: 500, lineTotalMinor: 500, available: true, reason: null, image: { url: "/media/media/x.svg", alt: "x" }, ...over });
  const quote = (lines, over = {}) => ({ currency: "USD", currencySymbol: "$", lines, subtotalMinor: 500, allAvailable: true, maxQuantityPerLine: 4, ...over });

  it("reads the engine's quote shape", () => {
    const q = normalizeQuote(quote([line()]));
    expect(q).toMatchObject({ currency: "USD", symbol: "$", subtotalMinor: 500, maxQty: 4 });
    expect(q.byId.get("a")).toMatchObject({ title: "Thing", variantTitle: "Red", unitMinor: 500, available: true, reason: "" });
  });

  it("treats a missing price as unavailable, and an unknown reason as sold out", () => {
    const q = normalizeQuote(quote([line({ unitAmountMinor: null }), line({ variantId: "b", available: false, reason: "weird" }), line({ variantId: "c", available: false, reason: "removed" })]));
    expect(q.byId.get("a")).toMatchObject({ available: false, reason: "price" });
    expect(q.byId.get("b")).toMatchObject({ available: false, reason: "sold_out" });
    expect(q.byId.get("c").reason).toBe("removed");
  });

  it("rejects things that are not quotes", () => {
    for (const j of [null, undefined, 3, "x", {}, { lines: "no" }]) expect(normalizeQuote(j)).toBeNull();
    expect(normalizeQuote({ lines: [null, 1, { variantId: "bad id" }] }).byId.size).toBe(0);
  });

  it("falls back to 10 when maxQuantityPerLine is not a usable number", () => {
    expect(normalizeQuote(quote([], { maxQuantityPerLine: 0 })).maxQty).toBe(10);
    expect(normalizeQuote(quote([], { maxQuantityPerLine: "3" })).maxQty).toBe(10);
  });

  it("buildView holds checkout back until a quote confirms every line", () => {
    const c = cart([{ variantId: "a", quantity: 1 }, { variantId: "gone", quantity: 1 }]);
    const q = normalizeQuote(quote([line()]));
    expect(buildView(c, q, "ok")).toMatchObject({ canCheckout: false, unavailable: 1 });
    expect(buildView(c, q, "ok").lines[1]).toMatchObject({ state: "unavailable", reason: "removed" });
    expect(buildView(c, null, "loading")).toMatchObject({ canCheckout: false, subtotalMinor: null });
    expect(buildView(c, null, "loading").lines[0].state).toBe("pending");
    expect(buildView(c, null, "error")).toMatchObject({ canCheckout: false, subtotalMinor: null });
    expect(buildView(c, null, "error").lines[0].state).toBe("unknown");
    expect(buildView(emptyCart("USD"), null, "idle").canCheckout).toBe(false);
  });

  it("order status: only paid and not_found are final", () => {
    expect(normalizeOrderStatus({ state: "paid" })).toBe("paid");
    expect(normalizeOrderStatus({ state: "not_found" })).toBe("not_found");
    for (const j of [{ state: "pending" }, { state: "refunded" }, {}, null, "paid", 1]) expect(normalizeOrderStatus(j)).toBe("pending");
  });
});

describe("requests", () => {
  const c = cart([{ variantId: "a", quantity: 2 }, { variantId: "b", quantity: 1 }], "GBP");

  it("builds exactly the body the engine reads: currency and variant ids with quantities", () => {
    expect(requestBody(c)).toEqual({ currency: "GBP", items: [{ variantId: "a", quantity: 2 }, { variantId: "b", quantity: 1 }] });
  });

  it("fetchQuote posts to /api/cart/quote and never throws", async () => {
    const f = mockFetch({ "/api/cart/quote": res({ currency: "GBP", currencySymbol: "£", lines: [] }) });
    const r = await fetchQuote(f, c);
    expect(r.ok).toBe(true);
    expect(f.calls[0]).toMatchObject({ url: "/api/cart/quote", body: requestBody(c) });
    expect(f.calls[0].init.method).toBe("POST");
    expect(await fetchQuote(f, emptyCart("GBP"))).toEqual({ ok: false, error: "empty" });
    expect(f.calls).toHaveLength(1); // an empty cart asks nothing
    expect(await fetchQuote(mockFetch({ "/api/cart/quote": res({}, 500) }), c)).toEqual({ ok: false, error: "http_500" });
    expect(await fetchQuote(mockFetch({ "/api/cart/quote": res({ nope: 1 }) }), c)).toEqual({ ok: false, error: "bad_response" });
    expect(await fetchQuote(mockFetch({ "/api/cart/quote": new Error("offline") }), c)).toEqual({ ok: false, error: "network" });
    const abort = Object.assign(new Error("x"), { name: "AbortError" });
    expect(await fetchQuote(mockFetch({ "/api/cart/quote": abort }), c)).toEqual({ ok: false, error: "aborted" });
  });

  it("createCheckout returns the client secret and nothing about price", async () => {
    const f = mockFetch({ "/api/checkout": res({ clientSecret: "cs_test_abc_secret_123456" }) });
    expect(await createCheckout(f, c)).toEqual({ ok: true, clientSecret: "cs_test_abc_secret_123456" });
    expect(f.calls[0].body).toEqual({ currency: "GBP", items: [{ variantId: "a", quantity: 2 }, { variantId: "b", quantity: 1 }] });
    expect(JSON.stringify(f.calls[0].body)).not.toMatch(/price|amount|total/i);
  });

  it("createCheckout maps every engine error code and bad bodies", async () => {
    for (const code of ["invalid_cart", "currency_not_available", "unavailable_item", "price_missing", "store_unavailable", "checkout_not_configured", "stripe_error", "internal_error"]) {
      const status = code === "unavailable_item" ? 409 : code === "stripe_error" ? 502 : 400;
      expect(await createCheckout(mockFetch({ "/api/checkout": res({ error: code }, status) }), c)).toEqual({ ok: false, code });
    }
    expect(await createCheckout(mockFetch({ "/api/checkout": res("<html>", 502) }), c)).toEqual({ ok: false, code: "internal_error" });
    expect(await createCheckout(mockFetch({ "/api/checkout": res({}) }), c)).toEqual({ ok: false, code: "internal_error" });
    expect(await createCheckout(mockFetch({ "/api/checkout": res({ clientSecret: "short" }) }), c)).toEqual({ ok: false, code: "internal_error" });
    expect(await createCheckout(mockFetch({ "/api/checkout": new Error("offline") }), c)).toEqual({ ok: false, code: "network" });
  });

  it("every error code has a plain message that makes no promise", () => {
    const codes = ["invalid_cart", "currency_not_available", "unavailable_item", "price_missing", "store_unavailable", "checkout_not_configured", "stripe_error", "internal_error", "network", "unknown_code"];
    for (const code of codes) {
      const m = checkoutErrorMessage(code, "GBP", "help@example.com");
      expect(m.length).toBeGreaterThan(10);
      expect(m).not.toMatch(/free shipping|guarantee|refund|\bsale\b/i);
    }
    expect(checkoutErrorMessage("currency_not_available", "GBP")).toContain("GBP");
    expect(checkoutErrorMessage("checkout_not_configured", "", "help@example.com")).toContain("help@example.com");
    expect(checkoutErrorMessage("checkout_not_configured", "", "")).not.toContain("email");
  });
});
