// Audit log: who changed what, with filters (entity, actor, action, date) and a readable before/after view.
// A standard table (docs/admin-ui-patterns.md); "View changes" opens the before/after in a dialog. ADAPTER (docs/api-admin-operations.md, "Audit log"):
//   GET /api/admin/audit?entity&entityId&actor&action&from&to&cursor&limit -> { entries: [{ id, actor, action, entity, entityId, createdAt, diff | null, diffBytes }], nextCursor }
//   GET /api/admin/audit/filters -> { entities, actors, actions }      GET /api/admin/audit/:id -> { entry } (full diff)
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { dateTime } from "../lib/format.js";
import { navigate, route, setQuery } from "../lib/router.js";
import { badge, button, codeChip, emptyState, input, loadMore, modal, select, spinner, table } from "../lib/ui.js";
import { loadErrorBox } from "./ops-kit.js";
import { diffRows, isPlainObject, lineDiff, showValue } from "./ops-logic.js";

const listAudit = (q) => api.get("/api/admin/audit", q);
const getFilters = () => api.get("/api/admin/audit/filters").catch(() => ({ entities: [], actors: [], actions: [] }));
const getEntry = async (id) => (await api.get(`/api/admin/audit/${encodeURIComponent(id)}`)).entry;

const ACTION_TONE = (a) => (/delete|remove|restore/.test(a) ? "y" : /create|add|import/.test(a) ? "g" : /export/.test(a) ? "bl" : "");

route("/settings/activity", async (ctx) => {
  const f = { entity: ctx.query.get("entity") || "", actor: ctx.query.get("actor") || "", action: ctx.query.get("action") || "", from: ctx.query.get("from") || "", to: ctx.query.get("to") || "", entityId: ctx.query.get("entityId") || "" };
  let entries = [];
  let next = null;
  const opts = await getFilters();
  const listHost = h("div", { class: "au-list", "aria-live": "polite" });
  const moreHost = h("div");
  const count = h("span", { class: "mu", role: "status" });

  const sel = (label, key, values, all) => {
    const list = [...new Set([...(values || []), ...(f[key] ? [f[key]] : [])])];
    return select([{ value: "", label: all }, ...list.map((v) => ({ value: v, label: v }))], f[key], (e) => { f[key] = e.target.value; apply(); }, { ariaLabel: label });
  };
  const date = (label, key) => h("label", { class: "au-date" }, h("span", { class: "mu" }, label), input({ type: "date", value: f[key], ariaLabel: label, onChange: (e) => { f[key] = e.target.value; apply(); } }));
  const bar = h("div", { class: "bar", role: "group", "aria-label": "Filters" },
    sel("Area", "entity", opts.entities, "All areas"), sel("Person", "actor", opts.actors, "Everyone"), sel("Action", "action", opts.actions, "All actions"), date("From", "from"), date("To", "to"),
    h("span", { class: "grow" }), count,
    button("Clear filters", { small: true, onClick: () => { setQuery({ entity: null, entityId: null, actor: null, action: null, from: null, to: null }); navigate("/settings/activity"); } }));
  const root = h("div", { class: "c-root" }, h("p", { class: "mu pg-sub" }, "Who changed what in the admin, newest first."), bar, h("section", { class: "pn flush" }, listHost, moreHost));

  const query = () => ({ entity: f.entity || undefined, entityId: f.entityId || undefined, actor: f.actor || undefined, action: f.action || undefined, from: f.from || undefined, to: f.to || undefined });
  async function apply() { setQuery(f); await load(true); }
  async function load(reset) {
    if (reset) { entries = []; next = null; clear(listHost).append(spinner()); }
    try {
      const r = await listAudit({ ...query(), cursor: reset ? undefined : next, limit: 50 });
      entries = reset ? r.entries : entries.concat(r.entries);
      next = r.nextCursor;
      draw();
    } catch (err) { clear(listHost).append(loadErrorBox(err, () => load(true))); }
  }
  function draw() {
    clear(listHost);
    count.textContent = entries.length ? `${entries.length}${next ? "+" : ""} entries` : "";
    listHost.append(table(AUDIT_COLUMNS, entries, { onRowClick: openEntry, empty: emptyState("No entries", Object.values(f).some(Boolean) ? "Nothing matches these filters." : "Changes made in the admin are recorded here.") }));
    clear(moreHost).append(loadMore(!!next, async () => { await load(false); }) || "");
  }
  await load(true);
  return root;
});

const AUDIT_COLUMNS = [
  { label: "When", render: (e) => h("span", { class: "mu nw" }, dateTime(e.createdAt)) },
  { label: "Action", render: (e) => badge(e.action, ACTION_TONE(e.action)) },
  { label: "Area", render: (e) => h("span", { class: "au-what" }, h("b", null, e.entity), e.entityId && codeChip(e.entityId)) },
  { label: "Person", render: (e) => e.actor },
  { label: "Changes", render: (e) => button("View changes", { small: true, ariaLabel: `View changes: ${e.action} ${e.entity}`, onClick: () => openEntry(e) }) },
];

/** The before/after for one entry, in a dialog. The full diff is fetched when the list only carries a summary. */
function openEntry(e) {
  const body = h("div", { class: "au-detail" }, spinner());
  modal({ title: `${e.action} · ${e.entity}`, body });
  (async () => {
    try {
      let diff = e.diff;
      if (diff === null || diff === undefined) { if (e.diffBytes > 0) diff = (await getEntry(e.id)).diff; }
      clear(body).append(renderDiff(diff, e));
    } catch (err) { clear(body).append(h("p", { class: "fld-err", role: "alert" }, err.message)); }
  })();
}

/** A readable list of what changed: field, before, after. Long multi-line text gets a line diff. */
export function renderDiff(diff, entry) {
  if (diff === null || diff === undefined) return h("p", { class: "mu" }, entry && entry.diffBytes ? "No details are available for this entry." : "No details were recorded for this entry.");
  const rows = diffRows(diff);
  if (!rows.length) return h("p", { class: "mu" }, "No field changes were recorded.");
  const hasBefore = rows.some((r) => r.kind === "changed" || r.kind === "removed");
  const body = rows.map((r) => {
    const long = typeof r.before === "string" && typeof r.after === "string" && (r.before.includes("\n") || r.after.includes("\n") || r.before.length > 160 || r.after.length > 160);
    const cell = (v, cls) => h("td", { class: `au-v ${cls}` }, isPlainObject(v) || Array.isArray(v) ? h("pre", { class: "au-pre" }, showValue(v)) : showValue(v));
    if (long) {
      return h("tr", null, h("th", { scope: "row", class: "au-k" }, r.path || "value"), h("td", { colspan: 2 }, h("div", { class: "ldiff" }, lineDiff(r.before, r.after).map((l) => h("div", { class: `ld ${l.kind}` }, h("span", { "aria-hidden": "true" }, l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "), l.kind === "add" ? h("span", { class: "sr-only" }, "Added: ") : l.kind === "del" ? h("span", { class: "sr-only" }, "Removed: ") : null, l.text || " ")))));
    }
    return h("tr", null, h("th", { scope: "row", class: "au-k" }, r.path || "value"), hasBefore ? cell(r.before, "before") : null, cell(r.after, "after"));
  });
  return h("div", { class: "tbw" }, h("table", { class: "tb au-tb" }, h("thead", null, h("tr", null, h("th", { scope: "col" }, "Field"), hasBefore && h("th", { scope: "col" }, "Before"), h("th", { scope: "col" }, hasBefore ? "After" : "Value"))), h("tbody", null, body)));
}
