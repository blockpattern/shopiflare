// Settings tab bodies. ADAPTER (docs/api-admin-operations.md, "Settings" and "Staff"): endpoints and shapes are at the top of each tab.
// Each mountX(host, env) renders into `host`, wires header actions with headerActions() and reports dirtiness through env.setDirty().
import { api } from "../lib/api.js";
import { arrowList } from "../lib/arrows.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { dateTime } from "../lib/format.js";
import { logoUrl, setBranding } from "../lib/branding.js";
import { isOwner, state } from "../lib/state.js";
import { badge, button, checkbox, codeChip, confirmDialog, copyButton, extLink, field, input, select, spinner, table, textarea, toast, toggle, asyncClick, emptyState } from "../lib/ui.js";
import { downloadText, headerActions, notice, problemsBox, selectField, setProblems, textField } from "./ops-kit.js";
import { abnWarning, bpToPercentText, brandProblems, checkoutProblems, clone, downloadsProblems, emailsProblems, filterRegions, inclusiveTaxPortion, isEmail, marketsProblems, parsePercentToBp, regionOptions, same, taxProblems } from "./ops-logic.js";
import { errorLines } from "./content-api.js";

const getSettings = () => api.get("/api/admin/settings");
const apiMsg = (err) => errorLines(err);
const ownerNote = () => notice("Only the store owner can change this. You can see the current settings.", "info");

/** Shared save flow: validate, PUT, redraw. `problemsFn()` -> string[]; `send()` -> new saved snapshot (or undefined to keep). */
export function saveFlow({ env, problems, problemsFn, getSnap, setSaved, send, afterSave, label, primary = "Save changes", readOnly = false }) {
  const bar = headerActions(env.setActions, { primaryLabel: primary, onSave: save, onDiscard: discard });
  let saved;
  const api2 = {
    init(snap) { saved = snap; },
    touch() {
      const p = problemsFn();
      setProblems(problems, p);
      bar.update(!readOnly && !same(getSnap(), saved), p.length > 0);
    },
    isDirty: () => !readOnly && !same(getSnap(), saved),
  };
  env.setDirty(() => api2.isDirty());
  async function save() {
    const p = problemsFn();
    if (p.length) throw new Error(p[0]);
    const sent = clone(getSnap()); // what goes out now: anything typed while it is on its way stays unsaved
    try { await send(); } catch (err) { setProblems(problems, apiMsg(err), "The server didn't accept this"); throw err; }
    saved = sent;
    await (afterSave && afterSave());
    api2.touch();
    toast(`${label} saved`);
  }
  function discard() { setSaved(clone(saved)); afterSave && afterSave(true); api2.touch(); toast("Changes discarded"); }
  return api2;
}

// ======================================================================================= Brand
// GET /settings -> brand { name, legalName, abn, businessAddress, phone, supportEmail, logoR2Key, domain, orderPrefix }; PUT /settings/brand { name, legalName, abn, businessAddress, phone, supportEmail, logoR2Key } (null clears the optional ones)
export async function mountBrand(host, env) {
  const s = await getSettings();
  let d = { name: s.brand.name || "", legalName: s.brand.legalName || "", abn: s.brand.abn || "", businessAddress: s.brand.businessAddress || "", phone: s.brand.phone || "", supportEmail: s.brand.supportEmail || "", logoR2Key: s.brand.logoR2Key || null, adminLogoR2Key: s.brand.adminLogoR2Key || null, timezone: s.brand.timezone || "UTC" };
  const problems = problemsBox([]);
  const form = h("section", { class: "pn", "aria-labelledby": "br-h" });
  const flow = saveFlow({
    env, problems, label: "Brand settings", getSnap: () => norm(d), setSaved: (v) => { d = { name: v.name, legalName: v.legalName || "", abn: v.abn || "", businessAddress: v.businessAddress || "", phone: v.phone || "", supportEmail: v.supportEmail, logoR2Key: v.logoR2Key, adminLogoR2Key: v.adminLogoR2Key, timezone: v.timezone || "UTC" }; draw(); },
    problemsFn: () => brandProblems(d),
    send: async () => { const r = await api.put("/api/admin/settings/brand", norm(d)); if (r.brand) { state.store && (state.store.name = r.brand.name); setBranding(r.brand); } },
  });
  const norm = (x) => ({ name: x.name.trim(), legalName: x.legalName.trim() || null, abn: x.abn.trim() || null, businessAddress: x.businessAddress.trim() || null, phone: x.phone.trim() || null, supportEmail: x.supportEmail.trim(), logoR2Key: x.logoR2Key || null, adminLogoR2Key: x.adminLogoR2Key || null, timezone: x.timezone || "UTC" });
  const touch = () => { abnNote.textContent = abnWarning(d.abn); flow.touch(); };
  const abnNote = h("p", { class: "fld-warn", role: "status" });
  let picker;
  // Browsers list every IANA zone; if one is too old to, offer the current value plus a few common ones rather than a free-text box.
  const zoneOptions = (cur) => {
    let zs = [];
    try { zs = Intl.supportedValuesOf("timeZone"); } catch { zs = ["Australia/Sydney", "Australia/Melbourne", "Australia/Perth", "Pacific/Auckland", "Europe/London", "America/New_York", "America/Los_Angeles"]; }
    if (!zs.includes("UTC")) zs = ["UTC", ...zs];
    if (cur && !zs.includes(cur)) zs = [cur, ...zs];
    return zs.map((z) => ({ value: z, label: z === "UTC" ? "UTC (default)" : z.replaceAll("_", " ") }));
  };
  import("../lib/media-picker.js").then((m) => { picker = m.pickMedia; draw(); }).catch(() => {});
  function draw() {
    clear(form).append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "br-h" }, "Brand")),
      h("div", { class: "grid2" }, textField("Store name", d, "name", touch, { max: 80, required: true, hint: "Shown in the header, emails and the browser tab." }), textField("Legal name", d, "legalName", touch, { max: 120, hint: "The registered business name, shown in the footer small print." })),
      h("div", { class: "grid2" }, h("div", null, textField("ABN", d, "abn", touch, { max: 20, inputmode: "numeric", hint: "Display only: shown in the footer." }), abnNote), textField("Support email", d, "supportEmail", touch, { type: "email", max: 120, required: true, hint: "Where customers are told to write. Must be a mailbox you read." })),
      h("div", { class: "grid2" }, textField("Business address", d, "businessAddress", touch, { max: 300, hint: "A real street address. Shown on the Contact page (not the footer). Google Merchant Center and the warranty rules expect one that matches your policies." }), textField("Phone", d, "phone", touch, { type: "tel", max: 40, hint: "A number you answer or forward, with country code (for example +61 2 1234 5678). Shown on the Contact page (not the footer). Leave it empty if you do not take calls." })),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Logo"), logoRow("logoR2Key", "store logo", "A transparent PNG or WebP, at least 240 px wide.")),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Admin logo ", h("span", { class: "mu" }, "Optional")), logoRow("adminLogoR2Key", "admin logo", "Shown at the top of this admin, small and square. Leave it empty to use the store logo above.")),
      field("Time zone", select(zoneOptions(d.timezone), d.timezone, (e) => { d.timezone = e.target.value; flow.touch(); }, { disabled: false }), { hint: "Decides where one day ends and the next begins in Analytics. Past analytics days are not re-grouped if you change it later." }),
      h("dl", { class: "kv" }, h("dt", null, "Store address"), h("dd", null, s.brand.domain || "–"), h("dt", null, "Order prefix"), h("dd", null, s.brand.orderPrefix || "–")),
      h("p", { class: "hint mu" }, "The store address and order prefix can't be changed here: changing them would break links and order references."));
    abnNote.textContent = abnWarning(d.abn);
  }
  function logoRow(field, label, note) {
    const src = logoUrl(d[field]);
    return h("div", { class: "media-row" },
      src ? h("img", { class: "media-thumb logo", src, alt: `Current ${label}` }) : h("div", { class: "media-thumb empty", "aria-hidden": "true" }, icon("media", 22)),
      h("div", { class: "media-side" }, picker
        ? h("div", { class: "row" }, button(src ? `Change ${label}` : `Choose ${label}`, { small: true, onClick: async () => { const r = await picker({ kind: "image" }); if (r) { d[field] = r.r2Key; draw(); touch(); } } }), src && button("Remove", { small: true, onClick: () => { d[field] = null; draw(); touch(); } }))
        : h("p", { class: "hint mu" }, "The media library isn't available here. Upload the image under Online store, Images and videos, then reload."),
        h("p", { class: "hint mu" }, note)));
  }
  host.append(problems, h("div", { class: "c-narrow" }, form));
  draw(); flow.init(norm(d)); flow.touch();
}

// ======================================================================================= Markets
// PUT /settings/markets (owner) { allowedCountries: [codes], defaultCurrency } -> { markets, contentVersion }
export async function mountMarkets(host, env) {
  const s = await getSettings();
  const owner = isOwner();
  let currencies = (s.markets.currencies || []).filter((c) => c.enabled !== false);
  let d = { allowedCountries: [...(s.markets.allowedCountries || [])].sort(), defaultCurrency: s.markets.defaultCurrency };
  const regions = regionOptions();
  const nameOf = (code) => (regions.find((r) => r.code === code) || {}).name || code;
  const problems = problemsBox([]);
  const norm = (x) => ({ allowedCountries: [...x.allowedCountries].sort(), defaultCurrency: x.defaultCurrency });
  const flow = saveFlow({ env, problems, label: "Markets", readOnly: !owner, getSnap: () => norm(d), setSaved: (v) => { d = v; draw(); },
    problemsFn: () => marketsProblems(d), send: async () => { await api.put("/api/admin/settings/markets", norm(d)); if (state.store) { state.store.allowedCountries = d.allowedCountries; } } });
  const form = h("section", { class: "pn", "aria-labelledby": "mk-h" });
  let query = "";
  function draw() {
    clear(form);
    const chips = h("div", { class: "cty-list", "aria-live": "polite" }, d.allowedCountries.length ? d.allowedCountries.map((c) => h("span", { class: "cty" }, nameOf(c), owner && h("button", { type: "button", class: "cty-x", "aria-label": `Remove ${nameOf(c)}`, onclick: () => { d.allowedCountries = d.allowedCountries.filter((x) => x !== c); draw(); flow.touch(); } }, icon("close", 12)))) : h("span", { class: "mu" }, "No countries selected."));
    const search = input({ type: "search", value: query, placeholder: "Search countries", "aria-label": "Search countries", disabled: !owner, onInput: (e) => { query = e.target.value; drawList(); } });
    const listEl = h("div", { class: "cl-list", role: "group", "aria-label": "Countries" });
    function drawList() {
      clear(listEl);
      const shown = filterRegions(regions, query);
      if (!regions.length) { listEl.append(h("p", { class: "mu" }, "This browser can't list country names.")); return; }
      if (!shown.length) listEl.append(h("p", { class: "mu" }, "No countries match."));
      for (const r of shown) listEl.append(checkbox(d.allowedCountries.includes(r.code), (on) => { d.allowedCountries = on ? [...new Set([...d.allowedCountries, r.code])].sort() : d.allowedCountries.filter((x) => x !== r.code); clear(chips).append(...(d.allowedCountries.length ? d.allowedCountries.map((c) => h("span", { class: "cty" }, nameOf(c))) : [h("span", { class: "mu" }, "No countries selected.")])); count.textContent = `${d.allowedCountries.length} selected`; flow.touch(); }, `${r.name}`));
      if (!owner) listEl.querySelectorAll("input").forEach((i) => { i.disabled = true; });
      arrowList(listEl);
    }
    const count = h("span", { class: "mu", role: "status" }, `${d.allowedCountries.length} selected`);
    const allShown = button("Select all shown", { small: true, disabled: !owner, onClick: () => { d.allowedCountries = [...new Set([...d.allowedCountries, ...filterRegions(regions, query).map((r) => r.code)])].sort(); draw(); flow.touch(); } });
    const noneBtn = button("Clear all", { small: true, disabled: !owner, onClick: () => { d.allowedCountries = []; draw(); flow.touch(); } });
    form.append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "mk-h" }, "Markets")),
      ...(!owner ? [ownerNote()] : []),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Countries you sell to"), chips, h("div", { class: "row" }, search, allShown, noneBtn, count), listEl, h("p", { class: "hint mu" }, "In the list, the arrow keys move from country to country. Checkout refuses orders shipping to any other country. Orders that slip through are flagged for review.")),
      currencies.length
        ? field("Default currency", select(currencies.map((c) => ({ value: c.currency, label: `${c.currency} (${c.symbol})` })), d.defaultCurrency, (e) => { d.defaultCurrency = e.target.value; flow.touch(); }, { disabled: !owner }), { hint: "Shown when a visitor's country has no better match. Enable more currencies below." })
        : notice("No currencies are enabled yet. Enable one below."),
      notice("Not editable yet: a custom message for visitors outside the allowed countries. The storefront uses its built-in wording until the server stores one.", "info"));
    drawList();
  }
  host.append(problems, h("div", { class: "c-narrow" }, form));
  draw(); flow.init(norm(d)); flow.touch();
  // Currencies are edited further down the same page: keep this list in step without losing unsaved edits here.
  const onCurrencies = (e) => {
    if (!env.isCurrent() || !document.body.contains(form)) { window.removeEventListener("admin:currencies", onCurrencies); return; }
    currencies = e.detail.filter((c) => c.enabled);
    draw();
  };
  window.addEventListener("admin:currencies", onCurrencies);
}

// ======================================================================================= Tax
// PUT /settings/tax (owner) { mode: "none" | "gst_inclusive", rateBp }; GET /settings/tax-preview?mode&rateBp&priceMinor -> { priceMinor, taxMinor, netMinor }
export async function mountTax(host, env) {
  const s = await getSettings();
  const owner = isOwner();
  let d = { mode: s.tax.mode, ratePercent: s.tax.rateBp ? bpToPercentText(s.tax.rateBp) : s.tax.mode === "gst_inclusive" ? "" : "10" };
  const problems = problemsBox([]);
  const norm = (x) => ({ mode: x.mode, rateBp: x.mode === "none" ? 0 : parsePercentToBp(x.ratePercent) || 0 });
  const flow = saveFlow({ env, problems, label: "Tax settings", readOnly: !owner, getSnap: () => norm(d), setSaved: (v) => { d = { mode: v.mode, ratePercent: v.rateBp ? bpToPercentText(v.rateBp) : d.ratePercent }; draw(); },
    problemsFn: () => taxProblems(d), send: async () => { await api.put("/api/admin/settings/tax", norm(d)); } });
  const form = h("section", { class: "pn", "aria-labelledby": "tx-h" });
  const preview = h("div", { class: "tax-prev", "aria-live": "polite" });
  const SAMPLE = 10000; // a 100.00 price, in minor units
  function drawPreview() {
    clear(preview);
    const bp = norm(d).rateBp;
    if (d.mode === "none" || !bp) { preview.append(h("p", { class: "mu" }, "No tax wording is shown. Margins are worked out on the full price.")); return; }
    const tax = inclusiveTaxPortion(SAMPLE, bp);
    preview.append(h("div", { class: "kv" }, h("dt", null, "Price shown"), h("dd", null, "100.00"), h("dt", null, `Includes tax (${bpToPercentText(bp)}%)`), h("dd", null, `${Math.floor(tax / 100)}.${String(tax % 100).padStart(2, "0")}`), h("dt", null, "Left for you"), h("dd", null, h("b", null, `${Math.floor((SAMPLE - tax) / 100)}.${String((SAMPLE - tax) % 100).padStart(2, "0")}`))),
      h("p", { class: "hint mu" }, "Margin impact: tax collected inside the price isn't yours to keep. Work your margins out on the amount left after tax, not the shelf price. Prices stay tax-inclusive and no tax is added at checkout."));
  }
  function draw() {
    clear(form).append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "tx-h" }, "Tax")),
      ...(!owner ? [ownerNote()] : []),
      h("fieldset", { class: "fs" }, h("legend", { class: "lb" }, "How prices relate to tax"),
        radio("none", "No tax shown", "Prices are final. Nothing is said about tax."),
        radio("gst_inclusive", "Prices include GST", "Prices already include tax, and the storefront says so.")),
      ...(d.mode === "gst_inclusive" ? [taxRateField()] : []),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Example on a 100.00 price"), preview),
      notice("This setting is informational. It controls wording and the margin preview. No tax is calculated or collected at checkout, and Stripe Tax isn't used. Check your obligations with your accountant.", "info"));
    drawPreview();
  }
  function taxRateField() {
    return field("Tax rate (%)", input({ value: d.ratePercent, inputmode: "decimal", maxlength: 6, disabled: !owner, onInput: (e) => { d.ratePercent = e.target.value; drawPreview(); flow.touch(); } }), { hint: "For example 10 for 10%. Between 0.01 and 50." });
  }
  function radio(v, label, hint) {
    return h("label", { class: "rd" }, h("input", { type: "radio", name: "tax-mode", value: v, checked: d.mode === v, disabled: !owner, onchange: () => { d.mode = v; draw(); flow.touch(); } }), h("span", null, h("b", null, label), h("span", { class: "mu hint block" }, hint)));
  }
  host.append(problems, h("div", { class: "c-narrow" }, form));
  draw(); flow.init(norm(d)); flow.touch();
}

// ======================================================================================= Checkout
// PUT /settings/checkout { maxQtyPerLine } (1..hardMaxQtyPerLine); PUT /settings/downloads (owner) { limit: n | null, days: n | null }, null = no limit
export async function mountCheckout(host, env) {
  const s = await getSettings();
  const hard = s.checkout.hardMaxQtyPerLine || 10;
  const owner = isOwner();
  const dl = s.downloads || { limit: 5, days: 30 };
  let d = { maxQty: s.checkout.maxQtyPerLine, limit: dl.limit ?? "", days: dl.days ?? "" };
  const snap = () => ({ maxQty: Number(d.maxQty), limit: d.limit === "" ? "" : Number(d.limit), days: d.days === "" ? "" : Number(d.days) });
  let before;
  const problems = problemsBox([]);
  const flow = saveFlow({ env, problems, label: "Checkout settings", getSnap: snap, setSaved: (v) => { d = v; draw(); },
    problemsFn: () => [...checkoutProblems(d, hard), ...downloadsProblems(d)], send: async () => {
      const now = snap();
      if (now.maxQty !== before.maxQty) await api.put("/api/admin/settings/checkout", { maxQtyPerLine: now.maxQty });
      if (now.limit !== before.limit || now.days !== before.days) await api.put("/api/admin/settings/downloads", { limit: now.limit === "" ? null : now.limit, days: now.days === "" ? null : now.days });
      before = now;
    } });
  const files = h("section", { class: "pn", "aria-labelledby": "dl-h" });
  const form = h("section", { class: "pn", "aria-labelledby": "co-h" });
  const num = (key, label, hint) => field(label, input({ type: "number", value: d[key], min: 1, max: key === "limit" ? 1000 : 3650, inputmode: "numeric", disabled: !owner, onInput: (e) => { d[key] = e.target.value === "" ? "" : Number(e.target.value); flow.touch(); } }), { hint });
  function draw() {
    clear(form).append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "co-h" }, "Checkout")),
      field("Maximum quantity per line", input({ type: "number", value: d.maxQty, min: 1, max: hard, inputmode: "numeric", onInput: (e) => { d.maxQty = e.target.value === "" ? "" : Number(e.target.value); flow.touch(); } }), { hint: `How many of one item a customer can buy in one order. 1 to ${hard}. Applies to the cart and to checkout.` }));
    clear(files).append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "dl-h" }, "Digital downloads")),
      num("limit", "Downloads per file", "How many times a customer can download each file they bought. Leave empty for no limit."),
      num("days", "Days to download", "Counted from the sale. Leave empty for no end date. Both apply to new orders."),
      ...(owner ? [] : [h("p", { class: "hint mu" }, "Only the owner can change these.")]));
  }
  host.append(problems, h("div", { class: "c-narrow" }, form, files));
  draw(); before = snap(); flow.init(snap()); flow.touch();
}

// ======================================================================================= Emails
// PUT /settings/emails { templates: { key: { subject, body } } } -> { emails: { sendingConfigured, templates }, note }.
const TEMPLATE_LABELS = { order_confirmation: "Order confirmation", shipping_notice: "Shipping notice", refund_notice: "Refund notice", contact_reply: "Contact reply" };
export async function mountEmails(host, env) {
  const s = await getSettings();
  const norm = (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, { subject: v.subject || "", body: v.body || "", label: TEMPLATE_LABELS[k] || k }]));
  let d = norm(s.emails.templates || {});
  const out = () => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, { subject: v.subject.trim(), body: v.body }]));
  const problems = problemsBox([]);
  const flow = saveFlow({ env, problems, label: "Email templates", getSnap: out, setSaved: (v) => { d = norm(v); draw(); },
    problemsFn: () => emailsProblems(d), send: async () => { await api.put("/api/admin/settings/emails", { templates: out() }); } });
  const wrap = h("div", { class: "stack" });
  function draw() {
    clear(wrap);
    const keys = Object.keys(d);
    if (!keys.length) wrap.append(emptyState("No templates", "The server returned no email templates."));
    for (const k of keys) wrap.append(h("section", { class: "pn", "aria-label": d[k].label },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, d[k].label), k === "order_confirmation" ? null : badge("Not sent automatically yet", "y")),
      textField("Subject", d[k], "subject", flow.touch, { max: 200, required: true }),
      textField("Message", d[k], "body", flow.touch, { max: 5000, multiline: true, rows: 7, required: true })));
  }
  host.append(problems,
    s.emails && s.emails.sendingConfigured
      ? notice([h("b", null, "Email sending is on. "), "The order confirmation is sent automatically when a payment completes, and you can resend it from an order. Contact form messages are also emailed to your support address (a fixed format, not a template). Use {{customer_name}}, {{order_reference}}, {{order_summary}}, {{order_total}}, {{order_url}}, {{downloads}} (the files, when the order has any), {{store_name}} and {{support_email}}. The shipping notice, refund notice and contact reply templates are stored but not sent yet."], "info")
      : notice([h("b", null, "Email sending is not set up yet. "), "Nothing is sent to customers until RESEND_API_KEY and EMAIL_FROM are added to the Worker. Orders and contact messages are still recorded here."], "warn"),
    h("div", { class: "c-narrow" }, wrap));
  draw(); flow.init(out()); flow.touch();
}

// ======================================================================================= Staff
// GET /staff -> { staff: [{ email, role }], me }; POST /staff { email, role } (owner); PATCH /staff { email, role }; DELETE /staff?email= (last owner: 409 last_owner)
export async function mountStaff(host, env) {
  env.setActions([]);
  env.setDirty(() => false);
  const owner = isOwner();
  let list = [];
  let me = state.me;
  const box = h("div");
  const errHost = h("div", { role: "status" });
  async function load() { const r = await api.get("/api/admin/staff"); list = r.staff || []; me = r.me || me; draw(); }
  const owners = () => list.filter((s) => s.role === "owner").length;
  function draw() {
    clear(box);
    const addEmail = input({ type: "email", placeholder: "name@example.com", "aria-label": "Email address of the new person", autocomplete: "off" });
    const addRole = select([{ value: "staff", label: "Staff" }, { value: "owner", label: "Owner" }], "staff", () => {});
    addRole.setAttribute("aria-label", "Role");
    const addBtn = button("Add", { primary: true, icon: "plus", onClick: asyncClick(async () => {
      const email = addEmail.value.trim().toLowerCase();
      if (!isEmail(email)) { clear(errHost).append(h("p", { class: "fld-err", role: "alert" }, "Enter a valid email address.")); return; }
      clear(errHost);
      try { await api.post("/api/admin/staff", { email, role: addRole.value }); toast("Person added"); await load(); } catch (err) { clear(errHost).append(h("p", { class: "fld-err", role: "alert" }, err.code === "already_exists" ? "That person is already on the list." : err.message)); }
    }) });
    box.append(h("section", { class: "pn" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Staff")),
      ...(!owner ? [ownerNote()] : []),
      table([
        { label: "Email", render: (s) => h("span", null, h("b", null, s.email), s.email === (me && me.email) && h("span", { class: "mu" }, " (you)")) },
        { label: "Role", render: (s) => (owner ? (() => { const sel = select([{ value: "staff", label: "Staff" }, { value: "owner", label: "Owner" }], s.role, async (e) => { const role = e.target.value; try { await api.patch("/api/admin/staff", { email: s.email, role }); toast("Role updated"); await load(); } catch (err) { toast(err.code === "last_owner" ? "There must always be at least one owner." : err.message, "error"); e.target.value = s.role; } }); sel.setAttribute("aria-label", `Role for ${s.email}`); return sel; })() : badge(s.role === "owner" ? "Owner" : "Staff", s.role === "owner" ? "k" : "")) },
        owner && { label: "", align: "right", render: (s) => { const last = s.role === "owner" && owners() <= 1; return h("button", { type: "button", class: "b s", disabled: last, title: last ? "The last owner can't be removed" : "Remove", "aria-label": `Remove ${s.email}`, onclick: async () => {
          const ok = await confirmDialog({ title: `Remove ${s.email}?`, message: "They lose access to this admin straight away. Also remove them in Cloudflare Access if they shouldn't be able to sign in at all.", confirmLabel: "Remove", danger: true });
          if (!ok) return;
          try { await api.del(`/api/admin/staff?email=${encodeURIComponent(s.email)}`); toast("Person removed"); await load(); } catch (err) { toast(err.code === "last_owner" ? "The last owner can't be removed." : err.message, "error"); }
        } }, icon("trash", 14)); } },
      ].filter(Boolean), list, { empty: emptyState("No staff") }),
      owner && h("div", { class: "fld" }, h("span", { class: "lb" }, "Add a person"), h("div", { class: "cta-row add-staff" }, addEmail, addRole, addBtn), errHost),
      notice("This list controls what people can do inside the admin. They must also be allowed through Cloudflare Access to sign in at all. Owners can change settings, staff and refunds; staff can manage orders and content.", "info")));
  }
  host.append(h("div", { class: "c-narrow" }, box));
  await load();
}

// ======================================================================================= API and webhook status
// GET /settings/status -> { stripe: { secretKey, mode, webhookSecret, webhookUrl, events, lastEvent }, access: { configured, hostname, devBypass }, media: { bound, baseUrl }, environment }
/** Asks again and redraws in place. */
const refreshButton = (host, env, mount) => button("Check again", { small: true, onClick: () => { clear(host).append(spinner()); const box = h("div", { class: "c-body" }); mount(box, env).then(() => clear(host).append(box)).catch((e) => clear(host).append(h("div", { class: "errbox", role: "alert" }, e.message))); } });
const row = (k, v) => [h("dt", null, k), h("dd", null, v)];
export async function mountStripe(host, env) {
  const st = await api.get("/api/admin/settings/status");
  const set = (v) => badge(v === "set" ? "Configured" : "Missing", v === "set" ? "g" : "r");
  const stripe = st.stripe || {};
  const last = stripe.lastEvent;
  host.append(h("div", { class: "c-narrow" },
    h("section", { class: "pn", "aria-labelledby": "st-s" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "st-s" }, "Stripe"), refreshButton(host, env, mountStripe)), h("dl", { class: "kv" },
      ...row("Secret key", set(stripe.secretKey)),
      ...row("Mode", stripe.mode === "live" ? badge("Live", "g") : stripe.mode === "test" ? badge("Test", "y") : badge("Unknown")),
      ...row("Webhook secret", set(stripe.webhookSecret)),
      ...row("Webhook URL", stripe.webhookUrl ? h("span", { class: "row" }, codeChip(stripe.webhookUrl), copyButton(stripe.webhookUrl, "Copy webhook URL")) : "–"),
      ...row("Last webhook received", last ? h("span", null, dateTime(last.processedAt), " · ", codeChip(last.type)) : h("span", { class: "mu" }, "None yet"))),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Events to subscribe to"), h("ul", { class: "ev-list" }, (stripe.events || []).map((e) => h("li", null, codeChip(e))))),
      h("p", { class: "hint mu" }, "Key values are never shown here. Failed deliveries aren't stored: check the webhook's delivery log in the Stripe Dashboard."))));
}
export async function mountSystem(host, env) {
  env.setActions([]);
  env.setDirty(() => false);
  const [st, store] = await Promise.all([api.get("/api/admin/settings/status"), fetch("/api/store", { headers: { accept: "application/json" } }).then((r) => (r.ok ? r.json() : null)).catch(() => null)]);
  const ok = (v) => badge(v ? "Yes" : "No", v ? "g" : "r");
  const access = st.access || {}, media = st.media || {};
  host.append(h("div", { class: "c-narrow" }, h("div", { class: "row" }, refreshButton(host, env, mountSystem)),
      h("section", { class: "pn", "aria-labelledby": "st-a" }, h("h2", { class: "ph2", id: "st-a" }, "Access and hosting"), h("dl", { class: "kv" },
        ...row("Cloudflare Access", ok(access.configured)),
        ...row("Admin hostname", access.hostname || "–"),
        ...row("Local sign-in bypass", access.devBypass ? badge("On: development only", "y") : badge("Off", "g")),
        ...row("Media storage (R2)", ok(media.bound)),
        ...row("Environment", st.environment || "–"))),
      h("section", { class: "pn", "aria-labelledby": "st-c" }, h("h2", { class: "ph2", id: "st-c" }, "Content"), h("dl", { class: "kv" },
        ...row("Content version", store && store.contentVersion !== undefined ? h("b", null, String(store.contentVersion)) : "–")),
        h("p", { class: "hint mu" }, "Goes up every time public content changes. The storefront's cached pages are keyed on it."))));
}

// ======================================================================================= Backups (owner)
// GET /backup -> { tables: [{ name, rows }], pageSize, r2 }; GET /backup/export?table&cursor&limit&stamp&r2 -> { table, rows, nextCursor, r2Key }
export async function mountBackups(host, env) {
  env.setActions([]);
  env.setDirty(() => false);
  if (!isOwner()) { host.append(h("div", { class: "c-narrow" }, h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Backups"), ownerNote()))); return; }
  const info = await api.get("/api/admin/backup");
  const total = info.tables.reduce((n, t) => n + t.rows, 0);
  const progress = h("div", { class: "bk-prog", role: "status", "aria-live": "polite" });
  let saveToR2 = false;
  const btn = button("Export all data", { primary: true, icon: "download", onClick: run });
  async function run() {
    btn.disabled = true;
    const data = { exportedAt: new Date().toISOString(), format: "json-tables-v1", tables: {} };
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    let done = 0;
    try {
      for (const t of info.tables) {
        let cursor = 0;
        const rows = [];
        for (let guard = 0; guard < 1000; guard++) {
          progress.textContent = `Exporting ${t.name} (${rows.length} of ${t.rows} rows)… ${Math.round((done / Math.max(1, total)) * 100)}%`;
          const r = await api.get("/api/admin/backup/export", { table: t.name, cursor, limit: info.pageSize || 1000, stamp, r2: saveToR2 ? 1 : undefined });
          rows.push(...r.rows);
          done += r.rows.length;
          if (r.nextCursor === null || r.nextCursor === undefined) break;
          cursor = r.nextCursor;
        }
        data.tables[t.name] = rows;
      }
      downloadText(`backup-${stamp}.json`, JSON.stringify(data), "application/json");
      progress.textContent = `Done: ${Object.keys(data.tables).length} tables, ${done} rows downloaded.${saveToR2 ? " A copy was also saved to private storage." : ""}`;
      toast("Backup downloaded");
    } catch (err) {
      progress.textContent = "";
      toast(`Backup stopped: ${err.message}`, "error");
      progress.append(h("span", { class: "fld-err" }, `Stopped part-way: ${err.message}`));
    } finally { btn.disabled = false; }
  }
  host.append(h("div", { class: "c-narrow" }, h("section", { class: "pn", "aria-labelledby": "bk-h" },
    h("h2", { class: "ph2", id: "bk-h" }, "Backups"),
    h("p", null, "Download everything in the database as one JSON file: orders, customers' details, products, content, staff and the audit log."),
    notice([h("b", null, "The file contains customer personal data. "), "Store it somewhere private and delete old copies. Uploaded images, videos and files you sell aren't included: they live in your storage."], "warn"),
    table([{ label: "Table", render: (t) => codeChip(t.name) }, { label: "Rows", align: "right", render: (t) => String(t.rows) }], info.tables),
    info.r2 ? h("div", null, checkbox(false, (v) => { saveToR2 = v; }, "Also save a copy to private storage (R2)")) : h("p", { class: "hint mu" }, "Saving a copy to R2 isn't available until media storage is set up."),
    h("div", { class: "row" }, btn), progress,
    h("h3", { class: "ph2" }, "If you need to go back"),
    h("p", null, "This file cannot be loaded back in from the admin. To undo a serious mistake, Cloudflare D1 keeps its own history (Time Travel): any minute of the last 7 days on the Workers Free plan, or 30 days on Workers Paid. Run this on your computer, in your store's folder:"),
    h("div", { class: "ob-cmd" }, h("code", { class: "cc" }, "npx wrangler d1 time-travel restore <database name> --timestamp=<time>"), copyButton("npx wrangler d1 time-travel restore <database name> --timestamp=<time>", "Copy the restore command")),
    notice([h("b", null, "It replaces the whole database. "), "Orders, customers and messages that arrived after that time disappear from the store, although the payments stay in Stripe. Export all data first, and use History in Design to bring back wording or a layout."], "warn"),
    h("p", { class: "hint mu" }, "Cloudflare's instructions: ", extLink("https://developers.cloudflare.com/d1/reference/time-travel/", "Time Travel and backups")),
    h("p", { class: "hint mu" }, "Each table is read in pages, and every page is recorded in the audit log. Large stores can take a minute."))));
}
