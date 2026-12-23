// DOM helpers shared by the orders screens. Strings always go in as text (h() never uses innerHTML).
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { state } from "../lib/state.js";
import { badge, button, field, input, modal, textarea, toast } from "../lib/ui.js";
import { currencySymbols, getOrderPrefix, refreshBadges, transitionOrder } from "./orders-api.js";
import { CARRIER_SUGGESTIONS, fulfilmentBadge, moneyIn, orderRef, paymentBadge, validateTracking } from "./orders-model.js";

export const refOf = (o) => o.reference || orderRef(getOrderPrefix(), o.number);
export const totalOf = (o) => moneyIn(o.totalMinor, o.currency, currencySymbols());
export const moneyOf = (minor, currency) => moneyIn(minor, currency, currencySymbols());

export const fulfilmentBadgeEl = (status) => { const b = fulfilmentBadge(status); return badge(b.label, b.tone); };
export const paymentBadgeEl = (status) => { const b = paymentBadge(status); return badge(b.label, b.tone); };
/** "Needs review" is shown next to the normal status so the state is never hidden. */
export const reviewBadgeEl = () => badge("Needs review", "y");

export const orderHref = (o) => `#/orders/${encodeURIComponent(o.id)}`;
export const orderLink = (o) => h("a", { class: "olink", href: orderHref(o) }, refOf(o));

/** Muted subtitle that sits under the shell's page title (the boards have a sub line under the h1). */
export const pageSub = (...children) => h("p", { class: "pg-sub mu" }, ...children);

/** Owner-only / permission message used when an API call answers 403. */
export function forbiddenBox(what = "This") {
  return h("div", { class: "empty", role: "alert" }, icon("alert", 22), h("strong", null, "Owner only"), h("p", { class: "mu" }, `${what} is limited to the store owner.`));
}

export function errorState(err, retry) {
  if (err && err.status === 403) return forbiddenBox();
  return h("div", { class: "errbox", role: "alert" }, icon("alert", 18), h("div", { class: "grow" }, h("strong", null, "Couldn't load this"), h("p", null, (err && err.message) || String(err))), retry && button("Try again", { small: true, onClick: retry }));
}

/** Copies text with the Clipboard API; falls back to a hidden textarea when it is unavailable (non-secure context, old browsers). */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h("textarea", { style: { position: "fixed", opacity: "0" }, "aria-hidden": "true" }, text);
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    if (!ok) throw new Error("Copy is not available in this browser");
  }
  toast("Copied");
}

// ---- sidebar badges (GET /api/admin/badges: orders needing review, new inbox messages) ----
export { refreshBadges };
export const emitBadges = (detail) => window.dispatchEvent(new CustomEvent("admin:badges", { detail }));

/** Minimal SVG builder (h() creates HTML elements). Attributes only; text children are text nodes. */
export function svgEl(tag, attrs = {}, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) el.setAttribute(k, String(v));
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

/** A form in a modal: Enter submits, errors show inline, the dialog closes only on success. */
export function formModal({ title, body, submitLabel, danger = false, onSubmit }) {
  const id = `fm${Math.random().toString(36).slice(2, 8)}`;
  const err = h("p", { class: "fld-err", role: "alert" });
  const submit = h("button", { class: "b " + (danger ? "d" : "p"), type: "submit", form: id }, submitLabel);
  const form = h("form", { id, class: "frm", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = "";
    submit.disabled = true;
    try { await onSubmit(); m.close(); } catch (ex) { err.textContent = ex.message || "Something went wrong"; } finally { submit.disabled = false; }
  } }, body, err);
  const m = modal({ title, body: form, actions: [button("Cancel", { onClick: () => m.close() }), submit] });
  return m;
}


/** "Mark as shipped" form: carrier + tracking number (required) + optional note. Calls onDone() after the move succeeded. */
export function trackingModal(o, onDone) {
  const carrier = input({ value: o.trackingCarrier, maxlength: 100, placeholder: "e.g. DHL" });
  carrier.setAttribute("list", "carriers");
  const num = input({ value: o.trackingNumber, maxlength: 100, placeholder: "Tracking number", autocomplete: "off" });
  const note = textarea({ rows: 2, maxlength: 500, placeholder: "Optional note for the timeline" });
  return formModal({
    title: "Mark as shipped",
    submitLabel: "Mark as shipped",
    body: [
      h("p", { class: "mu" }, `${refOf(o)} will be marked Shipped. The tracking number is saved on the order.`),
      h("datalist", { id: "carriers" }, CARRIER_SUGGESTIONS.map((c) => h("option", { value: c }))),
      field("Carrier", carrier, { id: "ship-carrier", hint: "Optional. Pick one or type your own." }),
      field("Tracking number", num, { id: "ship-number", required: true }),
      field("Note", note, { id: "ship-note" }),
    ],
    onSubmit: async () => {
      const v = validateTracking({ number: num.value, carrier: carrier.value });
      if (!v.ok) throw new Error(v.error);
      await transitionOrder(o.id, { to: "shipped", trackingNumber: v.trackingNumber, trackingCarrier: v.trackingCarrier, note: note.value.trim() || undefined });
      await onDone();
    },
  });
}
