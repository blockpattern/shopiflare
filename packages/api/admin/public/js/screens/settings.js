// Settings and Google Shopping pages. The bodies are in settings-tabs.js and settings-google.js; this file says which page shows which.
import { h } from "../lib/h.js";
import { hostPage, stack } from "../lib/page.js";
import { route } from "../lib/router.js";
import { pricingPanels } from "./pricing.js";
import { mountAccounts } from "./settings-accounts.js";
import { mountGoogle } from "./settings-google.js";
import { mountBackups } from "./backups.js";
import { mountBrand, mountCheckout, mountEmails, mountMarkets, mountStaff, mountStripe, mountSystem, mountTax } from "./settings-tabs.js";

const mountCurrencies = async (host, env) => host.append(h("div", { class: "c-body" }, await pricingPanels(env.ctx, "currencies")));

const PAGES = [
  ["/settings/store", "Your store's name, contact details, logos and time zone.", mountBrand],
  ["/settings/markets", "Where you sell, in which currencies, and at what rates.", stack(mountMarkets, mountCurrencies)],
  ["/settings/tax", "How your prices relate to tax.", mountTax],
  ["/settings/checkout", "Order limits, downloads, and whether Stripe is connected.", stack(mountCheckout, mountStripe)],
  ["/settings/accounts", "Let customers sign in and see their orders.", mountAccounts],
  ["/settings/emails", "The messages customers receive.", mountEmails],
  ["/settings/staff", "Who can use this admin, and what they can change.", mountStaff],
  ["/settings/backups", "Keep copies of your store, and bring one back.", mountBackups],
  ["/settings/status", "Sign-in protection, storage and hosting.", mountSystem],
  ["/marketing/google", "Show your products on Google Shopping.", mountGoogle],
];
for (const [path, sub, mount] of PAGES) route(path, (ctx) => hostPage(ctx, { sub, parts: [{ id: "main", mount }] }));
