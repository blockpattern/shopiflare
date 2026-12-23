// The body of each step of the setup guide. Every step reuses an existing admin endpoint for its writes (nothing is duplicated here):
//   basics    GET /api/admin/settings, PUT /settings/brand, PUT /settings/markets (owner)
//   look      GET /api/admin/theme, PUT /theme/active (owner), PUT /theme/settings (owner)
//   product   POST /api/admin/products, POST /api/admin/products/:id/variants (owner)
//   payments  read only: the server reports whether the Stripe keys are set. Nothing here accepts a key.
//   policies  GET and PUT /api/admin/content/policy_copy
//   launch    read only: the dashboard checklist, as the server worked it out
// Each mount function draws into `host`. ctx = { step, owner, refresh() }; refresh() reloads the state from the server and redraws the step.
// A step with a form returns { dirty(), save() }: the guide's footer saves it with "Save and continue". save() answers true (go on), false
// (stay, the problems are shown) or "stay" (saved, and there is something to read on this step first).
import { api } from "../lib/api.js";
import { arrowList } from "../lib/arrows.js";
import { setBranding } from "../lib/branding.js";
import { append, clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { state } from "../lib/state.js";
import { badge, button, checkbox, copyButton, extLink, field, input, select, toast } from "../lib/ui.js";
import { errorLines, getBlockFull, putBlockFull } from "./content-api.js";
import { setupPlace } from "./dashboard-model.js";
import { confirmLeave, notice, problemsBox, setProblems, textField } from "./ops-kit.js";
import { brandProblems, filterRegions, marketsProblems, policyProblems, POLICY_FIELDS, regionOptions } from "./ops-logic.js";
import { paymentSteps, productDraftProblems, productRequests } from "./onboarding-logic.js";
import { previewFrame } from "../lib/preview.js";
import { themeFormatProblems, themeValueProblems } from "./theme-logic.js";
import { themeCards, themeFields } from "./theme-parts.js";

const ownerOnly = () => notice("Only the store owner can change this. You can read it here.", "info");
/** What the guide's footer needs from a step with a form: whether it changed, and a save that shows the server's complaints in place. */
function form(values, problems, save) {
  let before = JSON.stringify(values());
  return {
    dirty: () => JSON.stringify(values()) !== before,
    async save() { try { const done = await save(); if (done) before = JSON.stringify(values()); return done; } catch (err) { setProblems(problems, errorLines(err), "The server didn't accept this"); return false; } },
  };
}
/** Client-side problems: shown, announced, and true when there are none. */
const passes = (el, list) => { setProblems(el, list); if (list.length && el.scrollIntoView) el.scrollIntoView({ block: "center" }); return !list.length; };
/** Adds to the step, leaving out what does not apply (false). */
const put = (host, ...children) => append(host, children);
const link = (href, label) => h("a", { href }, label);

// ======================================================================================= 1. Store basics
async function mountBasics(host, ctx) {
  const s = await api.get("/api/admin/settings");
  const currencies = (s.markets.currencies || []).filter((c) => c.enabled);
  const d = { name: s.brand.name || "", legalName: s.brand.legalName || "", supportEmail: s.brand.supportEmail || "", countries: [...(s.markets.allowedCountries || [])].sort(), defaultCurrency: s.markets.defaultCurrency };
  const problems = problemsBox([]);
  const regions = regionOptions();
  const nameOf = (code) => (regions.find((r) => r.code === code) || {}).name || code;
  const chips = h("p", { class: "mu", "aria-live": "polite" });
  const listEl = h("div", { class: "ob-cty", role: "group", "aria-label": "Countries" });
  let query = "";
  const drawChips = () => { chips.textContent = d.countries.length ? `Selling to: ${d.countries.map(nameOf).join(", ")}` : "No countries selected yet."; };
  const drawList = () => {
    clear(listEl);
    if (!regions.length) { listEl.append(h("p", { class: "mu" }, "This browser can't list country names.")); return; }
    const shown = filterRegions(regions, query);
    if (!shown.length) listEl.append(h("p", { class: "mu" }, "No countries match."));
    for (const r of shown) {
      const box = checkbox(d.countries.includes(r.code), (on) => { d.countries = on ? [...new Set([...d.countries, r.code])].sort() : d.countries.filter((x) => x !== r.code); drawChips(); }, r.name);
      if (!ctx.owner) box.querySelector("input").disabled = true;
      listEl.append(box);
    }
    arrowList(listEl);
  };
  drawChips(); drawList();
  const unfinished = !ctx.step.done && ctx.step.summary;
  put(host, 
    unfinished && notice(ctx.step.summary, "warn"),
    !ctx.owner && notice("Only the store owner can change the countries and the currency.", "info"),
    problems,
    h("div", { class: "grid2" },
      textField("Store name", d, "name", () => {}, { max: 80, required: true, hint: "Shown in the header, emails and the browser tab." }),
      textField("Support email", d, "supportEmail", () => {}, { type: "email", max: 120, required: true, hint: "Where customers are told to write. Use a mailbox you read." })),
    textField("Legal name", d, "legalName", () => {}, { max: 120, hint: "The registered business name, shown in the footer small print. This step stays open until it is filled in." }),
    h("div", { class: "fld" }, h("span", { class: "lb" }, "Countries you sell to"), chips,
      input({ type: "search", placeholder: "Search countries", ariaLabel: "Search countries", disabled: !ctx.owner, onInput: (e) => { query = e.target.value; drawList(); } }), listEl,
      h("p", { class: "hint mu" }, "In the list, the arrow keys move from country to country. Checkout refuses orders shipping to any other country.")),
    currencies.length
      ? field("Default currency", select(currencies.map((c) => ({ value: c.currency, label: `${c.currency} (${c.symbol})` })), d.defaultCurrency, (e) => { d.defaultCurrency = e.target.value; }, { disabled: !ctx.owner }),
          { hint: `Enabled currencies: ${currencies.map((c) => c.currency).join(", ")}. Enable more, and set their exchange rates, under Settings, Markets and currencies.` })
      : notice("No currency is enabled yet. Enable one under Settings, Markets and currencies."),
    h("p", null, link("#/settings/markets", "Open Markets and currencies")),
  );
  return form(() => d, problems, async () => {
    if (!passes(problems, [...brandProblems({ name: d.name, supportEmail: d.supportEmail }), ...(ctx.owner ? marketsProblems({ allowedCountries: d.countries, defaultCurrency: d.defaultCurrency }) : [])])) return false;
    const r = await api.put("/api/admin/settings/brand", { name: d.name.trim(), legalName: d.legalName.trim() || null, supportEmail: d.supportEmail.trim() });
    if (r.brand) { state.store && (state.store.name = r.brand.name); setBranding(r.brand); }
    if (ctx.owner) await api.put("/api/admin/settings/markets", { allowedCountries: d.countries, defaultCurrency: d.defaultCurrency });
    toast("Store basics saved");
    return true;
  });
}

// ======================================================================================= 2. Look
async function mountLook(host, ctx) {
  let data = await api.get("/api/admin/theme");
  const problems = problemsBox([]);
  const cards = h("div");
  const options = h("div");
  const active = () => data.themes.find((t) => t.active) || data.themes[0];
  let values = {};
  let before = "";
  const loadValues = () => { values = active() ? { ...active().values } : {}; before = JSON.stringify(values); };
  loadValues();

  async function use(t) {
    if (!(await confirmLeave(() => JSON.stringify(values) !== before))) return;
    try { data = await api.put("/api/admin/theme/active", { themeId: t.manifest.id }); toast(`${t.manifest.name} is now your theme.`); } catch (err) { setProblems(problems, errorLines(err), "The server didn't accept this"); return; }
    loadValues();
    await ctx.refresh();
  }
  function draw() {
    const pics = themeCards({ themes: data.themes, owner: ctx.owner, view: { page: "home", width: "desktop" }, onUse: use });
    clear(cards).append(pics.el);
    pics.refresh();
    clear(options);
    const t = active();
    if (!t || !t.manifest.settings.length) return;
    const live = ctx.owner ? previewFrame({ title: () => "Preview of your store with your changes", body: () => (themeFormatProblems(t.manifest, values).length ? null : { path: "/", themeId: t.manifest.id, settings: { ...values } }) }) : null;
    options.append(h("details", { class: "ob-more", ontoggle: (e) => { if (e.target.open && live) live.refresh(true); } }, h("summary", null, `Colours and options for ${t.manifest.name}`),
      h("div", { class: "th-edit" }, themeFields(t.manifest, values, { owner: ctx.owner, onInput: () => { live.setVars(t.manifest, values); live.refresh(); } }).el, live && h("div", { class: "th-live" }, live.el))));
  }
  put(host, !ctx.owner && ownerOnly(), problems, cards, options, h("p", { class: "ob-note" }, "Your products, pages, prices and policy wording stay as they are when you switch."));
  draw();
  if (!ctx.owner) return null;
  return {
    dirty: () => JSON.stringify(values) !== before,
    async save() {
      const t = active();
      if (!t) return true;
      try {
        if (JSON.stringify(values) !== before) {
          if (!passes(problems, themeValueProblems(t.manifest, values))) return false;
          await api.put("/api/admin/theme/settings", { themeId: t.manifest.id, values });
          toast("Saved. The store updates within a minute.");
          before = JSON.stringify(values);
        } else if (!ctx.step.done) await api.put("/api/admin/theme/active", { themeId: t.manifest.id }); // keeping the theme is a choice too
        return true;
      } catch (err) { setProblems(problems, errorLines(err), "The server didn't accept this"); return false; }
    },
  };
}

// ======================================================================================= 3. First product
async function mountProduct(host, ctx) {
  const f = ctx.step.facts || {};
  if (f.live || f.draft) {
    const found = await api.get("/api/admin/products", { status: f.live ? "active" : "draft", limit: 1 });
    const p = (found.products || found.items || [])[0];
    put(host, 
      notice(f.live ? "You have a live product that customers can buy." : [h("b", null, p ? `“${p.title}” is a draft. ` : "You have a draft product. "), "Customers cannot see it yet. Add its pictures, options and stock in the full editor, then publish it there."], "info"),
      h("p", { class: "row" },
        p && h("a", { class: `b${f.live ? "" : " p"}`, href: `#/products/${encodeURIComponent(p.id)}` }, "Open the full editor"),
        ctx.owner && h("a", { class: "b", href: "#/products/new" }, "Add another product")),
      !f.live && h("p", { class: "ob-note" }, "When you are done, press Setup at the top of any page to come back to this step."));
    return null;
  }
  const d = { title: "", price: "", description: "" };
  const problems = problemsBox([]);
  put(host, ...[
    !ctx.owner && ownerOnly(),
    problems,
    textField("Title", d, "title", () => {}, { max: 160, required: true, disabled: !ctx.owner }),
    textField("Price", d, "price", () => {}, { required: true, inputmode: "decimal", placeholder: "25.99", disabled: !ctx.owner, hint: "The base price in US dollars. Prices in your other enabled currencies are worked out from it with your exchange rates." }),
    textField("Description", d, "description", () => {}, { multiline: true, rows: 4, disabled: !ctx.owner, hint: "Plain text. Say only what is true of the product: a claim you cannot back up can get a store refused by Google Merchant Center and others." }),
    h("p", { class: "ob-note" }, "This makes a draft. Pictures, options and publishing come next, in the full editor. Moving from Shopify? See ", link("#/settings/addons", "Add-ons"), "."),
  ].filter(Boolean));
  if (!ctx.owner) return null;
  return form(() => d, problems, async () => {
    if (!passes(problems, productDraftProblems(d))) return false;
    const req = productRequests(d);
    const created = await api.post("/api/admin/products", req.product);
    try {
      await api.post(`/api/admin/products/${encodeURIComponent(created.product.id)}/variants`, req.variant);
      toast("Draft product created");
    } catch (err) {
      toast(`The product was created without a price (${errorLines(err)[0]}). Add the price in the editor.`, "error");
    }
    return "stay";
  });
}

// ======================================================================================= 4. Payments
function mountPayments(host, ctx) {
  const f = ctx.step.facts || {};
  const row = (label, value, tone) => h("li", null, badge(value, tone), label);
  const setTone = (v) => (v === "set" ? "g" : v === "invalid" ? "r" : "y");
  const mode = f.mode === "live" ? "Live mode" : f.mode === "test" ? "Test mode" : "Mode not detected";
  const items = paymentSteps(f).map((it) => h("li", { class: it.done ? "done" : "" },
    h("span", null, it.done && h("span", { class: "sr" }, "(done) "), it.text),
    it.events && it.events.length > 0 && h("ul", { class: "ob-events" }, it.events.map((e) => h("li", null, h("code", { class: "cc" }, e)))),
    it.command && h("div", { class: "ob-cmd" }, h("code", { class: "cc" }, it.command), copyButton(it.command, `Copy command: ${it.command}`)),
    (it.link || it.doc) && h("div", { class: "ob-note" }, it.link && extLink(it.link.url, it.link.label), it.link && it.doc && " · ", it.doc && ["Vendor docs: ", extLink(it.doc)]),
    it.verify && h("div", { class: "ob-note" }, h("b", null, "VERIFY: "), it.verify)));
  put(host, 
    notice("Secret keys never go through this admin or the database. They are stored on your Worker with Wrangler. This screen only shows whether they are set.", "info"),
    h("ul", { class: "ob-facts" },
      row("STRIPE_PUBLISHABLE_KEY (a wrangler.jsonc variable)", f.publishableKey || "missing", setTone(f.publishableKey)),
      row("STRIPE_SECRET_KEY (a Worker secret)", f.secretKey || "missing", setTone(f.secretKey)),
      row("STRIPE_WEBHOOK_SECRET (a Worker secret)", f.webhookSecret || "missing", setTone(f.webhookSecret)),
      h("li", null, badge(mode, f.mode === "live" ? "g" : "y"), "Which Stripe keys the secret key belongs to")),
    h("h3", { class: "ph2" }, "How to set it up"),
    h("ol", { class: "ob-howto" }, items),
    h("p", { class: "ob-note" }, "Menu names are as Stripe and Cloudflare describe them in their docs on 22 December 2026 and can change. If a name differs, follow the linked docs."),
    h("p", null, button("Check again", { onClick: () => ctx.refresh() })),
  );
}

// ======================================================================================= 5. Policies
async function mountPolicies(host, ctx) {
  const block = await getBlockFull("policy_copy");
  // Nothing is pre-filled while the store still shows the built-in wording: the owner writes their own.
  // Wording that was carried over from an older version was never confirmed by anybody, so it is shown to read, not filled in.
  const confirmed = !block.isDefault && Boolean(block.updatedBy);
  const stored = confirmed ? block.value || {} : {};
  const shown = !block.isDefault && !confirmed ? POLICY_FIELDS.map((p) => (block.value || {})[p.key]).filter(Boolean) : [];
  const d = Object.fromEntries(POLICY_FIELDS.map((p) => [p.key, stored[p.key] || ""]));
  const out = () => Object.fromEntries(POLICY_FIELDS.map((p) => [p.key, String(d[p.key]).trim()]));
  const problems = problemsBox([]);
  put(host, 
    shown.length
      ? notice([h("b", null, "Your store shows wording nobody has confirmed. "), "Check it is true for your business, then write your own below.", h("ul", null, shown.map((t) => h("li", null, t)))], "warn")
      : !confirmed ? notice([h("b", null, "Your store says nothing yet about delivery, returns or warranty. "), "Shoppers look for this before they pay. Write your own below and save it: it then shows on product pages, in the cart and at checkout."], "warn")
      : notice(`Your wording was last saved by ${block.updatedBy || "someone on your staff"}. Changing it changes every page at once.`, "info"),
    h("p", { class: "mu" }, "These are promises to customers, so use only what you can stand behind: your real dispatch times, what your warranty actually covers, and the returns you will accept.", !confirmed && " The fields start empty on purpose."),
    problems,
    ...POLICY_FIELDS.map((p) => textField(p.label, d, p.key, () => {}, { max: p.max, multiline: true, rows: p.rows, required: !p.optional, hint: p.hint })),
    h("p", null, link("#/store/pages", "Write your policy pages")),
  );
  return form(() => d, problems, async () => {
    if (!passes(problems, policyProblems(out()))) return false;
    await putBlockFull("policy_copy", out());
    toast("Policy wording saved");
    return true;
  });
}

// ======================================================================================= Go online (only while the store runs on this computer)
function mountOnline(host) {
  const cmd = "pnpm go-live";
  put(host,
    notice("Your store runs only on this computer. Look around as long as you like: nobody else can see it.", "info"),
    h("h3", { class: "ph2" }, "What you need"),
    h("ul", { class: "ob-howto" },
      h("li", null, "A free Cloudflare account. ", extLink("https://dash.cloudflare.com/sign-up", "Make one")),
      h("li", null, "A domain name, with its DNS on Cloudflare. ", extLink("https://developers.cloudflare.com/fundamentals/manage-domains/add-site/", "How to add yours")),
      h("li", null, "A card or PayPal. Cloudflare asks for one before it opens picture storage and the lock on your admin. It charges nothing while you stay within the free amounts.")),
    h("h3", { class: "ph2" }, "How to do it"),
    h("ol", { class: "ob-howto" },
      h("li", null, "Go to the terminal window your store runs in and press Ctrl+C."),
      h("li", null, "Run this in the same folder:", h("div", { class: "ob-cmd" }, h("code", { class: "cc" }, cmd), copyButton(cmd, `Copy command: ${cmd}`))),
      h("li", null, "Answer its questions. It makes the database, takes your products, pages, pictures and settings with it, and tells you how to lock the admin so only you get in."),
      h("li", null, "Sign in to the admin with the email address you gave this store. Has your Cloudflare account another address? Add One-time PIN in Cloudflare first: Zero Trust, Integrations, Identity providers."),
      h("li", null, "Open your admin at its new address. This guide carries on there with payments.")),
    h("p", { class: "ob-note" }, "You can stop half-way and run it again: it carries on where it was. Looking at the Shopiflare demo? Make a store of your own first, with ", h("code", { class: "cc" }, "pnpm new-store"), "."));
  return null;
}

// ======================================================================================= 6. Launch checklist
function mountLaunch(host, ctx) {
  const items = (ctx.step.facts && ctx.step.facts.items) || [];
  put(host, 
    h("p", { class: "mu" }, "These are the same checks as the Setup checklist on Home. Items marked 'needs a look' work but should be checked before you take real orders (for example, test Stripe keys)."),
    h("ul", { class: "cl" }, items.map((i) => h("li", null,
      h("span", { class: `ico ${i.status === "ok" ? "ok" : "todo"}` }, icon(i.status === "ok" ? "check" : "alert", 16)),
      h("div", null, h("b", null, i.label, h("span", { class: "sr" }, i.status === "ok" ? " (done)" : i.status === "warn" ? " (needs a look)" : " (to do)")), i.detail && h("small", null, i.detail),
        i.status !== "ok" && setupPlace(i) && h("small", null, link(setupPlace(i).href, `Open ${setupPlace(i).label}`)))))),
    h("p", null, button("Check again", { onClick: () => ctx.refresh() })),
  );
}

const MOUNTS = { basics: mountBasics, look: mountLook, product: mountProduct, payments: mountPayments, policies: mountPolicies, online: mountOnline, launch: mountLaunch };

/** Draws one step into `host` and answers its form ({ dirty, save }) or null. Throws when its data cannot be read. */
export const mountStep = (id, host, ctx) => MOUNTS[id](host, ctx);
