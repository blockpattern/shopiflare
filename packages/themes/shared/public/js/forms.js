// Forms: order tracking, contact and email sign-up. All three are real HTML forms that work without this script (the engine answers a
// plain post with a page); this script adds inline validation, a busy state and, for contact and sign-up, a fetch to the JSON endpoints.
// Contract: a field is an input with data-sf-field="<name>"; its error text goes in an element with data-sf-error="<name>".
import { API, ATTR, TEXT, sel } from "./contract.js";
import { $, $$, announce } from "./dom.js";

const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/; // close to the engine's own rule (services/contact.ts)

/** Pure: the problem with one value, or "". Uses the input's own `required`, `type="email"` and `minlength`, so the markup is the rule. */
export function fieldProblem(input) {
  const v = (input.value || "").trim();
  if (!v) return input.required ? input.getAttribute("data-sf-required-message") || TEXT.fvRequired : "";
  if (input.type === "email" && !EMAIL.test(v)) return TEXT.fvEmail;
  const min = Number(input.getAttribute("minlength"));
  if (Number.isFinite(min) && min > 0 && v.length < min) return TEXT.fvMin(min);
  return "";
}

const fieldsOf = (form) => $$(sel("field"), form).filter((el) => el.getAttribute(ATTR.field) !== "website");
const errorEl = (form, name) => form.querySelector(`[${ATTR.error}="${name}"]`);

function setFieldError(form, input, message) {
  const name = input.getAttribute(ATTR.field);
  const el = errorEl(form, name);
  if (el) { el.textContent = message; el.hidden = !message; if (el.id) input.setAttribute("aria-describedby", el.id); }
  if (message) input.setAttribute("aria-invalid", "true"); else input.removeAttribute("aria-invalid");
}

/** Validates every field, shows the problems, focuses the first one, and says how many there were. Returns the number of problems. */
export function validateForm(form) {
  const bad = [];
  for (const input of fieldsOf(form)) { const m = fieldProblem(input); setFieldError(form, input, m); if (m) bad.push(input); }
  const live = $(sel("formStatus"), form);
  if (bad.length) {
    const msg = bad.length === 1 ? TEXT.fvSummaryOne : TEXT.fvSummaryMany(bad.length);
    if (live) live.textContent = msg; else announce(msg);
    bad[0].focus();
  }
  return bad.length;
}

function wireBlur(form) {
  for (const input of fieldsOf(form)) input.addEventListener("blur", () => { if (input.value) setFieldError(form, input, fieldProblem(input)); });
}

const busy = (btn, on, label) => {
  if (!btn) return;
  if (on) { btn.setAttribute("data-label", btn.textContent || ""); btn.setAttribute("aria-busy", "true"); btn.disabled = true; if (label) btn.textContent = `${label}…`; }
  else { btn.removeAttribute("aria-busy"); btn.disabled = false; if (btn.hasAttribute("data-label")) { btn.textContent = btn.getAttribute("data-label"); btn.removeAttribute("data-label"); } }
};

/** /track: validation and a busy state; the server answers the post (it never says which of reference and email was wrong). */
export function initTrack(form) {
  form.noValidate = true;
  wireBlur(form);
  const submit = $(sel("submit"), form);
  const live = $(sel("formStatus"), form);
  form.addEventListener("submit", (e) => {
    if (validateForm(form)) { e.preventDefault(); return; }
    if (live) live.textContent = `${TEXT.trackLooking}…`;
    busy(submit, true);
  });
  // Coming back with the back button must not leave the form stuck in its sending state.
  window.addEventListener("pageshow", (e) => { if (e.persisted) { busy(submit, false); if (live) live.textContent = ""; } });
}

const valuesOf = (form) => Object.fromEntries([...new FormData(form).entries()].map(([k, v]) => [k, String(v)]));

/** Pure: the JSON for POST /api/contact (services/contact.ts). `order` is the form's name for the engine's `orderRef`. */
export const contactBody = (v) => ({ name: v.name || "", email: v.email || "", topic: v.topic || "", orderRef: v.order || "", message: v.message || "", website: v.website || "" });

/** Pure: how a failed POST /api/contact reads to the shopper. `fields` are the engine's names (orderRef is shown on the `order` field). */
export function contactFailure(status, json) {
  if (status === 429) return { message: TEXT.contactRate, fields: [] };
  if (status === 400 && json && Array.isArray(json.fields)) return { message: TEXT.contactRejected, fields: json.fields.map((f) => (f === "orderRef" ? "order" : String(f))) };
  if (status === 400 || status === 413) return { message: TEXT.contactRejected, fields: [] };
  return { message: TEXT.contactFailed, fields: [] };
}

export function initContact(form, opts = {}) {
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  form.noValidate = true;
  wireBlur(form);
  const live = $(sel("formStatus"), form);
  const alertBox = $(sel("formError"), form);
  const submit = $(sel("submit"), form);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (alertBox) { alertBox.hidden = true; alertBox.textContent = ""; }
    if (validateForm(form)) return;
    if (live) live.textContent = `${TEXT.sending}…`;
    busy(submit, true, TEXT.sending);
    let failure = null;
    try {
      const res = await fetchFn(API.contact, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(contactBody(valuesOf(form))) });
      if (!res.ok) failure = contactFailure(res.status, await res.json().catch(() => null));
    } catch { failure = { message: TEXT.network, fields: [] }; }
    busy(submit, false);
    if (!failure) {
      const sent = $(sel("contactSent"));
      if (sent) { form.hidden = true; sent.hidden = false; if (!sent.hasAttribute("tabindex")) sent.setAttribute("tabindex", "-1"); sent.focus(); }
      else { if (live) live.textContent = TEXT.contactSent; form.reset(); }
      return;
    }
    if (live) live.textContent = "";
    for (const name of failure.fields) { const input = form.querySelector(`[${ATTR.field}="${name}"]`); if (input) setFieldError(form, input, TEXT.fvInvalid); }
    if (alertBox) { alertBox.textContent = failure.message; alertBox.hidden = false; alertBox.scrollIntoView({ block: "nearest" }); } else announce(failure.message);
  });
}

/** Email sign-up: POST JSON to /api/signup and say the result inline: the store's `message` when it sends one, else the form's own data-sf-ok / data-sf-err text, else the defaults. */
export function initSignup(form, opts = {}) {
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  form.noValidate = true;
  const status = $(sel("formStatus"), form);
  const submit = $(sel("submit"), form);
  const say = (text, bad) => { if (status) { status.textContent = text; status.toggleAttribute("data-bad", !!bad); } else announce(text); };
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (validateForm(form)) return;
    const v = valuesOf(form);
    busy(submit, true);
    say("");
    try {
      const res = await fetchFn(API.signup, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ email: v.email || "", website: v.website || "", source: v.source || "" }) });
      if (!res.ok) throw new Error(String(res.status));
      const answer = await res.json().catch(() => null);
      form.reset();
      say((answer && typeof answer.message === "string" && answer.message) || form.getAttribute("data-sf-ok") || TEXT.signupOk, false);
    } catch {
      say(form.getAttribute("data-sf-err") || TEXT.signupErr, true);
    } finally { busy(submit, false); }
  });
}
