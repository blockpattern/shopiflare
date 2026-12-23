// Cart logic with no DOM, so it runs in the browser and in tests.
//
// The cart lives in localStorage under STORAGE.cart as {currency, lines:[{variantId, quantity}]}. The browser never stores or sends a
// price: display prices come from POST /api/cart/quote, and POST /api/checkout re-reads prices itself. Money is integer minor units.
import { API, LIMITS, STORAGE, TEXT } from "./contract.js";

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/; // same rule as the engine (stripe/cart-metadata.ts)
const CUR_RE = /^[A-Z]{3}$/;

// ---------------------------------------------------------------------------------------------------------------------
// Wire shapes (the only place that knows them). Quote shape: packages/api/src/services/cart.ts, checkout: services/checkout.ts.

/** Body for POST /api/cart/quote and POST /api/checkout. `extra`: codes, and the checkout to replace (js/codes.js). */
export const requestBody = (cart, extra) => ({ currency: cart.currency, items: cart.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), ...extra });

const int = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);
const str = (v) => (typeof v === "string" ? v : "");

/**
 * POST /api/cart/quote response -> {currency, symbol, byId: Map, subtotalMinor, maxQty} or null when it is not that shape.
 * Line: {variantId, productSlug, title, variantTitle, quantity, unitAmountMinor|null, lineTotalMinor|null, available,
 *        reason: null|"removed"|"sold_out"|"price"|"not_enough", left?, image: {r2Key, externalUrl, url, alt}|null}.
 */
export function normalizeQuote(json) {
  if (!json || typeof json !== "object" || !Array.isArray(json.lines)) return null;
  const byId = new Map();
  for (const r of json.lines) {
    if (!r || typeof r !== "object" || !ID_RE.test(str(r.variantId))) continue;
    const unit = int(r.unitAmountMinor);
    let available = r.available === true;
    let reason = r.reason === "removed" || r.reason === "sold_out" || r.reason === "price" ? r.reason : "";
    const left = int(r.left);
    if (r.reason === "not_enough" && left) reason = "not_enough";
    if (available && unit === null) { available = false; reason = "price"; }
    if (!available && !reason) reason = "sold_out";
    byId.set(r.variantId, {
      variantId: r.variantId,
      productSlug: str(r.productSlug),
      title: str(r.title) || TEXT.item,
      variantTitle: str(r.variantTitle),
      image: r.image && typeof r.image === "object" ? { url: str(r.image.url), alt: str(r.image.alt) } : null,
      unitMinor: unit,
      digital: r.digital === true, // a file: sold once, so no quantity
      available,
      left, // how many can be bought, when the store counts and there are few
      reason: available ? "" : reason,
    });
  }
  return {
    currency: str(json.currency),
    symbol: str(json.currencySymbol),
    byId,
    subtotalMinor: int(json.subtotalMinor),
    digitalOnly: json.digitalOnly === true,
    codes: normalizeCodes(json.codes),
    maxQty: Number.isSafeInteger(json.maxQuantityPerLine) && json.maxQuantityPerLine >= 1 ? json.maxQuantityPerLine : LIMITS.maxQty,
  };
}

/** {applied: [{code, label, amountMinor}], problems: [{code, message}], totalMinor, note}, or null when no code was asked about. */
function normalizeCodes(c) {
  if (!c || typeof c !== "object" || !Array.isArray(c.applied) || !Array.isArray(c.problems) || int(c.totalMinor) === null) return null;
  return {
    applied: c.applied.filter((a) => a && str(a.code) && int(a.amountMinor) !== null).map((a) => ({ code: a.code, label: str(a.label) || a.code, amountMinor: a.amountMinor })),
    problems: c.problems.filter((p) => p && str(p.message)).map((p) => ({ code: str(p.code), message: p.message })),
    totalMinor: c.totalMinor,
    note: str(c.note),
  };
}

/** POST /api/order-status -> "paid" | "pending" | "not_found". Anything else counts as pending: keep waiting, never guess. */
export function normalizeOrderStatus(json) {
  const s = json && typeof json === "object" ? str(json.state) : "";
  return s === "paid" || s === "not_found" ? s : "pending";
}

// ---------------------------------------------------------------------------------------------------------------------
// Cart state (every function returns a new cart; none mutates)

export const emptyCart = (currency = "") => ({ currency: CUR_RE.test(currency) ? currency : "", lines: [] });

const clampQty = (n, max = LIMITS.maxQty) => Math.min(max, Math.max(1, Math.trunc(n)));

/** Any value -> a valid cart. Drops bad lines, merges duplicates, caps lines and quantities. Never throws. */
export function normalizeCart(input, fallbackCurrency = "") {
  const cart = emptyCart(fallbackCurrency);
  if (!input || typeof input !== "object") return cart;
  if (typeof input.currency === "string" && CUR_RE.test(input.currency)) cart.currency = input.currency;
  if (!Array.isArray(input.lines)) return cart;
  for (const l of input.lines) {
    if (!l || typeof l !== "object" || typeof l.variantId !== "string" || !ID_RE.test(l.variantId)) continue;
    const q = Number(l.quantity);
    if (!Number.isFinite(q) || q < 1) continue;
    const existing = cart.lines.find((x) => x.variantId === l.variantId);
    if (existing) existing.quantity = clampQty(existing.quantity + q);
    else if (cart.lines.length < LIMITS.maxLines) cart.lines.push({ variantId: l.variantId, quantity: clampQty(q) });
  }
  return cart;
}

/** Raw localStorage string (or null) -> cart. Corrupt JSON gives an empty cart. */
export function parseCart(raw, fallbackCurrency = "") {
  if (typeof raw !== "string" || raw === "") return emptyCart(fallbackCurrency);
  try { return normalizeCart(JSON.parse(raw), fallbackCurrency); } catch { return emptyCart(fallbackCurrency); }
}

export const serializeCart = (cart) => JSON.stringify({ currency: cart.currency, lines: cart.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })) });

/** status: "added" | "capped" (quantity limited to the per-line maximum) | "full" (line limit reached, nothing added) | "invalid". */
export function addToCart(cart, variantId, quantity = 1, maxQty = LIMITS.maxQty) {
  const q = Number(quantity);
  if (typeof variantId !== "string" || !ID_RE.test(variantId) || !Number.isFinite(q) || q < 1) return { cart, status: "invalid" };
  const add = Math.trunc(q);
  const idx = cart.lines.findIndex((l) => l.variantId === variantId);
  if (idx >= 0) {
    const want = cart.lines[idx].quantity + add;
    const lines = cart.lines.map((l, i) => (i === idx ? { variantId, quantity: clampQty(want, maxQty) } : l));
    return { cart: { ...cart, lines }, status: want > maxQty ? "capped" : "added" };
  }
  if (cart.lines.length >= LIMITS.maxLines) return { cart, status: "full" };
  return { cart: { ...cart, lines: [...cart.lines, { variantId, quantity: clampQty(add, maxQty) }] }, status: add > maxQty ? "capped" : "added" };
}

/** Sets a line's quantity; below 1 removes it; above the maximum is clamped. */
export function setQuantity(cart, variantId, quantity, maxQty = LIMITS.maxQty) {
  if (!Number.isFinite(Number(quantity)) || Number(quantity) < 1) return removeLine(cart, variantId);
  return { ...cart, lines: cart.lines.map((l) => (l.variantId === variantId ? { variantId, quantity: clampQty(Number(quantity), maxQty) } : l)) };
}

export const removeLine = (cart, variantId) => ({ ...cart, lines: cart.lines.filter((l) => l.variantId !== variantId) });
export const setCurrency = (cart, currency) => (CUR_RE.test(currency) ? { ...cart, currency } : cart);
export const clearCart = (cart) => ({ ...cart, lines: [] });
export const itemCount = (cart) => cart.lines.reduce((n, l) => n + l.quantity, 0);
/** Same lines in the same currency (decides whether a stored quote still applies). */
export const cartSignature = (cart) => `${cart.currency}|${cart.lines.map((l) => `${l.variantId}:${l.quantity}`).join(",")}`;

// ---------------------------------------------------------------------------------------------------------------------
// Storage (injected, so tests need no browser)

export function loadCart(storage, fallbackCurrency = "") {
  try { return parseCart(storage ? storage.getItem(STORAGE.cart) : null, fallbackCurrency); } catch { return emptyCart(fallbackCurrency); }
}

/** True when written. Private mode or a full disk returns false: the cart then lives in memory for this page only. */
export function saveCart(storage, cart) {
  try { if (!storage) return false; storage.setItem(STORAGE.cart, serializeCart(cart)); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------------------------------------------------
// Money. Integer minor units with two decimals, same rules as formatMoney() in @shopiflare/shared (every supported currency today).

export function formatMoney(minor, symbol) {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minor));
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${symbol}${whole}.${String(abs % 100).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// View model: cart + quote -> what the drawer and the checkout summary draw.
//
// status: "idle" (nothing asked) | "loading" | "ok" | "error".
// Line state: "ok" (priced by the server) | "pending" (waiting for a quote) | "unknown" (quote failed) | "unavailable".
// `canCheckout` is true only when a quote for exactly these lines succeeded and every line is priced and available.

export function buildView(cart, quote, status) {
  const lines = cart.lines.map((l) => {
    const q = quote ? quote.byId.get(l.variantId) : undefined;
    const base = { variantId: l.variantId, quantity: l.quantity, title: "", variantTitle: "", image: null, productSlug: "", unitMinor: null, lineMinor: null, reason: "" };
    if (!q) return { ...base, state: status === "loading" || status === "idle" ? "pending" : status === "error" ? "unknown" : "unavailable", reason: status === "ok" ? "removed" : "" };
    const named = { ...base, title: q.title, variantTitle: q.variantTitle, image: q.image, productSlug: q.productSlug, left: q.left ?? null };
    if (!q.available) return { ...named, state: "unavailable", reason: q.reason || "sold_out" };
    const quantity = q.digital ? 1 : l.quantity;
    return { ...named, quantity, digital: q.digital === true, state: "ok", unitMinor: q.unitMinor, lineMinor: q.unitMinor * quantity };
  });
  const priced = lines.filter((l) => l.state === "ok");
  return {
    lines,
    count: itemCount(cart),
    confirmed: status === "ok",
    subtotalMinor: status === "error" || priced.length === 0 ? null : priced.reduce((s, l) => s + l.lineMinor, 0),
    unavailable: lines.filter((l) => l.state === "unavailable").length,
    short: lines.filter((l) => l.reason === "not_enough").length, // of those, the ones a smaller quantity solves
    canCheckout: status === "ok" && lines.length > 0 && priced.length === lines.length,
  };
}

/** What is wrong with the cart and what to do about it: [heading, advice]. */
export function problemText(view) {
  const { unavailable: n, short } = view;
  if (short === n) return [n === 1 ? TEXT.shortOne : TEXT.shortMany(n), TEXT.changeToContinue];
  if (short > 0) return [TEXT.mixedProblem, TEXT.changeOrRemove];
  return [n === 1 ? TEXT.unavailableOne : TEXT.unavailableMany(n), n === 1 ? TEXT.removeToContinue : TEXT.removeThemToContinue];
}

export function reasonText(reason, currency, left = 0) {
  if (reason === "not_enough") return TEXT.reasonNotEnough(left);
  if (reason === "removed") return TEXT.reasonRemoved;
  if (reason === "price") return TEXT.reasonPrice(currency || "this currency");
  return TEXT.reasonSoldOut;
}

// ---------------------------------------------------------------------------------------------------------------------
// Network (fetch is injected). Neither function throws.

/** -> {ok:true, quote} | {ok:false, error}. */
export async function fetchQuote(fetchFn, cart, signal, extra) {
  if (cart.lines.length === 0) return { ok: false, error: "empty" };
  try {
    const res = await fetchFn(API.quote, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(requestBody(cart, extra)), signal });
    if (!res.ok) return { ok: false, error: `http_${res.status}` };
    const quote = normalizeQuote(await res.json());
    return quote ? { ok: true, quote } : { ok: false, error: "bad_response" };
  } catch (err) {
    return { ok: false, error: err && err.name === "AbortError" ? "aborted" : "network" };
  }
}

/** Error code from POST /api/checkout -> a sentence a shopper can act on. Codes: services/checkout.ts (CheckoutErrorCode) plus internal_error. */
export function checkoutErrorMessage(code, currency = "", support = "") {
  switch (code) {
    case "invalid_cart": return "Your cart could not be read. Check the items and quantities, then try again.";
    case "currency_not_available": return `We cannot take payment in ${currency || "this currency"} right now. Choose another currency from the menu at the top of the page and try again.`;
    case "unavailable_item": return "One or more items in your cart are no longer available. Your cart has been refreshed: remove those items and try again.";
    case "not_enough_stock": return "There are fewer left than you want of one or more items. Your cart has been refreshed: change the quantity and try again.";
    case "price_missing": return `One or more items cannot be priced in ${currency || "this currency"}. Choose another currency or remove them, then try again.`;
    case "store_unavailable": return "The store is not taking orders at the moment. Please try again later.";
    case "checkout_not_configured": return TEXT.ckNotConfigured(support);
    case "stripe_error": return "We could not reach our payment provider, and you have not been charged. Please try again in a moment.";
    case "rate_limited": return "There were too many tries from your connection. Wait a few minutes, then try again.";
    case "network": return TEXT.network;
    default: return "Something went wrong on our side and you have not been charged. Please try again in a moment.";
  }
}

/** POST /api/checkout -> {ok:true, clientSecret, checkoutId?} | {ok:false, code, message?, badCode?, sessionId?}. The secret goes straight to Stripe.js. */
export async function createCheckout(fetchFn, cart, extra) {
  try {
    const res = await fetchFn(API.checkout, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(requestBody(cart, extra)) });
    const body = await res.json().catch(() => null);
    if (res.ok && body && typeof body.clientSecret === "string" && /^\S{10,1000}$/.test(body.clientSecret)) return { ok: true, clientSecret: body.clientSecret, ...(str(body.checkoutId) ? { checkoutId: body.checkoutId } : {}), ...(body.contact && typeof body.contact === "object" ? { contact: body.contact } : {}) };
    return { ok: false, code: body && typeof body.error === "string" ? body.error : "internal_error", ...(body && str(body.message) ? { message: body.message, badCode: str(body.code) } : {}), ...(body && str(body.sessionId) ? { sessionId: body.sessionId } : {}) };
  } catch {
    return { ok: false, code: "network" };
  }
}
