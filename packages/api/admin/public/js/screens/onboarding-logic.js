// Pure logic for the welcome and the setup guide (no DOM, no network), so it can be unit tested in node (admin/test/onboarding-logic.test.ts).
// The server decides what is DONE (GET /api/admin/onboarding works it out from real data). This file only decides what to SHOW:
// which step is current, what the owner skipped on this device, whether to open the guide on first visit, and the first-product form.
import { parseMoney } from "../lib/format.js";
import { slugify } from "./ops-logic.js";

export const STEP_ORDER = ["basics", "look", "product", "policies", "online", "payments", "launch"];

/** Plain-words copy for each step. Nothing here claims anything about the store: it only says what the step is for. */
export const STEP_COPY = {
  basics: { title: "Store basics", why: "Your store name, support email, legal name and the countries and currencies you sell in. They appear in the footer, in emails and at checkout." },
  look: { title: "Look", why: "Pick a theme and its colours. You can change them any time under Online store, Themes." },
  product: { title: "First product", why: "Add one product with a title, a price and a description. It starts as a draft, so nobody sees it until you publish it." },
  online: { title: "Go online", why: "Put your store on your own web address. It runs on your own Cloudflare account, and what you made so far comes with you." },
  payments: { title: "Payments", why: "Customers pay through Stripe. Stripe's keys stay on your Worker: this screen only shows whether they are set." },
  policies: { title: "Policies", why: "The wording about delivery, returns and warranty shown on product pages, the cart and checkout. It has to be true for your business, so you write it." },
  launch: { title: "Launch checklist", why: "The same checklist as on Home: the last checks before you take real orders." },
};

// ---------------------------------------------------------------- what this browser remembers (not the store: the store keeps only "dismissed")
const KEY = "shopiflare.onboarding.v1";
export const emptyUi = () => ({ welcomeDone: false, autoOpened: false, skipped: [], at: null });

/** Reads this browser's guide state. Storage can be missing or blocked, so every failure gives the empty state. */
export function loadUi(storage) {
  try {
    const raw = JSON.parse(storage.getItem(KEY) || "null");
    if (!raw || typeof raw !== "object") return emptyUi();
    return { welcomeDone: raw.welcomeDone === true, autoOpened: raw.autoOpened === true, skipped: Array.isArray(raw.skipped) ? raw.skipped.filter((s) => STEP_ORDER.includes(s)) : [], at: STEP_ORDER.includes(raw.at) ? raw.at : null };
  } catch {
    return emptyUi();
  }
}
export function saveUi(storage, ui) {
  try { storage.setItem(KEY, JSON.stringify(ui)); return true; } catch { return false; }
}
export const withSkipped = (ui, id, skipped) => ({ ...ui, skipped: skipped ? [...new Set([...ui.skipped, id])] : ui.skipped.filter((s) => s !== id) });

// ---------------------------------------------------------------- what to show
/** Open the guide by itself once per browser: the guide is open on the server, the viewer is the owner, and they are on the home screen. */
export function shouldAutoOpen({ state, isOwner, ui, hash }) {
  if (!state || state.dismissed || !isOwner) return false;
  if (ui.welcomeDone || ui.autoOpened) return false;
  const h = String(hash || "");
  return h === "" || h === "#" || h === "#/";
}

/** "done" | "skipped" | "partial" | "todo" for one server step, given this browser's skips. A done step is never shown as skipped. */
export const displayStatus = (step, ui) => (step.done ? "done" : ui.skipped.includes(step.id) ? "skipped" : step.status);

/** The step to open: where the owner left off if it still needs doing, else the first that is neither done nor skipped, else the last. */
export function currentStepId(steps, ui) {
  if (ui.at && steps.some((s) => s.id === ui.at && !s.done && !ui.skipped.includes(s.id))) return ui.at;
  const open = steps.find((s) => !s.done && !ui.skipped.includes(s.id));
  return (open || steps[steps.length - 1] || {}).id || null;
}

/** "3 of 6 steps done" and how many are still open (not done, not skipped). */
export function progressSummary(steps, ui) {
  const done = steps.filter((s) => s.done).length;
  const open = steps.filter((s) => !s.done && !ui.skipped.includes(s.id)).length;
  return { done, total: steps.length, open, text: `${done} of ${steps.length} steps done` };
}

/** Sidebar badge: how many steps are still open while the guide is open. 0 hides it. */
export const openStepCount = (state, ui) => (!state || state.dismissed || !state.steps ? 0 : progressSummary(state.steps, ui).open);

// ---------------------------------------------------------------- first product form
/** A SKU the owner can change later: the title in capitals with hyphens, plus a short random tail so two products never collide. */
export function suggestSku(title, tail = Math.random().toString(36).slice(2, 6)) {
  const base = slugify(String(title || "")).toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 30).replace(/-+$/, "");
  return `${base || "ITEM"}-${String(tail).toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 4) || "0001"}`;
}

/** Plain-text description to the paragraph HTML the product service stores. The service sanitises it again; this only escapes and wraps. */
export function descriptionToHtml(text) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return String(text || "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}

/** Problems with the first-product form (string[]). The price is in the store's base currency, entered as 25.99 and sent as integer minor units. */
export function productDraftProblems(d) {
  const p = [];
  if (!String(d.title || "").trim()) p.push("Add a product title.");
  else if (String(d.title).trim().length > 160) p.push("The title is longer than 160 characters.");
  const minor = parseMoney(d.price);
  if (minor === null) p.push("Enter a price like 25.99.");
  else if (minor < 1) p.push("The price must be above zero.");
  else if (minor > 10_000_000) p.push("The price is above the largest the store accepts.");
  return p;
}

/** The two requests that create the product: POST /api/admin/products, then POST /api/admin/products/:id/variants (owner only). */
export function productRequests(d, tail) {
  const title = String(d.title).trim();
  return {
    product: { title, descriptionHtml: descriptionToHtml(d.description) },
    variant: { sku: suggestSku(title, tail), title: "Default", baseUsdMinor: parseMoney(d.price) },
  };
}

// ---------------------------------------------------------------- payments guide
export const DOCS = {
  stripeKeys: "https://docs.stripe.com/keys",
  stripeWebhooks: "https://docs.stripe.com/webhooks",
  workerSecrets: "https://developers.cloudflare.com/workers/configuration/secrets/",
  wranglerVars: "https://developers.cloudflare.com/workers/wrangler/configuration/",
};

/**
 * The numbered instructions for the Payments step, each marked done from what the Worker reports (`facts` from the server).
 * Wording follows the vendors' own docs as read on 2026-12-22 (links on each item). Where the docs were silent or the engine's own needs
 * decide the answer, the item says so with `verify`. No step asks for a key to be typed into the admin: secrets go in with `wrangler secret put`.
 */
export function paymentSteps(facts) {
  const f = facts || {};
  const keysPage = { url: "https://dashboard.stripe.com/apikeys", label: "Stripe API keys page" };
  return [
    { id: "keys", done: f.publishableKey === "set" && f.secretKey === "set", text: "In Stripe, open the API keys page. Use your test (sandbox) keys while you set up: the publishable key starts pk_test_ and the secret key sk_test_. When you are ready for real orders, create live keys (a live secret key starts sk_live_ or rk_live_ and Stripe shows it only once).", link: keysPage, doc: DOCS.stripeKeys },
    { id: "publishable", done: f.publishableKey === "set", text: f.publishableKey === "invalid" ? "STRIPE_PUBLISHABLE_KEY is set but does not look like a publishable key (pk_test_... or pk_live_...). Fix it in wrangler.jsonc, then deploy." : "Put the publishable key in wrangler.jsonc under vars as STRIPE_PUBLISHABLE_KEY (it is public by design), then deploy.", doc: DOCS.wranglerVars, verify: "Cloudflare's page ties vars to deploy time; it does not say in words that a change needs a redeploy." },
    { id: "secret", done: f.secretKey === "set", text: "Store the secret key on the Worker. Run the command below, then paste the key when asked. Never put it in a file you commit, and never type it into this admin.", command: "npx wrangler secret put STRIPE_SECRET_KEY", doc: DOCS.workerSecrets },
    { id: "webhook", done: f.webhookSecret === "set", text: `In Stripe, open Workbench, then Webhooks, and choose Create an event destination. Select Your account, choose the Snapshot payload format, select the events listed below, choose Webhook endpoint as the destination, and enter this endpoint URL: ${f.webhookUrl || "https://<your store address>/api/stripe/webhook"}`, events: Array.isArray(f.events) ? f.events : [], link: { url: "https://dashboard.stripe.com/webhooks", label: "Stripe Webhooks" }, doc: DOCS.stripeWebhooks,
      verify: `Snapshot, not Thin: this store reads the classic event shape (data.object). Stripe's page also asks for an API version on snapshot destinations; the store sends ${f.apiVersion || "its pinned version"} to Stripe, so choose the same one (see docs/verify.md).` },
    { id: "webhook-secret", done: f.webhookSecret === "set", text: "Back on the destination's page, click Reveal secret (it begins whsec_), then store it on the Worker with the command below.", command: "npx wrangler secret put STRIPE_WEBHOOK_SECRET", doc: DOCS.workerSecrets },
    { id: "test", done: Boolean(f.lastEvent), text: f.lastEvent ? "A payment event has reached your store." : "Place a test order with a Stripe test card, then check that Payment webhook on the Dashboard shows an event." },
  ];
}
