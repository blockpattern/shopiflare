// DSers > Tracking tab. A three-step flow: pick the file exported from DSers, check the detected columns, review and apply.
// DSers does not document its tracking export, so columns are detected from header names and always shown for the owner to confirm.
// The hub (screens/dsers.js) imports this module and calls renderTrackingTab(container, ctx). ctx = { navigate(tab), refreshSummary() }.
// Pure logic (detection, grouping, apply items) is in dsers-orders-model.js. The spreadsheet reader is lib/sheet.js (readSheet).
import { append, clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { number } from "../lib/format.js";
import { asyncClick, badge, button, codeChip, emptyState, errorBox, field, select, spinner, toast } from "../lib/ui.js";
import { FULFILMENT_LABELS } from "./orders-model.js";
import * as api from "./dsers-api.js";
import * as M from "./dsers-orders-model.js";
import { bulkBar, callout, disclosure, dropZone } from "./dsers-ui.js";

const statusText = (s) => (!s ? "–" : s === "exported" ? "Sent to supplier" : FULFILMENT_LABELS[s] || s.replace(/_/g, " "));

export function renderTrackingTab(container, ctx = {}) {
  let alive = true;
  const T = {
    step: "file", // file | columns | review | done
    reading: false, readError: "",
    file: null, // { name, sheetName, headers, rows }
    cols: { orderRef: -1, tracking: -1, carrier: -1 }, detected: { orderRef: -1, tracking: -1, carrier: -1 },
    built: null,
    preview: { loading: false, error: null, progress: "", rows: [] },
    selected: new Set(), suspects: new Set(),
    applying: false, applyProgress: "",
    result: null,
  };
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });
  const root = h("div", { class: "pg" });
  clear(container).append(root, live);
  const say = (t) => { live.textContent = ""; setTimeout(() => { if (alive) live.textContent = t; }, 30); };

  function go(step) {
    T.step = step;
    render();
    const hd = root.querySelector(".ds-sh");
    if (hd) hd.focus({ preventScroll: true });
    window.scrollTo && window.scrollTo(0, 0);
  }

  // ------------------------------------------------------------------ frame

  function alternative() {
    return h("aside", { class: "pn", "aria-labelledby": "dt-alt-h" },
      h("h2", { class: "ph2", id: "dt-alt-h" }, "Or type tracking on the order"),
      h("p", { class: "mu" }, "Only a few orders? Open an order and choose Mark as shipped. You enter the carrier and tracking number there."),
      h("div", null, h("a", { class: "b", href: "#/orders?tab=ordered" }, "Open ordered orders")));
  }

  function render() {
    if (!alive) return;
    append(clear(root), [
      T.step === "file" ? fileStep() : T.step === "columns" ? columnsStep() : T.step === "review" ? reviewStep() : doneStep(),
      T.step !== "done" && alternative()]);
  }

  // ------------------------------------------------------------------ step 1: file

  async function readFile(file) {
    if (!file) return;
    T.reading = true; T.readError = "";
    render();
    try {
      const lib = await M.loadSheetLib(undefined, ["readSheet"]);
      const sheet = await lib.readSheet(file, file.name);
      if (!alive) return;
      const headers = (sheet.headers || []).map((x) => String(x ?? ""));
      if (!headers.length || !(sheet.rows || []).length) throw new Error("The file has no rows to read. Export the tracking again from DSers and choose it here.");
      T.file = { name: file.name, sheetName: sheet.sheetName || "", headers, rows: sheet.rows };
      T.detected = M.detectTrackingColumns(headers);
      T.cols = { ...T.detected };
      T.reading = false;
      go("columns");
    } catch (err) {
      if (!alive) return;
      T.reading = false;
      T.readError = err && err.message ? err.message : "That file could not be read.";
      render();
    }
  }

  function fileStep() {
    const zone = dropZone({ id: "dt-file", title: T.reading ? "Reading the file…" : "Drop the tracking file here", help: T.reading ? "This takes a moment for big files." : "or choose a file. .xlsx and .csv work.", accept: ".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv", busy: T.reading, onFile: readFile });
    return h("section", { class: "pn", "aria-labelledby": "dt-h" },
      h("h2", { class: "ph2 ds-sh", id: "dt-h", tabindex: "-1" }, "1. Choose the file you exported from DSers"),
      h("p", { class: "mu" }, "In DSers, export your orders with their tracking numbers, then pick that file here. Nothing is changed until you review it."),
      h("p", { class: "mu" }, "DSers does not document its tracking export, so we detect the columns for you. You will check them in the next step."),
      zone,
      T.readError && callout("bad", h("b", null, "That file could not be used"), h("p", null, T.readError)));
  }

  // ------------------------------------------------------------------ step 2: columns

  function sampleFor(i) {
    if (i < 0 || !T.file) return "";
    for (const r of T.file.rows) { const v = r[i]; if (v !== undefined && v !== null && String(v).trim()) return String(v).trim(); }
    return "";
  }

  function columnsStep() {
    const f = T.file;
    const optionsFor = (optional) => [
      { value: "-1", label: optional ? "None: leave the carrier empty" : "Choose a column…" },
      ...f.headers.map((hd, i) => ({ value: String(i), label: `${M.columnLetter(i)}: ${hd.trim() || "(no name)"}` })),
    ];
    const err = h("p", { class: "fld-err", role: "status", "aria-live": "polite" });
    const cont = button("Continue to review", { primary: true, onClick: () => { const e = M.validateColumns(T.cols, f.headers.length); if (e) { err.textContent = e; return; } startPreview(); } });
    const samples = {};
    const mk = (key, label, optional, hint) => {
      const sel = select(optionsFor(optional), String(T.cols[key]), (e) => { T.cols[key] = Number(e.target.value); sync(); });
      samples[key] = h("p", { class: "hint mu" });
      return h("div", null, field(label, sel, { hint, required: !optional }), samples[key]);
    };
    const tbl = h("div", { class: "tbw" });
    function sync() {
      for (const key of ["orderRef", "tracking", "carrier"]) {
        const i = T.cols[key];
        const found = i >= 0;
        const sample = sampleFor(i);
        samples[key].textContent = found
          ? `${T.detected[key] === i ? "Detected. " : ""}Example: ${sample || "(empty in the first rows)"}`
          : key === "carrier" ? "Not used." : "Not detected. Choose the column that holds it.";
      }
      err.textContent = "";
      const e = M.validateColumns(T.cols, f.headers.length);
      cont.disabled = !!e;
      cont.title = e || "";
      usable.textContent = e ? e : `${number(M.countUsableRows(f.rows, T.cols))} of ${number(f.rows.length)} rows have both an order number and a tracking number.`;
      clear(tbl).append(previewTable(f));
    }
    const usable = h("p", { class: "ds-strong", role: "status", "aria-live": "polite" });
    const card = h("section", { class: "pn", "aria-labelledby": "dt-h" },
      h("h2", { class: "ph2 ds-sh", id: "dt-h", tabindex: "-1" }, "2. Check the columns"),
      h("p", { class: "mu" }, `${f.name}${f.sheetName ? `, sheet "${f.sheetName}"` : ""}: ${number(f.rows.length)} ${f.rows.length === 1 ? "row" : "rows"}. We matched the columns by their headings. Change any that look wrong.`),
      h("div", { class: "grid3" },
        mk("orderRef", "Order number", false, "Must match the order numbers in this admin."),
        mk("tracking", "Tracking number", false, "The carrier's number for the parcel."),
        mk("carrier", "Carrier", true, "Optional. Leave it as None if the file has no carrier column.")),
      h("h3", { class: "ph2" }, "First rows of your file"),
      tbl, usable, err,
      h("div", { class: "row between" }, button("Choose a different file", { onClick: () => { T.file = null; go("file"); } }), cont));
    sync();
    return card;
  }

  function previewTable(f) {
    const roles = M.columnRoles(T.cols);
    const rows = f.rows.slice(0, 5);
    return h("table", { class: "tb ds-chg" },
      h("caption", { class: "sr" }, "The first five rows of the file"),
      h("thead", null, h("tr", null, f.headers.map((hd, i) => h("th", { scope: "col", class: roles.has(i) ? "role" : "" },
        roles.has(i) && h("div", null, badge(roles.get(i), "bl")),
        `${M.columnLetter(i)}: ${hd.trim() || "(no name)"}`)))),
      h("tbody", null, rows.map((r) => h("tr", null, f.headers.map((_, i) => h("td", { class: roles.has(i) ? "role" : "" }, r[i] === undefined || r[i] === null ? "" : String(r[i])))))));
  }

  // ------------------------------------------------------------------ step 3: review

  async function startPreview() {
    T.built = M.buildTrackingRows(T.file.rows, T.cols);
    T.preview = { loading: true, error: null, progress: "", rows: [] };
    T.result = null;
    go("review");
    if (!T.built.rows.length) { T.preview.loading = false; render(); return; }
    try {
      const parts = M.chunk(T.built.rows, M.TRACKING_PREVIEW_CHUNK);
      const answers = [];
      for (let i = 0; i < parts.length; i++) {
        if (parts.length > 1) { T.preview.progress = `Checking rows ${i * M.TRACKING_PREVIEW_CHUNK + 1} to ${i * M.TRACKING_PREVIEW_CHUNK + parts[i].length} of ${T.built.rows.length}…`; render(); }
        answers.push(await api.previewTracking(parts[i]));
        if (!alive) return;
      }
      T.preview.rows = M.mergePreviewRows(answers);
      T.suspects = new Set(T.built.rows.filter((r) => M.suspectTracking(r.tracking)).map((r) => r.index));
      T.selected = M.defaultTrackingSelection(T.preview.rows);
      for (const i of T.suspects) T.selected.delete(i);
    } catch (err) {
      if (!alive) return;
      T.preview.error = err;
    }
    T.preview.loading = false;
    render();
    if (!T.preview.error) say(`Preview ready. ${T.preview.rows.length} rows checked.`);
  }

  function reviewStep() {
    const p = T.preview;
    const head = h("h2", { class: "ph2 ds-sh", id: "dt-h", tabindex: "-1" }, "3. Review and apply");
    if (p.loading) return h("section", { class: "pn", "aria-labelledby": "dt-h" }, head, spinner(p.progress || "Matching the file to your orders…"));
    if (p.error) return h("section", { class: "pn", "aria-labelledby": "dt-h" }, head, errorBox(p.error, () => startPreview()), h("div", null, button("Back to columns", { onClick: () => go("columns") })));
    if (!T.built.rows.length) {
      return h("section", { class: "pn", "aria-labelledby": "dt-h" }, head,
        emptyState("No usable rows in this file", "None of the rows has both an order number and a tracking number in the columns you chose. Go back and check the columns."),
        h("div", { class: "row" }, button("Back to columns", { primary: true, onClick: () => go("columns") })));
    }
    const groups = M.groupTrackingPreview(p.rows);
    const counts = M.applyCounts(p.rows, T.selected);
    const notes = [];
    if (T.built.duplicates > 0) notes.push(`${M.plural(T.built.duplicates, "repeated row")} merged (an order with several items appears once per item in some exports).`);
    if (T.built.blank > 0) notes.push(`${M.plural(T.built.blank, "empty row")} ignored.`);
    return h("div", { class: "pg" },
      h("section", { class: "pn", "aria-labelledby": "dt-h" }, head,
        h("p", { class: "mu" }, `${T.file.name}: ${M.plural(p.rows.length, "row")} matched against your orders. Tick the ones to apply. Nothing changes until you press the button at the bottom.`),
        h("ul", { class: "ds-tally" }, groups.map((g) => h("li", null, badge(String(g.rows.length), g.tone), h("span", null, g.title)))),
        notes.length > 0 && h("ul", { class: "ds-list mu" }, notes.map((n) => h("li", null, n))),
        T.suspects.size > 0 && callout("bad", h("b", null, `${M.plural(T.suspects.size, "tracking number")} look damaged`), h("p", null, "Excel shortened them (for example 1.23E+15), so the real number is lost. They are not ticked. Export the file again with the tracking column as text, then choose it again."))),
      groups.map((g) => groupSection(g)),
      h("div", { class: "ds-bar-host" }, applyBar(counts)),
      h("div", { class: "row" }, button("Back to columns", { onClick: () => go("columns") }), button("Choose a different file", { onClick: () => { T.file = null; go("file"); } })));
  }

  function updateBar() {
    const bar = root.querySelector(".ds-bar-host");
    if (bar) clear(bar).append(applyBar(M.applyCounts(T.preview.rows, T.selected)));
  }
  function toggleRow(idx, on) {
    T.selected = M.selectionReducer(T.selected, { type: "toggle", id: idx, on });
    updateBar();
  }

  function groupSection(g) {
    const ticked = g.rows.filter((r) => T.selected.has(r.index)).length;
    const rowIdx = g.rows.filter((r) => r.orderId && !T.suspects.has(r.index)).map((r) => r.index);
    const countEl = h("p", { class: "mu" }, g.selectable ? `${ticked} of ${g.rows.length} ticked` : "");
    const checks = [];
    const allCb = g.selectable ? h("input", { type: "checkbox", class: "cbx", "aria-label": `Tick all rows in: ${g.title}`, checked: ticked === g.rows.length, onchange: (e) => {
      for (const i of rowIdx) T.selected = M.selectionReducer(T.selected, { type: "toggle", id: i, on: e.target.checked });
      checks.forEach((c) => { c.el.checked = T.selected.has(c.idx); });
      sync();
      updateBar();
    } }) : null;
    function sync() {
      const n = g.rows.filter((r) => T.selected.has(r.index)).length;
      countEl.textContent = `${n} of ${g.rows.length} ticked`;
      if (allCb) { allCb.checked = n === g.rows.length; allCb.indeterminate = n > 0 && n < g.rows.length; }
    }
    const body = g.rows.map((r) => {
      let cb = null;
      if (g.selectable) {
        cb = h("input", { type: "checkbox", class: "cbx", checked: T.selected.has(r.index), disabled: !r.orderId, "aria-label": `Apply to ${r.ref || r.in.orderRef}`, onchange: (e) => { toggleRow(r.index, e.target.checked); sync(); } });
        checks.push({ idx: r.index, el: cb });
      }
      const note = [r.note, T.suspects.has(r.index) ? M.suspectTracking(r.in.tracking) : ""].filter(Boolean).join(" ");
      const ref = r.ref || r.in.orderRef || "(no order number)";
      return h("tr", null,
        g.selectable && h("td", { class: "cbx-c" }, cb),
        h("td", { "data-label": "" }, r.orderId ? h("a", { class: "pg-title", href: `#/orders/${encodeURIComponent(r.orderId)}` }, ref) : h("b", null, ref), h("div", { class: "mu ds-meta" }, r.customerName || (r.orderId ? "No name" : `File row ${r.index + 2}`))),
        h("td", { "data-label": "Order now" }, r.orderId ? `${statusText(r.currentStatus)}${r.currentTracking ? ` · tracking ${r.currentTracking}` : " · no tracking"}` : "–"),
        h("td", { "data-label": "In your file" }, r.in.tracking ? codeChip(r.in.tracking) : "(no tracking)", r.in.carrier ? ` · ${r.in.carrier}` : ""),
        h("td", { "data-label": "Note" }, note ? h("span", { class: "mu" }, icon("alert", 14), " ", note) : ""));
    });
    const table = h("div", { class: "tbw" }, h("table", { class: "tb ds-tb ds-tb-ck" },
      h("caption", { class: "sr-only" }, g.title),
      h("thead", null, h("tr", null, g.selectable && h("th", { scope: "col", class: "cbx-c" }, allCb), ["Order", "Order now", "In your file", "Note"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", null, body)));
    const d = disclosure(h("span", { class: "row" }, badge(String(g.rows.length), g.tone), g.title), [h("p", { class: "mu" }, g.hint), g.selectable && countEl, table], { open: g.open });
    d.classList.add("pn", "flush");
    if (allCb) sync();
    return d;
  }

  function applyBar(c) {
    const info = T.applying ? T.applyProgress : c.total === 0 ? "Nothing ticked" : `${M.plural(c.total, "order")} ticked`;
    return bulkBar("Apply tracking",
      h("strong", null, info),
      !T.applying && h("span", { class: "mu" }, "Shipping emails go to customers only if they are switched on in Settings."),
      h("span", { class: "grow" }),
      button(M.applyLabel(c), { small: true, primary: true, icon: "check", disabled: T.applying || c.total === 0, onClick: asyncClick(apply) }));
  }

  async function apply() {
    const { items, repeated } = M.buildApplyItems(T.preview.rows, T.selected);
    if (!items.length) return;
    T.applying = true;
    const answers = [];
    let stoppedAt = -1;
    let stopMessage = "";
    const parts = M.chunk(items, M.TRACKING_APPLY_CHUNK);
    let done = 0;
    for (let i = 0; i < parts.length; i++) {
      T.applyProgress = `Applying ${Math.min(done + parts[i].length, items.length)} of ${items.length}…`;
      updateBar();
      try {
        answers.push(await api.applyTracking(parts[i]));
        done += parts[i].length;
      } catch (err) {
        stoppedAt = done;
        stopMessage = err.message || "Something went wrong";
        break;
      }
      if (!alive) return;
    }
    T.applying = false;
    T.result = { totals: M.mergeApplyResponses(answers), total: items.length, stoppedAt, stopMessage, repeated };
    ctx.refreshSummary && ctx.refreshSummary();
    say(M.applySummary(T.result.totals));
    go("done");
  }

  // ------------------------------------------------------------------ result

  function doneStep() {
    const r = T.result;
    const t = r.totals;
    const refOf = new Map(T.preview.rows.filter((x) => x.orderId).map((x) => [x.orderId, x.ref || x.in.orderRef]));
    const failed = r.stoppedAt >= 0;
    const problems = failed || t.errors.length;
    return h("section", { class: "pn", "aria-labelledby": "dt-h" },
      h("h2", { class: "ph2 ds-sh", id: "dt-h", tabindex: "-1" }, failed ? "Stopped part way" : t.errors.length ? "Done, with some problems" : "Tracking applied"),
      callout(problems ? "warn" : "ok", M.applySummary(t)),
      failed && callout("bad", h("b", null, `Stopped after ${r.stoppedAt} of ${r.total} orders: ${r.stopMessage}`),
        h("p", null, "Nothing is lost. Choose the same file again: orders that were already updated show as Already up to date, and the rest can be applied.")),
      t.errors.length > 0 && h("div", { class: "ds-form" }, h("h3", { class: "ph2" }, `${M.plural(t.errors.length, "order")} could not be updated`),
        h("ul", { class: "ds-list" }, t.errors.map((e) => h("li", null, h("b", null, refOf.get(e.orderId) || e.orderId), ": ", e.message)))),
      r.repeated > 0 && h("p", { class: "mu" }, `${M.plural(r.repeated, "repeated row")} for the same order ${r.repeated === 1 ? "was" : "were"} skipped (the first tracking number was used).`),
      h("p", { class: "mu" }, "Shipping emails go to customers only if they are switched on in Settings."),
      h("div", { class: "row" },
        h("a", { class: "b p", href: "#/orders?tab=shipped" }, "View shipped orders"),
        button("Import another file", { onClick: () => { T.file = null; T.result = null; T.preview = { loading: false, error: null, progress: "", rows: [] }; go("file"); } })));
  }

  render();
  return () => { alive = false; };
}
