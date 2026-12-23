// The cart: stored in localStorage, count badges in the header, and the cart drawer (a modal dialog built into the cart root).
// Pure logic is in cart-store.js. Public API is the document events in contract.js (EVENTS):
//   in:  sf:cart-add     {variantId, quantity?, open?}      add to the cart (open: false adds quietly)
//   out: sf:cart-added   {variantId, status, count, message} after every add attempt
//        sf:cart-changed {count}                           whenever the count may have changed
//        sf:cart-sync                                       (in) re-read storage, for example after the cart was cleared
import { ATTR, EVENTS, LIMITS, STORAGE, TEXT, sel } from "./contract.js";
import { addToCart, buildView, cartSignature, fetchQuote, formatMoney, itemCount, loadCart, problemText, reasonText, removeLine, saveCart, setCurrency, setQuantity } from "./cart-store.js";
import { $, $$, announce, focusables, getStorage, h } from "./dom.js";

const QUOTE_MAX_AGE_MS = 5 * 60 * 1000;

export function initCart(opts = {}) {
  const storage = opts.storage === undefined ? getStorage() : opts.storage;
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  const body = document.body;
  const page = { currency: body.getAttribute(ATTR.currency) || "", symbol: body.getAttribute(ATTR.symbol) || "" };
  let root = $(sel("cartRoot"));
  if (!root) { root = h("div", { [ATTR.cartRoot]: "" }); body.append(root); }
  const shipping = (root.getAttribute("data-sf-shipping") || "").trim();
  const note = (root.getAttribute("data-sf-note") || "").trim();

  let cart = setCurrency(loadCart(storage, page.currency), page.currency);
  const S = { open: false, built: false, quote: null, quoteSig: "", quoteAt: 0, status: "idle", seq: 0, timer: 0, opener: null, inerted: [], announce: "" };
  let backdrop; let panel;

  const symbol = () => (S.quote && S.quote.symbol) || page.symbol || `${cart.currency} `;
  const money = (minor) => formatMoney(minor, symbol());
  const maxQty = () => (S.quote && S.quote.maxQty) || LIMITS.maxQty;
  const persist = () => saveCart(storage, cart);

  function updateBadges() {
    const n = itemCount(cart);
    $$(sel("cartCount")).forEach((el) => { el.textContent = String(n); });
    $$(sel("cartOpen")).forEach((el) => el.setAttribute("aria-label", TEXT.cartButton(n)));
    document.dispatchEvent(new CustomEvent(EVENTS.changed, { detail: { count: n } }));
  }

  // ---- prices -----------------------------------------------------------------------------------------------------
  const quoteFresh = () => S.status === "ok" && S.quoteSig === cartSignature(cart) && Date.now() - S.quoteAt < QUOTE_MAX_AGE_MS;

  function requestQuote(delay = 0) {
    window.clearTimeout(S.timer);
    S.seq++; // drop any request still in flight
    if (cart.lines.length === 0 || !S.open) { S.status = "idle"; S.quoteSig = ""; if (cart.lines.length === 0) S.quote = null; render(); return; }
    S.status = "loading";
    render();
    S.timer = window.setTimeout(async () => {
      const seq = ++S.seq;
      const sig = cartSignature(cart);
      const res = await fetchQuote(fetchFn, cart);
      if (seq !== S.seq) return; // a newer request replaced this one
      if (res.ok) {
        const twice = cart.lines.filter((l) => l.quantity > 1 && res.quote.byId.get(l.variantId)?.digital);
        for (const l of twice) cart = setQuantity(cart, l.variantId, 1, 1);
        if (twice.length) persist();
        S.quote = res.quote; S.quoteSig = twice.length ? cartSignature(cart) : sig; S.quoteAt = Date.now(); S.status = "ok"; } else { S.status = "error"; S.quoteSig = ""; }
      render();
    }, delay);
  }

  // ---- drawer DOM -------------------------------------------------------------------------------------------------
  function build() {
    if (S.built) return;
    S.built = true;
    backdrop = h("div", { class: "sf-cart__backdrop", [ATTR.cartClose]: "" });
    panel = h("aside", { class: "sf-cart__panel", role: "dialog", "aria-modal": "true", "aria-labelledby": "sf-cart-title", tabindex: "-1" });
    panel.inert = true;
    root.classList.add("sf-cart");
    root.append(backdrop, panel);
  }

  const lineName = (l) => l.title || (l.state === "pending" ? `${TEXT.loadingItem}…` : TEXT.item);

  function lineEl(l) {
    const out = l.state === "unavailable";
    const priced = l.state === "ok" && S.status !== "error";
    const name = lineName(l);
    const img = l.image && l.image.url ? h("img", { src: l.image.url, alt: l.image.alt || "", loading: "lazy", decoding: "async", width: 72, height: 72 }) : null;
    const href = l.productSlug ? `/products/${encodeURIComponent(l.productSlug)}` : "";
    return h("li", { class: `sf-cart__line${out ? " is-unavailable" : ""}`, "data-variant": l.variantId },
      h("span", { class: "sf-cart__img" }, img),
      h("div", { class: "sf-cart__info" },
        h("div", { class: "sf-cart__top" },
          h("div", { class: "sf-cart__name" }, href ? h("a", { href }, name) : name),
          priced ? h("div", { class: "sf-cart__price" }, money(l.lineMinor)) : null),
        l.variantTitle && l.variantTitle.toLowerCase() !== "default" ? h("div", { class: "sf-cart__variant" }, l.variantTitle) : null,
        out ? h("div", { class: "sf-cart__reason" }, reasonText(l.reason, cart.currency, l.left),
          l.reason === "not_enough" ? [" ", h("button", { type: "button", class: "sf-cart__retry", "aria-label": `${TEXT.changeTo(l.left)}: ${name}`, "data-fk": `fit:${l.variantId}`, "data-act": "fit", "data-id": l.variantId, "data-to": l.left }, TEXT.changeTo(l.left))] : null) : null,
        priced && l.quantity > 1 ? h("div", { class: "sf-cart__each" }, `${money(l.unitMinor)} ${TEXT.each}`) : null,
        h("div", { class: "sf-cart__actions" },
          out || l.digital ? h("span") : h("div", { class: "sf-cart__qty", role: "group", "aria-label": `${TEXT.quantityOf} ${name}` },
            h("button", { type: "button", "aria-label": `${TEXT.decrease} ${name}`, "data-fk": `dec:${l.variantId}`, "data-act": "dec", "data-id": l.variantId }, "\u2212"),
            h("span", { class: "sf-cart__qty-n" }, String(l.quantity)),
            h("button", { type: "button", "aria-label": `${TEXT.increase} ${name}`, "data-fk": `inc:${l.variantId}`, "data-act": "inc", "data-id": l.variantId, disabled: l.quantity >= Math.min(maxQty(), l.left || maxQty()) }, "+")),
          h("button", { type: "button", class: "sf-cart__remove", "aria-label": `${TEXT.remove} ${name}`, "data-fk": `rm:${l.variantId}`, "data-act": "rm", "data-id": l.variantId }, TEXT.remove))));
  }

  function render() {
    updateBadges();
    if (!S.built) return;
    const view = buildView(cart, S.quote, S.status);
    const focused = document.activeElement && panel.contains(document.activeElement) ? document.activeElement.getAttribute("data-fk") : null;
    panel.setAttribute("aria-busy", S.status === "loading" ? "true" : "false");
    const kids = [h("div", { class: "sf-cart__head" },
      h("h2", { id: "sf-cart-title", class: "sf-cart__title" }, TEXT.cartTitle, " ", h("span", { class: "sf-cart__count", "aria-label": TEXT.itemsCount(view.count) }, String(view.count))),
      h("button", { type: "button", class: "sf-cart__close", "aria-label": TEXT.cartClose, [ATTR.cartClose]: "", "data-fk": "close" }, h("span", { "aria-hidden": "true" }, "\u00d7")))];

    if (cart.lines.length === 0) {
      kids.push(h("div", { class: "sf-cart__empty" }, h("p", null, TEXT.cartEmpty), h("a", { class: "sf-cart__browse", href: "/collections/all", "data-fk": "shop" }, TEXT.cartBrowse)));
    } else {
      if (S.status === "error") {
        kids.push(h("div", { class: "sf-cart__msg is-error", role: "alert" }, h("strong", null, TEXT.quoteFailedTitle), " ", TEXT.quoteFailedBody, " ",
          h("button", { type: "button", class: "sf-cart__retry", "data-act": "retry", "data-fk": "retry" }, TEXT.retry)));
      } else if (view.unavailable > 0) {
        kids.push(h("div", { class: "sf-cart__msg is-error", id: "sf-cart-problem", role: "alert" }, h("strong", null, problemText(view)[0]), " ", problemText(view)[1]));
      }
      kids.push(h("ul", { class: "sf-cart__list" }, view.lines.map(lineEl)));
      const known = S.status !== "error" && view.subtotalMinor !== null;
      const files = Boolean(S.quote && S.quote.digitalOnly); // nothing is posted, so nothing is said about shipping
      const describedBy = !view.canCheckout && S.status === "error" ? "sf-cart-subtotal" : !view.canCheckout && view.unavailable ? "sf-cart-problem" : false;
      kids.push(h("div", { class: "sf-cart__foot" },
        h("div", { class: "sf-cart__row" }, h("span", null, TEXT.subtotal), h("strong", { id: "sf-cart-subtotal", class: "sf-cart__subtotal" }, known ? money(view.subtotalMinor) : "\u2014")),
        shipping && !files ? h("p", { class: "sf-cart__shipping" }, shipping) : null,
        note && !files ? h("p", { class: "sf-cart__note" }, note) : null,
        h("a", { class: "sf-cart__go", href: "/checkout", "aria-disabled": view.canCheckout ? false : "true", "aria-describedby": describedBy, "data-fk": "go" }, TEXT.checkout),
        h("button", { type: "button", class: "sf-cart__more", [ATTR.cartClose]: "", "data-fk": "more" }, TEXT.continueShopping)));
    }
    panel.replaceChildren(...kids);
    if (S.open && focused) {
      const again = panel.querySelector(`[data-fk="${focused.replace(/["\\]/g, "\\$&")}"]`);
      if (again && !again.disabled) again.focus();
      else (panel.querySelector(".sf-cart__remove, .sf-cart__close") || panel).focus();
    }
    if (S.announce) { announce(S.announce); S.announce = ""; }
  }

  // ---- open and close ---------------------------------------------------------------------------------------------
  function setInert(on) {
    if (on) {
      S.inerted = [...body.children].filter((el) => el !== root && el.tagName !== "SCRIPT" && !el.inert && !el.hasAttribute(ATTR.live));
      S.inerted.forEach((el) => { el.inert = true; });
    } else {
      S.inerted.forEach((el) => { el.inert = false; });
      S.inerted = [];
    }
  }

  function open(opener) {
    build();
    if (S.open) return;
    S.open = true;
    S.opener = opener || document.activeElement;
    render();
    panel.inert = false;
    setInert(true);
    document.documentElement.classList.add("sf-cart-lock");
    backdrop.setAttribute("data-open", "");
    panel.setAttribute("data-open", "");
    panel.focus();
    if (cart.lines.length && !quoteFresh()) requestQuote(0);
  }

  function close() {
    if (!S.open) return;
    S.open = false;
    backdrop.removeAttribute("data-open");
    panel.removeAttribute("data-open");
    panel.inert = true;
    setInert(false);
    document.documentElement.classList.remove("sf-cart-lock");
    const back = S.opener && document.contains(S.opener) && S.opener !== body ? S.opener : $(sel("cartOpen"));
    S.opener = null;
    if (back && back.focus) back.focus();
  }

  // ---- changes ----------------------------------------------------------------------------------------------------
  function mutate(next, message) {
    cart = next;
    persist();
    S.announce = message || "";
    requestQuote(250);
  }

  function onAdd(e) {
    const d = (e && e.detail) || {};
    const res = addToCart(cart, d.variantId, d.quantity === undefined ? 1 : d.quantity, maxQty());
    cart = setCurrency(res.cart, page.currency || res.cart.currency);
    if (res.status !== "invalid") persist();
    const message = res.status === "added" ? TEXT.added : res.status === "capped" ? TEXT.addedCapped(maxQty()) : res.status === "full" ? TEXT.cartFull(LIMITS.maxLines) : TEXT.addFailed;
    updateBadges();
    document.dispatchEvent(new CustomEvent(EVENTS.added, { detail: { variantId: d.variantId, status: res.status, count: itemCount(cart), message } }));
    if (res.status === "invalid") { announce(message); return; }
    S.announce = message;
    if (d.open === false) { announce(message); requestQuote(0); } else { open(document.activeElement); render(); requestQuote(0); }
  }

  function onPanelClick(e) {
    const btn = e.target.closest("[data-act]");
    if (btn) {
      const id = btn.getAttribute("data-id");
      const line = cart.lines.find((l) => l.variantId === id);
      const act = btn.getAttribute("data-act");
      if (act === "retry") return requestQuote(0);
      if (!line) return undefined;
      if (act === "inc") mutate(setQuantity(cart, id, line.quantity + 1, maxQty()));
      if (act === "dec") mutate(line.quantity <= 1 ? removeLine(cart, id) : setQuantity(cart, id, line.quantity - 1, maxQty()), line.quantity <= 1 ? TEXT.removed : "");
      if (act === "fit") mutate(setQuantity(cart, id, Number(btn.getAttribute("data-to")), maxQty()));
      if (act === "rm") mutate(removeLine(cart, id), TEXT.removed);
      return undefined;
    }
    const go = e.target.closest("a.sf-cart__go");
    if (go && go.getAttribute("aria-disabled") === "true") e.preventDefault();
    return undefined;
  }

  const resync = () => {
    cart = setCurrency(loadCart(storage, page.currency), page.currency);
    updateBadges();
    if (S.open) requestQuote(0); else { S.status = "idle"; render(); }
  };

  // ---- wiring -----------------------------------------------------------------------------------------------------
  document.addEventListener(EVENTS.add, onAdd);
  document.addEventListener(EVENTS.sync, resync);
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || !(e.target instanceof Element)) return;
    const quick = e.target.closest(sel("addVariant"));
    if (quick) {
      e.preventDefault();
      document.dispatchEvent(new CustomEvent(EVENTS.add, { detail: { variantId: quick.getAttribute(ATTR.addVariant), quantity: 1 } }));
      return;
    }
    const opener = e.target.closest(sel("cartOpen"));
    if (opener) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
      e.preventDefault();
      if (S.open) close(); else open(opener);
      return;
    }
    if (S.open && e.target.closest(sel("cartClose"))) { e.preventDefault(); close(); return; }
    if (S.open && panel.contains(e.target)) onPanelClick(e);
  });
  document.addEventListener("keydown", (e) => {
    if (!S.open) return;
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    if (e.key !== "Tab") return;
    const items = focusables(panel);
    if (items.length === 0) { e.preventDefault(); panel.focus(); return; }
    const first = items[0]; const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!panel.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  });
  window.addEventListener("storage", (e) => { if (e.key === STORAGE.cart || e.key === null) resync(); });
  window.addEventListener("pageshow", (e) => { if (e.persisted) resync(); });
  updateBadges();

  return { open: () => open(), close, state: () => ({ cart, open: S.open, status: S.status }) };
}
