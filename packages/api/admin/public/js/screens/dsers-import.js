// DSers > Products > "Import a file": read a spreadsheet (import_products style or any file you map), match its rows to existing variants by SKU,
// let the owner confirm, then fill in supplier link, supplier SKU and DSers product ID. Nothing is created from the file.
// All state transitions are the pure reducer in dsers-model.js; this module is the DOM around it. lib/sheet.js is imported lazily.
import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { number, plural } from "../lib/format.js";
import { badge, button, codeChip, field, select, spinner, statTile, toast } from "../lib/ui.js";
import { bulkBar, callout, disclosure, dropZone } from "./dsers-ui.js";
import { applyProductImport, previewProductImport } from "./dsers-api.js";
import { APPLY_CHUNK, CHANGE_LABELS, GROUP_PAGE, IMPORT_FIELDS, IMPORT_STEPS, PREVIEW_CHUNK, buildDecisions, buildImportRows, canContinue, chunk, columnLetter, groupPreview, hostOf, importReducer, initialImportState, isConflictChange, mergeApplyResults, mergePreview, percent, previewMapped, rowNumber, safeHttpUrl, stepIndex, summariseSelection, validateMapping } from "./dsers-model.js";

let uidN = 0;
const uid = (p) => `${p}${++uidN}`;

/** Returns a cleanup function. onExit() takes the owner back to the product list. */
export function renderImport(container, { refreshSummary, onExit }) {
  let st = initialImportState();
  let alive = true, applying = false;
  const dispatch = (a) => { st = importReducer(st, a); if (alive) render(); };

  const stage = h("div", { class: "pg" });
  const barHost = h("div", { class: "ds-bar-host" });
  const backBtn = button("Back to products", { onClick: () => onExit(false) });
  const root = h("div", { class: "pg" }, h("div", { class: "row" }, backBtn, h("h2", { class: "ph2" }, "Import a file")), stage, barHost);
  container.append(root);

  let lastStep = null;
  /** "Step 2 of 3" above a card's heading: the three steps the owner walks through (file, columns, review). */
  const stepNote = () => { const idx = stepIndex(st.step); return h("p", { class: "mu" }, `Step ${idx + 1} of ${IMPORT_STEPS.length}`); };
  function render() {
    backBtn.disabled = applying;
    const changed = st.step !== lastStep;
    lastStep = st.step;
    barHost.replaceChildren();
    if (st.step === "file") stage.replaceChildren(fileStep());
    else if (st.step === "columns") stage.replaceChildren(columnsStep());
    else if (st.step === "review") stage.replaceChildren(st.rows ? reviewStep() : progressCard("Checking your file against your products…", st.progress, "rows checked"));
    else if (st.step === "applying") stage.replaceChildren(progressCard("Applying changes…", st.progress, "changes applied", "Keep this page open until it finishes."));
    else if (st.step === "done") stage.replaceChildren(doneStep());
    if (changed || (st.step === "review" && st.rows && !stage.dataset.rev)) { const hd = stage.querySelector("h3.ds-sh"); if (hd) hd.focus({ preventScroll: false }); }
    stage.dataset.rev = st.step === "review" && st.rows ? "1" : "";
  }
  const heading = (id, text) => h("h3", { class: "ph2 ds-sh", id, tabindex: "-1" }, text);

  // ───────────── step 1: file ─────────────
  function fileStep() {
    let busy = false;
    const msg = h("div", { hidden: !st.error }, st.error && callout("bad", st.error));
    const status = h("div", { role: "status", "aria-live": "polite" });
    const zone = dropZone({ id: uid("dsi-f"), title: "Drop a file here", help: "Excel (.xlsx) or CSV (.csv)", accept: ".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv", onFile: (f) => take(f) });
    async function take(file) {
      if (busy) return;
      busy = true; msg.hidden = true; zone.firstChild.nextSibling.classList.add("busy"); status.replaceChildren(spinner(`Reading ${file.name}…`));
      let sheet;
      try { sheet = await import("../lib/sheet.js"); } catch (err) { console.error(err); busy = false; zone.firstChild.nextSibling.classList.remove("busy"); status.replaceChildren(); fail("Reading spreadsheets is not available right now. Reload the page and try again."); return; }
      try {
        const r = await sheet.readSheet(file, file.name);
        if (!r.rows || !r.rows.length) throw Object.assign(new Error("The file has headings but no rows of data."), { code: "empty_sheet" });
        busy = false;
        dispatch({ type: "file_loaded", file: { name: file.name, size: file.size, format: r.format, sheetName: r.sheetName, headers: r.headers, rows: r.rows } });
      } catch (err) { busy = false; zone.firstChild.nextSibling.classList.remove("busy"); status.replaceChildren(); fail(err && err.message ? err.message : "That file could not be read."); }
    }
    function fail(text) { st = importReducer(st, { type: "file_error", message: text }); msg.hidden = false; msg.replaceChildren(callout("bad", text)); }
    return h("section", { class: "pn", "aria-labelledby": "dsi-h1" },
      stepNote(), heading("dsi-h1", "Choose a file"),
      h("p", null, "Use the products file you sent to DSers (import_products), or any Excel or CSV file with a column of SKUs. Each row is matched to one of your variants by SKU. Nothing is created from the file: it only fills in supplier details on variants you already have."),
      zone, status, msg,
      disclosure("What columns should the file have?",
        h("p", { class: "mu" }, "The DSers template has four columns: ", h("code", null, "product_id"), ", ", h("code", null, "SKU（your product SKU）"), ", ", h("code", null, "Supplier_url（Optional）"), " and ", h("code", null, "SKU（Supplier SKU）（Optional）"), ". Other files work too: on the next step you can pick which column is which. Only the SKU column is required.")));
  }

  // ───────────── step 2: columns ─────────────
  function columnsStep() {
    const f = st.file;
    const errHost = h("div");
    const previewHost = h("div", { class: "tbw" });
    const next = button("Check against my products", { primary: true, icon: "search", onClick: () => runReview() });
    const refresh = () => {
      const v = validateMapping(st.mapping, f.headers.length);
      errHost.replaceChildren(...(v.ok ? [] : [callout("warn", h("ul", null, v.errors.map((e) => h("li", null, e))))]));
      next.disabled = !canContinue(st);
      const pv = previewMapped(f.rows, st.mapping, 5);
      previewHost.replaceChildren(h("table", { class: "tb ds-chg nostk" }, h("caption", { class: "sr-only" }, "First rows as we will read them"), h("thead", null, h("tr", null, IMPORT_FIELDS.map((x) => h("th", { scope: "col" }, x.label)))),
        h("tbody", null, pv.map((r) => h("tr", null, IMPORT_FIELDS.map((x) => h("td", { "data-label": x.label }, r[x.key] ? r[x.key] : h("span", { class: "mu" }, "–"))))))));
    };
    const options = (fieldDef) => [{ value: "-1", label: fieldDef.required ? "Choose a column…" : "Not in this file" }, ...f.headers.map((hd, i) => ({ value: String(i), label: `${columnLetter(i)}: ${hd || "(no heading)"}` }))];
    const dispatch0 = (a) => { st = importReducer(st, a); }; // the mapping controls update the preview in place, so there is no full re-render to lose focus in
    const selects = IMPORT_FIELDS.map((fieldDef) => {
      const sel = select(options(fieldDef), String(st.mapping[fieldDef.key]), () => { dispatch0({ type: "set_mapping", field: fieldDef.key, col: Number(sel.value) }); refresh(); });
      sel.value = String(st.mapping[fieldDef.key]);
      return field(fieldDef.required ? fieldDef.label : h("span", null, fieldDef.label, h("span", { class: "opt" }, " (optional)")), sel, { hint: fieldDef.help, required: fieldDef.required });
    });
    const found = IMPORT_FIELDS.filter((x) => st.mapping[x.key] >= 0).length;
    refresh();
    return h("section", { class: "pn", "aria-labelledby": "dsi-h2" },
      stepNote(), heading("dsi-h2", "Check the columns"),
      h("p", null, `Read ${plural(f.rows.length, "row")} from `, h("b", null, f.name), f.sheetName && f.format === "xlsx" ? ` (sheet "${f.sheetName}")` : "", `. We matched ${found} of 4 fields to a column. Change any that look wrong.`),
      h("div", { class: "grid2" }, selects),
      h("h4", { class: "ph2" }, "What we will read from the first rows"), previewHost, errHost,
      h("div", { class: "row between" }, button("Choose another file", { onClick: () => dispatch({ type: "reset" }) }), next));
  }

  // ───────────── step 3: review ─────────────
  async function runReview() {
    const { send, local, blank } = buildImportRows(st.file.rows, st.mapping);
    dispatch({ type: "review_started", total: send.length });
    try {
      const responses = [];
      let done = 0;
      for (const part of chunk(send, PREVIEW_CHUNK)) {
        if (!alive) return;
        responses.push(await previewProductImport(part));
        done += part.length;
        dispatch({ type: "review_progress", done });
      }
      if (!alive) return;
      const { rows, notInFile } = mergePreview(local, responses);
      dispatch({ type: "review_loaded", rows, notInFile, blank });
    } catch (err) {
      if (alive) dispatch({ type: "review_failed", message: `Could not check the file: ${err.message || "something went wrong"}. Nothing was changed.` });
    }
  }

  const progressCard = (title, p, unit, note) => h("section", { class: "pn", "aria-labelledby": "dsi-hp" },
    heading("dsi-hp", title),
    h("div", { class: "pbar", role: "progressbar", "aria-label": title, "aria-valuemin": "0", "aria-valuemax": String(p ? p.total : 0), "aria-valuenow": String(p ? p.done : 0) }, h("span", { style: { width: p && p.total ? `${Math.round((p.done / p.total) * 100)}%` : "0%" } })),
    h("p", { role: "status", "aria-live": "polite" }, p ? `${number(p.done)} of ${number(p.total)} ${unit}` : ""), note && h("p", { class: "mu" }, note));

  const fv = (k, v) => h("span", { class: "ds-fv" }, h("span", { class: "mu" }, k), v);
  const fileVals = (r) => {
    const i = r.in, bits = [];
    bits.push(fv("SKU", i.sku ? codeChip(i.sku) : h("span", { class: "mu" }, "none")));
    if (i.supplierUrl) bits.push(fv("Link", safeHttpUrl(i.supplierUrl) ? hostOf(i.supplierUrl) : "not a valid link"));
    if (i.supplierSku) bits.push(fv("Supplier SKU", codeChip(i.supplierSku)));
    if (i.productId) bits.push(fv("Product ID", codeChip(i.productId)));
    return h("div", { class: "ds-fvs" }, h("b", null, `Row ${rowNumber(r.index)}`), bits);
  };
  const variantName = (c) => `${c.productTitle}${c.variantTitle ? ` · ${c.variantTitle}` : ""}`;
  const changeList = (changes) => h("div", { class: "tbw" }, h("table", { class: "tb ds-chg" },
    h("thead", null, h("tr", null, ["Field", "Now", "File"].map((t) => h("th", { scope: "col" }, t)))),
    h("tbody", null, (changes || []).map((c) => h("tr", null,
      h("td", null, CHANGE_LABELS[c.field] || c.field, isConflictChange(c) && h("span", null, " ", badge("Differs", "y"))),
      h("td", null, c.current ? c.current : h("span", { class: "mu" }, "empty")),
      h("td", null, h("b", null, c.incoming)))))));
  const noteOf = (r) => (r.note ? h("p", { class: "mu" }, r.note) : null);
  const sel = (r) => st.selections[r.index] || { variantId: "", on: false, overwrite: false };
  const pick = (cb, title, help) => h("label", { class: "ck ds-pick" }, cb, h("span", null, h("b", null, title), h("span", { class: "mu ds-opt-n" }, help)));

  function rowExact(r) {
    const best = r.candidates[0];
    const cb = h("input", { type: "checkbox", class: "cbx", checked: sel(r).on, onchange: () => { dispatch0r({ type: "toggle_row", index: r.index, on: cb.checked }); } });
    return h("li", { class: "ds-row" }, fileVals(r), pick(cb, variantName(best), `SKU ${best.sku}. Apply this row.`), changeList(r.changes), noteOf(r));
  }
  function rowConflict(r) {
    const best = r.candidates[0];
    const cb = h("input", { type: "checkbox", class: "cbx", checked: sel(r).overwrite, onchange: () => dispatch0r({ type: "set_overwrite", index: r.index, on: cb.checked }) });
    return h("li", { class: "ds-row" }, fileVals(r), h("p", null, h("b", null, variantName(best)), ` (SKU ${best.sku}) already has a different value.`), changeList(r.changes),
      pick(cb, "Overwrite with the file's values", "Left unticked, this row is skipped and the variant keeps its current values."), noteOf(r));
  }
  function rowSuggested(r) {
    const detail = h("div", { class: "ds-form" });
    const select0 = select([{ value: "", label: "None of these (skip this row)" }, ...r.candidates.map((c) => ({ value: c.variantId, label: `${variantName(c)} (${c.sku}), ${percent(c.score)} match` }))], sel(r).variantId || "", () => { dispatch0r({ type: "choose_candidate", index: r.index, variantId: select0.value }); paint(); });
    select0.value = sel(r).variantId || "";
    function paint() {
      const chosen = r.candidates.find((c) => c.variantId === select0.value);
      const best = r.candidates[0];
      const parts = [h("ul", { class: "ds-cands" }, r.candidates.map((c) => h("li", { class: c.variantId === select0.value ? "on" : "" }, h("b", null, `${variantName(c)} `), codeChip(c.sku), ` ${percent(c.score)} match`, c.reasons && c.reasons.length ? h("span", { class: "mu ds-opt-n" }, c.reasons.join(". ") + ".") : null)))];
      if (chosen && chosen === best && r.changes.length) {
        parts.push(h("p", null, "If you choose this variant:"), changeList(r.changes));
        if (r.conflicts) {
          const cb = h("input", { type: "checkbox", class: "cbx", checked: sel(r).overwrite, onchange: () => dispatch0r({ type: "set_overwrite", index: r.index, on: cb.checked }) });
          parts.push(pick(cb, "Overwrite the values that differ", "Left unticked, this row is skipped."));
        }
      } else if (chosen) parts.push(h("p", { class: "mu" }, "This row will be applied to this variant. Values it already holds are kept unless they are empty."));
      else parts.push(h("p", { class: "mu" }, "Nothing is applied to this row until you choose a variant."));
      detail.replaceChildren(...parts);
    }
    paint();
    return h("li", { class: "ds-row" }, fileVals(r), field("Which variant is this row?", select0), detail, r.note && h("p", { class: "mu" }, r.note));
  }
  const rowNone = (r) => h("li", { class: "ds-row" }, fileVals(r), h("p", { class: "mu" }, r.note || "No variant has this SKU and nothing is close. Skipped: nothing is created from this file."));
  const rowDup = (r) => h("li", { class: "ds-row" }, fileVals(r), h("p", { class: "mu" }, r.note || "This SKU appears more than once in the file. Skipped."));

  // Row controls change state without re-rendering the list (so keyboard focus stays put); the bar and the owner's view follow.
  const dispatch0r = (a) => { st = importReducer(st, a); paintBar(); };
  const groupSelectButtons = (key, host) => key === "exact" ? h("div", { class: "row" },
    button("Select all", { small: true, onClick: () => { st = importReducer(st, { type: "set_group", group: "exact", on: true }); host(); paintBar(); } }),
    button("Select none", { small: true, onClick: () => { st = importReducer(st, { type: "set_group", group: "exact", on: false }); host(); paintBar(); } })) : null;

  function groupSection({ key, title, desc, rows, row, open = true, collapsible = false }) {
    if (!rows.length) return null;
    let shown = Math.min(GROUP_PAGE, rows.length);
    const ul = h("ul", { class: "ds-rows" });
    const moreHost = h("div", { class: "more" });
    const paint = () => {
      ul.replaceChildren(...rows.slice(0, shown).map(row));
      moreHost.replaceChildren(shown < rows.length ? button(`Show ${Math.min(GROUP_PAGE, rows.length - shown)} more (${number(rows.length - shown)} not shown)`, { onClick: () => { shown += GROUP_PAGE; paint(); } }) : "");
    };
    paint();
    if (collapsible) return h("section", { class: "pn", "aria-label": title }, disclosure(`${title} (${number(rows.length)})`, [h("p", { class: "mu" }, desc), ul, moreHost], { open }));
    return h("section", { class: "pn", "aria-label": title },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, `${title} `, badge(number(rows.length))), groupSelectButtons(key, paint)),
      h("p", { class: "mu" }, desc), ul, moreHost);
  }

  function reviewStep() {
    const g = groupPreview(st.rows);
    const total = st.rows.length;
    const notes = [];
    if (st.blank) notes.push(`${plural(st.blank, "empty row")} ignored.`);
    if (st.notInFile) notes.push(`${plural(st.notInFile, "variant")} with a DSers supplier ${st.notInFile === 1 ? "is" : "are"} not in this file.`);
    const sections = [
      groupSection({ key: "exact", title: "Exact matches", desc: "The SKU matches one variant exactly. These are ticked: untick any you do not want. Each shows what will change.", rows: g.exact, row: rowExact }),
      groupSection({ key: "suggested", title: "Suggested: needs you", desc: "No exact SKU match, but these look close. Choose the right variant for each row, or leave it on \"None of these\".", rows: g.suggested, row: rowSuggested }),
      groupSection({ key: "conflicts", title: "Conflicts", desc: "The variant already has a different value. Nothing is overwritten unless you tick Overwrite.", rows: g.conflicts, row: rowConflict }),
      groupSection({ key: "none", title: "No match", desc: "Nothing in your catalogue matches these rows, so they are skipped. This import never creates products or variants.", rows: g.none, row: rowNone, collapsible: true, open: !g.exact.length && !g.suggested.length && !g.conflicts.length }),
      groupSection({ key: "dup", title: "Duplicates in the file", desc: "The same SKU appears more than once. The first row is used, later rows are skipped.", rows: g.duplicate, row: rowDup, collapsible: true, open: false }),
    ].filter(Boolean);
    queueMicrotask(paintBar);
    return h("div", { class: "pg" },
      h("section", { class: "pn", "aria-labelledby": "dsi-h3" },
        stepNote(), heading("dsi-h3", "Review before anything changes"),
        h("p", null, `${plural(total, "row")} checked. Nothing is saved until you click Apply.`), notes.length ? h("p", { class: "mu" }, notes.join(" ")) : null,
        g.unchanged.length ? callout("ok", `${plural(g.unchanged.length, "row")} already ${g.unchanged.length === 1 ? "matches" : "match"} your variants and need no change.`) : null),
      sections.length ? sections : h("div", { class: "pn" }, h("p", null, "There is nothing to apply from this file.")));
  }

  function paintBar() {
    if (!alive || st.step !== "review" || !st.rows) { barHost.replaceChildren(); return; }
    const s = summariseSelection(st.rows, st.selections);
    const bits = [];
    if (s.suggestedWaiting) bits.push(`${plural(s.suggestedWaiting, "suggestion")} still need${s.suggestedWaiting === 1 ? "s" : ""} you`);
    if (s.conflicts - s.conflictsOverwrite > 0) bits.push(`${plural(s.conflicts - s.conflictsOverwrite, "conflict")} left as ${s.conflicts - s.conflictsOverwrite === 1 ? "it is" : "they are"}`);
    if (s.none) bits.push(`${s.none} with no match`);
    if (s.duplicate) bits.push(`${s.duplicate} duplicate${s.duplicate === 1 ? "" : "s"}`);
    const apply = button(`Apply ${number(s.apply)} ${s.apply === 1 ? "change" : "changes"}`, { primary: true, small: true, disabled: s.apply === 0, onClick: () => runApply() });
    barHost.replaceChildren(bulkBar("Import summary",
      h("strong", null, `${number(s.apply)} ready to apply`), bits.length ? h("span", { class: "mu" }, bits.join(" · ")) : null,
      h("span", { class: "grow" }),
      button("Back", { small: true, onClick: () => dispatch({ type: "back" }) }), apply));
  }

  // ───────────── apply ─────────────
  async function runApply() {
    if (applying) return;
    const decisions = buildDecisions(st.rows, st.selections);
    if (!decisions.length) return;
    applying = true;
    dispatch({ type: "apply_started", total: decisions.length });
    const results = [], failed = [];
    let done = 0, stop = null;
    for (const part of chunk(decisions, APPLY_CHUNK)) {
      if (stop) { failed.push({ indexes: part.map((d) => d.index), message: "Not sent: an earlier batch failed." }); continue; }
      try { results.push(await applyProductImport(part)); }
      catch (err) { stop = err; failed.push({ indexes: part.map((d) => d.index), message: err.message || "This batch could not be saved." }); }
      done += part.length;
      if (alive) dispatch({ type: "apply_progress", done });
    }
    applying = false;
    const result = mergeApplyResults(results, failed);
    try { await refreshSummary(); } catch { /* ignore */ }
    if (alive) dispatch({ type: "apply_done", result });
    else toast(`Import finished: ${plural(result.applied, "change")} applied${result.errors.length ? `, ${plural(result.errors.length, "problem")}` : ""}.`, result.errors.length ? "error" : "ok");
  }

  function doneStep() {
    const r = st.result;
    const skuOf = new Map((st.rows || []).map((x) => [x.index, x.in.sku]));
    let shown = GROUP_PAGE;
    const errs = h("ul", { class: "ds-list" });
    const moreHost = h("div", { class: "more" });
    const paint = () => {
      errs.replaceChildren(...r.errors.slice(0, shown).map((e) => h("li", null, h("b", null, `Row ${rowNumber(e.index)}`), skuOf.get(e.index) ? h("span", null, " ", codeChip(skuOf.get(e.index))) : null, `: ${e.message}`)));
      moreHost.replaceChildren(shown < r.errors.length ? button(`Show more (${number(r.errors.length - shown)} not shown)`, { onClick: () => { shown += GROUP_PAGE; paint(); } }) : "");
    };
    paint();
    const ok = r.errors.length === 0;
    return h("section", { class: "pn", "aria-labelledby": "dsi-h4" },
      heading("dsi-h4", ok ? "Import finished" : "Import finished, with notes"),
      h("div", { class: "kpis ds-k3" },
        statTile({ label: "Applied", value: number(r.applied), tone: "ok" }),
        statTile({ label: "Already up to date", value: number(r.unchanged) }),
        statTile({ label: r.errors.length === 1 ? "Row needs attention" : "Rows need attention", value: number(r.errors.length), tone: r.errors.length ? "bad" : undefined })),
      (r.createdSources || r.updatedSources) ? h("p", { class: "mu" }, `${plural(r.createdSources, "supplier link")} created, ${r.updatedSources} updated.`) : null,
      r.errors.length ? h("div", { class: "ds-form" }, h("h4", { class: "ph2" }, "Needs your attention"), errs, moreHost, h("p", { class: "mu" }, "These rows were not fully applied: a failed row was not changed, and a value kept because it differs from the file stays as it is unless you import again and tick Overwrite. Rows that are already up to date are left alone.")) : null,
      h("div", { class: "row between" }, button("Import another file", { onClick: () => dispatch({ type: "reset" }) }), button("Review products", { primary: true, onClick: () => onExit(true) })));
  }

  render();
  return () => { alive = false; root.remove(); };
}
