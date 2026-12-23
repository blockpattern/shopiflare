// /checkout and /checkout/success.
//
// How checkout works in this engine (packages/api/src/services/checkout.ts): the page shows the cart and Stripe's EMBEDDED payment form
// (Checkout Session with ui_mode=form). It is not a redirect to a Stripe-hosted page. The script:
//   1. asks POST /api/cart/quote for display prices (so the shopper sees what the server will charge),
//   2. when every line is available, POSTs the cart (variant ids and quantities only, never a price) to /api/checkout, which answers {clientSecret},
//   3. loads Stripe.js from js.stripe.com and mounts the form with that secret. Stripe then redirects to /checkout/success?session_id=...,
//      where the webhook may not have created the order yet: the confirmation page polls GET /api/order-status until it is paid.
// Stripe.js API names were checked against https://docs.stripe.com/checkout/form/quickstart and https://docs.stripe.com/js/initializing on
// 2026-12-22: Stripe(pk, {developerTools}), stripe.initCheckoutFormSdk({clientSecret, appearance}), checkout.createForm({layout}),
// form.mount(selector), checkout.loadActions(), form.on("confirm", ...), actions.confirm({formConfirmEvent}).
// VERIFY with a real test-mode session (no Stripe keys were available when this was written): the whole flow end to end, that the form
// accepts a DOM element as well as a selector (a selector is used here), and how the Appearance `variables` below look.
import { API, ATTR, EVENTS, STORAGE, STRIPE_JS, TEXT, sel } from "./contract.js";
import { buildView, checkoutErrorMessage, clearCart, createCheckout, fetchQuote, formatMoney, loadCart, normalizeOrderStatus, problemText, reasonText, removeLine, saveCart, setCurrency, setQuantity } from "./cart-store.js";
import { forgetCodes, initCodes } from "./codes.js";
import { $, getStorage, h, reducedMotion } from "./dom.js";

// `contact`: the delivery address a signed-in customer saved. Stripe selects the first of `contacts` in the form, and the shopper can change it
// (docs.stripe.com/js/custom_checkout/create_form, read 2026-12-24). A form that fails with it, now or at the payment, is tried without it: nobody loses a sale over an address.
const NO_CONTACT = "sf:checkout-no-contact"; // in sessionStorage, so a reload after a failed payment leaves it out
const session = (fn) => { try { return fn(window.sessionStorage); } catch { return undefined; } };

let stripeLoading = null;
/** Loads Stripe.js once. Resolves to the Stripe constructor, or null when it could not load (offline, blocked). */
export function loadStripeJs() {
  if (window.Stripe) return Promise.resolve(window.Stripe);
  stripeLoading ||= new Promise((resolve) => {
    const el = document.createElement("script");
    el.src = STRIPE_JS;
    el.async = true;
    el.onload = () => resolve(window.Stripe || null);
    el.onerror = () => { stripeLoading = null; resolve(null); };
    document.head.append(el);
  });
  return stripeLoading;
}

/** Reads the page's own colours so Stripe's form matches the theme. Appearance `variables` need literal colours (no var()). Empty values are skipped. */
export function appearanceFrom(root) {
  const cs = getComputedStyle(root);
  const read = (name) => cs.getPropertyValue(name).trim();
  const pick = { colorPrimary: "--sf-accent", colorBackground: "--sf-bg", colorText: "--sf-fg", colorDanger: "--sf-danger" };
  const variables = {};
  for (const [k, v] of Object.entries(pick)) { const val = read(v); if (/^#[0-9a-f]{6}$/i.test(val)) variables[k] = val; }
  const font = read("--sf-font");
  if (font) variables.fontFamily = font;
  return { theme: "stripe", labels: "above", variables };
}



export function initCheckout(root, opts = {}) {
  const storage = opts.storage === undefined ? getStorage() : opts.storage;
  const reload = opts.reload || (() => window.location.reload());
  const go = opts.go || ((url) => window.location.assign(url));
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  const loadStripe = opts.loadStripe || loadStripeJs;
  const pageCurrency = document.body.getAttribute(ATTR.currency) || "";
  const pageSymbol = document.body.getAttribute(ATTR.symbol) || "";
  const publishableKey = (root.getAttribute("data-sf-pk") || "").trim();
  const support = (root.getAttribute("data-sf-support") || "").trim();
  const linesEl = $(sel("checkoutLines"), root);
  const totalsEl = $(sel("checkoutTotals"), root);
  const subtotalEl = $(sel("checkoutSubtotal"), root);
  const statusEl = $(sel("checkoutStatus"), root);
  const errorEl = $(sel("checkoutError"), root);
  const embedEl = $(sel("checkoutEmbed"), root);
  const mountEl = $(sel("checkoutMount"), root);
  const noteEl = $(sel("checkoutNote"), root);
  if (!linesEl || !errorEl || !embedEl || !mountEl) return null;
  if (!mountEl.id) mountEl.id = "sf-checkout-mount";

  let cart = setCurrency(loadCart(storage, pageCurrency), pageCurrency);
  let quote = null;
  let status = "loading";
  let seq = 0;
  let autoStart = true; // false after a failed start, so a failure never retries in a loop; Try again or a changed cart turns it back on
  let started = false; // once the Stripe form exists for this cart, a changed cart means a fresh page and a fresh session
  const symbol = () => (quote && quote.symbol) || pageSymbol || `${cart.currency} `;
  const money = (minor) => formatMoney(minor, symbol());

  // A code changes what is paid, so it needs a new payment form: like a changed cart, that is a fresh page.
  const codes = initCodes(root, { fetchFn, local: storage, session: getStorage("sessionStorage"), cart: () => cart, money, onChange: (q) => { if (started) { reload(); return true; } quote = q; status = "ok"; codes.update(q); autoStart = true; draw(); return false; } });
  let codeRetried = false;

  const setEmbed = (state, text) => { embedEl.setAttribute("data-state", state); if (text !== undefined && noteEl) noteEl.textContent = text; };
  const clearError = () => { errorEl.hidden = true; errorEl.replaceChildren(); };
  function showError(message, extra) {
    errorEl.replaceChildren(h("strong", null, TEXT.ckStartFailed), " ", message, ...(extra ? [" ", extra] : []));
    errorEl.hidden = false;
    errorEl.scrollIntoView({ block: "nearest", behavior: reducedMotion() ? "auto" : "smooth" });
  }
  const linkButton = (label, onclick) => h("button", { type: "button", class: "sf-ck__linkbtn", onclick }, label);
  const reloadButton = () => linkButton(TEXT.ckReload, () => window.location.reload());
  const retryButton = () => linkButton(TEXT.retry, () => { autoStart = true; draw(); });

  function draw() {
    codes.draw();
    const view = buildView(cart, quote, status);
    for (const el of root.querySelectorAll(sel("posted"))) el.hidden = Boolean(quote && quote.digitalOnly);
    linesEl.setAttribute("aria-busy", status === "loading" ? "true" : "false");
    if (cart.lines.length === 0) {
      linesEl.replaceChildren(h("p", { class: "sf-ck__empty" }, TEXT.ckEmpty, " ", h("a", { href: "/collections/all" }, TEXT.cartBrowse)));
      if (totalsEl) totalsEl.hidden = true;
      if (!started) setEmbed("idle", TEXT.ckPaymentWaitEmpty);
      return;
    }
    const notices = [];
    if (status === "error") notices.push(h("p", { class: "sf-ck__notice", role: "alert" }, h("strong", null, TEXT.quoteFailedTitle), " ", TEXT.quoteFailedBody, " ", h("button", { type: "button", class: "sf-ck__linkbtn", "data-act": "retry" }, TEXT.retry)));
    else if (view.unavailable) notices.push(h("p", { class: "sf-ck__notice", role: "alert" }, h("strong", null, problemText(view)[0]), " ", problemText(view)[1]));
    const list = h("ul", { class: "sf-ck__list" }, view.lines.map((l) => {
      const out = l.state === "unavailable";
      const name = l.title || (l.state === "pending" ? `${TEXT.loadingItem}…` : TEXT.item);
      const showPrice = l.state === "ok" && status !== "error";
      const img = l.image && l.image.url ? h("img", { src: l.image.url, alt: l.image.alt || "", loading: "lazy", decoding: "async", width: 64, height: 64 }) : null;
      return h("li", { class: `sf-ck__line${out ? " is-unavailable" : ""}` },
        h("div", { class: "sf-ck__thumb" }, h("span", { class: "sf-ck__img" }, img)),
        h("div", { class: "sf-ck__info" },
          h("div", { class: "sf-ck__name" }, name, h("span", { class: "sf-sr-only" }, `, ${TEXT.quantityOf.toLowerCase()} ${l.quantity}`)),
          l.variantTitle && l.variantTitle.toLowerCase() !== "default" ? h("div", { class: "sf-ck__variant" }, l.variantTitle) : null,
          l.quantity > 1 || l.state === "ok" ? h("div", { class: "sf-ck__qty" }, `${TEXT.quantityOf} ${l.quantity}`) : null,
          out ? h("div", { class: "sf-ck__reason" }, reasonText(l.reason, cart.currency, l.left), " ", l.reason === "not_enough" ? [h("button", { type: "button", class: "sf-ck__linkbtn", "data-fit": l.variantId, "data-to": l.left, "aria-label": `${TEXT.changeTo(l.left)}: ${name}` }, TEXT.changeTo(l.left)), " "] : null, h("button", { type: "button", class: "sf-ck__linkbtn", "data-remove": l.variantId, "aria-label": `${TEXT.remove} ${name}` }, TEXT.remove)) : null),
        showPrice ? h("div", { class: "sf-ck__price" }, money(l.lineMinor)) : null);
    }));
    linesEl.replaceChildren(...notices, list);
    if (totalsEl) totalsEl.hidden = false;
    if (subtotalEl) subtotalEl.textContent = status !== "error" && view.subtotalMinor !== null ? money(view.subtotalMinor) : "\u2014";
    if (statusEl) statusEl.textContent = status === "loading" ? TEXT.ckChecking : "";
    if (started) return;
    if (!publishableKey) { setEmbed("off", TEXT.ckNotConfigured(support)); return; }
    if (view.canCheckout) {
      if (autoStart) void startPayment();
      else setEmbed("idle", TEXT.ckPaymentNotStarted);
    } else {
      setEmbed("idle", status === "loading" ? TEXT.ckPaymentWaitChecking : status === "error" ? TEXT.ckPaymentWaitError : TEXT.ckPaymentWaitUnavailable);
    }
  }

  async function startPayment() {
    started = true;
    clearError();
    setEmbed("loading", TEXT.ckPaymentLoading);
    const [res, StripeCtor] = await Promise.all([createCheckout(fetchFn, cart, codes.extra()), loadStripe()]);
    const fail = async (note, message, extra, code) => {
      started = false; autoStart = false;
      setEmbed("idle", note);
      showError(message, extra);
      if (code === "unavailable_item" || code === "not_enough_stock" || code === "price_missing" || code === "invalid_cart") await requote();
    };
    if (res.ok) codes.started(res);
    // The checkout this one replaces was paid after all: show that order instead of a second payment form.
    if (res.code === "already_paid" && /^cs_[A-Za-z0-9_]{8,250}$/.test(res.sessionId || "")) { go(`/checkout/success?session_id=${encodeURIComponent(res.sessionId)}`); return; }
    if (res.code === "code_problem" || (res.code === "rate_limited" && codes.extra().codes)) {
      started = false; autoStart = !codeRetried; codeRetried = true;
      setEmbed("idle", TEXT.ckPaymentNotStarted);
      if (res.code === "code_problem") codes.refused(res); else codes.paused();
      await requote();
      return;
    }
    if (!res.ok) { await fail(res.code === "checkout_not_configured" ? TEXT.ckPaymentOff : TEXT.ckPaymentNotStarted, checkoutErrorMessage(res.code, cart.currency, support), retryButton(), res.code); return; }
    if (!StripeCtor) { await fail(TEXT.ckPaymentNotLoaded, TEXT.ckStripeBlocked, retryButton()); return; }
    const mountForm = async (contact) => {
      // developerTools.assistant.enabled=false hides Stripe's test-mode "assistant" panel from shoppers (js/initializing, checked 2026-12-22).
      const stripe = StripeCtor(publishableKey, { developerTools: { assistant: { enabled: false } } });
      const checkout = stripe.initCheckoutFormSdk({ clientSecret: res.clientSecret, appearance: appearanceFrom(root) });
      const form = checkout.createForm({ layout: "expanded", ...(contact ? { contacts: [contact] } : {}) });
      setEmbed("mounting", TEXT.ckPaymentLoading);
      form.mount(`#${mountEl.id}`);
      const loaded = await checkout.loadActions();
      if (loaded.type !== "success") throw new Error("loadActions did not succeed");
      form.on("confirm", async (event) => {
        clearError();
        try { await loaded.actions.confirm({ formConfirmEvent: event }); } catch {
          if (contact) session((s) => s.setItem(NO_CONTACT, "1"));
          showError(TEXT.ckConfirmFailed, reloadButton());
        }
      });
      setEmbed("ready", "");
    };
    const contact = session((s) => s.getItem(NO_CONTACT)) ? null : res.contact;
    try {
      try { await mountForm(contact); } catch (err) {
        if (!contact) throw err;
        console.error("checkout: the form did not start with the saved address, trying without it", err);
        mountEl.replaceChildren();
        await mountForm(null);
      }
    } catch (err) {
      console.error("checkout: could not start Stripe's form", err);
      await fail(TEXT.ckPaymentNotLoaded, TEXT.ckMountFailed, reloadButton());
    }
  }

  async function requote() {
    if (cart.lines.length === 0) { status = "idle"; draw(); return; }
    status = "loading";
    draw();
    const mine = ++seq;
    let res = await fetchQuote(fetchFn, cart, undefined, codes.extra());
    if (mine !== seq) return;
    if (res.error === "http_429" && codes.extra().codes) {
      codes.paused();
      res = await fetchQuote(fetchFn, cart, undefined, codes.extra());
      if (mine !== seq) return;
    }
    if (res.ok) { quote = res.quote; status = "ok"; codes.update(quote); } else { status = "error"; }
    draw();
  }

  linesEl.addEventListener("click", (e) => {
    if (!(e.target instanceof Element)) return;
    if (e.target.closest("[data-act='retry']")) { void requote(); return; }
    const rm = e.target.closest("[data-remove]");
    const fit = e.target.closest("[data-fit]");
    if (rm || fit) {
      cart = rm ? removeLine(cart, rm.getAttribute("data-remove")) : setQuantity(cart, fit.getAttribute("data-fit"), Number(fit.getAttribute("data-to")));
      saveCart(storage, cart);
      document.dispatchEvent(new CustomEvent(EVENTS.sync));
      clearError();
      autoStart = true;
      void requote();
    }
  });

  // The cart changed in another tab, or the page came back from the back/forward cache. If the payment form exists it was built for the
  // old cart: start over with a fresh page rather than let someone pay for items they removed.
  const cartChanged = () => {
    if (started) { reload(); return; }
    cart = setCurrency(loadCart(storage, pageCurrency), pageCurrency);
    autoStart = true;
    void requote();
  };
  window.addEventListener("storage", (e) => { if (e.key === STORAGE.cart || e.key === null) cartChanged(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) cartChanged(); });

  void requote();
  return { state: () => ({ cart, status, started }), requote };
}

/** /checkout/success. `paid`: the order exists, so empty the cart. `pending`: poll until the webhook has created the order. */
export function initConfirmation(root, opts = {}) {
  const storage = opts.storage === undefined ? getStorage() : opts.storage;
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  const kind = root.getAttribute(ATTR.confirmation);
  const pageCurrency = document.body.getAttribute(ATTR.currency) || "";
  if (kind === "paid" && root.hasAttribute(ATTR.clearCart)) {
    saveCart(storage, clearCart(loadCart(storage, pageCurrency)));
    forgetCodes(storage, getStorage("sessionStorage"));
    document.dispatchEvent(new CustomEvent(EVENTS.sync));
    return { kind };
  }
  if (kind !== "pending") return { kind };
  const sessionId = new URLSearchParams(window.location.search).get("session_id") || "";
  const message = $(sel("confirmationMessage"), root);
  const timeout = $(sel("confirmationTimeout"), root);
  const heading = root.querySelector("h1");
  const limitMs = opts.limitMs ?? 30000;
  const everyMs = opts.everyMs ?? 2000;
  const giveUp = () => {
    if (heading) heading.textContent = TEXT.cfStillConfirming;
    if (message) message.textContent = TEXT.cfSlow;
    if (timeout) timeout.hidden = false;
    root.removeAttribute("aria-busy");
  };
  if (!/^cs_[A-Za-z0-9_]{8,250}$/.test(sessionId)) { giveUp(); return { kind }; }
  root.setAttribute("aria-busy", "true");
  const startedAt = Date.now();
  const reload = opts.reload || (() => window.location.reload());
  const tick = async () => {
    try {
      const res = await fetchFn(`${API.orderStatus}?session_id=${encodeURIComponent(sessionId)}`, { headers: { accept: "application/json" }, cache: "no-store" });
      if (res.ok) {
        const state = normalizeOrderStatus(await res.json());
        if (state === "paid") { reload(); return; }
        if (state === "not_found") { giveUp(); return; }
      }
    } catch { /* keep waiting; the next tick tries again */ }
    if (Date.now() - startedAt >= limitMs) giveUp(); else window.setTimeout(tick, everyMs);
  };
  window.setTimeout(tick, everyMs);
  return { kind };
}
