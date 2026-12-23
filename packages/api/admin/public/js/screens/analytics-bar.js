// The sticky filter bar shared by every Analytics tab: date range, comparison, currency, filter chips, "Add filter" and Export.
// `filterBar(state, { summary, tab })` returns a fresh Node; the shell rebuilds it whenever the state or the summary changes and
// restores keyboard focus by `data-fid`. A popover that is open stays open across rebuilds (module-level `openId`), so typing a
// custom date does not close the panel under the user's hands.
// Pure helpers (dimLabel, validateRange, exportItems, rangeLabel) are exported for tests and for the reports screens.
import { append, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { select, toast } from "../lib/ui.js";
import { formatRange, formatCount } from "../lib/charts.js";
import { COMPARE_LABELS, FILTER_KEYS, FILTER_LABELS, PRESETS, daysBetween, isYmd, presetOf, presetRange, timezone, todayIn, update } from "./analytics-state.js";
import { downloadCsv, fetchBreakdown } from "./analytics-api.js";

/** Mirrors LIMITS.maxRangeDays in packages/api/src/analytics/types.ts (the UI cannot import TypeScript). */
export const MAX_RANGE_DAYS = 800;

// ───────────────────────────── pure helpers ─────────────────────────────

const CHANNEL_LABELS = { direct: "Direct", organic_search: "Organic search", paid: "Paid", social: "Social", email: "Email", referral: "Referral", other: "Other" };
let regionNames = null;
/** Display text for a filter value: a country code -> its English name, "organic_search" -> "Organic search", "" -> "(none)". */
export function dimLabel(dim, key) {
  if (key === "" || key === null || key === undefined || key === "(none)") return "(none)";
  if (dim === "country") {
    try { regionNames ||= new Intl.DisplayNames(["en"], { type: "region" }); return regionNames.of(String(key).toUpperCase()) || key; } catch { return key; }
  }
  if (dim === "channel") return CHANNEL_LABELS[key] || key;
  if (dim === "device") return key.charAt(0).toUpperCase() + key.slice(1);
  return key;
}

/** Filtering on a blank value uses the literal "(none)" (the API cannot be sent ''); breakdown rows carry '' for blanks. */
export const filterValue = (key) => (key === "" || key === null || key === undefined ? "(none)" : key);

/** Page reports (page, exit) cannot be filtered by session dimensions: the API answers 400 filters_not_supported. */
export const isPageReport = (it) => it.report === "pages" || it.dim === "page" || it.dim === "exit";

/** null when the range is acceptable, else a sentence for the user. `today` is the store-local date. */
export function validateRange(from, to, today) {
  if (!isYmd(from) || !isYmd(to)) return "Enter both dates.";
  if (from > to) return "The start date must be on or before the end date.";
  if (today && to > today) return "The end date cannot be in the future.";
  if (daysBetween(from, to) > MAX_RANGE_DAYS) return `Ranges are limited to ${MAX_RANGE_DAYS} days.`;
  return null;
}

/** Button text for the date control: a preset name plus the dates it resolves to, or just the dates for a custom range. */
export function rangeLabel(from, to, today) {
  const id = presetOf(from, to, today);
  const preset = id && PRESETS.find((p) => p.id === id);
  return { preset: preset ? preset.label : null, range: formatRange(from, to) };
}

/** What the Export menu offers on each tab. `report` and `dim` are the API's export parameters. */
export function exportItems(tab) {
  const b = (label, dim) => ({ label, report: "breakdown", dim });
  switch (tab) {
    case "acquisition": return [b("Channels", "channel"), b("Sources", "source"), b("Campaigns", "campaign")];
    case "audience": return [b("Countries", "country"), b("Regions", "region")];
    case "behaviour": return [{ label: "Pages", report: "pages" }, b("Landing pages", "landing"), b("Exit pages", "exit")];
    case "technology": return [b("Devices", "device"), b("Browsers", "browser"), b("Operating systems", "os")];
    case "funnel": return [{ label: "Funnel", report: "funnel" }];
    case "live": return [];
    default: return [{ label: "Summary over time", report: "summary" }, b("Channels", "channel"), b("Countries", "country"), { label: "Pages", report: "pages" }, b("Devices", "device")];
  }
}

// ───────────────────────────── popover ─────────────────────────────

let openId = null;
const FOCUSABLE = "a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex='-1'])";

/**
 * A trigger button plus a floating panel. Non-modal: Esc closes and returns focus to the trigger, so does clicking elsewhere or
 * tabbing out. `build(panel, close)` fills the panel each time it opens so its data is fresh.
 */
function popover({ id, fid, label, trigger, build, cls = "", panelLabel, role = "dialog" }) {
  const panel = h("div", { class: `an-panel ${cls}`, role, "aria-label": panelLabel || label, hidden: true });
  const btn = h("button", { type: "button", class: "b an-trigger", "aria-haspopup": role === "menu" ? "menu" : "dialog", "aria-expanded": "false", "data-fid": fid, onclick: () => (openId === id ? close(true) : open(true)) }, trigger);
  const root = h("div", { class: `an-pop ${cls ? cls.split(" ")[0] + "-root" : ""}` }, btn, panel);
  const onDoc = (e) => {
    if (!root.isConnected) { cleanup(); return; }
    if (!root.contains(e.target)) close(false);
  };
  const onKey = (e) => {
    if (!root.isConnected) { cleanup(); return; }
    if (e.key === "Escape" && openId === id) { e.stopPropagation(); close(true); }
  };
  function cleanup() { document.removeEventListener("pointerdown", onDoc, true); document.removeEventListener("keydown", onKey, true); }
  function open(focus) {
    openId = id;
    btn.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    panel.replaceChildren();
    build(panel, () => close(true));
    // Flip to the right edge when the panel would leave the screen.
    panel.classList.remove("end");
    const r = panel.getBoundingClientRect();
    if (r.right > window.innerWidth - 8) panel.classList.add("end");
    document.addEventListener("pointerdown", onDoc, true);
    document.addEventListener("keydown", onKey, true);
    if (focus) { const f = panel.querySelector("[data-first]") || panel.querySelector(FOCUSABLE); f && f.focus(); }
  }
  function close(refocus) {
    if (openId === id) openId = null;
    btn.setAttribute("aria-expanded", "false");
    panel.hidden = true;
    cleanup();
    if (refocus && btn.isConnected) btn.focus();
  }
  root.addEventListener("focusout", (e) => { if (e.relatedTarget && !root.contains(e.relatedTarget) && openId === id) close(false); });
  // Arrow keys move through the rows of a menu.
  panel.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (e.target.matches("input,select")) { if (e.target.type !== "search") return; }
    const items = [...panel.querySelectorAll("[data-item]")];
    if (!items.length) return;
    const i = items.indexOf(document.activeElement);
    const next = items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
    e.preventDefault();
    next.focus();
  });
  if (openId === id) open(false);
  return { root, close, open, button: btn };
}

// ───────────────────────────── date range ─────────────────────────────

function dateControl(state) {
  const today = todayIn(timezone());
  const { preset, range } = rangeLabel(state.from, state.to, today);
  return popover({
    id: "date", fid: "date", label: "Date range", panelLabel: "Choose a date range", cls: "an-datepanel",
    trigger: [h("span", { class: "an-date-t" }, preset || "Custom range"), h("span", { class: "an-date-r" }, range), icon("chevron", 14)],
    build(panel, close) {
      const current = presetOf(state.from, state.to, today);
      const list = h("ul", { class: "an-presets", role: "list" }, PRESETS.map((p) => {
        const r = presetRange(p.id, today);
        return h("li", null, h("button", { type: "button", class: "an-preset", "data-item": "", "aria-pressed": String(current === p.id), onclick: () => { close(); update({ from: r.from, to: r.to }); } },
          h("span", { class: "an-check" }, current === p.id ? icon("check", 16) : null), h("span", { class: "an-preset-l" }, p.label), h("span", { class: "an-preset-r" }, formatRange(r.from, r.to))));
      }));
      const err = h("p", { class: "an-err", role: "alert" });
      const from = h("input", { class: "in an-date", type: "date", id: "an-from", value: state.from, max: today, "data-fid": "date-from" });
      const to = h("input", { class: "in an-date", type: "date", id: "an-to", value: state.to, max: today, "data-fid": "date-to" });
      const apply = () => {
        const e = validateRange(from.value, to.value, today);
        err.textContent = e || "";
        // Apply on change as soon as the pair is valid; an invalid pair keeps the panel open with the reason.
        if (!e && (from.value !== state.from || to.value !== state.to)) update({ from: from.value, to: to.value });
      };
      from.addEventListener("change", apply);
      to.addEventListener("change", apply);
      panel.append(list, h("div", { class: "an-custom" },
        h("p", { class: "an-custom-h" }, "Custom range"),
        h("div", { class: "an-custom-f" }, h("label", { for: "an-from" }, h("span", null, "From"), from), h("label", { for: "an-to" }, h("span", null, "To"), to)),
        err,
        h("p", { class: "an-note mu" }, `Days follow ${timezone() || "your"} time zone.`)));
    },
  }).root;
}

// ───────────────────────────── selects ─────────────────────────────

function selectControl({ fid, label, options, value, onChange }) {
  const sel = select(options, value, (e) => onChange(e.target.value), { ariaLabel: label });
  sel.setAttribute("data-fid", fid);
  return sel;
}

// ───────────────────────────── add filter ─────────────────────────────

function addFilter(state) {
  return popover({
    id: "add", fid: "addfilter", label: "Add filter", panelLabel: "Add a filter", cls: "an-addpanel",
    trigger: [icon("plus", 15), h("span", null, "Add filter")],
    build(panel, close) {
      let dim = null;
      const dims = () => {
        panel.replaceChildren(h("ul", { class: "an-dims", role: "list" }, FILTER_KEYS.map((k) => h("li", null,
          h("button", { type: "button", class: "an-item", "data-item": "", "data-first": k === FILTER_KEYS[0] ? "" : undefined, onclick: () => values(k) },
            h("span", null, FILTER_LABELS[k]), state.filters[k] !== undefined && h("span", { class: "an-item-r mu" }, dimLabel(k, state.filters[k])))))));
        const first = panel.querySelector("[data-first]");
        first && first.focus();
      };
      let seq = 0;
      const values = (k) => {
        dim = k;
        const list = h("ul", { class: "an-vals", role: "list" });
        const status = h("p", { class: "an-note mu", role: "status" });
        const input = h("input", { class: "in an-search", type: "search", placeholder: `Search ${FILTER_LABELS[k].toLowerCase()}`, "aria-label": `Search ${FILTER_LABELS[k].toLowerCase()}`, autocomplete: "off", "data-first": "" });
        const pick = (key) => { close(); update({ filters: { [k]: filterValue(key) } }); };
        let timer;
        const load = async () => {
          const my = ++seq;
          const q = input.value.trim();
          status.textContent = "Loading…";
          try {
            // The dimension's own filter is left out, otherwise the list would only ever show the value already applied.
            const others = { ...state.filters };
            delete others[k];
            const res = await fetchBreakdown({ ...state, filters: others, sort: "", dir: "desc", q: "" }, k, { limit: 30, sort: "sessions", dir: "desc", q: q || undefined });
            if (my !== seq || !list.isConnected) return;
            list.replaceChildren(...res.rows.map((r) => h("li", null, h("button", { type: "button", class: "an-item", "data-item": "", onclick: () => pick(r.key) }, h("span", { class: "an-item-l" }, r.label || dimLabel(k, r.key)), h("span", { class: "an-item-r mu num" }, formatCount(r.sessions))))));
            if (q) list.append(h("li", null, h("button", { type: "button", class: "an-item an-use", "data-item": "", onclick: () => pick(q) }, h("span", null, `Use “${q}” as typed`))));
            status.textContent = res.rows.length ? (res.total > res.rows.length ? `Showing the top ${res.rows.length} of ${formatCount(res.total)}. Type to narrow the list.` : "") : q ? "No matching values in this period." : "No values recorded in this period.";
          } catch (e) {
            if (my !== seq) return;
            status.textContent = `Couldn't load values: ${e.message || e}`;
          }
        };
        input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 250); });
        input.addEventListener("keydown", (e) => { if (e.key === "Enter" && input.value.trim()) { e.preventDefault(); pick(input.value.trim()); } });
        panel.replaceChildren(
          h("div", { class: "an-vals-h" }, h("button", { type: "button", class: "an-back", "aria-label": "Back to the list of filters", onclick: dims }, icon("chevron", 14)), h("strong", null, FILTER_LABELS[k])),
          input, list, status);
        input.focus();
        load();
      };
      dims();
    },
  }).root;
}

// ───────────────────────────── chips ─────────────────────────────

function chips(state) {
  const keys = FILTER_KEYS.filter((k) => state.filters[k] !== undefined);
  if (!keys.length) return null;
  const items = keys.map((k) => {
    const text = `${FILTER_LABELS[k]}: ${dimLabel(k, state.filters[k])}`;
    return h("li", { class: "an-chip-li" }, h("button", { type: "button", class: "an-chip", "data-fid": `chip-${k}`, "aria-label": `Remove filter ${text}`, title: "Remove this filter", onclick: () => update({ filters: { [k]: null } }) },
      h("span", { class: "an-chip-t" }, text), icon("close", 13)));
  });
  if (keys.length > 1) items.push(h("li", { class: "an-chip-li" }, h("button", { type: "button", class: "an-clear", "data-fid": "clear", onclick: () => update({ clearFilters: true }) }, "Clear all")));
  return h("ul", { class: "an-chips", "aria-label": "Active filters" }, items);
}

// ───────────────────────────── export ─────────────────────────────

let exporting = false;
function exportControl(state, tab) {
  const items = exportItems(tab);
  if (!items.length) return null;
  const pop = popover({
    id: "export", fid: "export", label: "Export", panelLabel: "Export as CSV", role: "menu", cls: "an-exportpanel an-menu",
    trigger: [icon("download", 15), h("span", null, exporting ? "Exporting…" : "Export")],
    build(panel, close) {
      panel.append(h("p", { class: "an-menu-h" }, "Download CSV for this view"), ...items.map((it, i) =>
        h("button", { type: "button", role: "menuitem", class: "an-item", "data-item": "", "data-first": i === 0 ? "" : undefined, onclick: async () => {
          // Page reports cannot carry session filters (the API refuses them), so they are exported unfiltered, as the Overview shows them.
          const exportState = isPageReport(it) && Object.keys(state.filters).length ? { ...state, filters: {} } : state;
          close();
          exporting = true;
          const b = document.querySelector('[data-fid="export"]');
          if (b) { b.disabled = true; b.setAttribute("aria-busy", "true"); b.lastChild.textContent = "Exporting…"; }
          try {
            const extra = { ...(it.dim ? { dim: it.dim } : {}), ...(state.sort ? { sort: state.sort, dir: state.dir } : {}) };
            const name = await downloadCsv(exportState, it.report, extra);
            toast(`Exported ${name}`);
          } catch (e) {
            toast(e.message || "Export failed", "error");
          } finally {
            exporting = false;
            const b2 = document.querySelector('[data-fid="export"]');
            if (b2) { b2.disabled = false; b2.removeAttribute("aria-busy"); b2.lastChild.textContent = "Export"; }
          }
        } }, it.label, isPageReport(it) && Object.keys(state.filters).length > 0 && h("span", { class: "an-item-r mu" }, "ignores filters"))));
    },
  });
  if (exporting) { pop.button.disabled = true; pop.button.setAttribute("aria-busy", "true"); }
  pop.root.classList.add("an-export");
  return pop.root;
}

// ───────────────────────────── the bar ─────────────────────────────

let moreOpen = false; // the mobile "Filters" disclosure survives rebuilds

/**
 * `filterBar(state, { summary, tab = "overview", showGranularity = false })`. `summary` may be null while it loads (the currency
 * select then waits). Granularity is not here by default: the Overview chart has its own switcher next to the chart it controls.
 */
export function filterBar(state, { summary = null, tab = "overview", showGranularity = false } = {}) {
  const activeCount = Object.keys(state.filters).length + (state.compare !== "none" ? 1 : 0);
  const more = h("div", { class: "an-more", id: "an-more", hidden: undefined });
  more.classList.toggle("open", moreOpen);

  const compare = selectControl({ fid: "compare", label: "Compare", value: state.compare, onChange: (v) => update({ compare: v }), options: Object.entries(COMPARE_LABELS).map(([value, label]) => ({ value, label })) });
  const gran = showGranularity && selectControl({ fid: "gran", label: "Group by", value: state.granularity || "", onChange: (v) => update({ granularity: v || null }), options: [{ value: "", label: "Group by: automatic" }, { value: "hour", label: "Group by: hour" }, { value: "day", label: "Group by: day" }, { value: "week", label: "Group by: week" }, { value: "month", label: "Group by: month" }] });
  const currency = summary && summary.currencies && summary.currencies.length > 1 && selectControl({ fid: "currency", label: "Currency", value: state.currency || summary.currency, onChange: (v) => update({ currency: v }), options: summary.currencies.map((c) => ({ value: c, label: `Currency: ${c}` })) });
  append(more, [compare, gran, currency, addFilter(state), chips(state)]);

  const fbtn = h("button", { type: "button", class: "b an-fbtn", "aria-expanded": String(moreOpen), "aria-controls": "an-more", "data-fid": "filters", onclick: (e) => {
    moreOpen = !moreOpen;
    more.classList.toggle("open", moreOpen);
    e.currentTarget.setAttribute("aria-expanded", String(moreOpen));
  } }, icon("menu", 15), h("span", null, "Filters"), activeCount > 0 && h("span", { class: "an-count", role: "img", "aria-label": `${activeCount} active` }, String(activeCount)));

  return h("div", { class: "an-bar", role: "region", "aria-label": "Report filters" },
    h("div", { class: "an-bar-in" }, dateControl(state), fbtn, more, exportControl(state, tab)));
}
