// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TEXT } from "../../shared/public/js/contract.js";
import { contactBody, contactFailure, fieldProblem, initContact, initSignup, initTrack, validateForm } from "../../shared/public/js/forms.js";
import { flush, mockFetch, res, stubBrowser, trackListeners } from "./helpers.mjs";

let cleanup;
beforeEach(() => { stubBrowser(); cleanup = trackListeners(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const contactHtml = `
  <div data-sf-contact-sent hidden><h2>Sent</h2></div>
  <form data-sf-contact-form method="post" action="/contact">
    <div data-sf-form-error hidden role="alert"></div>
    <input name="name" data-sf-field="name" required>
    <p data-sf-error="name" hidden></p>
    <input name="email" type="email" data-sf-field="email" required>
    <p data-sf-error="email" hidden></p>
    <select name="topic" data-sf-field="topic" required><option value="">Choose</option><option value="order">Order</option><option value="other">Other</option></select>
    <input name="order" data-sf-field="order">
    <p data-sf-error="order" hidden></p>
    <textarea name="message" data-sf-field="message" required minlength="10"></textarea>
    <p data-sf-error="message" hidden></p>
    <input name="website" data-sf-field="website" tabindex="-1" autocomplete="off">
    <p data-sf-form-status role="status"></p>
    <button type="submit" data-sf-submit>Send</button>
  </form>`;
const fill = (form, v) => { for (const [k, val] of Object.entries(v)) form.elements[k].value = val; };
const good = { name: "Sam", email: "sam@example.com", topic: "other", order: "", message: "Hello, this is long enough." };
const submit = (form) => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

describe("field rules", () => {
  const input = (attrs, value) => { const i = document.createElement("input"); for (const [k, v] of Object.entries(attrs)) i.setAttribute(k, v); i.value = value; return i; };
  it("uses the markup as the rule", () => {
    expect(fieldProblem(input({ required: "" }, "  "))).toBe(TEXT.fvRequired);
    expect(fieldProblem(input({}, ""))).toBe("");
    expect(fieldProblem(input({ type: "email" }, "nope"))).toBe(TEXT.fvEmail);
    expect(fieldProblem(input({ type: "email" }, "a@b.co"))).toBe("");
    expect(fieldProblem(input({ minlength: "10" }, "short"))).toBe(TEXT.fvMin(10));
    expect(fieldProblem(input({ required: "", "data-sf-required-message": "Tell us your name." }, ""))).toBe("Tell us your name.");
  });
});

describe("contact form", () => {
  it("builds the body the engine reads (order is sent as orderRef, honeypot included)", () => {
    expect(contactBody({ name: "A", email: "a@b.co", topic: "order", order: "1001", message: "m", website: "" })).toEqual({ name: "A", email: "a@b.co", topic: "order", orderRef: "1001", message: "m", website: "" });
    expect(contactBody({})).toEqual({ name: "", email: "", topic: "", orderRef: "", message: "", website: "" });
  });

  it("maps failures to messages and field names", () => {
    expect(contactFailure(429, null).message).toBe(TEXT.contactRate);
    expect(contactFailure(400, { fields: ["email", "orderRef"] })).toEqual({ message: TEXT.contactRejected, fields: ["email", "order"] });
    expect(contactFailure(413, null)).toEqual({ message: TEXT.contactRejected, fields: [] });
    expect(contactFailure(500, null).message).toBe(TEXT.contactFailed);
    expect(contactFailure(502, { fields: ["x"] }).fields).toEqual([]);
  });

  it("shows inline errors, focuses the first bad field, and sends nothing", async () => {
    document.body.innerHTML = contactHtml;
    const form = document.querySelector("form");
    const f = mockFetch({});
    initContact(form, { fetch: f });
    submit(form);
    expect(document.querySelector('[data-sf-error="name"]').textContent).toBe(TEXT.fvRequired);
    expect(document.querySelector('[data-sf-error="name"]').hidden).toBe(false);
    expect(form.elements.name.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(form.elements.name);
    expect(document.querySelector("[data-sf-form-status]").textContent).toBe(TEXT.fvSummaryMany(4));
    expect(f.calls).toHaveLength(0);
    fill(form, { ...good, name: "Sam" }); // fixing the fields clears the errors on the next submit
    submit(form);
    expect(form.elements.name.hasAttribute("aria-invalid")).toBe(false);
  });

  it("posts JSON to /api/contact and swaps in the confirmation", async () => {
    document.body.innerHTML = contactHtml;
    const form = document.querySelector("form");
    const f = mockFetch({ "/api/contact": res({ ok: true }, 200) });
    initContact(form, { fetch: f });
    fill(form, good);
    submit(form);
    await vi.waitFor(() => expect(form.hidden).toBe(true));
    expect(f.calls[0].url).toBe("/api/contact");
    expect(f.calls[0].init.method).toBe("POST");
    expect(f.calls[0].init.headers["content-type"]).toBe("application/json");
    expect(f.calls[0].body).toEqual({ name: "Sam", email: "sam@example.com", topic: "other", orderRef: "", message: "Hello, this is long enough.", website: "" });
    expect(document.querySelector("[data-sf-contact-sent]").hidden).toBe(false);
    expect(document.activeElement).toBe(document.querySelector("[data-sf-contact-sent]"));
  });

  it("server-side field errors land on the field; rate limits and network errors show a banner; the button comes back", async () => {
    document.body.innerHTML = contactHtml;
    const form = document.querySelector("form");
    const answers = [res({ error: "invalid", fields: ["email"] }, 400), res({ error: "rate_limited" }, 429), new Error("offline")];
    const f = mockFetch({ "/api/contact": () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; } });
    initContact(form, { fetch: f });
    fill(form, good);
    const banner = document.querySelector("[data-sf-form-error]");
    const button = form.querySelector("button");
    submit(form);
    await vi.waitFor(() => expect(banner.hidden).toBe(false));
    expect(banner.textContent).toBe(TEXT.contactRejected);
    expect(document.querySelector('[data-sf-error="email"]').textContent).toBe(TEXT.fvInvalid);
    expect(button.disabled).toBe(false);
    expect(button.textContent).toBe("Send");
    submit(form);
    await vi.waitFor(() => expect(banner.textContent).toBe(TEXT.contactRate));
    submit(form);
    await vi.waitFor(() => expect(banner.textContent).toBe(TEXT.network));
    expect(form.hidden).toBe(false); // the shopper's text is still there
    expect(form.elements.message.value).toBe(good.message);
  });
});

describe("signup form", () => {
  const html = `<form data-sf-signup-form data-sf-ok="You are subscribed." method="post" action="/api/signup"><input name="email" type="email" data-sf-field="email" required><p data-sf-error="email" hidden></p><input name="website" data-sf-field="website"><input type="hidden" name="source" value="footer"><p data-sf-form-status></p><button data-sf-submit>Join</button></form>`;
  it("posts JSON and says the result inline, using the form's own wording", async () => {
    document.body.innerHTML = html;
    const form = document.querySelector("form");
    const f = mockFetch({ "/api/signup": res({ ok: true }) });
    initSignup(form, { fetch: f });
    form.elements.email.value = "x@example.com";
    submit(form);
    await vi.waitFor(() => expect(document.querySelector("[data-sf-form-status]").textContent).toBe("You are subscribed."));
    expect(f.calls[0].body).toEqual({ email: "x@example.com", website: "", source: "footer" });
    expect(form.elements.email.value).toBe("");
  });
  it("says what the store answers when it asks people to confirm", async () => {
    document.body.innerHTML = html;
    const form = document.querySelector("form");
    initSignup(form, { fetch: mockFetch({ "/api/signup": res({ ok: true, message: "Check your inbox to confirm." }) }) });
    form.elements.email.value = "x@example.com";
    submit(form);
    await vi.waitFor(() => expect(document.querySelector("[data-sf-form-status]").textContent).toBe("Check your inbox to confirm."));
  });
  it("reports a failure and an invalid address", async () => {
    document.body.innerHTML = html;
    const form = document.querySelector("form");
    initSignup(form, { fetch: mockFetch({ "/api/signup": res({}, 500) }) });
    form.elements.email.value = "nope";
    submit(form);
    expect(document.querySelector('[data-sf-error="email"]').textContent).toBe(TEXT.fvEmail);
    form.elements.email.value = "x@example.com";
    submit(form);
    await vi.waitFor(() => expect(document.querySelector("[data-sf-form-status]").textContent).toBe(TEXT.signupErr));
    expect(document.querySelector("[data-sf-form-status]").hasAttribute("data-bad")).toBe(true);
  });
});

describe("track form", () => {
  const html = `<form data-sf-track-form method="post" action="/track"><input name="order" data-sf-field="order" required data-sf-required-message="Enter your order number."><p data-sf-error="order" hidden></p><input name="email" type="email" data-sf-field="email" required><p data-sf-error="email" hidden></p><p data-sf-form-status></p><button data-sf-submit>Look up</button></form>`;
  it("blocks an empty submit with messages, and lets a valid one go to the server as a normal post", () => {
    document.body.innerHTML = html;
    const form = document.querySelector("form");
    initTrack(form);
    const empty = new Event("submit", { cancelable: true });
    form.dispatchEvent(empty);
    expect(empty.defaultPrevented).toBe(true);
    expect(document.querySelector('[data-sf-error="order"]').textContent).toBe("Enter your order number.");
    form.elements.order.value = "1001"; form.elements.email.value = "a@b.co";
    const ok = new Event("submit", { cancelable: true });
    form.dispatchEvent(ok);
    expect(ok.defaultPrevented).toBe(false);
    expect(form.querySelector("button").disabled).toBe(true);
    expect(document.querySelector("[data-sf-form-status]").textContent).toContain(TEXT.trackLooking);
  });
  it("validateForm counts problems and ignores the honeypot", () => {
    document.body.innerHTML = contactHtml;
    const form = document.querySelector("form");
    form.elements.website.required = true;
    expect(validateForm(form)).toBe(4);
  });
});
