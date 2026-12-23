// DSers > Products tab: filterable variant table, edit dialog, "Send products to DSers" flow, plus the DSers block and SKU warning
// used by the product editor. Data: packages/api/src/dsers/types.ts (DsersVariantRow). Pure logic lives in dsers-model.js.
// Built from the shared kit (docs/admin-ui-patterns.md): tabs() for the state filter, the Products screen's search row and table classes,
// badge, codeChip/copyButton/extLink, modal() for the edit dialog. The spreadsheet library (lib/sheet.js) is imported lazily.
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { date, dateTime, number, plural } from "../lib/format.js";
import { navigate, setQuery } from "../lib/router.js";
import { badge, button, codeChip, confirmDialog, debounce, emptyState, errorBox, extLink, field, input, loadMore, modal, spinner, toast, toggle } from "../lib/ui.js";
import { exportProducts, fetchVariants, patchVariant } from "./dsers-api.js";
import { MAX_EXPORT_IDS, VARIANT_FILTERS, deriveState, exportBody, exportFileName, exportPlan, exportableCount, filterCounts, filterParam, hostOf, missingText, normFilter, safeHttpUrl, skuBreaksMapping, stateInfo, variantChecklist } from "./dsers-model.js";
import { renderImport } from "./dsers-import.js";
import { bulkBar, callout, codeCopy, formatPicker, iconBadge, mountFilter, searchBar } from "./dsers-ui.js";

const PAGE = 50;
const kids = (...a) => a.filter(Boolean); // replaceChildren() turns false/null into the text "false"/"null": drop them first
let uidN = 0;
const uid = (p) => `${p}${++uidN}`;

/** State badge. The label is always text; the tone only adds colour. */
export const stateBadge = (state) => { const s = stateInfo(state); const b = badge(s.label, s.tone); if (s.help) b.title = s.help; return b; };

async function loadSheet() {
  try { return await import("../lib/sheet.js"); }
  catch (err) { console.error(err); throw new Error("The spreadsheet tools could not be loaded, so no file can be built right now. Reload the page and try again."); }
}

// ───────────────────────────── the tab ─────────────────────────────

const EMPTY = {
  all: ["No variants yet", "Add a product with at least one variant, then link it to a supplier."],
  no_source: ["Every variant is linked", "Nothing is waiting for a supplier link."],
  unsent: ["Nothing to send", "Every linked variant has been sent to DSers."],
  changed: ["Nothing has changed since sending", "Variants appear here when their SKU, supplier link or supplier SKU changes after they were sent."],
  sent: ["Nothing is waiting to be mapped", "Variants appear here after you send them, until you tick Mapped."],
  mapped: ["Nothing is mapped yet", "After you click Map in DSers My Products, tick Mapped on the variant here."],
  incomplete: ["No variants are missing details", "Every linked variant has a supplier link and a supplier SKU."],
};

/** ctx = { navigate, refreshSummary, getSummary, onSummary(cb) -> unsubscribe, query, setActions }. Returns a cleanup function. */
export function renderProductsTab(container, ctx) {
  const view = { filter: normFilter(ctx.query.get("state")), q: (ctx.query.get("q") || "").trim() };
  let rows = [], next = null, total = null, loading = false, error = null, gen = 0, alive = true;
  const selected = new Map(); // variantId -> row
  let sub = null; // active import sub-view cleanup
  const setActions = (a) => ctx.setActions && ctx.setActions(a);

  const tabsHost = h("div", { class: "ds-fl ds-inline" });
  const searchBox = searchBar({ value: view.q, placeholder: "Search SKU, product or supplier SKU", label: "Search by SKU, product title or supplier SKU", onInput: debounce(() => { view.q = searchBox.input.value.trim(); sync(); load(true); }, 300) }, tabsHost);
  const bulk = h("div", { hidden: true });
  const list = h("div", { class: "pg-list" });
  const moreEl = h("div");
  const sendBtn = button("", { primary: true, icon: "upload", onClick: () => startSend([]) });
  const importBtn = button("Import a file", { icon: "download", onClick: () => showImport() });
  const root = h("div", { class: "pg" }, searchBox.el, bulk, list, moreEl);

  const sync = () => setQuery({ part: "products", state: view.filter === "all" ? "" : view.filter, q: view.q });

  function renderHead() {
    const n = exportableCount(ctx.getSummary());
    sendBtn.replaceChildren(icon("upload", 16), `Send products to DSers (${number(n)})`);
    sendBtn.disabled = n === 0;
    sendBtn.title = n === 0 ? "Nothing is waiting: every linked variant has been sent." : "Builds a file of the variants not sent yet or changed since, and marks them as sent.";
  }
  function renderFilters() {
    const counts = filterCounts(ctx.getSummary());
    mountFilter(tabsHost, VARIANT_FILTERS.map((f) => ({ id: f.id, label: f.label, count: counts ? counts[f.id] : undefined })), view.filter, (id) => { if (view.filter === id) return; view.filter = id; sync(); renderFilters(); load(true); }, { label: "Show variants", inline: true });
  }
  function renderBulk() {
    bulk.hidden = selected.size === 0;
    bulk.replaceChildren();
    if (!selected.size) return;
    bulk.append(bulkBar("Selected variants",
      h("strong", null, `${plural(selected.size, "variant")} selected`),
      button("Send selected to DSers", { small: true, primary: true, icon: "upload", onClick: () => startSend([...selected.keys()]) }),
      button("Clear selection", { small: true, onClick: () => { selected.clear(); renderRows(); } })));
  }

  function toggleRow(row, on) {
    if (on && selected.size >= MAX_EXPORT_IDS) { toast(`You can send up to ${MAX_EXPORT_IDS} selected variants at once. To send everything that is waiting, use the main button.`, "error"); return false; }
    if (on) selected.set(row.variantId, row); else selected.delete(row.variantId);
    renderBulk();
    return true;
  }

  function renderRows() {
    renderBulk();
    if (error && !rows.length) { list.replaceChildren(errorBox(error, () => load(true))); return; }
    if (loading && !rows.length) { list.replaceChildren(spinner("Loading variants…")); return; }
    if (!rows.length) {
      const [t, b] = EMPTY[view.filter] || EMPTY.all;
      list.replaceChildren(h("div", { class: "pn pg-empty" }, view.q
        ? emptyState("No variants match", "Try a different search, or clear it.", button("Clear search", { onClick: () => { view.q = ""; searchBox.input.value = ""; sync(); load(true); } }))
        : view.filter === "all" ? emptyState(t, b, button("Add a product", { primary: true, icon: "plus", onClick: () => ctx.navigate("/products/new") }))
          : emptyState(t, b, button("Show all variants", { onClick: () => { view.filter = "all"; sync(); renderFilters(); load(true); } }))));
      return;
    }
    const selectable = rows.filter((r) => r.state !== "no_source");
    const allOn = selectable.length > 0 && selectable.every((r) => selected.has(r.variantId));
    const headCk = h("input", { type: "checkbox", class: "cbx", "aria-label": "Select all variants shown that can be sent", checked: allOn, disabled: !selectable.length, onchange: (e) => {
      for (const r of selectable) { if (e.target.checked) { if (!toggleRow(r, true)) break; } else selected.delete(r.variantId); }
      renderRows();
    } });
    const thead = h("tr", null, h("th", { scope: "col", class: "cbx-c" }, headCk), ...["Product and variant", "SKU", "Supplier SKU", "Supplier link", "Product ID sent", "State"].map((t) => h("th", { scope: "col" }, t)), h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Actions")));
    list.replaceChildren(h("section", { class: "pn flush", "aria-label": "Variants" },
      h("div", { class: "tbw" }, h("table", { class: "tb pg-table ds-tb ds-tb-ck" }, h("caption", { class: "sr-only" }, "Variants and their DSers state"), h("thead", null, thead), h("tbody", null, rows.map((r) => rowEl(r))))),
      h("div", { class: "pg-foot mu", "aria-live": "polite" }, error ? "" : total !== null ? `Showing ${number(rows.length)} of ${number(total)}` : plural(rows.length, "variant"))));
  }

  function rowEl(r) {
    const linked = r.state !== "no_source";
    const ck = h("input", { type: "checkbox", class: "cbx", checked: selected.has(r.variantId), disabled: !linked, "aria-label": linked ? `Select ${r.productTitle}, ${r.variantTitle || r.sku}` : `${r.productTitle}, ${r.variantTitle || r.sku}: not linked to a supplier, cannot be sent`, onchange: (e) => { if (!toggleRow(r, e.target.checked)) e.target.checked = false; } });
    const link = extLink(r.supplierUrl, hostOf(r.supplierUrl));
    const miss = linked ? missingText(r.missing) : null;
    const none = (text) => (linked ? badge(text, "y") : h("span", { class: "mu" }, "–"));
    return h("tr", { "data-id": r.variantId },
      h("td", { class: "cbx-c" }, ck),
      h("td", { "data-label": "" }, h("a", { class: "pg-title", href: `#/products/${encodeURIComponent(r.productId)}`, onclick: (e) => { e.preventDefault(); navigate(`/products/${encodeURIComponent(r.productId)}`); } }, r.productTitle), h("div", { class: "mu ds-meta" }, r.variantTitle || "Default variant")),
      h("td", { "data-label": "SKU" }, codeChip(r.sku)),
      h("td", { "data-label": "Supplier SKU" }, r.supplierSku ? codeChip(r.supplierSku) : none("Missing")),
      h("td", { "data-label": "Supplier link" }, link || (r.supplierUrl ? badge("Not a valid link", "y") : none("Missing"))),
      h("td", { "data-label": "Product ID sent" }, codeChip(r.plannedProductId), r.dsersProductId && h("div", { class: "mu ds-meta" }, "Fixed, already sent")),
      h("td", { "data-label": "State" }, stateBadge(r.state), miss && h("div", { class: "mu ds-meta" }, miss), r.state === "mapped" && r.mappedAt && h("div", { class: "mu ds-meta" }, `Mapped ${date(r.mappedAt)}`), (r.state === "sent" || r.state === "changed") && r.sentAt && h("div", { class: "mu ds-meta" }, `Sent ${date(r.sentAt)}`)),
      h("td", { class: "ds-act" }, button("Edit", { small: true, ariaLabel: `Edit DSers details for ${r.productTitle}, ${r.variantTitle || r.sku}`, onClick: () => openVariantModal(r, { onSaved: afterSave, navigate: ctx.navigate }) })));
  }

  async function load(reset) {
    const my = ++gen;
    if (reset) { rows = []; next = null; total = null; error = null; selected.clear(); }
    loading = true; error = null;
    renderRows();
    if (reset) moreEl.replaceChildren();
    try {
      const r = await fetchVariants({ state: filterParam(view.filter), q: view.q || undefined, limit: PAGE, cursor: reset ? undefined : next || undefined });
      if (!alive || my !== gen) return;
      rows = reset ? r.items || [] : rows.concat(r.items || []);
      next = r.nextCursor || null;
      total = r.total ?? null;
    } catch (err) {
      if (!alive || my !== gen) return;
      error = err;
      if (!reset) toast(err.message || "Could not load more", "error");
    } finally { if (alive && my === gen) loading = false; }
    if (!alive || my !== gen) return;
    renderRows();
    moreEl.replaceChildren(loadMore(!!next, () => load(false)) || "");
  }

  async function afterSave(updated) {
    if (updated && updated.variantId) rows = rows.map((r) => (r.variantId === updated.variantId ? updated : r));
    renderRows();
    await refresh();
    if (!updated || !updated.variantId) load(true);
  }
  async function refresh() { try { await ctx.refreshSummary(); } catch { /* the summary is a convenience here */ } if (alive) { renderHead(); renderFilters(); } }

  // ---- send products
  function startSend(ids) {
    openSendDialog({ ids, summary: ctx.getSummary(), onFinished: async () => { selected.clear(); await refresh(); load(true); }, navigate: ctx.navigate });
  }

  // ---- import sub-view
  function showImport() {
    const back = () => { if (sub) sub(); sub = null; container.replaceChildren(root); setActions([importBtn, sendBtn]); refresh(); load(true); };
    container.replaceChildren();
    setActions([]);
    sub = renderImport(container, { navigate: ctx.navigate, refreshSummary: ctx.refreshSummary, onExit: back }) || null;
  }

  container.replaceChildren(root);
  setActions([importBtn, sendBtn]);
  renderHead(); renderFilters(); renderRows();
  load(true);
  // Filter counts and the send button follow the summary when it arrives or changes.
  const off = ctx.onSummary ? ctx.onSummary(() => { if (alive && !sub) { renderHead(); renderFilters(); } }) : null;
  return () => { alive = false; gen++; if (off) off(); if (sub) sub(); };
}

// ───────────────────────────── send dialog ─────────────────────────────

function openSendDialog({ ids, summary, onFinished, navigate: nav }) {
  const plan = exportPlan({ selected: ids.length, summary });
  let payload = null, finished = false;
  const picker = formatPicker(undefined, undefined, "ds-send-fmt");
  const bodyEl = h("div", { class: "ds-form" });
  const cancel = button("Cancel", { onClick: () => m.close() });
  const go = button(`Download file (${plan.count} ${plan.count === 1 ? "variant" : "variants"})`, { primary: true, icon: "download", onClick: run, disabled: plan.count === 0 });
  const m = modal({ title: "Send products to DSers", body: bodyEl, actions: [cancel, go], onClose: () => { if (finished) onFinished(); } });
  const foot = m.el.querySelector(".modal-f");

  const fromSummary = !plan.selected && summary && summary.variants ? `${summary.variants.unsent} never sent, ${summary.variants.changed} changed since they were sent.` : null;
  const errHost = h("div", { hidden: true });
  bodyEl.append(
    h("p", null, `You are about to send ${plan.scopeText} to DSers.`, fromSummary && ` (${fromSummary})`),
    picker.el,
    h("div", { class: "ds-what" }, h("h3", { class: "ph2" }, "What happens when you click Download"),
      h("ol", { class: "ds-ol" },
        h("li", null, "We build the file for DSers and download it straight away."),
        h("li", null, "Those variants are marked as Sent at that moment. If you lose the file, download it again under History."),
        h("li", null, "Variants with no supplier link or supplier SKU are still included. DSers then needs them mapped by hand, and we list them for you after the download."))),
    errHost);
  const showErr = (msg) => { errHost.hidden = false; errHost.replaceChildren(callout("bad", msg)); };

  async function run() {
    if (go.disabled) return;
    go.disabled = true; cancel.disabled = true; errHost.hidden = true;
    const label = go.lastChild; const prev = label.textContent; label.textContent = "Building the file…";
    let sheet;
    try { sheet = await loadSheet(); } catch (err) { showErr(err.message); label.textContent = prev; go.disabled = false; cancel.disabled = false; return; } // nothing sent yet: safe to stop
    try { payload = await exportProducts(exportBody(ids)); }
    catch (err) { showErr(err.message || "Could not build the file."); label.textContent = prev; go.disabled = false; cancel.disabled = false; return; }
    finished = true;
    showResult(sheet);
  }

  function save(sheet) {
    const format = picker.value();
    const blob = format === "csv" ? sheet.writeCsv({ headers: payload.headers, rows: payload.rows, bom: true }) : sheet.writeXlsx({ sheetName: "Products", headers: payload.headers, rows: payload.rows });
    const name = exportFileName(payload.fileBase, format);
    sheet.saveBlob(blob, name);
    return name;
  }

  function showResult(sheet) {
    let fileName = exportFileName(payload.fileBase, picker.value()), saveError = null;
    try { fileName = save(sheet); } catch (err) { console.error(err); saveError = err; }
    const n = payload.count;
    const warnings = payload.warnings || [];
    const steps = h("ol", { class: "ds-ol" },
      h("li", null, h("b", null, "Upload in DSers: "), "Store connections, then CSV, then Product. Choose the file you just downloaded."),
      h("li", null, h("b", null, "Map each product: "), "In DSers My Products, click Map on every product you uploaded."),
      h("li", null, h("b", null, "Come back and tick Mapped: "), "Back here, open each variant and switch on Mapped in DSers. We cannot see inside DSers, so this is how we know."));
    const again = button("Download again", { icon: "download", onClick: () => { try { fileName = save(sheet); toast("File downloaded"); } catch (err) { toast(err.message || "The file could not be saved.", "error"); } } });
    const history = button("Open History", { onClick: () => { m.close(); nav("/orders/fulfilment/files"); } });
    bodyEl.replaceChildren(...kids(
      saveError
        ? callout("bad", h("b", null, "The file could not be saved."), h("p", null, `${saveError.message || "Your browser blocked the download."} ${plural(n, "variant")} ${n === 1 ? "is" : "are"} already marked as sent. Try Download again, or get the file from History.`))
        : callout("ok", h("b", null, `Downloaded ${fileName}`), h("p", null, `${plural(n, "variant")} ${n === 1 ? "is" : "are"} now marked as Sent. Nothing has reached DSers yet: the upload is your next step.`)),
      warnings.length ? callout("warn", h("b", null, `${plural(warnings.length, "thing")} to check`), h("ul", null, warnings.map((w) => h("li", null, w))), h("p", null, "These variants are in the file. DSers can still import them, but they may need mapping by hand.")) : null,
      h("div", { class: "ds-what" }, h("h3", { class: "ph2" }, "Next steps in DSers"), steps)));
    foot.replaceChildren(again, history, button("Done", { primary: true, onClick: () => m.close() }));
    foot.lastChild.focus();
  }
  return m;
}

// ───────────────────────────── edit dialog ─────────────────────────────

/** Edit one variant's DSers details in the shared modal(). Closing with unsaved changes (X, Esc, backdrop or Cancel) asks first. */
function openVariantModal(row, { onSaved, navigate: nav }) {
  const fid = uid("dsx-");
  const sent = !!row.sentAt;
  let unlocked = !row.dsersProductId; // a product id DSers already holds is read-only until the owner asks to change it
  let mapped = !!row.mappedAt;
  let busy = false, asking = false;

  const urlIn = input({ type: "url", value: row.supplierUrl || "", placeholder: "https://www.aliexpress.com/item/…" });
  const skuIn = input({ value: row.supplierSku || "", placeholder: "e.g. 12000012345678901" });
  const pidIn = input({ value: row.dsersProductId || "", placeholder: row.plannedProductId || "", readOnly: !unlocked });
  for (const el of [urlIn, skuIn, pidIn]) el.setAttribute("spellcheck", "false");
  const urlErr = h("p", { class: "fld-err", role: "alert", hidden: true });
  const pidNote = h("div", { class: "ds-pidnote" });
  const sentNote = h("div", { hidden: true }, callout("warn", "This variant was already sent. Changing the supplier link or supplier SKU marks it as Changed, so you will need to send it again."));
  const formErr = h("div", { hidden: true });

  const dirty = () => urlIn.value.trim() !== (row.supplierUrl || "") || skuIn.value.trim() !== (row.supplierSku || "") || (unlocked && pidIn.value.trim() !== (row.dsersProductId || "")) || mapped !== !!row.mappedAt;
  const refreshHints = () => { sentNote.hidden = !(sent && (urlIn.value.trim() !== (row.supplierUrl || "") || skuIn.value.trim() !== (row.supplierSku || ""))); };
  urlIn.addEventListener("input", () => { urlErr.hidden = true; urlIn.classList.remove("err"); urlIn.removeAttribute("aria-invalid"); refreshHints(); });
  skuIn.addEventListener("input", refreshHints);

  const pidHint = `${fid}p-h`;
  function renderPidNote() {
    pidNote.replaceChildren();
    if (!row.dsersProductId) {
      pidNote.append(h("p", { class: "hint mu", id: pidHint }, `Leave this empty and we send the end of the product's web address, "${row.plannedProductId}". It is fixed the first time you send, so DSers always sees the same product ID.`));
    } else if (!unlocked) {
      pidNote.append(h("p", { class: "hint mu", id: pidHint }, "This is the product ID DSers already holds. It is fixed once a variant is sent, so renaming the product later does not break the mapping."),
        button("Change anyway", { small: true, onClick: () => { unlocked = true; pidIn.readOnly = false; renderPidNote(); pidIn.focus(); } }));
    } else {
      pidNote.append(h("div", { id: pidHint }, callout("warn", h("b", null, "Changing this needs a re-send. "), "DSers will not recognise the product under the new ID until you send it again and map it again.")));
    }
  }
  pidIn.setAttribute("aria-describedby", pidHint);
  renderPidNote();

  const mapSwitch = toggle(mapped, (on) => { mapped = on; }, "Mapped in DSers");
  if (!sent) { mapSwitch.disabled = true; mapSwitch.setAttribute("aria-disabled", "true"); }

  const unlinked = row.state === "no_source";
  const info = stateInfo(row.state);
  const fUrl = field("Supplier link", urlIn, { hint: "The AliExpress product page for this variant." });
  fUrl.append(urlErr);
  const fPid = field("DSers product ID", pidIn);
  fPid.append(pidNote);
  const body = h("div", { class: "ds-form" },
    h("dl", { class: "kv" },
      h("dt", null, "Product"), h("dd", null, row.productTitle),
      h("dt", null, "Variant"), h("dd", null, row.variantTitle || "Default variant"),
      h("dt", null, "SKU"), h("dd", null, codeCopy(row.sku, `Copy SKU ${row.sku}`)),
      h("dt", null, "Product ID"), h("dd", null, codeCopy(row.dsersProductId || row.plannedProductId, "Copy product ID")),
      h("dt", null, "State"), h("dd", null, stateBadge(row.state)),
      row.sentAt && h("dt", null, "Sent"), row.sentAt && h("dd", null, dateTime(row.sentAt)),
      row.mappedAt && h("dt", null, "Mapped"), row.mappedAt && h("dd", null, dateTime(row.mappedAt))),
    unlinked
      ? callout("warn", h("b", null, "Not linked to a supplier yet"), h("p", null, "Saving a supplier link or supplier SKU here links this variant to your DSers supplier. The cost still needs setting in the product editor."), h("p", null, button("Open the product instead", { small: true, onClick: () => { m.close(); nav(`/products/${encodeURIComponent(row.productId)}`); } })))
      : info.help && h("p", { class: "mu" }, info.help),
    fUrl,
    field("Supplier SKU", skuIn, { hint: "The supplier's own code for this option. Optional, but it lets DSers map the variant for you." }),
    sentNote,
    fPid,
    h("div", { class: "fld" }, h("span", { class: "lb" }, "Mapping"), mapSwitch,
      h("p", { class: "hint mu" }, sent ? "Tick this after you clicked Map in DSers My Products. We cannot see inside DSers, so this is how we know the product is ready for orders." : "Send this variant to DSers first. You can tick Mapped after you have clicked Map in DSers My Products.")),
    formErr);

  /** false keeps the dialog open: used for Cancel, the X, Esc and a click outside. Never opens a second confirm on top of the first. */
  const beforeClose = async () => {
    if (busy || asking) return false;
    if (document.querySelectorAll(".back").length > 1) return false; // a confirm is already on top
    if (!dirty()) return true;
    asking = true;
    const ok = await confirmDialog({ title: "Discard your changes?", message: "What you changed here has not been saved.", confirmLabel: "Discard", danger: true });
    asking = false;
    return ok;
  };
  const cancel = button("Cancel", { onClick: async () => { if ((await beforeClose()) !== false) m.close(); } });
  const save = button("Save changes", { primary: true, onClick: async () => {
    if (busy) return;
    formErr.hidden = true; urlErr.hidden = true;
    const url = urlIn.value.trim();
    if (url && !safeHttpUrl(url)) { urlErr.hidden = false; urlErr.textContent = "Enter a full link that starts with https://"; urlIn.classList.add("err"); urlIn.setAttribute("aria-invalid", "true"); urlIn.focus(); return; }
    const patch = {};
    if (url !== (row.supplierUrl || "")) patch.supplierUrl = url;
    if (skuIn.value.trim() !== (row.supplierSku || "")) patch.supplierSku = skuIn.value.trim();
    if (unlocked && pidIn.value.trim() !== (row.dsersProductId || "")) patch.dsersProductId = pidIn.value.trim();
    if (mapped !== !!row.mappedAt) patch.mapped = mapped;
    if (!Object.keys(patch).length) { m.close(); return; }
    busy = true; save.disabled = true; const label = save.lastChild; const prev = label.textContent; label.textContent = "Saving…";
    try {
      const res = await patchVariant(row.variantId, patch);
      toast("Saved");
      busy = false;
      m.close();
      await onSaved(res && (res.item || res));
    } catch (err) {
      formErr.hidden = false;
      const issues = (err.issues || []).map((i) => (typeof i === "string" ? i : i.message || JSON.stringify(i)));
      formErr.replaceChildren(callout("bad", h("b", null, "Could not save"), h("p", null, err.code === "dsers_supplier_inactive" ? `${err.message || "The DSers supplier is switched off."} Turn it back on under Pricing and suppliers, then save again.` : err.code === "not_sent" ? "This variant has not been sent to DSers yet, so it cannot be marked as mapped. Send it first." : err.message || "Something went wrong."), issues.length ? h("ul", null, issues.map((i) => h("li", null, i))) : null));
      formErr.scrollIntoView({ block: "nearest" });
    } finally { busy = false; save.disabled = false; label.textContent = prev; }
  } });
  const m = modal({ title: "Edit DSers details", body, actions: [cancel, save], beforeClose });
  return m;
}

// ───────────────────────────── shared with the product editor ─────────────────────────────


/**
 * Inline warning under a variant's SKU field: if the variant was already sent, a new SKU breaks the DSers mapping until it is re-sent.
 * Returns { el, update(currentSku) }. savedSku is the SKU as last saved on the server.
 */
export function dsersSkuWarning({ sentAt, savedSku }) {
  const el = h("p", { class: "fld-warn", role: "status", hidden: true });
  const update = (sku) => {
    const bad = skuBreaksMapping(sentAt, savedSku, sku);
    el.hidden = !bad;
    el.replaceChildren(...(bad ? [icon("alert", 14), ` Already sent to DSers as "${String(savedSku).trim()}". DSers matches by SKU, so the mapping will break until you send this variant again.`] : []));
  };
  return { el, update };
}
