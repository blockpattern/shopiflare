// Product page: variant selection, quantity, add to cart, gallery follow-the-variant, click-to-load YouTube.
// Markup contract: docs/themes.md. The server renders the first variant; this script only enhances. Prices shown are the preformatted
// strings the theme put in the product data (made by the Worker with formatMoney), so no money is computed here.
import { ATTR, EVENTS, LIMITS, TEXT, sel } from "./contract.js";
import { $, $$, reducedMotion } from "./dom.js";

/** Pure: the variant whose option values equal `selection` (one value per group), or null. */
export function exactVariant(variants, selection) {
  return variants.find((v) => v.options.length === selection.length && v.options.every((x, i) => x === selection[i])) || null;
}

/** Pure: after the shopper changes group `gi` to `value`, the variant to show. Exact when it exists, else the closest in-stock one that keeps `value`. */
export function nextVariant(variants, selection, gi, value) {
  const sel2 = selection.map((s, i) => (i === gi ? value : s));
  const exact = exactVariant(variants, sel2);
  if (exact) return exact;
  let best = null; let bestScore = -1;
  for (const v of variants) {
    if (v.options[gi] !== value) continue;
    const score = v.options.reduce((n, x, i) => n + (i !== gi && x === sel2[i] ? 1 : 0), 0) + (v.inStock ? 0.5 : 0);
    if (score > bestScore) { best = v; bestScore = score; }
  }
  return best;
}

/** Pure: can `value` in group `gi` lead to an in-stock variant given the other chosen options? */
export function optionAvailable(variants, selection, gi, value) {
  const probe = selection.map((s, i) => (i === gi ? value : s));
  return variants.some((v) => v.inStock && v.options.every((x, i) => x === probe[i]));
}

const count = (n) => (Number.isSafeInteger(n) && n >= 1 ? n : 0);
/** Pure: the words beside the add button. */
export const stockWords = (v) => (!v.inStock ? TEXT.soldOut : v.backorder ? TEXT.backorder : v.left ? TEXT.onlyLeft(v.left) : TEXT.inStock);

export function readProductData(root) {
  try {
    const raw = $(sel("productData"), root);
    const data = JSON.parse(raw ? raw.textContent || "null" : "null");
    if (!data || !Array.isArray(data.variants)) return null;
    return {
      variants: data.variants.filter((v) => v && typeof v.id === "string" && Array.isArray(v.options)).map((v) => ({ id: v.id, sku: String(v.sku || ""), options: v.options.map(String), inStock: v.inStock === true, price: String(v.price || ""), media: Number.isInteger(v.media) ? v.media : -1, max: count(v.max), left: count(v.left), backorder: v.backorder === true })),
      maxQty: Number.isSafeInteger(data.maxQty) && data.maxQty >= 1 ? data.maxQty : LIMITS.maxQty,
    };
  } catch { return null; }
}

export function initProduct(root, opts = {}) {
  const data = readProductData(root);
  if (!data || data.variants.length === 0) return null;
  const { variants, maxQty } = data;
  const optionEls = $$(sel("option"), root);
  const addButtons = $$(sel("add"), root);
  const qtyInput = $(sel("qty"), root);
  const status = $(sel("status"), root);
  const groupOf = (el) => Number(el.getAttribute(ATTR.option));
  const radios = optionEls.filter((el) => el.tagName === "INPUT");
  const selects = optionEls.filter((el) => el.tagName === "SELECT");
  let current = variants.find((v) => v.id === (addButtons[0] && addButtons[0].getAttribute("data-sf-variant-id"))) || variants[0];

  const groups = Math.max(0, ...optionEls.map(groupOf)) + (optionEls.length ? 1 : 0);
  const selection = () => Array.from({ length: groups }, (_, gi) => {
    const r = radios.find((el) => groupOf(el) === gi && el.checked);
    if (r) return r.value;
    const s = selects.find((el) => groupOf(el) === gi);
    return s ? s.value : "";
  });
  const most = () => Math.min(maxQty, current.max || maxQty); // fewer when few are left
  const qty = () => { const n = Math.round(Number(qtyInput && qtyInput.value)); return Number.isFinite(n) ? Math.min(most(), Math.max(1, n)) : 1; };

  function showMedia(index) {
    if (index < 0) return;
    const item = $$(sel("media"), root)[index];
    const strip = item && item.closest(sel("gallery"));
    if (!item || !strip) return;
    // Only a strip that scrolls sideways moves; a stacked gallery stays where the shopper is looking.
    if (strip.scrollWidth > strip.clientWidth + 1) strip.scrollTo({ left: item.offsetLeft - strip.offsetLeft, behavior: reducedMotion() ? "auto" : "smooth" });
  }

  function render(announceIt) {
    $$(sel("price"), root).forEach((el) => { el.textContent = current.price; });
    const skuEl = $(sel("sku"), root);
    if (skuEl) { skuEl.textContent = current.sku; const wrap = skuEl.closest("[data-sf-sku-wrap]"); if (wrap) wrap.hidden = !current.sku; }
    const avail = $(sel("availability"), root);
    if (avail) { avail.textContent = stockWords(current); avail.setAttribute("data-state", current.inStock ? "in" : "out"); }
    if (qtyInput) { qtyInput.max = String(most()); if (Number(qtyInput.value) > most()) qtyInput.value = String(most()); }
    for (const b of addButtons) {
      b.disabled = !current.inStock;
      b.setAttribute("data-sf-variant-id", current.id);
      b.textContent = current.inStock ? b.getAttribute("data-label-add") || b.textContent : b.getAttribute("data-label-soldout") || TEXT.soldOut;
    }
    const chosen = selection();
    for (const el of radios) {
      const ok = optionAvailable(variants, chosen, groupOf(el), el.value);
      const label = el.closest("label");
      if (label) { if (ok) label.removeAttribute("data-out"); else label.setAttribute("data-out", ""); }
    }
    if (announceIt && status) {
      const text = [current.options.filter(Boolean).join(" / "), current.price, stockWords(current)].filter(Boolean).join(". ");
      status.textContent = "";
      window.setTimeout(() => { status.textContent = text; }, 30);
    }
  }

  function choose(v, { silent = false } = {}) {
    current = v;
    for (const el of radios) el.checked = v.options[groupOf(el)] === el.value;
    for (const el of selects) el.value = v.options[groupOf(el)] ?? el.value;
    if (v.media >= 0) showMedia(v.media);
    try { const url = new URL(window.location.href); url.searchParams.set("variant", v.id); window.history.replaceState(null, "", url); } catch { /* ignore */ }
    render(!silent);
  }

  for (const el of optionEls) {
    el.addEventListener("change", () => {
      const next = nextVariant(variants, selection(), groupOf(el), el.value);
      if (next) choose(next);
    });
  }

  // ?variant=<id> from a shared link
  try {
    const want = new URL(window.location.href).searchParams.get("variant");
    const v = want && variants.find((x) => x.id === want);
    if (v && v !== current) choose(v, { silent: true }); else render(false);
  } catch { render(false); }

  if (qtyInput) {
    const set = (n) => { qtyInput.value = String(Math.min(most(), Math.max(1, n))); };
    $$(sel("qtyStep"), root).forEach((b) => b.addEventListener("click", () => set(qty() + Number(b.getAttribute(ATTR.qtyStep)))));
    qtyInput.addEventListener("change", () => set(qty()));
  }

  root.addEventListener("click", (e) => {
    const add = e.target instanceof Element ? e.target.closest(sel("add")) : null;
    if (!add || !current.inStock) return;
    e.preventDefault();
    document.dispatchEvent(new CustomEvent(EVENTS.add, { detail: { variantId: current.id, quantity: qty() } }));
    if (opts.onAdd) opts.onAdd(current);
  });
  // Pressing Enter in the quantity field must not submit a form around the button (the markup is not a form, but themes vary).
  if (qtyInput) qtyInput.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); const b = addButtons[0]; if (b) b.click(); } });

  return { current: () => current, select: choose };
}

const YT_ID = /^[A-Za-z0-9_-]{6,20}$/;
/** Click-to-load YouTube. Nothing is requested from YouTube until a visitor clicks; then the privacy-enhanced player (youtube-nocookie.com) loads. */
export function initEmbeds(scope = document) {
  scope.addEventListener("click", (e) => {
    const box = e.target instanceof Element ? e.target.closest(sel("embed")) : null;
    const link = box && !box.classList.contains("is-playing") ? box.querySelector(sel("youtube")) : null;
    if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const id = link.getAttribute(ATTR.youtube) || "";
    if (!YT_ID.test(id)) return;
    e.preventDefault();
    const frame = document.createElement("iframe");
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}?autoplay=1&rel=0&playsinline=1`;
    frame.title = link.getAttribute("data-title") || "Video";
    frame.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
    frame.allowFullscreen = true;
    frame.referrerPolicy = "strict-origin-when-cross-origin";
    box.append(frame);
    box.classList.add("is-playing");
    frame.focus();
  });
}
