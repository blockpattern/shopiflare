import { clear, h } from "../lib/h.js";
import { dateTime, parseTs, relative } from "../lib/format.js";
import { badge, button, codeChip, emptyState, errorBox, loadMore, select, spinner, toast } from "../lib/ui.js";
import * as api from "./dsers-api.js";
import * as M from "./dsers-orders-model.js";
import { iconBadge, mountFilter } from "./dsers-ui.js";

const PAGE = 25;

export function renderHistoryTab(container, ctx = {}) {
  let alive = true;
  let token = 0;
  let filter = "all";
  let format = M.readFormat();
  const S = { items: [], next: null, loading: true, error: null };
  const busy = new Set();

  const root = h("div", { class: "pg" });
  const tabsHost = h("div", { class: "ds-fl" });
  const barHost = h("div", { class: "bar" });
  const listHost = h("div", { class: "pg-list" });
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });
  root.append(tabsHost, barHost,
    h("p", { class: "mu ds-meta" }, "Download again rebuilds the file from your current data, so an address you corrected since then will appear. It can differ from the file you first sent."),
    listHost, live);
  clear(container).append(root);

// ------------------------------------------------------------------ data

  async function load({ more = false } = {}) {
    const my = ++token;
    if (!more) { S.items = []; S.next = null; S.loading = true; S.error = null; renderList(); }
    try {
      const res = await api.fetchBatches({ kind: M.historyKind(filter), limit: PAGE, cursor: more ? S.next : undefined });
      if (!alive || my !== token) return;
      S.items = more ? M.mergeBatches(S.items, res.items || []) : res.items || [];
      S.next = res.nextCursor ?? null;
      S.error = null;
    } catch (err) {
      if (!alive || my !== token) return;
      S.error = err;
      if (more) toast(err.message || "Could not load more", "error");
    }
    S.loading = false;
    renderList();
  }

  // ------------------------------------------------------------------ controls

  function renderBar() {
    mountFilter(tabsHost, M.HISTORY_FILTERS.map((f) => ({ id: f.id, label: f.label })), filter, (id) => { if (filter === id) return; filter = id; renderBar(); load(); }, { label: "Show files" });
    const fmt = select(M.FILE_FORMATS.map((f) => ({ value: f.id, label: f.label })), format, (e) => { format = e.target.value; M.writeFormat(format); }, { ariaLabel: "Download again as" });
    clear(barHost).append(h("span", { class: "mu" }, "Download as"), fmt);
  }

  // ------------------------------------------------------------------ list

  async function redownload(b, btn) {
    if (busy.has(b.id)) return;
    busy.add(b.id);
    btn.disabled = true;
    btn.lastChild.textContent = "Building…";
    try {
      const payload = await api.fetchBatchFile(b.id);
      const lib = await M.loadSheetLib();
      const file = await M.makeFile(payload, format, lib);
      lib.saveBlob(file.blob, file.fileName);
      if (alive) { toast(`Downloaded ${file.fileName}`); live.textContent = `Downloaded ${file.fileName}`; }
    } catch (err) {
      toast(err.message || "The file could not be built", "error");
    } finally {
      busy.delete(b.id);
      if (alive && btn.isConnected) { btn.disabled = false; btn.lastChild.textContent = "Download again"; }
    }
  }

  function row(b) {
    const d = parseTs(b.createdAt);
    const waiting = M.stillWaitingLabel(b);
    const dl = button("Download again", { small: true, icon: "download", ariaLabel: `Download again: ${M.batchKindLabel(b.kind)} file from ${dateTime(b.createdAt)}`, onClick: () => redownload(b, dl) });
    return h("tr", null,
      h("td", { "data-label": "Type" }, badge(M.batchKindLabel(b.kind), b.kind === "dsers_orders" ? "bl" : "")),
      h("td", { "data-label": "Sent" }, h("time", { datetime: d ? d.toISOString() : undefined, title: dateTime(b.createdAt) }, dateTime(b.createdAt)), h("div", { class: "mu ds-meta" }, relative(b.createdAt))),
      h("td", { "data-label": "Contents" }, h("b", null, M.batchCountLabel(b)), waiting && h("div", null, h("a", { href: "#/orders/fulfilment?tab=exported", title: "These orders are Sent to DSers and not yet marked as ordered. Open Send to supplier to finish them.", onclick: (e) => { if (ctx.navigate) { e.preventDefault(); ctx.navigate("/orders/fulfilment/send?view=exported"); } } }, iconBadge(waiting, "y", "alert")))),
      h("td", { "data-label": "By" }, b.createdBy || "unknown"),
      h("td", { "data-label": "File" }, codeChip(b.fileName)),
      h("td", { class: "ds-act" }, dl));
  }

  function renderList() {
    if (!alive) return;
    clear(listHost);
    if (S.loading) { listHost.append(spinner("Loading history…")); return; }
    if (S.error && !S.items.length) { listHost.append(errorBox(S.error, () => load())); return; }
    if (!S.items.length) {
      const what = filter === "orders" ? "order files" : filter === "products" ? "product files" : "files";
      listHost.append(h("div", { class: "pn pg-empty" }, emptyState(`No ${what} sent yet`, "When you send orders or products to DSers, each file is listed here so you can download it again.",
        filter !== "products" && ctx.navigate ? button("Go to Orders", { onClick: () => ctx.navigate("/orders/fulfilment/send") }) : null)));
      return;
    }
    listHost.append(
      h("section", { class: "pn flush", "aria-label": "Files sent to DSers" },
        h("div", { class: "tbw" }, h("table", { class: "tb ds-tb" },
          h("caption", { class: "sr-only" }, "Files sent to DSers, newest first"),
          h("thead", null, h("tr", null, ["Type", "Sent", "Contents", "By", "File"].map((t) => h("th", { scope: "col" }, t)), h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Actions")))),
          h("tbody", null, S.items.map(row))))),
      loadMore(!!S.next, () => load({ more: true })) || "",
      h("p", { class: "sr" }, `${S.items.length} files listed.`));
  }

  renderBar();
  renderList();
  load();
  return () => { alive = false; };
}
