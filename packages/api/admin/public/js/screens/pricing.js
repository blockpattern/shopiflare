import { h } from "../lib/h.js";
import { api } from "../lib/api.js";
import { money, minorToInput, parseMoney, plural, relative } from "../lib/format.js";
import { navigate, route } from "../lib/router.js";
import { isOwner, state, usesDsers } from "../lib/state.js";
import { badge, button, checkbox, confirmDialog, errorBox, modal, select, spinner, toast, toggle } from "../lib/ui.js";
import { bpToPercent, countryClaimedBy, describeRounding, parseCountryCodes, formatRate, localPrice, marginColor, marginDisplay, mapIssues, parseRate, percentToBp, rateAge } from "./catalog-logic.js";

// =====================================================================================================================
// ADAPTER (docs/api-admin-catalogue.md: "Currencies and pricing rule", "Reports", "Suppliers").
// =====================================================================================================================
const enc = encodeURIComponent;
const P = {
  currencies: () => api.get("/api/admin/currencies").then((r) => r.items || []),
  putCurrency: (code, body) => api.put(`/api/admin/currencies/${enc(code)}`, body),
  preview: (q) => api.get("/api/admin/pricing/preview", q),
  apply: (body) => api.post("/api/admin/pricing/apply-rate-change", body),
  rule: () => api.get("/api/admin/pricing/rule"),
  putRule: (body) => api.put("/api/admin/pricing/rule", body),
  margin: (q) => api.get("/api/admin/reports/margin", q),
  noSource: (q) => api.get("/api/admin/reports/variants-without-source", q),
  suppliers: (q) => api.get("/api/admin/suppliers", q),
  addSupplier: (b) => api.post("/api/admin/suppliers", b),
  patchSupplier: (id, b) => api.patch(`/api/admin/suppliers/${enc(id)}`, b),
  delSupplier: (id) => api.del(`/api/admin/suppliers/${enc(id)}`),
};
// =====================================================================================================================

const sym = (cs, code) => (cs.find((c) => c.currency === code) || {}).symbol || code + " ";
const mapErr = (err) => { const m = mapIssues(err.issues); return Object.keys(m).length ? Object.values(m).join(" ") : err.message; };
const OWNER_NOTE = "Only the owner can change prices, rates and rules.";

/**
 * One set of panels with three homes: "pricing" (Products > Pricing and margins), "suppliers" (Products > Suppliers) and "currencies"
 * (Settings > Markets and currencies). Only the panels a page shows are loaded.
 */
export async function pricingPanels(ctx, part) {
  const shows = (p) => part === p;
  const [currencies0, rule0] = await Promise.all([P.currencies(), P.rule().catch(() => ({ marginFloorBp: 2000, markupBp: null }))]);
  let currencies = currencies0;
  let rule = rule0;
  const owner = isOwner();

  const root = h("div", { class: "pr" });
  const ratesHost = h("div");
  const previewHost = h("div");
  const ruleHost = h("div");
  const suppliersHost = h("div");
  const marginHost = h("div");
  const manualHost = h("div");
  const nosrcHost = h("div");
  const baseCode = () => (currencies.find((c) => c.isBase) || { currency: "USD" }).currency;
  const live = h("div", { class: "sr-only", "aria-live": "polite", role: "status" });

  // ------------------------------------------------------------------ exchange rates + currencies
  async function refreshCurrencies() { currencies = await P.currencies(); window.dispatchEvent(new CustomEvent("admin:currencies", { detail: currencies })); renderRates(); if (shows("pricing")) { renderMargin(true); renderManual(true); } }
  function renderRates() {
    const base = baseCode();
    const rows = currencies.map((c) => {
      const age = rateAge(c.rateUpdatedAt);
      const en = toggle(c.enabled, async (on) => {
        try { const r = await P.putCurrency(c.currency, { enabled: on }); toast(`${c.currency} ${on ? "enabled" : "disabled"}`); if (r.repriceNeeded) toast("Prices need a recompute for the new currency. Use Preview and apply.", "ok"); await refreshCurrencies(); }
        catch (err) { toast(mapErr(err), "error"); await refreshCurrencies(); }
      });
      en.setAttribute("aria-label", `${c.currency} enabled`);
      en.disabled = !owner || c.isDefault;
      if (en.disabled) en.title = c.isDefault ? "The default currency can't be disabled" : OWNER_NOTE;
      return h("tr", null,
        h("td", null, h("b", null, c.currency), c.isBase && h("span", { class: "mu" }, " base"), c.isDefault && !c.isBase && h("span", { class: "mu" }, " default")),
        h("td", null, c.symbol),
        h("td", { class: "r" }, c.isBase ? "1.00" : formatRate(c.rateMicro)),
        h("td", null, c.isBase ? h("span", { class: "mu" }, "–") : h("span", { class: "mu" }, c.rateUpdatedAt ? relative(c.rateUpdatedAt) : "–"), !c.isBase && (c.rateStale || age.stale) && h("span", null, " ", badge("Stale", "y"))),
        h("td", null, h("span", { class: "mu" }, c.isBase ? "No rounding" : describeRounding(c.roundStepMinor, c.roundEndingMinor))),
        h("td", null, c.countries && c.countries.length ? c.countries.join(", ") : h("span", { class: "mu" }, "None")),
        h("td", null, c.stripeFeeBp === null || c.stripeFeeBp === undefined ? h("span", { class: "mu" }, "Not set") : `${bpToPercent(c.stripeFeeBp)}% + ${money(c.stripeFeeFixedMinor || 0, c.symbol)}${c.fxFeeBp ? ` · FX ${bpToPercent(c.fxFeeBp)}%` : ""}`),
        h("td", null, en),
        h("td", { class: "r" }, button("Edit", { small: true, disabled: !owner, title: owner ? undefined : OWNER_NOTE, ariaLabel: `Edit ${c.currency}`, onClick: () => editCurrency(c) })));
    });
    ratesHost.replaceChildren(h("section", { class: "pn flush" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Currencies and exchange rates"), button("Add currency", { small: true, icon: "plus", disabled: !owner, title: owner ? undefined : OWNER_NOTE, onClick: () => editCurrency(null) })),
      h("div", { class: "tbw" }, h("table", { class: "tb" }, h("caption", { class: "sr-only" }, "Currencies"), h("thead", null, h("tr", null, ["Currency", "Symbol", `1 ${base} =`, "Updated", "Rounding", "Default for", "Stripe fee estimate", "Enabled", ""].map((t, i) => h("th", { scope: "col", class: i === 2 ? "r" : "" }, t)))), h("tbody", null, rows))),
      h("p", { class: "pn-note" }, `Display prices are rounded by each currency's rule. Manual prices never change when rates change. Stripe fees are estimates used only for margins: check them against your Stripe pricing. ${owner ? "" : OWNER_NOTE}`)));
  }

  function editCurrency(c) {
    const isNew = !c;
    const f = { code: c ? c.currency : "", countries: c && c.countries ? c.countries.join(", ") : "", symbol: c ? c.symbol : "", rate: c ? formatRate(c.rateMicro) : "", step: c ? minorToInput(c.roundStepMinor) : "1.00", ending: c ? minorToInput(c.roundEndingMinor) : "0.01", fee: c ? bpToPercent(c.stripeFeeBp) : "", fixed: c && c.stripeFeeFixedMinor !== null && c.stripeFeeFixedMinor !== undefined ? minorToInput(c.stripeFeeFixedMinor) : "", fx: c ? bpToPercent(c.fxFeeBp) : "" };
    const inp = (k, o = {}) => { const i = h("input", { class: "in", value: f[k], disabled: o.disabled, placeholder: o.ph, inputmode: o.mode || "decimal", maxlength: o.max, "aria-describedby": o.hint, oninput: () => { f[k] = i.value; ex(); } }); return i; };
    const field = (label, i, hint, note) => h("div", { class: "fld" }, h("label", { class: "lb", for: i.id || (i.id = `cf-${Math.random().toString(36).slice(2, 7)}`) }, label, note && h("span", { class: "opt" }, " " + note)), i, hint && h("p", { class: "hint mu" }, hint));
    const example = h("p", { class: "callout ok", "aria-live": "polite" });
    const err = h("p", { class: "fld-err", role: "alert", hidden: true });
    const ex = () => {
      const r = parseRate(f.rate), st = parseMoney(f.step), en = parseMoney(f.ending);
      const out = r && st && en !== null && st > 0 && en < st ? localPrice(9749, r, st, en) : null;
      example.hidden = c && c.isBase;
      example.textContent = out === null ? "Enter a rate and rounding to see an example." : `Example: a ${sym(currencies, baseCode())}97.49 base price becomes ${(f.symbol || "")}${minorToInput(out)}.`;
    };
    const codeIn = inp("code", { disabled: !isNew, ph: "e.g. EUR", mode: "text", max: 3 });
    const m = modal({ title: isNew ? "Add currency" : `Edit ${c.currency}`, body: h("div", { class: "pr-form" },
      field("Currency code", codeIn, "Three letters (ISO 4217)."),
      field("Symbol", inp("symbol", { mode: "text", max: 4 }), "Shown before prices, for example $ or €."),
      c && c.isBase ? h("p", { class: "mu" }, "The base currency's rate is fixed at 1.00 and prices are never rounded.") : [
        field(`Exchange rate (per 1 ${baseCode()})`, inp("rate", { ph: "0.65" }), "Up to six decimals. Saving a rate does not change prices until you apply it."),
        h("div", { class: "grid2" }, field("Round up to a multiple of", inp("step", { ph: "1.00" })), field("Then subtract", inp("ending", { ph: "0.01" }))),
        example],
      field("Default for visitors from", inp("countries", { ph: "e.g. NZ", mode: "text", max: 120 }), "Two-letter country codes, separated by commas. A visitor from one of these countries sees prices in this currency by default. Add the same countries under Settings > Markets, or they can't check out."),
      h("div", { class: "grid3" }, field("Stripe fee %", inp("fee", { ph: "2.9" }), null, "estimate"), field("Fixed fee", inp("fixed", { ph: "0.30" }), null, "estimate"), field("FX fee %", inp("fx", { ph: "2" }), null, "estimate")),
      err), actions: [
      button("Cancel", { onClick: () => m.close() }),
      button("Save only", { title: "Saves the settings without changing any prices", onClick: () => submit(false) }),
      button("Save and preview price changes", { primary: true, onClick: () => submit(true) })] });
    function collect() {
      const body = { symbol: f.symbol.trim() };
      if (!body.symbol) return { error: "Enter a symbol." };
      if (!(c && c.isBase)) {
        const r = parseRate(f.rate), st = parseMoney(f.step), en = parseMoney(f.ending);
        if (!r) return { error: "Enter a valid exchange rate, for example 0.65." };
        if (!st || st < 1) return { error: "Enter a rounding step above zero." };
        if (en === null || en >= st) return { error: "The subtraction must be smaller than the rounding step." };
        Object.assign(body, { rateMicro: r, roundStepMinor: st, roundEndingMinor: en });
      }
      const fee = f.fee.trim() === "" ? null : percentToBp(f.fee), fx = f.fx.trim() === "" ? null : percentToBp(f.fx), fixed = f.fixed.trim() === "" ? null : parseMoney(f.fixed);
      if ((f.fee.trim() && fee === null) || (f.fx.trim() && fx === null) || (f.fixed.trim() && fixed === null)) return { error: "Enter fees as numbers, for example 2.9 and 0.30." };
      Object.assign(body, { stripeFeeBp: fee, stripeFeeFixedMinor: fixed, fxFeeBp: fx });
      const cc = parseCountryCodes(f.countries);
      if (cc.error) return { error: cc.error };
      const code = c ? c.currency : f.code.trim().toUpperCase();
      const clash = countryClaimedBy(currencies, code, cc.codes);
      if (clash) return { error: `${clash.country} already defaults to ${clash.currency}. Remove it there first, so each country has one default currency.` };
      body.countries = cc.codes;
      return { body };
    }
    async function submit(thenPreview) {
      err.hidden = true;
      const code = (c ? c.currency : f.code.trim().toUpperCase());
      if (!/^[A-Z]{3}$/.test(code)) { err.textContent = "Enter a three-letter currency code."; err.hidden = false; codeIn.focus(); return; }
      const { body, error } = collect();
      if (error) { err.textContent = error; err.hidden = false; return; }
      try {
        const r = await P.putCurrency(code, body);
        m.close(); toast(`${code} saved`);
        await refreshCurrencies();
        if (thenPreview) showPreview(code, null); else if (r.repriceNeeded) toast("Rates changed: preview and apply to update prices.");
      } catch (e) { err.textContent = mapErr(e); err.hidden = false; }
    }
    ex();
    codeIn.focus();
  }

  // ------------------------------------------------------------------ preview + apply
  let pv = null; // { code, rows, next, summary, overrides }
  function showPreview(code, overrides) { pv = { code, rows: [], next: null, summary: null, overrides, loading: true }; renderPreview(); loadPreview(true); previewHost.scrollIntoView({ block: "start", behavior: "smooth" }); }
  async function loadPreview(reset) {
    try {
      const r = await P.preview({ currency: pv.code, limit: 25, cursor: reset ? undefined : pv.next, ...(pv.overrides || {}) });
      pv.rows = reset ? r.items : pv.rows.concat(r.items);
      pv.next = r.nextCursor || null; pv.summary = pv.summary && !reset ? sumSummary(pv.summary, r.summary) : r.summary; pv.settings = r.settings; pv.error = null;
    } catch (err) { pv.error = err; }
    pv.loading = false; renderPreview();
  }
  const sumSummary = (a, b) => Object.fromEntries(Object.keys(a || b || {}).map((k) => [k, (a ? a[k] : 0) + (b ? b[k] : 0)]));
  function renderPreview() {
    previewHost.replaceChildren();
    if (!pv) { previewHost.append(h("section", { class: "pn flush" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Apply rate change: preview")), h("p", { class: "pn-note" }, "Edit a currency's rate or rounding with “Save and preview price changes”. You will see every price that would change here before anything is applied."))); return; }
    const s = sym(currencies, pv.code);
    const body = pv.loading ? spinner("Calculating prices…") : pv.error ? errorBox(pv.error, () => { pv.loading = true; renderPreview(); loadPreview(true); }) : h("div", { class: "tbw" }, h("table", { class: "tb" }, h("caption", { class: "sr-only" }, `Price changes in ${pv.code}`), h("thead", null, h("tr", null, [["Product / variant", ""], ["Now", "r"], ["New", "r"], ["Margin", "r"]].map(([t, c]) => h("th", { scope: "col", class: c }, t)))), h("tbody", null, pv.rows.map((r) => {
      const mgn = marginDisplay(r.marginNewBp ?? r.marginNowBp, rule.marginFloorBp);
      const nw = r.change === "manual_unchanged" ? h("span", { class: "mu" }, "Manual, unchanged") : r.change === "unchanged" ? h("span", { class: "mu" }, "Unchanged") : r.change === "error" ? h("span", { class: "pr-bad" }, r.error || "Can't price") : h("b", null, money(r.newMinor, s));
      return h("tr", null, h("td", null, r.productTitle, r.variantTitle ? ` · ${r.variantTitle}` : "", h("div", { class: "mu pr-sku" }, r.sku)), h("td", { class: "r" }, r.nowMinor === null ? "–" : money(r.nowMinor, s)), h("td", { class: "r" }, nw), h("td", { class: "r" }, h("b", { style: { color: marginColor(mgn.tone) } }, mgn.text)));
    }))));
    const sm = pv.summary;
    const todo = sm ? sm.changed + sm.new : 0;
    previewHost.append(h("section", { class: "pn flush" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, `Apply rate change: preview (${pv.code})`), sm && h("span", { class: "mu" }, `${plural(sm.changed, "change")}, ${sm.unchanged} unchanged, ${sm.manualUnchanged} manual${sm.new ? `, ${sm.new} new` : ""}${sm.errors ? `, ${sm.errors} can't be priced` : ""}${pv.next ? " (so far)" : ""}`)),
      body,
      pv.next && !pv.loading && h("div", { class: "more" }, button("Load more", { onClick: () => loadPreview(false) })),
      h("div", { class: "pr-act" }, button("Cancel", { onClick: () => { pv = null; renderPreview(); } }), button(sm && !pv.next ? `Apply to ${plural(todo, "price")}` : "Apply to all prices", { primary: true, disabled: !owner || pv.loading || !!pv.error, title: owner ? undefined : OWNER_NOTE, onClick: apply }))));
  }
  async function apply() {
    if (!(await confirmDialog({ title: `Apply new ${pv.code} prices?`, message: "Prices change on the live store within about 30 seconds. Manual prices stay as they are. Every change is recorded in the price history.", confirmLabel: "Apply" }))) return;
    const code = pv.code;
    const status = h("p", { class: "mu", "aria-live": "polite", role: "status" }, "Starting…");
    const m = modal({ title: "Applying prices", body: h("div", null, status, h("div", { class: "pbar" }, h("span"))), onClose: () => {} });
    let cursor, first = true, written = 0, processed = 0, skipped = 0; const problems = [];
    try {
      for (let guard = 0; guard < 400; guard++) {
        const r = await P.apply(first ? { currency: code, ...(pv.overrides || {}) } : { currency: code, cursor });
        first = false; written += r.pricesWritten; processed += r.processedVariants; skipped += r.pricesSkippedManual; problems.push(...(r.problems || []));
        status.textContent = `${plural(processed, "variant")} checked, ${plural(written, "price")} changed…`;
        cursor = r.nextCursor;
        if (!cursor) break;
      }
      m.close(); toast(`${plural(written, "price")} updated${skipped ? `, ${skipped} manual left alone` : ""}`);
      pv = null; renderPreview();
      if (problems.length) modal({ title: "Some prices were not set", body: h("div", null, h("p", null, "These variants could not be priced:"), h("ul", null, problems.slice(0, 20).map((p) => h("li", null, p)))), actions: [] });
      await refreshCurrencies();
    } catch (err) { m.close(); toast(`Stopped after ${plural(written, "price")}: ${mapErr(err)}. Run the preview again to continue.`, "error"); }
  }

  // ------------------------------------------------------------------ pricing rule
  function renderRule() {
    const markup = h("input", { class: "in", inputmode: "decimal", disabled: !owner, value: "", placeholder: "e.g. 1.75", "aria-describedby": "pr-markup-h" });
    markup.value = rule.markupBp ? formatRate(rule.markupBp * 100) : "";
    const floor = h("input", { class: "in", inputmode: "decimal", disabled: !owner, value: bpToPercent(rule.marginFloorBp) });
    const err = h("p", { class: "fld-err", role: "alert", hidden: true });
    ruleHost.replaceChildren(h("section", { class: "pn" },
      h("h2", { class: "ph2" }, "Pricing rule"),
      h("div", { class: "grid2" },
        h("div", { class: "fld" }, h("label", { class: "lb", for: "pr-markup" }, "Markup on cost ", h("span", { class: "opt" }, "Suggests prices")), Object.assign(markup, { id: "pr-markup" }), h("p", { class: "hint mu", id: "pr-markup-h" }, "A multiplier such as 1.75. Only used to suggest a base price in the product editor: prices are never set from it automatically.")),
        h("div", { class: "fld" }, h("label", { class: "lb", for: "pr-floor" }, "Margin floor % ", h("span", { class: "opt" }, "Warn below")), Object.assign(floor, { id: "pr-floor" }), h("p", { class: "hint mu" }, "Margins under this are shown in red. Products can still be published."))),
      err,
      h("div", { class: "row" }, button("Save rule", { primary: true, disabled: !owner, title: owner ? undefined : OWNER_NOTE, onClick: async () => {
        err.hidden = true;
        const fl = percentToBp(floor.value); const mk = markup.value.trim() === "" ? null : parseRate(markup.value);
        if (fl === null || fl > 9000) { err.textContent = "Enter the margin floor as a percentage, for example 20."; err.hidden = false; return; }
        if (markup.value.trim() !== "" && (mk === null || mk < 1000000)) { err.textContent = "Enter the markup as a multiplier of at least 1, for example 1.75."; err.hidden = false; return; }
        try { rule = await P.putRule({ marginFloorBp: fl, markupBp: mk === null ? null : Math.round(mk / 100) }); toast("Pricing rule saved"); renderRule(); renderMargin(true); } catch (e) { err.textContent = mapErr(e); err.hidden = false; }
      } }), !owner && h("span", { class: "mu" }, OWNER_NOTE))));
  }

  // ------------------------------------------------------------------ suppliers
  const KINDS = { manual: "Ordered by hand", dsers: "DSers", pod: "Print on demand" };
  let sups = []; let supNext = null;
  async function loadSuppliers(reset) {
    try { const r = await P.suppliers({ limit: 50, cursor: reset ? undefined : supNext }); sups = reset ? r.items : sups.concat(r.items); supNext = r.nextCursor || null; renderSuppliers(); }
    catch (err) { suppliersHost.replaceChildren(errorBox(err, () => loadSuppliers(true))); }
  }
  /** DSers suppliers: how many variants are linked to them and how many are mapped, with a way into the DSers screen. Others: plain text. */
  function supplierVariants(s) {
    if (s.kind !== "dsers") return h("span", { class: "mu" }, "–");
    const linked = s.variantCount ?? 0, mapped = s.mappedCount ?? 0, attn = s.attentionCount ?? 0;
    return h("div", { class: "pr-dsv" },
      h("span", null, `Variants: ${linked} linked, ${mapped} mapped`),
      attn > 0 && badge(`${attn} need${attn === 1 ? "s" : ""} attention`, "y"),
      h("a", { href: "#/products/suppliers/links?part=products", class: "b s", "aria-label": `Open ${s.name} variants in DSers` }, "Open in DSers"));
  }
  function renderSuppliers() {
    suppliersHost.replaceChildren(h("section", { class: "pn flush" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Suppliers"), button("Add supplier", { small: true, icon: "plus", onClick: () => editSupplier(null) })),
      sups.length ? h("div", { class: "tbw" }, h("table", { class: "tb" }, h("caption", { class: "sr-only" }, "Suppliers"), h("thead", null, h("tr", null, ["Supplier", "Type", "Products", "Variants", "Notes", ""].map((t, i) => h("th", { scope: "col", class: i === 2 ? "r" : "" }, t)))), h("tbody", null, sups.map((s) => h("tr", null,
        h("td", null, h("b", null, s.name), !s.active && h("span", null, " ", badge("Inactive"))), h("td", null, KINDS[s.kind] || s.kind), h("td", { class: "r" }, s.productCount ?? 0), h("td", null, supplierVariants(s)), h("td", { class: "pr-notes" }, s.notes || h("span", { class: "mu" }, "–")),
        h("td", { class: "r pr-nowrap" }, button("Edit", { small: true, ariaLabel: `Edit ${s.name}`, onClick: () => editSupplier(s) }), " ", button("Delete", { small: true, danger: true, ariaLabel: `Delete ${s.name}`, onClick: () => delSupplier(s) })))))))
        : h("div", { class: "empty" }, h("strong", null, "No suppliers yet"), h("p", { class: "mu" }, "Add the places you buy stock from. A variant's cost and supplier SKU are set in the product editor.")),
      supNext && h("div", { class: "more" }, button("Load more", { onClick: () => loadSuppliers(false) })),
      ));
  }
  function editSupplier(s) {
    const name = h("input", { class: "in", value: s ? s.name : "", maxlength: 100 });
    const kinds = Object.entries(KINDS).map(([value, label]) => ({ value, label }));
    const kind = select(s && !KINDS[s.kind] ? [...kinds, { value: s.kind, label: s.kind }] : kinds, s ? s.kind : "manual", () => {});
    kind.setAttribute("aria-describedby", "sup-kind-h");
    const notes = h("textarea", { class: "in ta", rows: 3, maxlength: 1000 }, s ? s.notes || "" : "");
    const active = h("input", { type: "checkbox", checked: s ? !!s.active : true });
    const err = h("p", { class: "fld-err", role: "alert", hidden: true });
    const lab = (t, c, hint) => h("div", { class: "fld" }, h("label", { class: "lb", for: (c.id ||= `su-${Math.random().toString(36).slice(2, 7)}`) }, t), c, hint);
    const m = modal({ title: s ? `Edit ${s.name}` : "Add supplier", body: h("div", { class: "pr-form" }, lab("Name", name), lab("Type", kind, h("p", { class: "hint mu", id: "sup-kind-h" }, "DSers adds its order files, product mapping and tracking import to the admin.")), lab("Notes", notes), h("label", { class: "ck" }, active, h("span", null, "Active")), err), actions: [button("Cancel", { onClick: () => m.close() }), button(s ? "Save" : "Add supplier", { primary: true, onClick: async () => {
      err.hidden = true;
      if (!name.value.trim()) { err.textContent = "Enter a name."; err.hidden = false; name.focus(); return; }
      const body = { name: name.value.trim(), kind: kind.value.trim() || "manual", notes: notes.value.trim() || null, active: active.checked };
      try { s ? await P.patchSupplier(s.id, body) : await P.addSupplier(body); m.close(); toast("Supplier saved"); if (state.me && body.kind === "dsers") state.me.dsers = true; loadSuppliers(true); } catch (e) { err.textContent = mapErr(e); err.hidden = false; }
    } })] });
  }
  async function delSupplier(s) {
    if (!(await confirmDialog({ title: `Delete ${s.name}?`, message: "Suppliers that variants still use can't be deleted: mark them inactive instead.", confirmLabel: "Delete", danger: true }))) return;
    try { await P.delSupplier(s.id); toast("Supplier deleted"); loadSuppliers(true); } catch (e) { toast(e.status === 409 ? "That supplier is still used by variants. Mark it inactive instead." : mapErr(e), "error"); }
  }

  // ------------------------------------------------------------------ margin report
  const mv = { currency: "", sort: "margin", dir: "asc", below: false, rows: [], next: null, floorBp: rule.marginFloorBp, truncated: false };
  async function loadMargin(reset) {
    try {
      const r = await P.margin({ currency: mv.currency || undefined, sort: mv.sort, dir: mv.dir, belowFloor: mv.below ? 1 : undefined, limit: 50, cursor: reset ? undefined : mv.next });
      mv.rows = reset ? r.items : mv.rows.concat(r.items); mv.next = r.nextCursor || null; mv.floorBp = r.floorBp ?? mv.floorBp; mv.truncated = !!r.truncated; mv.error = null;
    } catch (err) { mv.error = err; }
    mv.loaded = true; renderMargin(false);
  }
  function renderMargin(reload) {
    if (reload) { mv.loaded = false; mv.rows = []; marginHost.replaceChildren(h("section", { class: "pn flush" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Margin report")), spinner("Loading…"))); loadMargin(true); return; }
    const sortBtn = (key, label, right) => h("th", { scope: "col", class: right ? "r" : "", "aria-sort": mv.sort === key ? (mv.dir === "asc" ? "ascending" : "descending") : "none" }, h("button", { type: "button", class: "pr-sort", onclick: () => { if (mv.sort === key) mv.dir = mv.dir === "asc" ? "desc" : "asc"; else { mv.sort = key; mv.dir = "asc"; } renderMargin(true); } }, label, mv.sort === key ? (mv.dir === "asc" ? " ↑" : " ↓") : ""));
    const curSel = h("select", { class: "in sel pr-sel", "aria-label": "Currency", onchange: () => { mv.currency = curSel.value; renderMargin(true); } }, h("option", { value: "" }, "All currencies"), currencies.filter((c) => c.enabled).map((c) => h("option", { value: c.currency, selected: c.currency === mv.currency }, c.currency)));
    const body = mv.error ? errorBox(mv.error, () => renderMargin(true)) : !mv.rows.length ? h("div", { class: "empty" }, h("strong", null, mv.below ? "Nothing is below the floor" : "No margin data yet"), h("p", { class: "mu" }, mv.below ? "Every priced variant with a recorded cost is at or above the floor." : "Record a supplier cost on each variant in the product editor to see margins.")) : h("div", { class: "tbw" }, h("table", { class: "tb" }, h("caption", { class: "sr-only" }, "Margin by variant"), h("thead", null, h("tr", null, sortBtn("product", "Product / variant"), sortBtn("sku", "SKU"), h("th", { scope: "col" }, "Currency"), sortBtn("price", "Price", true), h("th", { scope: "col", class: "r" }, "Cost (USD)"), sortBtn("margin", "Margin", true))), h("tbody", null, mv.rows.map((r) => {
      const mg = marginDisplay(r.costSet === false ? null : r.marginBp, mv.floorBp);
      return h("tr", { class: "click", tabindex: 0, onclick: () => navigate(`/products/${enc(r.productId)}`), onkeydown: (e) => { if (e.key === "Enter") navigate(`/products/${enc(r.productId)}`); } },
        h("td", null, h("a", { href: `#/products/${enc(r.productId)}`, onclick: (e) => e.stopPropagation() }, r.productTitle), r.variantTitle ? ` · ${r.variantTitle}` : "", r.productStatus !== "active" && h("span", null, " ", badge(r.productStatus))),
        h("td", { class: "mu" }, r.sku), h("td", null, r.currency), h("td", { class: "r" }, money(r.amountMinor, sym(currencies, r.currency))), h("td", { class: "r" }, r.costUsdMinor === null || r.costSet === false ? h("span", { class: "mu" }, "Cost not set") : money(r.costUsdMinor, "$")),
        h("td", { class: "r" }, h("b", { style: { color: marginColor(mg.tone) } }, mg.text), r.belowFloor && h("span", { class: "sr-only" }, " below floor")));
    }))));
    marginHost.replaceChildren(h("section", { class: "pn flush" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Margin report"), h("div", { class: "row" }, curSel, checkbox(mv.below, (on) => { mv.below = on; renderMargin(true); }, `Below ${mv.floorBp / 100}% floor`))),
      body, mv.next && h("div", { class: "more" }, button("Load more", { onClick: () => loadMargin(false) })),
      h("p", { class: "pn-note" }, `Margin = price − Stripe fee − FX fee − cost (unit + shipping at the stored rate), as a share of price.${mv.truncated ? " The report is truncated: narrow it by currency." : ""}`)));
  }

  // ------------------------------------------------------------------ manual prices (derived from the preview endpoint)
  const mp = { code: "", rows: [], next: null, loading: false, scanned: 0, done: false };
  async function loadManual(reset) {
    if (reset) { mp.rows = []; mp.next = null; mp.done = false; mp.scanned = 0; }
    mp.loading = true; renderManual(false);
    try {
      let tries = 0;
      do {
        const r = await P.preview({ currency: mp.code, limit: 40, cursor: mp.next || undefined });
        mp.scanned += r.items.length; mp.rows = mp.rows.concat(r.items.filter((x) => x.mode === "manual")); mp.next = r.nextCursor || null; tries++;
      } while (mp.next && mp.rows.length < 10 && tries < 6);
      mp.done = !mp.next; mp.error = null;
    } catch (err) { mp.error = err; }
    mp.loading = false; renderManual(false);
  }
  function renderManual(reset) {
    const nonBase = currencies.filter((c) => c.enabled && !c.isBase);
    if (!nonBase.length) { manualHost.replaceChildren(h("section", { class: "pn flush" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Manual prices")), h("p", { class: "pn-note" }, "Manual prices apply to currencies other than the base currency. Enable one under Settings, Markets and currencies, to use them."))); return; }
    if (!mp.code || !nonBase.some((c) => c.currency === mp.code)) { mp.code = nonBase[0].currency; reset = true; }
    if (reset) { loadManual(true); return; }
    const s = sym(currencies, mp.code);
    const sel = h("select", { class: "in sel pr-sel", "aria-label": "Currency", onchange: () => { mp.code = sel.value; loadManual(true); } }, nonBase.map((c) => h("option", { value: c.currency, selected: c.currency === mp.code }, c.currency)));
    manualHost.replaceChildren(h("section", { class: "pn flush" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Manual prices"), sel),
      mp.error ? errorBox(mp.error, () => loadManual(true)) : mp.rows.length ? h("div", { class: "tbw" }, h("table", { class: "tb" }, h("caption", { class: "sr-only" }, `Manual ${mp.code} prices`), h("thead", null, h("tr", null, [["Product / variant", ""], ["Manual price", "r"], ["Auto would be", "r"], ["Margin", "r"]].map(([t, c]) => h("th", { scope: "col", class: c }, t)))), h("tbody", null, mp.rows.map((r) => { const mg = marginDisplay(r.marginNowBp, rule.marginFloorBp); return h("tr", { class: "click", tabindex: 0, onclick: () => navigate(`/products/${enc(r.productId)}`), onkeydown: (e) => { if (e.key === "Enter") navigate(`/products/${enc(r.productId)}`); } }, h("td", null, r.productTitle, r.variantTitle ? ` · ${r.variantTitle}` : "", h("div", { class: "mu pr-sku" }, r.sku)), h("td", { class: "r" }, money(r.nowMinor, s)), h("td", { class: "r mu" }, r.newMinor === null ? "–" : money(r.newMinor, s)), h("td", { class: "r" }, h("b", { style: { color: marginColor(mg.tone) } }, mg.text))); }))))
        : mp.loading ? spinner("Looking for manual prices…") : h("div", { class: "empty" }, h("strong", null, mp.done ? `No manual ${mp.code} prices` : "None found so far"), h("p", { class: "mu" }, mp.done ? "Every variant follows the exchange rate." : "Load more to keep looking.")),
      !mp.loading && mp.next && h("div", { class: "more" }, button("Look further", { onClick: () => loadManual(false) })),
      h("p", { class: "pn-note" }, "Manual prices stay put when exchange rates change. Set or clear them in the product editor, under Variants and pricing.")));
  }

  // ------------------------------------------------------------------ variants without a source
  const ns = { rows: [], next: null };
  async function loadNoSource(reset) {
    try { const r = await P.noSource({ limit: 50, cursor: reset ? undefined : ns.next }); ns.rows = reset ? r.items : ns.rows.concat(r.items); ns.next = r.nextCursor || null; ns.error = null; } catch (err) { ns.error = err; }
    renderNoSource();
  }
  function renderNoSource() {
    nosrcHost.replaceChildren(h("section", { class: "pn flush" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Variants without a source")),
      ns.error ? errorBox(ns.error, () => loadNoSource(true)) : ns.rows.length ? h("div", { class: "tbw" }, h("table", { class: "tb" }, h("caption", { class: "sr-only" }, "Variants without a cost source"), h("thead", null, h("tr", null, ["Product / variant", "SKU", "Status"].map((t) => h("th", { scope: "col" }, t)))), h("tbody", null, ns.rows.map((r) => h("tr", { class: "click", tabindex: 0, onclick: () => navigate(`/products/${enc(r.productId)}?sec=variants`), onkeydown: (e) => { if (e.key === "Enter") navigate(`/products/${enc(r.productId)}?sec=variants`); } }, h("td", null, h("a", { href: `#/products/${enc(r.productId)}?sec=variants`, onclick: (e) => e.stopPropagation() }, r.productTitle), r.variantTitle ? ` · ${r.variantTitle}` : ""), h("td", { class: "mu" }, r.sku), h("td", null, badge(r.productStatus, r.productStatus === "active" ? "g" : r.productStatus === "draft" ? "y" : "")))))))
        : h("div", { class: "empty" }, h("strong", null, "Every variant has a cost source"), h("p", { class: "mu" }, "Margins can be worked out for the whole catalogue.")),
      ns.next && h("div", { class: "more" }, button("Load more", { onClick: () => loadNoSource(false) })),
      h("p", { class: "pn-note" }, "Without a recorded cost a variant has no margin and can't be checked against the floor. Open the product and add a supplier cost under Options.")));
  }

  // ------------------------------------------------------------------ assemble
  if (shows("currencies")) { renderRates(); renderPreview(); }
  if (shows("pricing")) { renderRule(); renderMargin(true); renderManual(false); }
  if (shows("suppliers")) { renderSuppliers(); renderNoSource(); loadSuppliers(true); loadNoSource(true); }
  root.append(
    ...(shows("currencies") ? [h("div", { class: "pe-col" }, ratesHost, previewHost)] : []),
    ...(shows("pricing") ? [h("p", { class: "mu pg-sub" }, "What you make on each product, and the rule that suggests prices."), h("div", { class: "pr-grid" }, ruleHost, manualHost), marginHost] : []),
    ...(shows("suppliers") ? [h("p", { class: "mu pg-sub" }, "Who you buy from, and variants that have no supplier yet."), ...(usesDsers() ? [h("div", { class: "row" }, h("a", { class: "b", href: "#/products/suppliers/links" }, "Supplier links"))] : []), suppliersHost, nosrcHost] : []),
    live);
  return root;
}
route("/products/pricing", (ctx) => pricingPanels(ctx, "pricing"));
route("/products/suppliers", (ctx) => pricingPanels(ctx, "suppliers"));
