// Supplier and DSers for the product editor (screens/product-editor.js) and the DSers summary shown on the products list.
// One data model: every input here edits the SAME draft object the variant's "Options and supplier" row edits (`variant.source`), and all of it
// is saved by the editor's normal Save button through the sources API. The two places stay in step through the small bind/notify bus below.
// Pure helpers (bodies, validation, summaries) are unit-tested in packages/api/admin/test/product-supplier.test.ts.
import { usesDsers } from "../lib/state.js";
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { badge, button, codeChip, copyButton, extLink, select, toggle } from "../lib/ui.js";
import { deriveState, missingText, safeHttpUrl, stateInfo } from "./dsers-model.js";
import { dsersSkuWarning } from "./dsers-products.js";

// ───────────────────────────── pure helpers ─────────────────────────────

const text = (x) => String(x ?? "").trim();
const nul = (x) => (text(x) === "" ? null : text(x));

/** The draft source of a variant that has none yet. */
export const emptySource = (supplierId = "") => ({ id: null, supplierId, supplierUrl: "", supplierSku: "", unitCostUsdMinor: null, shipCostUsdMinor: 0, dsersProductId: null, dsersMapped: false });

/** Full source as the editor holds it (what a PATCH can carry). */
export const sourceBody = (v) => ({
  supplierId: v.source.supplierId, unitCostUsdMinor: v.source.unitCostUsdMinor ?? 0, shipCostUsdMinor: v.source.shipCostUsdMinor ?? 0,
  supplierUrl: nul(v.source.supplierUrl), supplierSku: nul(v.source.supplierSku),
  dsersProductId: nul(v.source.dsersProductId), dsersMapped: !!v.source.dsersMapped,
});
/** POST /variants/:id/sources is strict: it knows nothing about DSers fields, so those follow in a PATCH (see sourceAfterCreate). */
export const sourceCreateBody = (v) => { const { dsersProductId, dsersMapped, ...rest } = sourceBody(v); return rest; };
/** After a source is created: the DSers fields that still need saving (null when none). Mapped can never be true here: the API answers 409 not_sent for a never-sent source. */
export const sourceAfterCreate = (v) => { const b = sourceBody(v); return b.dsersProductId !== null ? { dsersProductId: b.dsersProductId } : null; };
/** PATCH body: everything, except DSers fields the owner did not touch (so a change made meanwhile in the DSers tab is never overwritten with a stale value). */
export function sourcePatchBody(v, base) {
  const body = sourceBody(v);
  if (base) {
    const b = sourceBody(base);
    if (body.dsersProductId === b.dsersProductId) delete body.dsersProductId;
    if (body.dsersMapped === b.dsersMapped) delete body.dsersMapped;
  }
  return body;
}
/** A draft carries a source when the owner chose a supplier, set a cost, or typed a link, supplier SKU or DSers id. */
export const hasSource = (v) => { const s = v.source; return !!(s.supplierId || s.unitCostUsdMinor !== null || text(s.supplierUrl) || text(s.supplierSku) || text(s.dsersProductId)); };
export const sourceChanged = (a, b) => JSON.stringify(sourceBody(a)) !== JSON.stringify(sourceBody(b)) || hasSource(a) !== hasSource(b);

export const URL_MESSAGE = "Enter a full link that starts with https://";
/** Message when a supplier link is filled in but is not an http(s) link, else null (blank is fine). */
export const urlProblem = (value) => (text(value) && !safeHttpUrl(value) ? URL_MESSAGE : null);
/** { "supplier.<i>.supplierUrl": message } for every variant whose supplier link is not a valid link. */
export function supplierProblems(variants) {
  const out = {};
  (variants || []).forEach((v, i) => { const m = urlProblem(v.source && v.source.supplierUrl); if (m) out[`supplier.${i}.supplierUrl`] = m; });
  return out;
}
/** Server issues from the sources endpoints ("supplierUrl: ...", {path:["supplierSku"],message}) -> editor field paths for variant i. */
export function sourceIssues(err, i) {
  const fields = { supplierId: "supplierId", supplierUrl: "supplierUrl", supplierSku: "supplierSku", dsersProductId: "dsersProductId" };
  const out = [];
  for (const raw of (err && err.issues) || []) {
    const s = typeof raw === "string" ? raw : raw && raw.message ? `${(raw.path || []).join(".")}: ${raw.message}` : String(raw);
    const m = /^([A-Za-z0-9_.]+):\s*(.+)$/.exec(s);
    const key = m && fields[m[1].split(".").pop()];
    out.push(key ? `supplier.${i}.${key}: ${m[2]}` : s);
  }
  return out;
}

/** The product id DSers will receive: the frozen one, else the product handle. */
export const plannedProductId = (src, slug) => text(src && src.dsersProductId) || text(slug);
/** ["supplierUrl","supplierSku"] left blank on a linked source. */
export const missingFields = (src) => [...(text(src && src.supplierUrl) ? [] : ["supplierUrl"]), ...(text(src && src.supplierSku) ? [] : ["supplierSku"])];
export const MISSING_CONSEQUENCE = "DSers can't match this variant by itself, you will map it by hand.";
export const missingNote = (src) => { const t = missingText(missingFields(src)); return t ? `${t}: ${MISSING_CONSEQUENCE}` : null; };
export const RESEND_NOTE = "This variant was already sent. Changing the supplier link or supplier SKU marks it as Changed, so you will need to send it again.";
export const ID_RESEND_NOTE = "Changing this after sending needs a re-send. DSers will not recognise the product under the new ID until you send it again and map it again.";

/** Kind of the chosen supplier (the supplier list wins over what the server reported when the source loaded). */
export function supplierKind(src, suppliers) {
  const sup = (suppliers || []).find((x) => x.id === src.supplierId);
  return (sup && sup.kind) || (src.supplierId ? src.supplierKind : null) || null;
}
/** false only when a supplier is chosen and it is not a DSers supplier. */
export const isDsersSource = (src, suppliers) => { const k = supplierKind(src, suppliers); return !k || k === "dsers"; };
/** State id for stateInfo(): the server's state, unless the owner has flipped Mapped in this draft (then it is worked out from what is known). */
export function sourceState(src) {
  if (!src || !src.supplierId) return "no_source";
  const edited = !!src.dsersMapped !== !!src.dsersMappedAt;
  return deriveState({ hasSource: true, sentAt: src.dsersSentAt, mappedAt: src.dsersMapped ? src.dsersMappedAt || "pending" : null, state: edited ? undefined : src.dsersState || undefined });
}

const ZERO = { total: 0, linked: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 };
/** Same shape as the API's `dsers` counts, worked out from the editor's draft variants (used only until the server sends them). */
export function countsFromVariants(variants, suppliers = []) {
  const c = { ...ZERO };
  for (const v of variants || []) {
    c.total++;
    const s = v.source;
    if (!s || !s.supplierId || !isDsersSource(s, suppliers)) continue;
    c.linked++;
    const st = sourceState(s);
    if (st in c) c[st]++;
    if (missingFields(s).length) c.incomplete++;
  }
  return c;
}
/** Normalises counts from the API (any field may be missing) or returns null when there are none. */
export function normCounts(c) {
  if (!c || typeof c !== "object" || !Number.isFinite(Number(c.total))) return null;
  const out = {};
  for (const k of Object.keys(ZERO)) out[k] = Math.max(0, Number(c[k]) || 0);
  return out;
}
/**
 * One badge for a product from its DSers counts: { key, label, tone, notes[], attention }. The label is always text.
 * Order: nothing linked, then what needs doing first (changed, to send), then waiting for the Mapped tick, then done.
 * notes: variants not linked / missing a link or SKU (shown as plain text next to the badge).
 */
export function dsersSummary(counts) {
  const c = normCounts(counts);
  if (!c) return null;
  if (c.total === 0) return { key: "none", label: "No variants", tone: "", notes: [], attention: false };
  const notes = [];
  if (c.linked > 0 && c.linked < c.total) notes.push(`${c.total - c.linked} not linked`);
  if (c.incomplete > 0) notes.push(`${c.incomplete} missing a link or SKU`);
  let r;
  if (c.linked === 0) r = { key: "no_source", label: "Not linked", tone: "" };
  else if (c.changed > 0) r = { key: "changed", label: `Changed ${c.changed}`, tone: "y" };
  else if (c.unsent > 0) r = { key: "unsent", label: `To send ${c.unsent}`, tone: "y" };
  else if (c.sent > 0) r = { key: "sent", label: `Sent, not mapped ${c.sent}`, tone: "bl" };
  else r = { key: "mapped", label: "Mapped", tone: "g" };
  return { ...r, notes, attention: r.key !== "mapped" || notes.length > 0 };
}
/** The products-list URL for the "Open in DSers" link (the DSers Products tab reads `q`). */
export const dsersProductsHref = (slug) => `#/products/suppliers/links?part=products&q=${encodeURIComponent(slug || "")}`;

// ───────────────────────────── small DOM pieces ─────────────────────────────

/** Badge + the notes of dsersSummary(), or null when there are no counts yet. */
export function dsersSummaryBadge(counts) {
  const s = dsersSummary(counts);
  if (!s) return null;
  return badge(`DSers: ${s.label}`, s.tone);
}
/** "Open in DSers" link styled as a button (the DSers Products tab, filtered to this product). */
export const openInDsers = (slug, o = {}) => h("a", { class: `b${o.small ? " s" : ""}${o.class ? ` ${o.class}` : ""}`, href: dsersProductsHref(slug), title: "Opens DSers, Products, filtered to this product" }, icon("external", o.small ? 14 : 16), "Open in DSers");

const stateBadgeEl = (state) => { const s = stateInfo(state); return h("span", { class: `bd ${s.tone}`.trim(), title: s.help || undefined }, s.label); };

// ───────────────────────────── the kit ─────────────────────────────

/**
 * createSupplierKit({ getDraft, getSaved, suppliers, touch, onGo, slots, unregister, isDirty }) builds every supplier control for the editor:
 *   supplierSelect(v, i), skuInput(v, i), urlInput(v, i)   controls for the variant options row (bound to the same data as the section)
 *   statusLine(v)                                           one-line DSers status for the options row
 *   section()                                               the "Supplier and DSers" card: { el, render(), refresh() }
 * getDraft() / getSaved() are getters because the editor replaces its draft after every save.
 */
export function createSupplierKit({ getDraft, getSaved, suppliers, touch, onGo, slots, unregister, isDirty = () => false }) {
  const binds = [];
  const watchers = [];
  const unlocked = new Set(); // variant keys whose frozen DSers product id the owner chose to change
  const defaultSupplier = () => suppliers.find((s) => s.kind === "dsers" && s.active !== false) || null;
  const savedSource = (v) => { const sv = v.id && getSaved().variants.find((x) => x.id === v.id); return (sv && sv.source) || null; };

  /** Keeps `el` showing get() whenever anything is edited elsewhere (never while the owner is typing in it). Groups: "row" = options rows, "sec" = the section. */
  function bind(el, get, group) { binds.push({ el, get, group }); return el; }
  function watch(el, fn, group) { watchers.push({ el, fn, group }); fn(); return el; }
  /** Drops the bindings of a group before it is rebuilt. */
  function clear(group) { for (const list of [binds, watchers]) for (let i = list.length - 1; i >= 0; i--) if (list[i].group === group) list.splice(i, 1); }
  function notify() {
    for (const b of binds) {
      if (b.el === document.activeElement) continue;
      const val = String(b.get() ?? "");
      if (b.el.value !== val) b.el.value = val;
    }
    for (const w of [...watchers]) w.fn();
    paintHead();
  }
  /** The one place a supplier field is written: both the options row and the section call this. */
  function setField(v, key, value) {
    const s = v.source;
    s[key] = key === "dsersProductId" ? (text(value) ? value : null) : value;
    if (!s.supplierId && key !== "supplierId" && text(value)) { const d = defaultSupplier(); if (d) s.supplierId = d.id; } // typing a link or SKU links the variant to the DSers supplier
    touch(); notify();
  }

  // ---- controls shared by both places
  const label = (v, i, what) => `Variant ${i + 1} ${what}`;
  function supplierSelect(v, i, group = "row") {
    const opts = [{ value: "", label: "No supplier" }, ...suppliers.map((s) => ({ value: s.id, label: s.active === false ? `${s.name} (switched off)` : s.name }))];
    const sel = select(opts, v.source.supplierId || "", () => setField(v, "supplierId", sel.value), { ariaLabel: label(v, i, "supplier") });
    return bind(sel, () => v.source.supplierId || "", group);
  }
  function skuInput(v, i, group = "row") {
    const inp = h("input", { class: "in", value: v.source.supplierSku || "", maxlength: 80, spellcheck: "false", placeholder: "Supplier's own code", "aria-label": label(v, i, "supplier SKU"), oninput: () => setField(v, "supplierSku", inp.value) });
    return bind(inp, () => v.source.supplierSku, group);
  }
  function urlInput(v, i, group = "row") {
    const inp = h("input", { class: "in", type: "url", value: v.source.supplierUrl || "", maxlength: 500, placeholder: "https://", spellcheck: "false", "aria-label": label(v, i, "supplier link"), oninput: () => setField(v, "supplierUrl", inp.value) });
    return bind(inp, () => v.source.supplierUrl, group);
  }

  // ---- one-line status for the variant options row
  function statusLine(v) {
    const host = h("div", { class: "pe-vstat" });
    const go = h("button", { type: "button", class: "lnk pe-vstat-go", onclick: () => onGo && onGo() }, "Edit under Supplier below");
    watch(host, () => {
      const s = v.source;
      const kind = supplierKind(s, suppliers);
      host.replaceChildren(
        h("b", { class: "pe-vstat-l" }, usesDsers() ? "DSers" : "Supplier"),
        !usesDsers() ? h("span", { class: "mu" }, (suppliers.find((x) => x.id === s.supplierId) || {}).name || "None") : s.supplierId && kind && kind !== "dsers" ? badge("Not a DSers supplier", "") : stateBadgeEl(sourceState(s)),
        go);
    }, "row");
    return host;
  }

  // ---- the section
  const host = h("section", { class: "pn flush pe-sec pe-sup", id: "pe-supplier", "aria-labelledby": "pe-supplier-h" });
  const headRight = h("div", { class: "row pe-sup-head" });
  let renderedKeys = "";

  function paintHead() {
    if (!usesDsers()) return;
    const draft = getDraft();
    // With unsaved edits the counts are worked out from the draft; otherwise the server's counts (same rules) are used.
    const summary = dsersSummary(isDirty() || !draft.dsers ? countsFromVariants(draft.variants, suppliers) : draft.dsers);
    headRight.replaceChildren(...(summary ? [badge(summary.label, summary.tone), ...summary.notes.map((n) => h("span", { class: "mu pe-sup-n" }, n))] : []), ...(draft.id && draft.slug ? [openInDsers(draft.slug, { small: true })] : []));
  }
  const savedVariant = (v) => (v.id ? getSaved().variants.find((x) => x.id === v.id) : null);
  function planFor(v) { return plannedProductId(v.source, getDraft().slug); }

  function rowFor(v, i) {
    const s = v.source;
    const base = `variants-${v.key}`;
    const errMsg = (id) => h("p", { class: "fld-err", role: "alert", hidden: true, id: `${id}-e` });

    // variant cell
    const titleEl = h("b", { class: "pe-sv-t" });
    const skuHost = h("span", { class: "pe-sv-sku" });
    const skuWarn = dsersSkuWarning({ sentAt: s.dsersSentAt, savedSku: (savedVariant(v) || {}).sku });
    const stateHost = h("div", { class: "pe-sv-state" });

    // supplier cell
    const sel = supplierSelect(v, i, "sec");
    sel.id = `${base}-sup`;
    const selMsg = errMsg(sel.id);
    const unlinkedHint = h("p", { class: "pe-sv-hint mu", hidden: true }, "Not linked yet. Choose a supplier, or just fill in the link and SKU.");
    const url = urlInput(v, i, "sec");
    url.id = `${base}-url`;
    const urlMsg = errMsg(url.id);
    const openHost = h("div", { class: "pe-sv-open" });
    url.addEventListener("input", () => paintUrl());
    const paintUrl = () => {
      const p = urlProblem(s.supplierUrl);
      urlMsg.hidden = !p; urlMsg.textContent = p || "";
      if (p) { url.setAttribute("aria-invalid", "true"); url.setAttribute("aria-describedby", urlMsg.id); } else { url.removeAttribute("aria-invalid"); url.removeAttribute("aria-describedby"); }
      const e = !p && text(s.supplierUrl) ? extLink(s.supplierUrl, "Open supplier page") : null;
      openHost.replaceChildren(...(e ? [e] : []));
    };

    // supplier SKU cell
    const sku = skuInput(v, i, "sec");
    sku.id = `${base}-sku`;
    const skuMsg = errMsg(sku.id);
    const copyHost = h("span", { class: "pe-sv-copy" });

    // DSers id cell
    const idHost = h("div", { class: "pe-sv-id" });
    const mapHost = h("div", { class: "pe-sv-map" });
    let idSig = "", mapSig = "";
    const pid = h("input", { class: "in", id: `${base}-pid`, spellcheck: "false", value: s.dsersProductId || "", maxlength: 100, "aria-label": label(v, i, "DSers product ID"), oninput: () => setField(v, "dsersProductId", pid.value) });
    bind(pid, () => s.dsersProductId, "sec");
    const pidMsg = errMsg(pid.id);

    const isSent = () => !!s.dsersSentAt;
    const locked = () => !unlocked.has(v.key) && !!(isSent() || text((savedSource(v) || {}).dsersProductId));
    const dsers = () => !!s.supplierId && isDsersSource(s, suppliers);

    function paintId() {
      const mode = !s.supplierId ? "none" : !dsers() ? "other" : locked() ? "locked" : isSent() ? "unlocked-sent" : "free";
      const sig = `${mode}|${planFor(v)}|${mode === "locked" ? s.dsersProductId : ""}`;
      if (sig !== idSig) {
        idSig = sig;
        const hadFocus = idHost.contains(document.activeElement);
        pid.placeholder = getDraft().slug || "";
        if (mode === "none") idHost.replaceChildren(h("p", { class: "pe-sv-hint mu" }, "Link a supplier first."));
        else if (mode === "other") idHost.replaceChildren(h("p", { class: "pe-sv-hint mu" }, "Not a DSers supplier, so this variant is never sent to DSers."));
        else if (mode === "locked") {
          const change = button("Change anyway", { small: true, class: "pe-sv-change", ariaLabel: label(v, i, "DSers product ID: change anyway"), onClick: () => { unlocked.add(v.key); idSig = ""; paintId(); pid.focus(); } });
          idHost.replaceChildren(h("div", { class: "pe-sv-chip" }, codeChip(planFor(v)), copyButton(planFor(v), "Copy DSers product ID")),
            h("p", { class: "pe-sv-hint mu" }, "Fixed, already sent. Renaming the product later does not change it."), change);
        } else if (mode === "unlocked-sent") {
          idHost.replaceChildren(pid, pidMsg, h("div", { class: "pe-sv-warn", role: "status" }, icon("alert", 14), ID_RESEND_NOTE));
          if (hadFocus) pid.focus();
        } else {
          idHost.replaceChildren(pid, pidMsg, h("p", { class: "pe-sv-hint mu" }, `Leave empty to send the end of the product's web address, "${getDraft().slug || "…"}". It is fixed the first time you send.`));
        }
      }
    }
    function paintMap() {
      const can = dsers() && isSent() && !!v.id && !!s.id;
      const sig = `${dsers()}|${can}|${!!s.dsersMapped}`;
      if (sig === mapSig) return;
      mapSig = sig;
      if (!dsers()) { mapHost.replaceChildren(); return; }
      const sw = toggle(!!s.dsersMapped, (on) => { s.dsersMapped = on; touch(); notify(); }, "Mapped in DSers");
      sw.classList.add("pe-sv-sw");
      sw.setAttribute("aria-label", label(v, i, "mapped in DSers"));
      if (!can) { sw.disabled = true; sw.setAttribute("aria-disabled", "true"); }
      mapHost.replaceChildren(...(can ? [sw] : [sw, h("p", { class: "pe-sv-hint mu" }, v.id ? "Send it to DSers first (DSers, Products), then map it there." : "Save the product first.")]));
    }

    // notes row (warnings that need a sentence)
    const noteCell = h("td", { colspan: usesDsers() ? 4 : 3, class: "pe-sv-nc" });
    const noteRow = h("tr", { class: "pe-sv-note", hidden: true }, noteCell);

    function update() {
      titleEl.textContent = v.title || "Untitled variant";
      skuHost.replaceChildren(codeChip(v.sku));
      skuWarn.update(v.sku);
      if (usesDsers()) stateHost.replaceChildren(dsers() || !s.supplierId ? stateBadgeEl(sourceState(s)) : badge("Not a DSers supplier", ""));
      unlinkedHint.hidden = !!s.supplierId;
      paintUrl();
      copyHost.replaceChildren(...(text(s.supplierSku) ? [copyButton(text(s.supplierSku), "Copy supplier SKU")] : []));
      paintId(); paintMap();
      const notes = [];
      if (dsers()) {
        const m = missingNote(s);
        if (m) notes.push(m);
        const sv = savedSource(v);
        if (isSent() && sv && (text(s.supplierUrl) !== text(sv.supplierUrl) || text(s.supplierSku) !== text(sv.supplierSku))) notes.push(RESEND_NOTE);
      }
      noteRow.hidden = !notes.length;
      noteCell.replaceChildren(...notes.map((n) => h("div", { class: "pe-sv-callout callout warn", role: "status" }, icon("alert", 16), h("span", null, n))));
    }

    for (const [p, ctl, msg] of [[`supplier.${i}.supplierId`, sel, selMsg], [`supplier.${i}.supplierUrl`, url, urlMsg], [`supplier.${i}.supplierSku`, sku, skuMsg], [`supplier.${i}.dsersProductId`, pid, pidMsg]]) slots && slots.set(p, { control: ctl, msg, wrap: ctl });
    const main = h("tr", { class: "pe-sv-r" },
      h("td", { "data-label": "Variant" }, titleEl, h("div", { class: "pe-sv-line" }, skuHost), skuWarn.el, stateHost),
      h("td", { "data-label": "Supplier and link" }, sel, selMsg, unlinkedHint, h("div", { class: "pe-sv-gap" }, url), urlMsg, openHost),
      h("td", { "data-label": "Supplier SKU" }, h("div", { class: "pe-sv-inrow" }, sku, copyHost), skuMsg),
      usesDsers() && h("td", { "data-label": "DSers product ID and mapping" }, idHost, mapHost));
    watch(main, update, "sec");
    return { rows: [main, noteRow], update };
  }

  function render() {
    const draft = getDraft();
    unregister && unregister("supplier");
    clear("sec");
    renderedKeys = draft.variants.map((v) => v.key).join("|");
    paintHead();
    let body;
    if (!draft.variants.length) body = h("div", { class: "empty" }, h("strong", null, "No variants yet"), h("p", { class: "mu" }, "Add a variant under Variants and pricing, then link it to a supplier here."));
    else {
      const rows = draft.variants.flatMap((v, i) => rowFor(v, i).rows);
      const head = h("tr", null, ["Variant", "Supplier and link", "Supplier SKU", ...(usesDsers() ? ["DSers product ID and mapping"] : [])].map((t) => h("th", { scope: "col" }, t)));
      body = h("div", { class: "tbw" }, h("table", { class: "tb pe-st" }, h("caption", { class: "sr-only" }, "Supplier details for each variant"), h("thead", null, head), h("tbody", null, rows)));
    }
    host.replaceChildren(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "pe-supplier-h" }, usesDsers() ? "Supplier and DSers" : "Supplier"), headRight),
      h("p", { class: "pe-sup-lead mu" }, usesDsers() && "The same details as DSers, Products: change them here or there, and both read the same data. ", "Where you buy each variant. Saved with Save changes. Cost and shipping cost stay under each variant's options, in Variants and pricing."),
      body);
    notify();
  }
  /** Updates labels, warnings and values in place (never rebuilds inputs while the owner is typing). Rebuilds when the variants themselves changed. */
  function refresh() {
    const draft = getDraft();
    if (draft.variants.map((v) => v.key).join("|") !== renderedKeys) { render(); return; }
    paintHead();
    notify();
  }
  return { supplierSelect, skuInput, urlInput, statusLine, clear, watch, section: () => ({ el: host, render, refresh }), notify, setField };
}
