// The storefront entry point. A theme loads this one file (<script type="module" src=".../_shared/js/storefront.js">) on every page; it
// starts what the page's markup asks for (see the DOM contract in docs/themes.md) and loads the heavier parts only on the pages that
// have them. Everything is progressive enhancement: the pages work, as plain links and forms, when this script does not.
import { sel } from "./contract.js";
import { initAnalytics } from "./analytics.js";
import { initCart } from "./cart.js";
import { initContact, initSignup, initTrack } from "./forms.js";
import { initCurrency, initMenus } from "./nav.js";

function safely(name, fn) {
  try { return fn(); } catch (err) { console.error(`storefront: ${name} failed`, err); return undefined; }
}

export function boot() {
  // A shopper who chose another currency is sent to it before anything else starts.
  if (safely("currency", () => initCurrency())) return;
  safely("menus", () => initMenus());
  safely("cart", () => initCart());
  safely("analytics", () => initAnalytics());
  for (const form of document.querySelectorAll(sel("trackForm"))) safely("track", () => initTrack(form));
  for (const form of document.querySelectorAll(sel("contactForm"))) safely("contact", () => initContact(form));
  for (const form of document.querySelectorAll(sel("signupForm"))) safely("signup", () => initSignup(form));

  const page = (name) => document.querySelector(sel(name));
  const product = page("product");
  if (product) import("./product.js").then((m) => { m.initEmbeds(document); document.querySelectorAll(sel("product")).forEach((r) => safely("product", () => m.initProduct(r))); }).catch((e) => console.error("storefront: product failed", e));
  else if (page("embed")) import("./product.js").then((m) => m.initEmbeds(document)).catch(() => {});
  const collection = page("collection");
  if (collection) import("./collection.js").then((m) => safely("collection", () => m.initCollection(collection))).catch((e) => console.error("storefront: collection failed", e));
  const checkout = page("checkout");
  const confirmation = page("confirmation");
  if (checkout || confirmation) {
    import("./checkout.js").then((m) => {
      if (checkout) safely("checkout", () => m.initCheckout(checkout));
      if (confirmation) safely("confirmation", () => m.initConfirmation(confirmation));
    }).catch((e) => console.error("storefront: checkout failed", e));
  }
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
else boot();

