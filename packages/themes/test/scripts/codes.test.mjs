// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE, TEXT } from "../../shared/public/js/contract.js";
import { initCheckout, initConfirmation } from "../../shared/public/js/checkout.js";
import { mockFetch, res, stubBrowser, trackListeners } from "./helpers.mjs";

// The code field at checkout, against an engine stand-in that knows one code: TEN takes 5.00 off a 20.00 cart.
let cleanup;
let known;
const $ = (s) => document.querySelector(s);
const secret = "cs_test_secret_abcdefghij";

function page({ codes = true, pk = "pk_test_abcdefghij1234" } = {}) {
  document.body.setAttribute("data-sf-currency", "USD");
  document.body.setAttribute("data-sf-symbol", "$");
  document.body.innerHTML = `<main data-sf-checkout data-sf-pk="${pk}"><div data-sf-checkout-lines></div><div data-sf-checkout-totals hidden><b data-sf-checkout-subtotal></b></div>${codes ? "<div data-sf-checkout-codes></div>" : ""}
    <p data-sf-checkout-status></p><div data-sf-checkout-error hidden></div><div data-sf-checkout-embed data-state="idle"><div data-sf-checkout-mount></div><p data-sf-checkout-note></p></div></main>`;
  return $("[data-sf-checkout]");
}
const quote = (_u, _i, call) => {
  const asked = call.body.codes;
  const applied = (asked || []).filter((c) => c.toUpperCase() === "TEN" && known).map(() => ({ kind: "discount", code: "TEN", label: "Discount (TEN)", amountMinor: 500 }));
  const problems = (asked || []).filter((c) => c.toUpperCase() !== "TEN" || !known).map((code) => ({ code, error: "not_found", message: "That code did not work. Check it and try again." }));
  return res({
    currency: "USD", currencySymbol: "$", subtotalMinor: 2000, allAvailable: true, maxQuantityPerLine: 10,
    lines: call.body.items.map((i) => ({ ...i, productSlug: "p", title: "Thing", variantTitle: "", unitAmountMinor: 2000, lineTotalMinor: 2000, available: true, reason: null, image: null })),
    ...(asked ? { codes: { applied, problems, discountMinor: applied.length * 500, totalMinor: 2000 - applied.length * 500 } } : {}),
  });
};
const stripe = () => ({ initCheckoutFormSdk: () => ({ createForm: () => ({ mount() {}, on() {} }), loadActions: async () => ({ type: "success", actions: {} }) }) });
const start = (o = {}, routes = {}) => {
  const f = mockFetch({ "/api/cart/quote": quote, "/api/checkout": (_u, _i, c) => res({ clientSecret: secret, ...(c.body.codes ? { checkoutId: "11111111-1111-4111-8111-111111111111" } : {}) }), ...routes });
  const opts = { fetch: f, loadStripe: async () => stripe, reload: vi.fn(), go: vi.fn() };
  initCheckout(page(o), opts);
  return { f, ...opts };
};
const ready = () => vi.waitFor(() => expect($("[data-sf-checkout-embed]").getAttribute("data-state")).toBe("ready"));
const say = () => $(".sf-ck__codemsg").textContent;
async function use(code) {
  $("#sf-code").value = code;
  $(".sf-ck__codeform").dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  await vi.waitFor(() => expect($(".sf-ck__codebtn").disabled).toBe(false));
  await new Promise((r) => setTimeout(r, 0));
}

beforeEach(() => { known = true; localStorage.clear(); sessionStorage.clear(); localStorage.setItem(STORAGE.cart, JSON.stringify({ currency: "USD", lines: [{ variantId: "v1", quantity: 1 }] })); stubBrowser(); cleanup = trackListeners(); vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the code field", () => {
  it("is not there without the theme's place for it, and nothing about codes is sent", async () => {
    sessionStorage.setItem(STORAGE.codes, JSON.stringify({ codes: ["TEN"] }));
    const { f } = start({ codes: false });
    await ready();
    expect($("#sf-code")).toBeNull();
    for (const c of f.calls) expect(Object.keys(c.body).sort()).toEqual(["currency", "items"]);
  });
  it("shows the new total and starts a fresh payment form, which holds the code", async () => {
    const one = start();
    await ready();
    await use(" ten ");
    expect(one.reload).toHaveBeenCalledOnce();
    expect(JSON.parse(sessionStorage.getItem(STORAGE.codes)).codes).toEqual(["TEN"]);
    // the page loads again
    const two = start();
    await ready();
    expect($(".sf-ck__sum--pay").textContent).toBe("To pay$15.00");
    expect($(".sf-ck__codes").textContent).toContain("Discount (TEN) Remove-$5.00");
    expect(say()).toBe(TEXT.codeApplied);
    expect(document.activeElement.id).toBe("sf-code");
    expect(two.f.calls.at(-1).body.codes).toEqual(["TEN"]);
    expect(localStorage.getItem(STORAGE.checkoutId)).toBe("11111111-1111-4111-8111-111111111111");
    // and next time the checkout it holds is replaced
    const three = start();
    await ready();
    expect(three.f.calls.at(-1).body.replaces).toBe("11111111-1111-4111-8111-111111111111");
    // taking it off
    $("[aria-label='Remove Discount (TEN)']").click();
    await vi.waitFor(() => expect(three.reload).toHaveBeenCalledOnce());
    expect(JSON.parse(sessionStorage.getItem(STORAGE.codes)).codes).toEqual([]);
  });
  it("works before payment is set up: the total changes without loading the page again", async () => {
    const { reload } = start({ pk: "" });
    await vi.waitFor(() => expect($("[data-sf-checkout-embed]").getAttribute("data-state")).toBe("off"));
    await use("TEN");
    expect(reload).not.toHaveBeenCalled();
    expect($(".sf-ck__sum--pay").textContent).toBe("To pay$15.00");
  });
  it("says what is wrong and keeps the payment form", async () => {
    const { reload } = start();
    await ready();
    await use("nope");
    expect(say()).toBe("That code did not work. Check it and try again.");
    expect($("#sf-code").getAttribute("aria-invalid")).toBe("true");
    await use("");
    expect(say()).toBe(TEXT.codeEmpty);
    expect(reload).not.toHaveBeenCalled();
  });
  it("a code that stopped working is dropped with the reason, and payment goes on without it", async () => {
    sessionStorage.setItem(STORAGE.codes, JSON.stringify({ codes: ["TEN"] }));
    const { f } = start({}, { "/api/checkout": (_u, _i, c) => (c.body.codes ? res({ error: "code_problem", code: "TEN", message: "That code has been used up." }, 409) : res({ clientSecret: secret })) });
    await ready();
    expect(say()).toBe("That code has been used up.");
    expect(f.calls.at(-1).body.codes).toBeUndefined();
    expect($(".sf-ck__sum--pay").hidden).toBe(true);
  });
  it("goes to the order when the earlier checkout was paid after all", async () => {
    localStorage.setItem(STORAGE.checkoutId, "11111111-1111-4111-8111-111111111111");
    const { go } = start({}, { "/api/checkout": res({ error: "already_paid", sessionId: "cs_test_12345678" }, 409) });
    await vi.waitFor(() => expect(go).toHaveBeenCalledWith("/checkout/success?session_id=cs_test_12345678"));
  });
  it("too many tries is said plainly", async () => {
    let n = 0;
    start({}, { "/api/cart/quote": (u, i, c) => (n++ ? res({ error: "rate_limited" }, 429) : quote(u, i, c)) });
    await ready();
    await use("TEN");
    expect(say()).toBe(TEXT.codeTooMany);
  });
  it("a code that makes a gift card unnecessary is accepted, and says which card", async () => {
    const covered = "Your order is covered already, so the gift card ending CARD is not needed.";
    sessionStorage.setItem(STORAGE.codes, JSON.stringify({ codes: ["CARD"] }));
    start({}, { "/api/cart/quote": async (u, i, c) => {
      const asked = c.body.codes || [];
      const free = asked.some((x) => x.toUpperCase() === "FREE");
      const base = await quote(u, i, { ...c, body: { ...c.body, codes: undefined } }).json();
      const applied = free ? [{ kind: "discount", code: "FREE", label: "Discount (FREE)", amountMinor: 2000 }] : asked.length ? [{ kind: "gift_card", code: "CARD", label: "Gift card ending CARD", amountMinor: 1500 }] : [];
      return res({ ...base, codes: { applied, problems: free && asked.length > 1 ? [{ code: "CARD", error: "not_needed", message: covered }] : [], discountMinor: free ? 2000 : 0, totalMinor: free ? 0 : 500 } });
    } });
    await ready();
    await use("free");
    expect(say()).toBe(covered);
    expect(JSON.parse(sessionStorage.getItem(STORAGE.codes)).codes).toEqual(["FREE"]);
  });
  it("too many tries on a kept code does not stand in the way of paying", async () => {
    sessionStorage.setItem(STORAGE.codes, JSON.stringify({ codes: ["TEN"] }));
    const { f } = start({}, { "/api/cart/quote": (u, i, c) => (c.body.codes ? res({ error: "rate_limited" }, 429) : quote(u, i, c)) });
    await ready();
    expect(say()).toBe(TEXT.codeTooMany);
    expect($("[data-sf-checkout-lines]").textContent).toContain("Thing");
    expect(f.calls.filter((c) => c.url.includes("/api/checkout")).every((c) => !c.body.codes)).toBe(true);
  });
  it("the same when only the payment is refused for it", async () => {
    sessionStorage.setItem(STORAGE.codes, JSON.stringify({ codes: ["TEN"] }));
    start({}, { "/api/checkout": (_u, _i, c) => (c.body.codes ? res({ error: "rate_limited" }, 429) : res({ clientSecret: secret })) });
    await ready();
    expect(say()).toBe(TEXT.codeTooMany);
  });
  it("a paid order forgets the code and the checkout it was held for", () => {
    localStorage.setItem(STORAGE.checkoutId, "x");
    sessionStorage.setItem(STORAGE.codes, "{}");
    document.body.innerHTML = `<main data-sf-confirmation="paid" data-sf-clear-cart><h1>Thanks</h1></main>`;
    initConfirmation($("main"));
    expect([localStorage.getItem(STORAGE.checkoutId), sessionStorage.getItem(STORAGE.codes)]).toEqual([null, null]);
  });
  it("draws labels from the server as text", async () => {
    start({ pk: "" }, { "/api/cart/quote": async (u, i, c) => { const r = await (await quote(u, i, c)).json(); if (r.codes) r.codes.applied[0].label = "<img src=x>"; return res(r); } });
    await vi.waitFor(() => expect($("[data-sf-checkout-embed]").getAttribute("data-state")).toBe("off"));
    await use("TEN");
    expect($(".sf-ck__codes img")).toBeNull();
  });
});
