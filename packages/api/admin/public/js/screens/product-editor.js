import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { api } from "../lib/api.js";
import { minorToInput, parseMoney } from "../lib/format.js";
import { setGuard } from "../lib/leave.js";
import { previewDialog } from "../lib/preview.js";
import { navigate, route, onLeave } from "../lib/router.js";
import { isOwner, state, usesDsers } from "../lib/state.js";
import { asyncClick, badge, button, confirmDialog, errorBox, field, modal, select, toast, toggle } from "../lib/ui.js";
import { handleAttrs, moveItem, sortable } from "../lib/drag.js";
import { pickMedia } from "../lib/media-picker.js";
import { makePosterFromVideo } from "../lib/video-poster.js";
import { SEO_DESC_RANGE, SEO_TITLE_RANGE, asArray, changedKeys, formatPublishProblem, hasMarker, localPrice, mapIssues, marginBp, marginColor, marginDisplay, parseTags, parseYouTubeId, seoLength, slugify, syncList, validateProduct, youTubeThumb } from "./catalog-logic.js";
import { htmlToText, richEditor } from "./rich-text.js";
import { loadThemeSections, productColours } from "../lib/theme-sections.js";
import { mountPageLayouts } from "./content-layouts.js";
import { storefrontBase } from "./ops-kit.js";
import { dsersSkuWarning } from "./dsers-products.js";
import { historyModal } from "./stock.js";
import { countText, owedText, parseCount } from "./stock-logic.js";
import { digitalSection } from "./product-files.js";
import { countsFromVariants, createSupplierKit, dsersSummaryBadge, emptySource, hasSource, openInDsers, sourceAfterCreate, sourceChanged, sourceCreateBody, sourceIssues, sourcePatchBody, supplierProblems, urlProblem } from "./product-supplier.js";

// =====================================================================================================================
// ADAPTER: every server call and request/response shape for this screen lives in this block (conforms to
// docs/api-admin-catalogue.md). The editor holds a draft; saving diffs it against the last saved copy and issues the
// granular calls (product PATCH, variants, prices, sources, media, content).
// =====================================================================================================================
const enc = encodeURIComponent;
const X = {
  get: (id) => api.get(`/api/admin/products/${enc(id)}`),
  create: (body) => api.post("/api/admin/products", body),
  update: (id, body) => api.patch(`/api/admin/products/${enc(id)}`, body),
  status: (id, status) => api.post(`/api/admin/products/${enc(id)}/status`, { status }),
  archive: (id) => api.post(`/api/admin/products/${enc(id)}/archive`, {}),
  restore: (id) => api.post(`/api/admin/products/${enc(id)}/restore`, {}),
  duplicate: (id) => api.post(`/api/admin/products/${enc(id)}/duplicate`, {}),
  remove: (id) => api.del(`/api/admin/products/${enc(id)}`),
  addVariant: (pid, b) => api.post(`/api/admin/products/${enc(pid)}/variants`, b),
  patchVariant: async (vid, b) => { const r = await api.patch(`/api/admin/variants/${enc(vid)}`, b); for (const w of (r && r.warnings) || []) toast(String(w), "error"); return r; }, // warnings (e.g. a SKU change after the variant was sent to DSers) are shown as they arrive
  delVariant: (vid) => api.del(`/api/admin/variants/${enc(vid)}`),
  reorderVariants: (pid, ids) => api.post(`/api/admin/products/${enc(pid)}/variants/reorder`, { ids }),
  putPrices: (pid, variants) => api.put(`/api/admin/products/${enc(pid)}/prices`, { variants }),
  addSource: (vid, b) => api.post(`/api/admin/variants/${enc(vid)}/sources`, b),
  patchSource: (sid, b) => api.patch(`/api/admin/sources/${enc(sid)}`, b),
  addMedia: (pid, b) => api.post(`/api/admin/products/${enc(pid)}/media`, b),
  patchMedia: (pid, mid, b) => api.patch(`/api/admin/products/${enc(pid)}/media/${enc(mid)}`, b),
  delMedia: (pid, mid) => api.del(`/api/admin/products/${enc(pid)}/media/${enc(mid)}`),
  reorderMedia: (pid, ids) => api.post(`/api/admin/products/${enc(pid)}/media/reorder`, { ids }),
  addContent: (pid, b) => api.post(`/api/admin/products/${enc(pid)}/content`, b),
  patchContent: (pid, cid, b) => api.patch(`/api/admin/products/${enc(pid)}/content/${enc(cid)}`, b),
  delContent: (pid, cid) => api.del(`/api/admin/products/${enc(pid)}/content/${enc(cid)}`),
  reorderContent: (pid, kind, ids) => api.post(`/api/admin/products/${enc(pid)}/content/reorder`, { kind, ids }),
  collections: () => api.get("/api/admin/collections", { limit: 100 }),
  suppliers: () => api.get("/api/admin/suppliers", { limit: 100 }),
  currencies: () => api.get("/api/admin/currencies"),
  rule: () => api.get("/api/admin/pricing/rule"),
  search: (q) => api.get("/api/admin/products", { q, limit: 8 }),
};
const named = (el, label) => { el.setAttribute("aria-label", label); return el; };
const uid = () => Math.random().toString(36).slice(2, 10);
const clone = (v) => JSON.parse(JSON.stringify(v));
const CONTENT_KEYS = { faq: "faq", in_box: "inBox", accordion: "accordion" };

/** GET /products/:id response -> editor draft. */
function normFull(r) {
  const p = r.product || r;
  const num = (v) => (Number.isFinite(v) ? v : null);
  const variants = (r.variants || p.variants || []).map((v) => {
    const prices = {};
    for (const [c, x] of Object.entries(v.prices || {})) if (x) prices[c] = { amountMinor: x.amountMinor, mode: x.mode || "auto", autoMinor: x.autoMinor ?? null };
    const src = (v.sources || []).find((s) => s.priority === 1) || (v.sources || [])[0] || null;
    return {
      id: v.id, key: uid(), sku: v.sku || "", title: v.title || "",
      option1Name: v.option1Name || "", option1Value: v.option1Value || "", option2Name: v.option2Name || "", option2Value: v.option2Value || "",
      baseUsdMinor: num(v.baseUsdMinor) ?? 0, inStock: v.inStock === undefined ? true : !!v.inStock, stockCount: v.stockCount ?? null, stockSeq: v.stockSeq ?? 0, stockBackorder: !!v.stockBackorder, stockLowAt: v.stockLowAt ?? null, prices,
      source: src ? { id: src.id, supplierId: src.supplierId || "", supplierUrl: src.supplierUrl || "", supplierSku: src.supplierSku || "", unitCostUsdMinor: num(src.unitCostUsdMinor), shipCostUsdMinor: num(src.shipCostUsdMinor) ?? 0, dsersProductId: src.dsersProductId ?? null, dsersMapped: !!src.dsersMappedAt, dsersSentAt: src.dsersSentAt ?? null, dsersMappedAt: src.dsersMappedAt ?? null, dsersState: src.dsersState ?? null, supplierKind: src.supplierKind ?? null, costSet: src.costSet }
        : emptySource(),
    };
  });
  const content = [];
  for (const [kind, k] of Object.entries(CONTENT_KEYS)) for (const c of (r.content && r.content[k]) || []) content.push({ id: c.id, key: uid(), kind, title: c.title || "", bodyHtml: c.bodyHtml || "" });
  return {
    id: p.id, slug: p.slug || "", title: p.title || "", subtitle: p.subtitle || "", descriptionHtml: p.descriptionHtml || "",
    collectionId: p.collectionId || "", status: p.status || "draft", featured: !!p.featured, digital: p.requiresShipping === false, giftCard: p.giftCard === true,
    tags: asArray(p.tags), related: (p.related || []).map((x) => (typeof x === "string" ? { id: x, title: x } : { id: x.id, title: x.title || x.slug || x.id })),
    deliveryNote: p.deliveryNote || "", seoTitle: p.seoTitle || "", seoDescription: p.seoDescription || "",
    specs: (p.specs || []).map((s) => ({ key: uid(), label: s.label || "", value: s.value || "" })),
    highlights: (p.highlights || []).map((t) => ({ key: uid(), text: String(t) })),
    variants,
    media: (r.media || []).map((m) => ({ id: m.id, key: uid(), kind: m.kind || "image", r2Key: m.r2Key || null, externalUrl: m.externalUrl || null, youtubeId: m.youtubeId || null, url: m.kind === "video_r2" ? "" : m.url || (m.youtubeId ? youTubeThumb(m.youtubeId) : ""), videoUrl: m.kind === "video_r2" ? m.url || "" : "", posterR2Key: m.posterR2Key || null, posterUrl: m.posterUrl || "", alt: m.alt || m.altText || "", variantId: m.variantId || "" })),
    content,
    problems: (r.publish && r.publish.problems) || [],
    dsers: r.dsers || p.dsers || null, // DSers counts for the whole product (server-side); undefined on older servers
  };
}
const nul = (s) => (String(s ?? "").trim() === "" ? null : String(s).trim());
const productBody = (d) => ({
  title: d.title.trim(), slug: d.slug.trim(), subtitle: nul(d.subtitle), descriptionHtml: d.descriptionHtml, collectionId: d.collectionId || null,
  tags: d.tags, related: d.related.map((r) => r.id), deliveryNote: nul(d.deliveryNote), seoTitle: nul(d.seoTitle), seoDescription: nul(d.seoDescription),
  featured: d.featured, requiresShipping: !d.digital, giftCard: d.giftCard, specs: d.specs.filter((s) => s.label.trim() || s.value.trim()).map((s) => ({ label: s.label.trim(), value: s.value.trim() })), highlights: d.highlights.map((t) => t.text.trim()).filter(Boolean),
});
const VARIANT_FIELDS = ["sku", "title", "option1Name", "option1Value", "option2Name", "option2Value", "inStock", "baseUsdMinor", "stockCount", "stockBackorder", "stockLowAt"];
/** The count decides whether a counted variant is in stock, and goes with what was seen, so a sale made meanwhile is not lost. A file is never counted. */
const stockRules = (body, seen, digital) => { const b = { ...body }; if (digital) for (const k of ["stockCount", "stockBackorder", "stockLowAt"]) delete b[k]; if (typeof b.stockCount === "number") delete b.inStock; if ("stockCount" in b && seen !== undefined) b.stockSeq = seen; return b; };
const variantFields = (v) => ({ sku: v.sku.trim(), title: v.title.trim(), option1Name: nul(v.option1Name), option1Value: nul(v.option1Value), option2Name: nul(v.option2Name), option2Value: nul(v.option2Value), inStock: v.inStock, baseUsdMinor: v.baseUsdMinor, stockCount: v.stockCount, stockBackorder: v.stockBackorder, stockLowAt: v.stockLowAt });
// sourceBody / sourcePatchBody / sourceCreateBody / hasSource / sourceChanged live in product-supplier.js (shared with the "Supplier and DSers" section).
const priceModeBody = (v, currencies) => currencies.filter((c) => !c.isBase).flatMap((c) => { const p = v.prices[c.currency]; return p && p.mode === "manual" ? [{ currency: c.currency, mode: "manual", amountMinor: p.amountMinor }] : p ? [{ currency: c.currency, mode: "auto" }] : []; });
const pricesChanged = (a, b, currencies) => JSON.stringify(priceModeBody(a, currencies)) !== JSON.stringify(priceModeBody(b, currencies));
const mediaAdd = (m) => ({ ...(m.kind === "video_youtube" ? { youtube: m.youtubeId || parseYouTubeId(m.externalUrl) } : m.r2Key ? { r2Key: m.r2Key } : { externalUrl: m.externalUrl }), ...(m.kind === "video_r2" && m.posterR2Key ? { posterR2Key: m.posterR2Key } : {}), altText: m.alt.trim() || (m.kind === "image" ? "" : "Product video"), variantId: m.variantId || null });
// =====================================================================================================================

const BASE = "USD"; // the canonical price currency (packages/api/src/services/pricing.ts BASE_CURRENCY)
const pending = new Map(); // unsaved drafts survive navigating away (back button) so edits are never silently lost
const SECTIONS = [["details", "Details"], ["media", "Media"], ["variants", "Variants and pricing"], ["files", "Digital product"], ["supplier", "Supplier"], ["content", "FAQ and extras"], ["layout", "Page layout"], ["seo", "SEO"]];
const STATUS_TONE = { active: "g", draft: "y", archived: "" };
const cap = (s) => String(s).charAt(0).toUpperCase() + String(s).slice(1);

route("/products/new", (ctx) => buildEditor(ctx, null));
route("/products/:id", (ctx) => buildEditor(ctx, ctx.params.id));

async function buildEditor(ctx, id) {
  const [loaded, collections, suppliers, currencyList, rule] = await Promise.all([
    id ? X.get(id) : Promise.resolve(null),
    X.collections().then((r) => r.items || []).catch(() => []),
    X.suppliers().then((r) => r.items || []).catch(() => []),
    X.currencies().then((r) => r.items || []).catch(() => null),
    X.rule().catch(() => null),
  ]);
  const rawCur = currencyList || (loaded && loaded.currencies) || (state.store ? state.store.currencies : []) || [];
  const currencies = rawCur.map((c) => ({
    currency: c.currency, symbol: c.symbol, isBase: !!c.isBase || c.currency === BASE, rateMicro: c.rateMicro ?? null, step: c.roundStepMinor ?? 1000, ending: c.roundEndingMinor ?? 1,
    feeBp: c.stripeFeeBp ?? null, feeFixed: c.stripeFeeFixedMinor ?? null, fxBp: c.fxFeeBp ?? null, enabled: c.enabled === undefined ? true : !!c.enabled,
  })).filter((c) => c.enabled);
  const floorBp = (rule && rule.marginFloorBp) || 2000;
  const baseCur = currencies.find((c) => c.isBase) || { currency: BASE, symbol: "$", rateMicro: 1000000, step: 1, ending: 0, isBase: true };

  let draft = loaded ? normFull(loaded) : { id: null, slug: "", title: "", subtitle: "", descriptionHtml: "", collectionId: "", status: "draft", featured: false, digital: false, giftCard: false, tags: [], related: [], deliveryNote: "", seoTitle: "", seoDescription: "", specs: [], highlights: [], variants: [], media: [], content: [], problems: [], dsers: null };
  const replacer = (k, v) => (k === "key" || k === "problems" || k === "dsers" ? undefined : v);
  const makeSaved = (d) => ({ product: productBody(d), variants: clone(d.variants), media: clone(d.media), content: clone(d.content) });
  let saved = makeSaved(draft);
  let slugTouched = !!id;
  let snapshot = JSON.stringify(draft, replacer);
  let restoredNote = false;
  const savedPending = pending.get(id || "new");
  if (savedPending) { draft = savedPending.draft; slugTouched = savedPending.slugTouched; snapshot = savedPending.snapshot; saved = savedPending.saved; restoredNote = true; }
  let curCode = (state.store && state.store.defaultCurrency) || BASE;
  if (!currencies.some((c) => c.currency === curCode)) curCode = currencies[0] ? currencies[0].currency : BASE;
  let serverProblems = draft.problems || [];
  let activeVariantDetail = null;
  let selectedMedia = 0;
  let contentKind = "faq";

  let layout = null; // handle of the embedded page layout builder (Page layout section), once mounted
  const dirty = () => JSON.stringify(draft, replacer) !== snapshot || Boolean(layout && layout.isDirty());
  const root = h("div", { class: "pe" });

  // ---------------------------------------------------------------- field registry (server issues -> inputs)
  const slots = new Map();
  const unregister = (prefix) => { for (const k of [...slots.keys()]) if (k === prefix || k.startsWith(prefix + ".")) slots.delete(k); };
  function fld(label, control, o = {}) {
    const fid = o.id || `pe-${uid()}`;
    control.id = control.id || fid;
    const msg = h("p", { class: "fld-err", role: "alert", hidden: true, id: `${control.id}-e` });
    const hint = o.hint && h("p", { class: "hint mu", id: `${control.id}-h` }, o.hint);
    const labelEl = label && h("label", { class: "lb", for: control.id }, label, o.note && h("span", { class: "opt" }, " " + o.note), o.req && h("span", { class: "req", "aria-hidden": "true" }, " *"));
    const wrap = h("div", { class: "fld" }, labelEl, control, hint, msg);
    const slot = { control, msg, wrap };
    for (const p of [o.path, ...(o.aliases || [])].filter(Boolean)) slots.set(p, slot);
    return wrap;
  }
  const errSummary = h("div", { class: "callout bad", role: "alert", hidden: true });
  function setErrors(map) {
    for (const s of new Set(slots.values())) { s.msg.hidden = true; s.msg.textContent = ""; s.control.removeAttribute && s.control.removeAttribute("aria-invalid"); s.wrap.classList && s.wrap.classList.remove("err"); }
    const rest = [...(map._rest || [])];
    let first = null;
    for (const [k, msg] of Object.entries(map)) {
      if (k === "_rest") continue;
      const s = slots.get(k) || slots.get(k.replace(/\.(basePriceUsdMinor|base_price_usd_minor)$/, ".basePrice")) || slots.get(k.replace(/\.(altText|alt_text)$/, ".alt"));
      if (!s) { rest.push(`${k}: ${msg}`); continue; }
      s.msg.textContent = msg; s.msg.hidden = false; s.control.setAttribute("aria-invalid", "true"); s.control.setAttribute("aria-describedby", s.msg.id); s.wrap.classList.add("err");
      first = first || s;
    }
    errSummary.replaceChildren();
    errSummary.hidden = !rest.length && !first;
    if (!errSummary.hidden) errSummary.append(icon("alert", 18), h("div", null, h("strong", null, "Some fields need attention."), rest.length ? h("ul", null, rest.map((r) => h("li", null, r))) : null));
    if (first) { first.wrap.scrollIntoView({ block: "center", behavior: "smooth" }); setTimeout(() => first.control.focus && first.control.focus({ preventScroll: true }), 250); }
    else if (!errSummary.hidden) errSummary.scrollIntoView({ block: "center" });
  }

  // ---------------------------------------------------------------- change tracking
  const saveBtn = button("Save changes", { primary: true, onClick: () => save() });
  const discardBtn = button("Discard changes", { onClick: async () => { if (await confirmDialog({ title: "Discard unsaved changes?", message: "Everything you changed since the last save will be lost.", confirmLabel: "Discard", danger: true })) { pending.delete(id || "new"); location.reload(); } } });
  const dirtyNote = h("span", { class: "mu pe-dirty", role: "status" });
  const bar = h("div", { class: "sticky-save pe-bar" }, dirtyNote, h("span", { class: "grow" }), discardBtn, saveBtn);
  function touch() {
    const d = dirty();
    saveBtn.disabled = !d && !!draft.id;
    discardBtn.hidden = !d;
    dirtyNote.textContent = d ? "You have unsaved changes" : draft.id ? "All changes saved" : "";
    if (d) pending.set(id || "new", { draft, slugTouched, snapshot, saved, layout: layout ? layout.exportDraft() : (savedPending && savedPending.layout) || null }); else pending.delete(id || "new");
    renderBanner(); renderSearch();
  }
  // "Leave and keep draft" is safe: the draft stays in memory and comes back when the product is opened again.
  setGuard({
    dirty: () => root.isConnected && (dirty() || filesUi.busy()),
    async ask(target) {
      if (filesUi.busy()) {
        if (!(await confirmDialog({ title: "Stop the upload?", message: "A file is still uploading. If you leave now it is not added.", confirmLabel: "Stop and leave", danger: true }))) return false;
        filesUi.stop();
        if (!dirty()) return true;
      }
      if (id && target.startsWith(`#/products/${id}`)) return true;
      const choice = await new Promise((resolve) => {
        const m = modal({ title: "Leave without saving?", body: h("p", null, "You have unsaved changes on this product."), onClose: () => resolve("stay"), actions: [button("Keep editing", { onClick: () => { resolve("stay"); m.close(); } }), button("Leave and keep draft", { onClick: () => { resolve("keep"); m.close(); } }), button("Save and leave", { primary: true, onClick: () => { resolve("save"); m.close(); } })] });
      });
      return choice === "keep" || (choice === "save" && Boolean(await save({ stay: true })));
    },
  });
  const onKeys = (e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s" && root.isConnected) { e.preventDefault(); if (dirty() || !draft.id) save(); } };
  document.addEventListener("keydown", onKeys);
  const onHide = () => filesUi.onPageHide();
  window.addEventListener("pagehide", onHide);
  onLeave(() => { document.removeEventListener("keydown", onKeys); window.removeEventListener("pagehide", onHide); });

  // ---------------------------------------------------------------- banner (publish readiness) + status
  const banner = h("div", { "aria-live": "polite" });
  function localProblems() {
    const out = [];
    const fieldNames = { title: "title", subtitle: "short description", descriptionHtml: "description", deliveryNote: "delivery note", seoTitle: "SEO title", seoDescription: "SEO description" };
    for (const [k, label] of Object.entries(fieldNames)) if (hasMarker(draft[k])) out.push({ text: `The ${label} still contains a [CONFIRM or [TODO marker.`, section: k.startsWith("seo") ? "seo" : "details" });
    if (draft.specs.some((s) => hasMarker(s.label) || hasMarker(s.value))) out.push({ text: "A specification still contains a [CONFIRM or [TODO marker.", section: "details" });
    if (draft.highlights.some((t) => hasMarker(t.text))) out.push({ text: "A highlight still contains a [CONFIRM or [TODO marker.", section: "details" });
    if (draft.tags.some(hasMarker)) out.push({ text: "A tag still contains a [CONFIRM or [TODO marker.", section: "details" });
    if (draft.content.some((c) => hasMarker(c.title) || hasMarker(c.bodyHtml))) out.push({ text: "An FAQ, in-the-box or accordion entry still contains a [CONFIRM or [TODO marker.", section: "content" });
    if (draft.variants.some((v) => hasMarker(v.title) || hasMarker(v.sku))) out.push({ text: "A variant title or SKU still contains a [CONFIRM or [TODO marker.", section: "variants" });
    if (!draft.variants.length) out.push({ text: "Add at least one variant before publishing.", section: "variants" });
    const noAlt = draft.media.filter((m) => m.kind === "image" && !m.alt.trim()).length;
    if (noAlt) out.push({ text: `${noAlt} image${noAlt === 1 ? " has" : "s have"} no alt text.`, section: "media" });
    return out;
  }
  function renderBanner() {
    // Saved state: the server's list is authoritative. With unsaved edits, show what the draft itself would trip (the server re-checks on save).
    const local = localProblems();
    const probs = (dirty() ? local : [...serverProblems.map(formatPublishProblem), ...local.filter((p) => /alt text/.test(p.text))]).filter((p, i, a) => a.findIndex((q) => q.text === p.text) === i);
    banner.replaceChildren();
    if (!draft.id) return;
    const images = draft.media.filter((m) => m.kind === "image" && m.alt.trim()).length;
    if (!probs.length) {
      if (draft.status === "draft") banner.append(h("div", { class: "callout ok" }, icon("check", 18), h("div", null, h("strong", null, "Ready to publish."), ` No unconfirmed claims. ${images} image${images === 1 ? "" : "s"} with alt text.`), isOwner() && button(dirty() ? "Save and publish" : "Publish", { small: true, onClick: asyncClick(() => { statusSel.value = "active"; return changeStatus(); }) })));
      return;
    }
    banner.append(h("div", { class: draft.status === "active" ? "callout bad" : "callout warn" }, icon("alert", 18), h("div", null,
      h("strong", null, draft.status === "active" ? "This live product has problems." : "Not ready to publish yet."),
      h("ul", null, probs.map((p) => h("li", null, p.text + " ", h("button", { type: "button", class: "lnk", onclick: () => goSection(p.section) }, "Fix")))))));
  }
  const statusSel = h("select", { class: "in sel", id: "pe-status", "aria-describedby": "pe-status-h", onchange: () => changeStatus() }, ["draft", "active", "archived"].map((s) => h("option", { value: s }, cap(s))));
  let changing = false;
  async function changeStatus() {
    if (changing) return;
    changing = true;
    try { await applyStatus(); } finally { changing = false; }
  }
  async function applyStatus() {
    const to = statusSel.value;
    if (!draft.id) { draft.status = to; touch(); return; }
    if (!isOwner()) { statusSel.value = draft.status; toast("Only the owner can change product status.", "error"); return; }
    if (to === draft.status) return;
    if (draft.status === "archived" && to === "active") { statusSel.value = draft.status; toast("Restore it to draft first, then publish.", "error"); return; }
    if (to === "archived" && !(await confirmDialog({ title: "Archive this product?", message: "It will disappear from the store. You can restore it later.", confirmLabel: "Archive", danger: true }))) { statusSel.value = draft.status; return; }
    if (dirty() && !(await save({ stay: true }))) { statusSel.value = draft.status; return; }
    try {
      if (to === "archived") await X.archive(draft.id); else if (draft.status === "archived") await X.restore(draft.id); else await X.status(draft.id, to);
      draft.status = to; serverProblems = []; snapshot = JSON.stringify(draft, replacer);
      toast(to === "active" ? "Published" : to === "archived" ? "Archived" : "Moved to draft");
      renderStatus(); renderActions(); touch();
    } catch (err) {
      statusSel.value = draft.status;
      const probs = err.body && err.body.problems;
      if (err.code === "publish_blocked" || probs) { serverProblems = probs || []; renderBanner(); toast("This product can't be published yet. See the list at the top.", "error"); banner.scrollIntoView({ block: "center" }); }
      else toast(err.message, "error");
    }
  }
  const statusInfo = h("div", { class: "row" });
  function renderStatus() {
    statusSel.value = draft.status;
    statusInfo.replaceChildren(badge(cap(draft.status), STATUS_TONE[draft.status] ?? ""), h("span", { class: "mu" }, draft.status === "active" ? `Visible on ${(state.store && state.store.domain) || "the store"}` : draft.status === "draft" ? "Not visible to customers" : "Hidden from the store"));
    statusSel.disabled = !isOwner() || !draft.id;
    syncDelete();
  }
  // The Delete button follows the status as it changes on the page (it used to stay disabled until a reload).
  let deleteTarget = null;
  function syncDelete() {
    if (!deleteTarget) return;
    const isDraft = draft.status === "draft";
    deleteTarget.disabled = !isDraft;
    deleteTarget.title = isDraft ? "" : draft.status === "archived" ? "Only draft products can be deleted. Set the status to Draft first." : "Only draft products can be deleted. Move it to Draft first.";
  }

  // ---------------------------------------------------------------- inputs
  const text = (key, o = {}) => { const i = h("input", { class: "in", type: "text", value: draft[key], maxlength: o.max, placeholder: o.placeholder, oninput: () => { draft[key] = i.value; o.after && o.after(i.value); touch(); } }); return i; };
  const slugIn = h("input", { class: "in", type: "text", value: draft.slug, maxlength: 80, spellcheck: "false", oninput: () => { slugTouched = true; draft.slug = slugIn.value; touch(); } });
  const titleIn = text("title", { max: 200, after: (v) => { if (!slugTouched) { draft.slug = slugify(v); slugIn.value = draft.slug; } } });
  const subtitleIn = text("subtitle", { max: 300 });
  const collSel = h("select", { class: "in sel", onchange: () => { draft.collectionId = collSel.value; touch(); } }, h("option", { value: "" }, "No category"), collections.map((c) => h("option", { value: c.id }, c.title)));
  collSel.value = draft.collectionId;
  const desc = richEditor({ value: draft.descriptionHtml, label: "Description", required: true, id: "pe-desc", rows: 6, onChange: (v) => { draft.descriptionHtml = v; touch(); } });
  const deliveryIn = h("input", { class: "in", type: "text", value: draft.deliveryNote, maxlength: 300, oninput: () => { draft.deliveryNote = deliveryIn.value; touch(); } });

  // ---------------------------------------------------------------- lists: specs + highlights
  const specsHost = h("div", { class: "pe-list" });
  const hlHost = h("div", { class: "pe-list" });
  let specsSort, hlSort;
  function renderSpecs() {
    specsSort && specsSort.destroy && specsSort.destroy();
    specsHost.replaceChildren(...draft.specs.map((s, i) => h("div", { class: "pe-row", "data-key": s.key },
      h("button", handleAttrs(`Reorder specification ${i + 1}`), icon("drag", 16)),
      h("input", { class: "in", "aria-label": `Specification ${i + 1} name`, placeholder: "e.g. Screen", value: s.label, oninput: (e) => { s.label = e.target.value; touch(); } }),
      h("input", { class: "in", "aria-label": `Specification ${i + 1} value`, placeholder: "e.g. 5-inch IPS", value: s.value, oninput: (e) => { s.value = e.target.value; touch(); } }),
      h("button", { type: "button", class: "b s", "aria-label": `Remove specification ${i + 1}`, onclick: () => { draft.specs.splice(i, 1); renderSpecs(); touch(); } }, icon("trash", 14)))));
    specsSort = sortable(specsHost, { handle: ".drag", onReorder: (f, t) => { draft.specs = moveItem(draft.specs, f, t); renderSpecs(); touch(); } });
  }
  function renderHighlights() {
    hlSort && hlSort.destroy && hlSort.destroy();
    hlHost.replaceChildren(...draft.highlights.map((s, i) => h("div", { class: "pe-row hl", "data-key": s.key },
      h("button", handleAttrs(`Reorder highlight ${i + 1}`), icon("drag", 16)),
      h("input", { class: "in", "aria-label": `Highlight ${i + 1}`, placeholder: "A short, accurate selling point", value: s.text, maxlength: 160, oninput: (e) => { s.text = e.target.value; touch(); } }),
      h("button", { type: "button", class: "b s", "aria-label": `Remove highlight ${i + 1}`, onclick: () => { draft.highlights.splice(i, 1); renderHighlights(); touch(); } }, icon("trash", 14)))));
    hlSort = sortable(hlHost, { handle: ".drag", onReorder: (f, t) => { draft.highlights = moveItem(draft.highlights, f, t); renderHighlights(); touch(); } });
  }

  // ---------------------------------------------------------------- tags + related
  const tagsHost = h("div", { class: "pill-row" });
  const tagIn = h("input", { class: "in", type: "text", id: "pe-tag-in", placeholder: "Add a tag and press Enter", onkeydown: (e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTags(); } }, onblur: () => addTags() });
  function addTags() { const t = parseTags(tagIn.value); if (!t.length) return; draft.tags = parseTags([...draft.tags, ...t].join(",")); tagIn.value = ""; renderTags(); touch(); }
  function renderTags() { tagsHost.replaceChildren(...draft.tags.map((t) => h("span", { class: "bd chip" }, t, h("button", { type: "button", "aria-label": `Remove tag ${t}`, class: "chip-x", onclick: () => { draft.tags = draft.tags.filter((x) => x !== t); renderTags(); touch(); } }, icon("close", 11))))); }
  const relHost = h("div", { class: "pill-row" });
  const relIn = h("input", { class: "in", type: "search", id: "pe-rel-in", placeholder: "Search products to link", autocomplete: "off" });
  const relRes = h("div", { class: "pe-suggest", role: "listbox", "aria-label": "Matching products", hidden: true });
  let relTimer;
  relIn.addEventListener("input", () => { clearTimeout(relTimer); relTimer = setTimeout(async () => {
    const q = relIn.value.trim();
    if (!q) { relRes.hidden = true; return; }
    try {
      const r = await X.search(q);
      const items = (r.items || []).filter((p) => p.id !== draft.id && !draft.related.some((x) => x.id === p.id));
      relRes.replaceChildren(...(items.length ? items.map((p) => h("button", { type: "button", role: "option", class: "pe-sug", onclick: () => { draft.related.push({ id: p.id, title: p.title }); relIn.value = ""; relRes.hidden = true; renderRelated(); touch(); } }, p.title)) : [h("div", { class: "mu pe-sug-n" }, "No matching products")]));
      relRes.hidden = false;
    } catch { relRes.hidden = true; }
  }, 250); });
  relIn.addEventListener("keydown", (e) => { if (e.key === "Escape") relRes.hidden = true; });
  function renderRelated() { relHost.replaceChildren(...draft.related.map((r) => h("span", { class: "bd chip" }, r.title, h("button", { type: "button", "aria-label": `Remove related product ${r.title}`, class: "chip-x", onclick: () => { draft.related = draft.related.filter((x) => x.id !== r.id); renderRelated(); touch(); } }, icon("close", 11))))); }

  // ---------------------------------------------------------------- media
  const mediaGrid = h("div", { class: "pe-media" });
  const mediaDetail = h("div", { class: "pe-mdetail" });
  let mediaSort;
  async function addImage() {
    const m = await pickMedia({ kind: "image" });
    if (!m) return;
    draft.media.push({ id: null, key: uid(), kind: "image", r2Key: m.r2Key, externalUrl: null, url: m.url, alt: m.alt || "", variantId: "" });
    selectedMedia = draft.media.length - 1; renderMedia(); touch();
    if (!draft.media[selectedMedia].alt) { const i = mediaDetail.querySelector("input"); i && i.focus(); }
  }
  async function addVideo() {
    const m = await pickMedia({ kind: "video" });
    if (!m) return;
    const item = { id: null, key: uid(), kind: "video_r2", r2Key: m.r2Key, externalUrl: null, url: "", videoUrl: m.url || "", posterR2Key: null, posterUrl: "", alt: m.alt || "", variantId: "" };
    draft.media.push(item);
    selectedMedia = draft.media.length - 1; renderMedia(); touch();
    makePoster(item, { quiet: true });
  }
  /** Grabs a frame from the video in the browser and uploads it as the video's thumbnail. */
  async function makePoster(m, { quiet = false } = {}) {
    if (!m.videoUrl) { toast("Save the product first, then reopen it to make a thumbnail from the video.", "error"); return; }
    m.posterBusy = true; renderMedia();
    try {
      const a = await makePosterFromVideo(m.videoUrl, { name: m.alt || "video", alt: m.alt || "Video thumbnail" });
      m.posterR2Key = a.r2Key; m.posterUrl = a.url;
      if (!quiet) toast("Thumbnail made from the video.");
      touch();
    } catch (e) {
      toast(e && e.message ? e.message : "Couldn't make a thumbnail.", "error");
    } finally {
      m.posterBusy = false;
      if (draft.media.includes(m)) renderMedia();
    }
  }
  async function choosePoster(m) {
    const a = await pickMedia({ kind: "image" });
    if (!a) return;
    m.posterR2Key = a.r2Key; m.posterUrl = a.url; renderMedia(); touch();
  }
  function addYouTube() {
    const input = h("input", { class: "in", type: "url", placeholder: "https://www.youtube.com/watch?v=…", "aria-label": "YouTube link" });
    const err = h("p", { class: "fld-err", role: "alert", hidden: true }, "That doesn't look like a YouTube link.");
    const mm = modal({ title: "Add a YouTube video", body: h("div", { class: "fld" }, h("label", { class: "lb" }, "YouTube link"), input, err), actions: [button("Cancel", { onClick: () => mm.close() }), button("Add video", { primary: true, onClick: () => {
      const vid = parseYouTubeId(input.value);
      if (!vid) { err.hidden = false; input.setAttribute("aria-invalid", "true"); input.focus(); return; }
      draft.media.push({ id: null, key: uid(), kind: "video_youtube", r2Key: null, externalUrl: `https://www.youtube.com/watch?v=${vid}`, youtubeId: vid, url: youTubeThumb(vid), alt: "", variantId: "" });
      selectedMedia = draft.media.length - 1; mm.close(); renderMedia(); touch();
    } })] });
  }
  function renderMedia() {
    unregister("media"); mediaSort && mediaSort.destroy && mediaSort.destroy();
    if (selectedMedia >= draft.media.length) selectedMedia = Math.max(0, draft.media.length - 1);
    const tiles = draft.media.map((m, i) => {
      const missing = m.kind === "image" && !m.alt.trim();
      return h("div", { class: "pe-mtile" + (i === selectedMedia ? " on" : ""), "data-key": m.key },
        h("button", { type: "button", class: "pe-mbtn", "aria-pressed": String(i === selectedMedia), "aria-label": `${i === 0 ? "Main image. " : ""}${m.kind === "image" ? "Image" : "Video"} ${i + 1}${missing ? ", alt text missing" : ""}. Edit details`, onclick: () => { selectedMedia = i; renderMedia(); } },
          (m.kind === "video_r2" ? m.posterUrl : m.url) ? h("img", { class: "th", src: m.kind === "video_r2" ? m.posterUrl : m.url, alt: "", width: 96, height: 96, loading: "lazy" }) : h("span", { class: "pe-mvid" }, icon("media", 22), m.posterBusy ? "Making thumbnail…" : "Video")),
        h("button", { ...handleAttrs(`Reorder media ${i + 1}`), class: "drag pe-mdrag" }, icon("drag", 14)),
        i === 0 && h("span", { class: "pe-main bd k" }, "Main"),
        m.kind !== "image" && h("span", { class: "pe-kind bd" }, m.kind === "video_youtube" ? "YouTube" : "Video"),
        missing && h("span", { class: "pe-warn", title: "Alt text required" }, icon("alert", 14)));
    });
    mediaGrid.replaceChildren(...tiles, h("button", { type: "button", class: "pe-add", onclick: addImage }, icon("plus", 20), h("span", null, "Add image")));
    mediaSort = sortable(mediaGrid, { items: () => [...mediaGrid.querySelectorAll(".pe-mtile")], handle: ".drag", onReorder: (f, t) => { draft.media = moveItem(draft.media, f, t); selectedMedia = t; renderMedia(); touch(); } });
    const m = draft.media[selectedMedia];
    mediaDetail.replaceChildren();
    if (!m) return;
    const altIn = h("input", { class: "in", type: "text", value: m.alt, maxlength: 300, placeholder: "Describe what the image shows", oninput: () => {
      m.alt = altIn.value;
      const t = mediaGrid.querySelectorAll(".pe-mtile")[selectedMedia];
      if (t) { const w = t.querySelector(".pe-warn"); if (w) w.remove(); if (m.kind === "image" && !m.alt.trim()) t.append(h("span", { class: "pe-warn", title: "Alt text required" }, icon("alert", 14))); }
      touch();
    } });
    const varSel = h("select", { class: "in sel", onchange: () => { m.variantId = varSel.value; touch(); } }, h("option", { value: "" }, "All variants"), draft.variants.filter((v) => v.id).map((v) => h("option", { value: v.id }, v.title || v.sku)));
    varSel.value = m.variantId || "";
    const posterBox = m.kind === "video_r2" ? h("div", { class: "fld pe-poster" },
      h("label", { class: "lb" }, "Thumbnail"),
      h("div", { class: "row", style: "gap:12px;align-items:center;flex-wrap:wrap" },
        m.posterUrl ? h("img", { class: "th", src: m.posterUrl, alt: "", width: 96, height: 96, style: "object-fit:cover;border-radius:8px;border:1px solid var(--line, #ddd)" }) : null,
        button(m.posterBusy ? "Making thumbnail…" : "Use a frame from the video", { small: true, disabled: !!m.posterBusy, onClick: () => makePoster(m) }),
        button(m.posterR2Key ? "Replace with an image" : "Upload or choose an image", { small: true, disabled: !!m.posterBusy, onClick: () => choosePoster(m) })),
      h("p", { class: "hint mu" }, "Shown on the product page before the video plays. Made automatically from the video; replace it any time.")) : null;
    mediaDetail.append(h("div", { class: "pe-mrow" },
      fld(m.kind === "image" ? "Alt text" : "Description", altIn, { path: `media.${selectedMedia}.alt`, req: m.kind === "image", hint: m.kind === "image" ? "Required. Describe the image for people using screen readers." : "Shown to screen readers." }),
      fld("Shown for variant", varSel, { path: `media.${selectedMedia}.variantId` }),
      posterBox,
      h("div", { class: "pe-mact" },
        h("button", { type: "button", class: "b s", disabled: selectedMedia === 0, onclick: () => { draft.media = moveItem(draft.media, selectedMedia, selectedMedia - 1); selectedMedia--; renderMedia(); touch(); } }, "Move earlier"),
        h("button", { type: "button", class: "b s", disabled: selectedMedia === draft.media.length - 1, onclick: () => { draft.media = moveItem(draft.media, selectedMedia, selectedMedia + 1); selectedMedia++; renderMedia(); touch(); } }, "Move later"),
        h("button", { type: "button", class: "b s d", onclick: () => { draft.media.splice(selectedMedia, 1); renderMedia(); touch(); } }, icon("trash", 14), "Remove"))));
  }

  // ---------------------------------------------------------------- supplier and DSers (shared data with the variant options rows)
  const kit = createSupplierKit({ getDraft: () => draft, getSaved: () => saved, suppliers, touch, onGo: () => goSection("supplier"), slots, unregister, isDirty: dirty });
  const supplierUi = kit.section();

  // ---------------------------------------------------------------- digital product: the switch and its files
  const filesUi = digitalSection({
    getDraft: () => draft,
    onSwitch: (on) => { draft.digital = on; showPosted(); renderVariants(); renderActions(); touch(); },
    onGift: (on) => { draft.giftCard = draft.digital = on; showPosted(); renderVariants(); renderActions(); touch(); },
    // Files are saved on their own, so ask the server again what still stands in the way of publishing.
    onFiles: () => X.get(draft.id).then((r) => { serverProblems = (r.publish && r.publish.problems) || []; renderBanner(); }).catch(() => {}),
  });
  /** What is only for a product that is posted: the supplier, and the delivery note. */
  function showPosted() {
    supplierUi.el.hidden = draft.digital;
    deliveryFld.hidden = draft.digital;
    const tab = tabs.querySelector('[data-sec="supplier"]');
    if (tab) tab.hidden = draft.digital;
  }

  // ---------------------------------------------------------------- variants + pricing
  const varHost = h("div", { class: "tbw" });
  const curSeg = h("div", { class: "seg", role: "group", "aria-label": "Show prices in" });
  const varNote = h("p", { class: "pn-note" });
  const varWarn = h("div", { class: "pe-vwarn" });
  const cur = () => currencies.find((c) => c.currency === curCode) || baseCur;
  function priceFor(v, code) {
    const c = currencies.find((x) => x.currency === code);
    if (!c || c.isBase) return { amount: v.baseUsdMinor, mode: "base" };
    const p = v.prices[code];
    if (p && p.mode === "manual") return { amount: p.amountMinor, mode: "manual" };
    const calc = c.rateMicro ? localPrice(v.baseUsdMinor, c.rateMicro, c.step, c.ending) : null;
    return { amount: calc !== null ? calc : p ? p.amountMinor : null, mode: "auto" };
  }
  function marginFor(v, code) {
    const c = currencies.find((x) => x.currency === code) || baseCur;
    const pr = priceFor(v, code);
    if (v.source.unitCostUsdMinor === null || v.source.costSet === false || pr.amount === null) return null; // cost 0 = "cost not set", never a margin
    return marginBp(pr.amount, v.source.unitCostUsdMinor + (v.source.shipCostUsdMinor || 0), c.isBase ? 1000000 : c.rateMicro || 0, { bp: c.feeBp, fixedMinor: c.feeFixed, fxBp: c.isBase ? 0 : c.fxBp });
  }
  const moneyIn = (label, minor, onMinor, o = {}) => {
    const i = h("input", { class: "in pe-money", inputmode: "decimal", "aria-label": label, value: minor === null || minor === undefined ? "" : minorToInput(minor), disabled: o.disabled, placeholder: o.placeholder || "0.00", onchange: () => {
      const blank = i.value.trim() === "";
      const v = blank && o.allowEmpty ? null : parseMoney(i.value);
      if (v === null && !(blank && o.allowEmpty)) { i.classList.add("err"); i.setAttribute("aria-invalid", "true"); return; }
      i.classList.remove("err"); i.removeAttribute("aria-invalid");
      i.value = v === null ? "" : minorToInput(v);
      onMinor(v);
    } });
    return i;
  };
  function renderCurSeg() {
    curSeg.replaceChildren(...currencies.map((c) => h("button", { type: "button", "aria-pressed": String(c.currency === curCode), onclick: () => { curCode = c.currency; renderCurSeg(); renderVariants(); } }, c.currency)));
  }
  function renderVariants() {
    unregister("variants");
    kit.clear("row");
    if (activeVariantDetail && !draft.variants.some((v) => v.key === activeVariantDetail)) activeVariantDetail = null;
    const c = cur(); const isBase = !!c.isBase;
    if (!draft.variants.length) { varHost.replaceChildren(h("div", { class: "empty" }, h("strong", null, "No variants yet"), h("p", { class: "mu" }, "A product needs at least one variant (a SKU with a price) before it can be published."))); varWarn.replaceChildren(); varNote.textContent = ""; return; }
    const rows = draft.variants.flatMap((v, i) => {
      const pr = priceFor(v, c.currency);
      const marginCell = h("b", { class: "pe-mg" });
      const priceCell = h("td", { class: "r", "data-label": `Price (${c.currency})` });
      const refresh = () => {
        const m = marginDisplay(marginFor(v, c.currency), floorBp);
        marginCell.textContent = m.text; marginCell.style.color = marginColor(m.tone);
        const p = priceFor(v, c.currency);
        if (!isBase) { const inp = priceCell.querySelector("input"); if (inp && p.mode !== "manual") inp.value = p.amount === null ? "" : minorToInput(p.amount); }
        varWarnRender();
      };
      const title = h("input", { class: "in", "aria-label": `Variant ${i + 1} name`, value: v.title, maxlength: 120, placeholder: "e.g. White · 128 GB", oninput: (e) => { v.title = e.target.value; touch(); supplierUi.refresh(); } });
      const skuWarn = dsersSkuWarning({ sentAt: v.source.dsersSentAt, savedSku: (saved.variants.find((x) => x.id && x.id === v.id) || {}).sku });
      const sku = h("input", { class: "in pe-sku", "aria-label": `Variant ${i + 1} SKU`, value: v.sku, maxlength: 64, spellcheck: "false", oninput: (e) => { v.sku = e.target.value; skuWarn.update(v.sku); touch(); supplierUi.refresh(); } });
      const base = moneyIn(`Variant ${i + 1} base price in ${BASE}`, v.baseUsdMinor, (m) => { v.baseUsdMinor = m; refresh(); touch(); });
      const cost = moneyIn(`Variant ${i + 1} unit cost in ${BASE}`, v.source.unitCostUsdMinor, (m) => { v.source.unitCostUsdMinor = m; refresh(); touch(); }, { allowEmpty: true, placeholder: "Not set" });
      const wrapCell = (path, control, aliases = []) => {
        const msg = h("p", { class: "fld-err", role: "alert", hidden: true, id: `v${i}-${path.split(".").pop()}-e` });
        const w = h("div", { class: "pe-cell" }, control, msg);
        for (const p of [path, ...aliases]) slots.set(p, { control, msg, wrap: w });
        return w;
      };
      const cells = [];
      cells.push(h("td", { "data-label": "Variant" }, wrapCell(`variants.${i}.title`, title)));
      cells.push(h("td", { "data-label": "SKU" }, wrapCell(`variants.${i}.sku`, sku), skuWarn.el));
      skuWarn.update(v.sku);
      if (!draft.digital) cells.push(h("td", { class: "r", "data-label": `Cost (${BASE})` }, wrapCell(`variants.${i}.cost`, cost, [`variants.${i}.source.unitCostUsdMinor`])));
      if (isBase) cells.push(h("td", { class: "r", "data-label": `Price (${BASE})` }, wrapCell(`variants.${i}.basePrice`, base, [`variants.${i}.basePriceUsdMinor`])));
      else {
        const manual = pr.mode === "manual";
        const inp = moneyIn(`Variant ${i + 1} price in ${c.currency}`, pr.amount, (m) => { v.prices[c.currency] = { amountMinor: m, mode: "manual" }; refresh(); touch(); }, { disabled: !manual });
        priceCell.append(h("div", { class: "pe-price" }, h("span", { class: "pe-sym mu" }, c.symbol), inp));
        cells.push(priceCell);
        const modeBtn = h("button", { type: "button", class: `bd pe-mode ${manual ? "y" : "bl"}`, "aria-label": `Variant ${i + 1} ${c.currency} price mode: ${manual ? "manual" : "automatic"}. Activate to switch.`, title: manual ? "Manual prices stay put when exchange rates change. Click to go back to automatic." : "Automatic: follows the exchange rate. Click to set the price by hand.", onclick: () => {
          if (manual) v.prices[c.currency] = { amountMinor: null, mode: "auto" }; else v.prices[c.currency] = { amountMinor: priceFor(v, c.currency).amount ?? v.baseUsdMinor, mode: "manual" };
          renderVariants(); touch();
        } }, manual ? "Manual" : "Auto");
        cells.push(h("td", { "data-label": "Mode" }, modeBtn));
      }
      if (!draft.digital) cells.push(h("td", { class: "r", "data-label": "Margin" }, marginCell));
      cells.push(h("td", { class: "r", "data-label": "In stock" }, draft.digital ? stockSwitch(v, i) : stockCell(v, i)));
      cells.push(h("td", { class: "r pe-vact", "data-label": "" },
        h("button", { type: "button", class: "b s", "aria-expanded": String(activeVariantDetail === v.key), "aria-controls": `vd-${v.key}`, "aria-label": draft.digital ? `Variant ${i + 1} options` : `Variant ${i + 1} options: option names, supplier, cost and stock details`, title: draft.digital ? "Options" : "Options and supplier", onclick: () => { activeVariantDetail = activeVariantDetail === v.key ? null : v.key; renderVariants(); } }, icon("edit", 14))));
      const out = [h("tr", { class: "pe-vr" }, cells)];
      queueMicrotask(refresh);
      if (activeVariantDetail === v.key) {
        const o = (k, label, ph) => fld(label, h("input", { class: "in", value: v[k], maxlength: 60, placeholder: ph, oninput: (e) => { v[k] = e.target.value; touch(); } }));
        const urlIn = kit.urlInput(v, i);
        const urlErr = h("p", { class: "fld-err", role: "alert", hidden: true });
        kit.watch(urlErr, () => { const p = urlProblem(v.source.supplierUrl); urlErr.hidden = !p; urlErr.textContent = p || ""; if (p) urlIn.setAttribute("aria-invalid", "true"); else urlIn.removeAttribute("aria-invalid"); }, "row");
        const ship = moneyIn(`Variant ${i + 1} shipping cost in ${BASE}`, v.source.shipCostUsdMinor, (m) => { v.source.shipCostUsdMinor = m ?? 0; refresh(); touch(); }, { allowEmpty: true, placeholder: "0.00" });
        const remove = button("Remove this variant", { small: true, danger: true, icon: "trash", onClick: async () => {
          if (v.id && !(await confirmDialog({ title: "Remove this variant?", message: `${v.title || v.sku} is deleted when you save. Variants that orders already include can't be deleted: mark them out of stock instead.`, confirmLabel: "Remove", danger: true }))) return;
          draft.variants.splice(i, 1); renderVariants(); supplierUi.render(); touch();
        } });
        out.push(h("tr", { class: "pe-vd", id: `vd-${v.key}` }, h("td", { colspan: 99 }, h("div", { class: "pe-vgrid" },
          o("option1Name", "Option 1 name", "e.g. Colour"), o("option1Value", "Option 1 value", "e.g. White"), o("option2Name", "Option 2 name", "e.g. Storage"), o("option2Value", "Option 2 value", "e.g. 128 GB"),
          ...(draft.digital ? [] : [fld("Supplier", kit.supplierSelect(v, i)), fld("Supplier SKU", kit.skuInput(v, i), { hint: "The code the supplier tool needs to match this variant." }),
          h("div", { class: "fld" }, h("label", { class: "lb", for: (urlIn.id ||= `pe-${uid()}`) }, "Supplier product link"), urlIn, urlErr),
          fld(`Shipping cost (${BASE})`, ship, { note: "Added to cost for margin" }), ...stockDetails(v, i)])),
        draft.digital ? null : kit.statusLine(v), h("div", { class: "pe-vdact" },
          isBase ? null : fld(`Base price (${BASE})`, base, { hint: "Every other currency is worked out from this." }), remove))));
      }
      return out;
    });
    const heads = ["Variant", "SKU", ...(draft.digital ? [] : [`Cost (${BASE})`]), `Price (${c.currency})`, ...(isBase ? [] : ["Mode"]), ...(draft.digital ? [] : ["Margin"]), "In stock", ""];
    const head = h("tr", null, heads.map((t) => h("th", { scope: "col", class: /^(Cost|Price|Margin|In stock)/.test(t) ? "r" : "" }, t)));
    varHost.replaceChildren(h("table", { class: "tb pe-vt" }, h("thead", null, head), h("tbody", null, rows)));
    varNote.textContent = isBase
      ? `Prices in ${BASE} are the base prices that every other currency is worked out from. Other currencies follow the exchange rates and rounding rules on the Pricing page unless set to Manual.`
      : `Auto prices follow the ${c.currency} rate and rounding rule and are recalculated when you save. Manual prices stay put when exchange rates change. The base price (${BASE}) is under each variant's options.`;
    varWarnRender();
  }
  const stockSwitch = (v, i) => h("span", { class: "pe-sw" }, named(toggle(v.inStock, (on) => { v.inStock = on; touch(); }), `${v.title || v.sku || "Variant"} in stock`), h("span", { class: "sr-only" }, `Variant ${i + 1} in stock`));
  /** A number when it is counted, the switch when it is not. */
  function stockCell(v, i) {
    const sw = stockSwitch(v, i);
    const msg = h("p", { class: "fld-err", role: "alert", hidden: true, id: `v${i}-stockCount-e` });
    const owed = h("small", { class: "mu" });
    const show = () => { sw.hidden = v.stockCount !== null; owed.textContent = owedText(v); };
    const n = h("input", { class: "in", inputmode: "numeric", autocomplete: "off", placeholder: "Count", "aria-label": `Variant ${i + 1}: how many are in stock. Empty is not counted`, value: countText(v.stockCount), oninput: () => {
      const base = (saved.variants.find((x) => x.id && x.id === v.id) || {}).stockCount ?? null;
      const p = parseCount(n.value, base);
      msg.hidden = !p.error; msg.textContent = p.error || "";
      if (p.error) { n.setAttribute("aria-invalid", "true"); return; }
      n.removeAttribute("aria-invalid");
      v.stockCount = n.value === countText(base) ? base : p.value;
      show(); touch();
    }, onblur: () => { if (!msg.hidden) { n.value = countText(v.stockCount); n.removeAttribute("aria-invalid"); msg.hidden = true; } } });
    const wrap = h("div", { class: "pe-cell" }, h("div", { class: "pe-stk" }, n, sw), owed, msg);
    slots.set(`variants.${i}.stockCount`, { control: n, msg, wrap });
    show();
    return wrap;
  }
  /** Under a variant's options: keep selling, its own low number, and the history. */
  function stockDetails(v, i) {
    const low = h("input", { class: "in", inputmode: "numeric", autocomplete: "off", value: countText(v.stockLowAt), placeholder: "As the store", onchange: () => { const p = parseCount(low.value); if (p.error || p.value > 1000) { low.value = countText(v.stockLowAt); return; } v.stockLowAt = p.value; touch(); } });
    return [
      h("div", { class: "fld" }, h("span", { class: "lb" }, "When the count is 0"), h("label", { class: "ck" }, h("input", { type: "checkbox", checked: v.stockBackorder, onchange: (e) => { v.stockBackorder = e.target.checked; touch(); } }), h("span", null, "Keep selling"))),
      fld("Low from", low, { path: `variants.${i}.stockLowAt` }),
      v.id ? h("div", { class: "fld" }, h("span", { class: "lb" }, "Stock"), h("div", null, button("Stock history", { small: true, onClick: () => historyModal(v.id, v.title && v.title !== "Default" ? `${draft.title}, ${v.title}` : draft.title) }))) : null];
  }
  function varWarnRender() {
    const low = draft.variants.filter((v) => { const b = marginFor(v, curCode); return b !== null && b < floorBp; });
    varWarn.replaceChildren(...(low.length ? [h("div", { class: "callout bad" }, icon("alert", 16), h("span", null, h("b", null, `${low.map((v) => v.title || v.sku).join(", ")} ${low.length === 1 ? "is" : "are"} below the ${floorBp / 100}% margin floor.`), " It can still be published; you will see a warning."))] : []));
  }
  async function saveVariant(d, b) {
    const now = variantFields(d);
    const body = stockRules(Object.fromEntries(changedKeys(now, variantFields(b), VARIANT_FIELDS).map((k) => [k, now[k]])), b.stockSeq, draft.digital);
    if (!Object.keys(body).length) return; // the counts of a product that became digital are gone already
    try {
      const r = await X.patchVariant(d.id, body);
      if (r && r.variant) d.stockSeq = r.variant.stockSeq;
    } catch (err) {
      if (err.code === "stock_changed") { // what the other person set is what this one has now seen, so saving again is on purpose
        b.stockCount = err.body.stockCount; b.stockSeq = err.body.stockSeq;
        err.message = `Somebody else set the count of ${d.title && d.title !== "Default" ? d.title : "this product"} to ${countText(b.stockCount) || "not counted"}. Save again to use your number.`;
      }
      throw err;
    }
  }
  function addVariant() {
    const n = draft.variants.length + 1;
    draft.variants.push({ id: null, key: uid(), sku: "", title: n === 1 ? "Default" : "", option1Name: "", option1Value: "", option2Name: "", option2Value: "", baseUsdMinor: 0, inStock: true, stockCount: null, stockSeq: 0, stockBackorder: false, stockLowAt: null, prices: {}, source: emptySource(suppliers[0] && !draft.digital ? suppliers[0].id : "") });
    renderVariants(); supplierUi.render(); touch();
    const row = varHost.querySelectorAll(".pe-vr")[draft.variants.length - 1];
    const first = row && row.querySelector("input");
    first && first.focus();
  }

  // ---------------------------------------------------------------- content (FAQ / in the box / accordion)
  const contentHost = h("div");
  const contentSeg = h("div", { class: "seg", role: "group", "aria-label": "Content type" });
  const CK = { faq: { label: "FAQ", t: "Question", b: "Answer", add: "Add question" }, in_box: { label: "In the box", t: "Item", b: "Note", add: "Add item" }, accordion: { label: "Accordions", t: "Heading", b: "Text", add: "Add section" } };
  let contentSort;
  function renderContent() {
    unregister("content"); contentSort && contentSort.destroy && contentSort.destroy();
    const k = CK[contentKind];
    contentSeg.replaceChildren(...Object.entries(CK).map(([cid, v]) => h("button", { type: "button", "aria-pressed": String(cid === contentKind), onclick: () => { contentKind = cid; renderContent(); } }, v.label, h("span", { class: "tab-n" }, ` ${draft.content.filter((c) => c.kind === cid).length}`))));
    const list = h("div", { class: "pe-clist" });
    const mine = draft.content.filter((c) => c.kind === contentKind);
    mine.forEach((c, n) => {
      const idx = draft.content.indexOf(c);
      const t = h("input", { class: "in", value: c.title, maxlength: 200, oninput: (e) => { c.title = e.target.value; touch(); } });
      list.append(h("div", { class: "pe-centry", "data-key": c.key },
        h("div", { class: "pe-chead" }, h("button", handleAttrs(`Reorder ${k.t.toLowerCase()} ${n + 1}`), icon("drag", 16)), h("b", null, `${k.t} ${n + 1}`), h("span", { class: "grow" }), h("button", { type: "button", class: "b s", "aria-label": `Remove ${k.t.toLowerCase()} ${n + 1}`, onclick: () => { draft.content.splice(draft.content.indexOf(c), 1); renderContent(); touch(); } }, icon("trash", 14))),
        fld(k.t, t, { path: `content.${idx}.title` }),
        richEditor({ value: c.bodyHtml, label: k.b, id: `ce-${c.key}`, rows: 3, onChange: (v) => { c.bodyHtml = v; touch(); } })));
    });
    contentHost.replaceChildren(contentSeg, mine.length ? list : h("p", { class: "mu pe-cempty" }, `No ${k.label.toLowerCase()} entries yet.`), h("div", null, button(k.add, { icon: "plus", onClick: () => {
      const c = { id: null, key: uid(), kind: contentKind, title: "", bodyHtml: "" };
      draft.content.push(c); renderContent(); touch();
      const el = contentHost.querySelector(`[data-key="${c.key}"] input`); el && el.focus();
    } })));
    contentSort = sortable(list, { items: () => [...list.children], handle: ".drag", onReorder: (f, t) => {
      const idxs = draft.content.map((c, i) => (c.kind === contentKind ? i : -1)).filter((i) => i >= 0);
      const moved = moveItem(idxs.map((i) => draft.content[i]), f, t);
      idxs.forEach((di, j) => { draft.content[di] = moved[j]; });
      renderContent(); touch();
    } });
  }

  // ---------------------------------------------------------------- SEO + preview
  const seoTitleIn = h("input", { class: "in", value: draft.seoTitle, maxlength: 120, placeholder: "Defaults to the product title", oninput: () => { draft.seoTitle = seoTitleIn.value; touch(); } });
  const seoDescIn = h("textarea", { class: "in ta", rows: 3, maxlength: 400, placeholder: "Defaults to the short description", oninput: () => { draft.seoDescription = seoDescIn.value; touch(); } }, draft.seoDescription);
  const seoTitleCount = h("p", { class: "pe-count", "aria-live": "polite" });
  const seoDescCount = h("p", { class: "pe-count", "aria-live": "polite" });
  const searchPrev = h("div", { class: "pe-serp" });
  const searchPrev2 = h("div", { class: "pe-serp", "aria-hidden": "true" });
  function renderSearch() {
    for (const [el, val, range] of [[seoTitleCount, draft.seoTitle || draft.title, SEO_TITLE_RANGE], [seoDescCount, draft.seoDescription || draft.subtitle, SEO_DESC_RANGE]]) {
      const s = seoLength(val, range);
      el.className = `pe-count ${s.tone}`; el.textContent = `${s.count} characters. ${s.hint}.`;
    }
    const domain = (state.store && state.store.domain) || "your-store";
    const title = (draft.seoTitle || draft.title || "Product title").slice(0, 70);
    const d = (draft.seoDescription || draft.subtitle || htmlToText(draft.descriptionHtml) || "Description").slice(0, 170);
    for (const el of [searchPrev, searchPrev2]) el.replaceChildren(h("span", { class: "pe-serp-u" }, `${domain} › products › ${draft.slug || "product"}`), h("b", { class: "pe-serp-t" }, title), h("span", { class: "pe-serp-d" }, d));
  }

  // ---------------------------------------------------------------- saving
  // One save at a time: a second press waits for the first instead of creating the same variant or picture twice.
  let saving = null;
  function save(o) { saving ||= saveNow(o).finally(() => { saving = null; }); return saving; }
  async function saveNow(opts = {}) {
    setErrors({});
    const problems = { ...validateProduct({ ...draft, variants: draft.variants, media: draft.media }), ...supplierProblems(draft.variants) };
    if (Object.keys(problems).length) {
      setErrors(problems);
      toast("Fix the highlighted fields, then save.", "error");
      return false;
    }
    if (layout && layout.isDirty()) {
      const lp = layout.problems();
      if (lp.length) { toast(`Page layout: ${lp[0]}`, "error"); goSection("layout"); return false; }
    }
    saveBtn.disabled = true;
    const wasNew = !draft.id;
    try {
      let pid = draft.id;
      if (!pid) {
        const r = await X.create(productBody(draft));
        pid = (r.product && r.product.id) || r.id;
        if (!pid) throw new Error("The server did not return the new product's id.");
        draft.id = pid;
        saved = { product: productBody(draft), variants: [], media: [], content: [] };
      } else {
        const body = productBody(draft);
        const patch = {};
        for (const k of Object.keys(body)) if (JSON.stringify(body[k]) !== JSON.stringify(saved.product[k])) patch[k] = body[k];
        if (Object.keys(patch).length) await X.update(pid, patch);
        saved.product = body;
      }
      // Variants: removals, edits, additions, order, then the price modes and the cost (source) of each.
      const baseVar = new Map(saved.variants.map((v) => [v.id, clone({ prices: v.prices, source: v.source })]));
      await syncList({
        base: saved.variants, draft: draft.variants,
        changed: (a, b) => changedKeys(variantFields(b), variantFields(a), VARIANT_FIELDS).length > 0,
        remove: (b) => X.delVariant(b.id),
        update: (d, b) => saveVariant(d, b),
        create: async (d) => { const r = await X.addVariant(pid, stockRules(variantFields(d), undefined, draft.digital)); return (r.variant || r).id; },
        reorder: (ids) => X.reorderVariants(pid, ids),
      });
      const matrix = draft.variants.filter((v) => { const b = baseVar.get(v.id); return pricesChanged(v, b || { prices: {} }, currencies) && priceModeBody(v, currencies).length; }).map((v) => ({ variantId: v.id, prices: priceModeBody(v, currencies) }));
      for (let i = 0; i < matrix.length; i += 20) await X.putPrices(pid, matrix.slice(i, i + 20));
      // Sources (supplier, link, supplier SKU, cost, DSers product id, Mapped): one PATCH per changed source, or a POST for a variant that has none.
      // The POST is strict (no DSers fields), so a DSers product id typed for a brand new source follows in a PATCH. Mapped cannot be true for a never-sent source (the API says 409 not_sent).
      for (const [i, v] of draft.variants.entries()) {
        const b = baseVar.get(v.id);
        if (!hasSource(v) || (draft.digital && !v.source.id)) continue; // a file has no supplier
        if (!v.source.supplierId) throw Object.assign(new Error("Choose a supplier to save the supplier link, supplier SKU or cost."), { issues: [`supplier.${i}.supplierId: Choose a supplier first.`] });
        try {
          if (v.source.id) { if (!b || sourceChanged(v, b)) await X.patchSource(v.source.id, sourcePatchBody(v, b)); }
          else {
            v.source.id = (await X.addSource(v.id, sourceCreateBody(v))).id;
            const after = sourceAfterCreate(v);
            if (after) await X.patchSource(v.source.id, after);
          }
        } catch (err) {
          err.issues = sourceIssues(err, i);
          if (err.code === "not_sent") err.message = "That variant has not been sent to DSers yet, so it cannot be marked as mapped. Send it first (DSers, Products).";
          throw err;
        }
      }
      await syncList({
        base: saved.media, draft: draft.media,
        changed: (a, b) => a.alt.trim() !== b.alt.trim() || (a.variantId || "") !== (b.variantId || "") || (a.posterR2Key || "") !== (b.posterR2Key || ""),
        remove: (b) => X.delMedia(pid, b.id),
        update: (d) => X.patchMedia(pid, d.id, { altText: d.alt.trim(), variantId: d.variantId || null, ...(d.kind === "video_r2" ? { posterR2Key: d.posterR2Key || null } : {}) }),
        create: async (d) => (await X.addMedia(pid, mediaAdd(d))).id,
        reorder: (ids) => X.reorderMedia(pid, ids),
      });
      for (const kind of Object.keys(CONTENT_KEYS)) {
        const bk = saved.content.filter((c) => c.kind === kind);
        try {
          await syncList({
            base: bk, draft: draft.content.filter((c) => c.kind === kind),
            changed: (a, b) => a.title.trim() !== b.title.trim() || a.bodyHtml !== b.bodyHtml,
            remove: (b) => X.delContent(pid, b.id),
            update: (d) => X.patchContent(pid, d.id, { title: d.title.trim(), bodyHtml: d.bodyHtml }),
            create: async (d) => (await X.addContent(pid, { kind, title: d.title.trim(), bodyHtml: d.bodyHtml })).id,
            reorder: (ids) => X.reorderContent(pid, kind, ids),
          });
        } finally { saved.content = [...saved.content.filter((c) => c.kind !== kind), ...bk]; }
      }
      // The page layout is published with the product (it is part of the same page).
      if (layout) {
        if (layout.isDirty()) await layout.save();
        layout.retarget(draft.slug);
      }
      // Reload the authoritative state (prices recomputed on the server, publish problems refreshed).
      const fresh = normFull(await X.get(pid));
      draft = fresh; slugTouched = true; serverProblems = fresh.problems; snapshot = JSON.stringify(draft, replacer); saved = makeSaved(draft);
      pending.delete(id || "new");
      toast("Saved");
      if (wasNew) { navigate(`/products/${enc(pid)}`); return true; }
      rebuild();
      return true;
    } catch (err) {
      const issues = mapIssues(err.issues);
      if (err.status === 422 && err.body && Array.isArray(err.body.problems)) { setErrors({ _rest: err.body.problems.map((x) => formatPublishProblem(x).text) }); toast(err.message || "This product can't contain unconfirmed claims while it is live.", "error"); }
      else if (Object.keys(issues).length) { setErrors(issues); toast("The server rejected some fields.", "error"); }
      else if (err.status === 409) toast(err.message || "That SKU or web address is already used.", "error");
      else if (err.status === 403) toast("Only the owner can do that.", "error");
      else toast(err.message || "Couldn't save.", "error");
      return false;
    } finally { if (!opts.stay) touch(); saveBtn.disabled = !dirty() && !!draft.id; }
  }

  // ---------------------------------------------------------------- header actions
  function renderActions() {
    if (!draft.id) { ctx.setActions([]); return; }
    const slug = draft.slug;
    ctx.setActions([
      badge(cap(draft.status), STATUS_TONE[draft.status] ?? ""),
      ...[!draft.digital && usesDsers() && dsersSummaryBadge(draft.dsers || countsFromVariants(draft.variants, suppliers))].filter(Boolean).map((el) => { el.classList.add("pe-hd-x"); return el; }), // hidden on phones: the Supplier and DSers card carries both
      draft.status === "active" && h("a", { class: "b", href: `${storefrontBase(state)}/products/${enc(slug)}`, target: "_blank", rel: "noopener", title: "Open on the store" }, icon("eye", 16), "View on store"),
      draft.status !== "active" && button("Preview", { icon: "eye", onClick: () => previewDialog({
        title: `Preview: ${draft.title}`, frameTitle: `Preview of ${draft.title}`, body: () => ({ path: `/products/${enc(slug)}`, draft: true }),
        note: dirty() ? "This shows the last saved version. Save to see your latest edits. Only you can see it." : "Only you can see this. Customers cannot until you publish the product.",
        missing: "There is nothing to show yet: add a variant with a price, save, and open the preview again.",
      }) }),
      !draft.digital && usesDsers() && openInDsers(slug, { class: "pe-hd-x" }),
      button("Duplicate", { disabled: !isOwner(), title: isOwner() ? undefined : "Only the owner can duplicate products", onClick: async () => {
        if (dirty() && !(await confirmDialog({ title: "Duplicate without your unsaved changes?", message: "The copy is made from the saved version.", confirmLabel: "Duplicate" }))) return;
        try { const r = await X.duplicate(draft.id); const nid = (r.product && r.product.id) || r.id; toast("Duplicated as a draft"); pending.delete(id); navigate(`/products/${enc(nid)}`); } catch (err) { toast(err.message, "error"); }
      } }),
      draft.status === "archived"
        ? button("Restore", { disabled: !isOwner(), title: isOwner() ? undefined : "Only the owner can change status", onClick: () => { statusSel.value = "draft"; statusSel.dispatchEvent(new Event("change")); } })
        : button("Archive", { danger: true, disabled: !isOwner(), title: isOwner() ? undefined : "Only the owner can change status", onClick: () => { statusSel.value = "archived"; statusSel.dispatchEvent(new Event("change")); } }),
    ]);
  }

  // ---------------------------------------------------------------- layout
  const tabs = h("div", { class: "tabs", role: "navigation", "aria-label": "Product sections" }, SECTIONS.map(([sid, label]) => h("a", { class: "tab" + (sid === "details" ? " on" : ""), href: `#pe-${sid}`, "data-sec": sid, onclick: (e) => {
    e.preventDefault();
    goSection(sid);
  } }, label)));
  function goSection(sid) {
    const el = root.querySelector(`#pe-${sid}`);
    if (el) { el.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); el.setAttribute("tabindex", "-1"); el.focus({ preventScroll: true }); }
    tabs.querySelectorAll(".tab").forEach((t) => { t.classList.toggle("on", t.dataset.sec === sid); if (t.dataset.sec === sid) t.setAttribute("aria-current", "true"); else t.removeAttribute("aria-current"); });
  }
  const sec = (sid, title, ...children) => h("section", { class: "pn pe-sec", id: `pe-${sid}`, "aria-labelledby": `pe-${sid}-h` }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: `pe-${sid}-h` }, title)), ...children);
  const deliveryFld = fld("Delivery note", deliveryIn, { path: "deliveryNote", note: "Shown to customers", hint: "Only for this product. It is added to the Shipping & tracking section of its page, after the shared shipping text. The delivery line under Add to cart is the same for every product: edit it in Page layout below, or Content > Policy copy." });
  const left = h("div", { class: "pe-col" });
  const right = h("div", { class: "pe-col" });
  function rebuild() {
    // Re-render everything from `draft` (after a save reload).
    titleIn.value = draft.title; subtitleIn.value = draft.subtitle; slugIn.value = draft.slug; collSel.value = draft.collectionId; deliveryIn.value = draft.deliveryNote; seoTitleIn.value = draft.seoTitle; seoDescIn.value = draft.seoDescription;
    desc.rte.set(draft.descriptionHtml);
    renderSpecs(); renderHighlights(); renderTags(); renderRelated(); renderMedia(); renderCurSeg(); renderVariants(); renderContent(); renderStatus(); renderActions(); supplierUi.render(); filesUi.render(); showPosted(); touch();
  }
  const descMsg = h("p", { class: "fld-err", role: "alert", hidden: true, id: "pe-desc-e" });
  desc.append(descMsg);
  slots.set("descriptionHtml", { control: desc.querySelector(".rte-area") || desc, msg: descMsg, wrap: desc });
  left.append(
    sec("details", "Details",
      fld("Title", titleIn, { path: "title", req: true }),
      fld("Short description", subtitleIn, { path: "subtitle", note: "Shown under the title" }),
      h("div", { class: "grid2" }, fld("Web address", slugIn, { path: "slug", req: true, hint: "The last part of the product's address: /products/…" }), fld("Category", collSel, { path: "collectionId", hint: h("span", null, "Add or edit categories in ", h("a", { href: "#/products/categories" }, "Categories"), ".") })),
      desc,
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Highlights"), hlHost, h("div", null, button("Add highlight", { small: true, icon: "plus", onClick: () => { draft.highlights.push({ key: uid(), text: "" }); renderHighlights(); touch(); const el = hlHost.querySelector(".pe-row:last-child input"); el && el.focus(); } })), h("p", { class: "hint mu" }, "Short, accurate points shown near the buy button. No claims you haven't verified.")),
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Specifications"), specsHost, h("div", null, button("Add specification", { small: true, icon: "plus", onClick: () => { draft.specs.push({ key: uid(), label: "", value: "" }); renderSpecs(); touch(); const el = specsHost.querySelector(".pe-row:last-child input"); el && el.focus(); } }))),
      deliveryFld),
    sec("media", "Media",
      mediaGrid,
      h("div", { class: "pe-mtools" }, button("Choose video", { small: true, icon: "media", onClick: addVideo }), button("YouTube link", { small: true, onClick: addYouTube })),
      mediaDetail,
      h("p", { class: "pn-note" }, "Every image needs alt text. Drag the handle to reorder, or focus it and use the arrow keys. The first image is the main image.")),
    h("section", { class: "pn flush pe-sec", id: "pe-variants", "aria-labelledby": "pe-variants-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "pe-variants-h" }, "Variants and pricing"), h("div", { class: "row" }, currencies.length > 1 ? curSeg : null, button("Add variant", { small: true, icon: "plus", onClick: addVariant }))),
      varHost, varWarn, varNote),
    sec("files", "Digital product", filesUi.el),
    supplierUi.el,
    sec("content", "FAQ and extras", h("p", { class: "mu" }, "Questions, what is in the box, and accordions. They are shown on the product page; where they sit, and their headings, are set in Page layout. Leave a type empty to hide it."), contentHost),
    sec("seo", "SEO",
      fld("SEO title", seoTitleIn, { path: "seoTitle", note: "Optional" }), seoTitleCount,
      fld("SEO description", seoDescIn, { path: "seoDescription", note: "Optional" }), seoDescCount,
      h("div", { class: "fld" }, h("span", { class: "lb" }, "Search result preview"), searchPrev)));
  const relatedBox = h("div", { class: "fld pe-rel" }, h("label", { class: "lb", for: "pe-rel-in" }, "Related products"), relIn, relRes, relHost);
  const tagBox = h("div", { class: "fld" }, h("label", { class: "lb", for: "pe-tag-in" }, "Tags"), tagsHost, tagIn);
  // Themes with product colours: the choice is kept as the tag "colour:<value>".
  const colourBox = h("div", { hidden: true });
  loadThemeSections().then(() => {
    const list = productColours();
    if (!list.length) return;
    const isColour = (t) => /^\s*colou?r\s*:/i.test(t);
    const now = (draft.tags.find(isColour) || "").replace(/^[^:]*:\s*/, "").trim().toLowerCase();
    colourBox.append(field("Colour in this theme", select([{ value: "", label: "Automatic" }, ...list], list.some((c) => c.value === now) ? now : "", (ev) => {
      draft.tags = [...draft.tags.filter((t) => !isColour(t)), ...(ev.target.value ? [`colour:${ev.target.value}`] : [])]; renderTags(); touch();
    }), { hint: "The colour behind the product on cards and at the top of its page." }));
    colourBox.hidden = false;
  });
  const deleteBtn = draft.id ? button("Delete product", { danger: true, icon: "trash", disabled: draft.status !== "draft", title: draft.status === "draft" ? undefined : "Only draft products can be deleted. Archive it instead.", onClick: async () => {
    if (!(await confirmDialog({ title: "Delete this product?", message: "This permanently deletes the product, its variants and media links. It can't be undone. Products with orders can't be deleted.", confirmLabel: "Delete product", danger: true }))) return;
    try { await X.remove(draft.id); pending.delete(id); toast("Deleted"); snapshot = JSON.stringify(draft, replacer); navigate("/products"); } catch (err) { toast(err.status === 409 ? "This product has orders, or isn't a draft, so it can't be deleted. Archive it instead." : err.message, "error"); }
  } }) : null;
  deleteTarget = deleteBtn;
  // Page layout: the same builder as Content > Product pages (shared code), shown for this one product. It is saved with the product.
  const layoutHost = h("div", { class: "pe-layout-body" });
  const layoutSec = h("section", { class: "pe-sec pe-layout", id: "pe-layout", "aria-labelledby": "pe-layout-h" },
    h("div", { class: "pn-h" }, h("div", null, h("h2", { class: "ph2", id: "pe-layout-h" }, "Page layout"), h("p", { class: "mu hint" }, "The order of the sections below the gallery and buy box, their headings and extra blocks. The same editor is in Online store, Design; either one changes this page. Saved with the product.")), h("a", { class: "b s", href: "#/store/design?page=product" + (draft.id ? `&item=${enc(draft.slug)}` : ""), title: "Open the same editor in the Content screen" }, "Open in Design")),
    layoutHost);
  if (!draft.id) layoutHost.append(h("p", { class: "mu pn" }, "Save the product first, then arrange its page here."));
  else {
    const mountEl = h("div");
    layoutHost.append(mountEl);
    mountPageLayouts(mountEl, { ctx, state, setActions: () => {}, setDirty: () => {}, goToTab: () => {}, isCurrent: () => root.isConnected, jump: (sid) => goSection(sid) }, "product", {
      item: { id: draft.id, slug: draft.slug, title: draft.title, status: draft.status },
      quiet: true,
      onChange: () => touch(),
      restore: savedPending && savedPending.layout,
    }).then((hd) => { layout = hd; touch(); }).catch((err) => mountEl.append(errorBox(err)));
  }
  right.append(...[
    h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Status"), statusInfo, h("div", { class: "fld" }, h("label", { class: "lb sr-only", for: "pe-status" }, "Status"), statusSel, h("p", { class: "hint mu", id: "pe-status-h" }, isOwner() ? "Publishing runs checks for unconfirmed claims, variants and prices." : "Only the owner can publish or archive products."))),
    h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Organisation"), colourBox, tagBox, relatedBox, h("label", { class: "ck" }, h("input", { type: "checkbox", checked: draft.featured, onchange: (e) => { draft.featured = e.target.checked; touch(); } }), h("span", null, "Feature on the home page"))),
    h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Search listing"), searchPrev2, h("p", { class: "pn-note" }, "How this page may appear in search results.")),
    deleteBtn && h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Danger zone"), deleteBtn)].filter(Boolean));
  root.append(...[
    restoredNote && h("div", { class: "callout warn" }, icon("alert", 18), h("div", null, h("strong", null, "Restored your unsaved changes."), " You left this product without saving. Save to keep them, or discard.")),
    errSummary, banner,
    tabs,
    h("div", { class: "split pe-split" }, left, right),
    layoutSec, bar].filter(Boolean));
  renderSpecs(); renderHighlights(); renderTags(); renderRelated(); renderMedia(); renderCurSeg(); renderVariants(); supplierUi.render(); filesUi.render(); showPosted(); renderContent(); renderStatus(); renderActions();
  ctx.setTitle(draft.title || "New product");
  touch();
  if (!draft.id) { saveBtn.textContent = "Create product"; saveBtn.disabled = false; }
  const wantSec = ctx.query && ctx.query.get && ctx.query.get("sec");
  if (wantSec) setTimeout(() => goSection(wantSec), 60);
  return root;
}
