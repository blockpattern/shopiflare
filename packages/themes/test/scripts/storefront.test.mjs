// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubBrowser, trackListeners, flush, res } from "./helpers.mjs";

let cleanup;
beforeEach(() => { localStorage.clear(); stubBrowser(); cleanup = trackListeners(); window.history.replaceState(null, "", "/?analytics=ignore"); vi.resetModules(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("storefront entry", () => {
  it("starts only what the markup asks for, and one failing part does not stop the others", async () => {
    document.body.setAttribute("data-sf-currency", "USD");
    document.body.innerHTML = `
      <a href="/checkout" data-sf-cart-open><span data-sf-cart-count>9</span></a>
      <div data-sf-cart-root></div>
      <form data-sf-contact-form><input name="name" data-sf-field="name" required><p data-sf-error="name" hidden></p><button data-sf-submit>Send</button></form>
      <div data-sf-collection><ul data-sf-grid></ul></div>`;
    vi.stubGlobal("fetch", vi.fn(async () => res({})));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await import("../../shared/public/js/storefront.js");
    expect(document.querySelector("[data-sf-cart-count]").textContent).toBe("0"); // cart started
    expect(document.querySelector("form").noValidate).toBe(true); // forms started
    await flush(); await flush();
    expect(errors).not.toHaveBeenCalled();
  });

  it("runs on a bare page with none of the hooks without throwing", async () => {
    document.body.innerHTML = "<p>plain</p>";
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await import("../../shared/public/js/storefront.js");
    await flush();
    expect(errors).not.toHaveBeenCalled();
  });
});
