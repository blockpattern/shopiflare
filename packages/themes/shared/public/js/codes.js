// The code field at checkout: a discount code or gift cards, what they take off and what is left to pay. The theme only prints an empty
// `<div data-sf-checkout-codes></div>` (when the engine says there is something to use); everything in it is drawn here.
//
// The engine decides everything: the browser sends the words that were typed and shows the amounts that come back. The codes in use are kept for this
// tab (sessionStorage). The id of the checkout they are held for is kept for the browser (localStorage), so a shopper who comes back later replaces
// their own checkout instead of finding their code taken.
import { STORAGE, TEXT, sel } from "./contract.js";
import { $, h } from "./dom.js";
import { fetchQuote } from "./cart-store.js";

const read = (storage, key) => { try { return storage ? storage.getItem(key) : null; } catch { return null; } };
const write = (storage, key, value) => { try { if (storage) { if (value) storage.setItem(key, value); else storage.removeItem(key); } } catch { /* storage is blocked: the code lasts for this page only */ } };

const tidy = (code) => code.replace(/\s+/g, "").toUpperCase(); // as the engine does

/** After a paid order: nothing of it is left to use. */
export function forgetCodes(local, session) { write(local, STORAGE.checkoutId, ""); write(session, STORAGE.codes, ""); }

/** `onChange(quote)` is told about a code that was added or removed; it answers true when it loads the page again. */
export function initCodes(root, { fetchFn, local, session, cart, money, onChange }) {
  const host = $(sel("checkoutCodes"), root);
  let codes = [];
  let back = null; // set when the page was loaded again because a code was added or removed
  if (host) {
    try { const v = JSON.parse(read(session, STORAGE.codes) || "{}"); codes = Array.isArray(v.codes) ? v.codes.filter((c) => typeof c === "string" && c) : []; back = typeof v.back === "string" ? v.back : null; } catch { /* start without */ }
  }
  let checkoutId = read(local, STORAGE.checkoutId) || "";
  let sums = null;
  const save = (say = "") => write(session, STORAGE.codes, codes.length || say ? JSON.stringify({ codes, ...(say ? { back: say } : {}) }) : "");
  if (back !== null) save();

  const list = h("ul", { class: "sf-ck__codes" });
  const field = h("input", { class: "sf-ck__codein", id: "sf-code", name: "code", type: "text", maxlength: 64, autocomplete: "off", autocapitalize: "characters", spellcheck: "false", "aria-describedby": "sf-code-msg" });
  const button = h("button", { type: "submit", class: "sf-ck__codebtn" }, TEXT.codeApply);
  const message = h("p", { class: "sf-ck__codemsg", id: "sf-code-msg", role: "status" });
  const toPay = h("div", { class: "sf-ck__sum sf-ck__sum--pay" });
  if (host) {
    host.classList.add("sf-ck__codebox");
    host.replaceChildren(
      h("form", { class: "sf-ck__codeform", onsubmit: (e) => { e.preventDefault(); void apply(); } }, h("label", { for: "sf-code" }, TEXT.codeLabel), h("div", { class: "sf-ck__coderow" }, field, button)),
      message, list, toPay);
  }
  const say = (text, bad = false) => { message.textContent = text; message.toggleAttribute("data-bad", bad); field.setAttribute("aria-invalid", String(bad)); };

  function draw() {
    if (!host) return;
    host.hidden = cart().lines.length === 0;
    const applied = sums ? sums.applied : [];
    list.hidden = toPay.hidden = applied.length === 0;
    list.replaceChildren(...applied.map((a) => h("li", { class: "sf-ck__sum" },
      h("span", null, a.label, " ", h("button", { type: "button", class: "sf-ck__linkbtn", "aria-label": `${TEXT.remove} ${a.label}`, onclick: () => remove(a.code) }, TEXT.remove)),
      h("span", null, money(-a.amountMinor)))));
    toPay.replaceChildren(h("span", null, TEXT.codeToPay), h("strong", null, sums ? money(sums.totalMinor) : ""));
  }

  /** A fresh quote. Codes that do not work any more are dropped, with the reason. */
  function update(quote) {
    if (!host || !quote) return;
    sums = quote.codes;
    if (codes.length && sums) {
      codes = sums.applied.map((a) => a.code);
      save();
      if (sums.problems.length) say(sums.problems[0].message, true);
    }
    draw();
    if (back !== null) {
      say(back);
      back = null;
      field.focus({ preventScroll: true });
    }
  }
  async function ask(next) {
    button.disabled = true;
    try { return await fetchQuote(fetchFn, cart(), undefined, extra(next)); } finally { button.disabled = false; }
  }
  function take(quote, text) {
    codes = quote.codes ? quote.codes.applied.map((a) => a.code) : [];
    save(text); // read again if the page loads again
    say(text);
    if (!onChange(quote)) { save(); say(text); }
  }
  async function apply() {
    const typed = field.value.trim();
    if (!typed) { say(TEXT.codeEmpty, true); field.focus(); return; }
    if (button.disabled) return;
    const res = await ask([...codes, typed]);
    if (!res.ok) { say(res.error === "http_429" ? TEXT.codeTooMany : TEXT.network, true); field.focus(); return; }
    const got = res.quote.codes;
    // Not by counting: a code that covers more can make a gift card unnecessary.
    if (!got || codes.some((c) => tidy(c) === tidy(typed)) || !got.applied.some((a) => tidy(a.code) === tidy(typed))) { say(got && got.problems.length ? got.problems[got.problems.length - 1].message : codes.length ? TEXT.codeInUse : TEXT.codeFailed, true); field.focus(); return; }
    field.value = "";
    take(res.quote, got.note || (got.problems.length ? got.problems[0].message : TEXT.codeApplied));
  }
  async function remove(code) {
    const res = await ask(codes.filter((c) => c !== code));
    if (!res.ok) { say(TEXT.network, true); return; }
    take(res.quote, TEXT.codeRemoved);
    field.focus();
  }
  function extra(list = codes) { return { ...(list.length ? { codes: list } : {}), ...(checkoutId ? { replaces: checkoutId } : {}) }; }

  draw();
  return {
    draw, update, extra,
    /** What came back with a new payment form. */
    started(res) { checkoutId = res.checkoutId || ""; write(local, STORAGE.checkoutId, checkoutId); },
    /** The engine refused a code when the payment form was asked for. */
    /** Too many wrong codes from here: this page goes on without codes. They are kept for the next one. */
    paused() { codes = []; say(TEXT.codeTooMany, true); },
    refused(res) { codes = codes.filter((c) => c !== res.badCode); save(); say(res.message || TEXT.codeFailed, true); },
  };
}
