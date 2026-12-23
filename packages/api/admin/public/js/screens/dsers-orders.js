// The To send and Sent to supplier lists of Orders > Fulfilment, for a store whose supplier is reached through DSers files:
//   "To send":        paid, unfulfilled orders. Check them (what DSers will receive, what to fix), fix addresses in place, send (file download).
//   "Sent to supplier":  orders in the `exported` status. Mark them as ordered once placed in DSers, or undo the send.
// fulfilment.js calls renderOrdersTab(container, ctx). ctx = { only: "send" | "sent", onView(view), refreshSummary() }.
// It is mounted once per visit and told which list to show (the returned function's setView), so a send or a bulk change that is under way
// always finishes and its result stays on screen.
// Pure logic lives in dsers-orders-model.js (tested). Orders are loaded with the Orders screen's own list helper (orders-api.js fetchOrders).
import { append, clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { dateTime, number } from "../lib/format.js";
import { asyncClick, badge, button, codeChip, confirmDialog, emptyState, field, modal, spinner, toast } from "../lib/ui.js";
import { setQuery } from "../lib/router.js";
import { fetchOrder, fetchOrders } from "./orders-api.js";
import { countryName } from "./orders-model.js";
import { errorState, orderHref, refOf, totalOf } from "./orders-ui.js";
import * as api from "./dsers-api.js";
import * as M from "./dsers-orders-model.js";
import { bulkBar, callout, disclosure, formatPicker, iconBadge, mountFilter } from "./dsers-ui.js";

export { formatPicker };

const PAGE = 50;

/** Turns the payload into a file and saves it. Returns { blob, fileName }. Throws a plain Error when the writer cannot load or build. */
export async function buildAndSave(payload, format) {
  const lib = await M.loadSheetLib();
  const file = await M.makeFile(payload, format, lib);
  lib.saveBlob(file.blob, file.fileName);
  return file;
}

const statusBadge = (c) => { const m = M.statusMeta(c && c.status); return iconBadge(m.label, m.tone, m.icon); };

export function renderOrdersTab(container, ctx = {}) {
  let alive = true;
  const S = {
    view: ctx.only ? ctx.only : ctx.query && ctx.query.get("view") === "exported" ? "sent" : "send", // the Overview's tile opens the second list
    send: { orders: [], next: null, loading: true, error: null, held: { review: 0, refunded: 0 }, selected: new Set(), checks: new Map(), busy: "", fixing: null, rowNotes: new Map() },
    sent: { orders: [], next: null, loading: true, error: null, selected: new Set(), busy: "" },
    result: null,
  };
  const orderCache = new Map(); // orderId -> normalised full order (for fix-form prefill)
  const rowEls = new Map();
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });
  const say = (t) => { live.textContent = ""; setTimeout(() => { if (alive) live.textContent = t; }, 30); };
  const refresh = () => ctx.refreshSummary && ctx.refreshSummary();
  /** Shows the other list. On the Fulfilment page that is another tab, so the page is asked to turn to it. */
  const show = (v) => { if (ctx.only && ctx.onView) { ctx.onView(v); return; } S.view = v; renderAll(); };

  const root = h("div", { class: "pg" });
  const tabsHost = h("div", { class: "ds-fl" });
  const resultHost = h("div", { class: "ds-bar-host" });
  const viewHost = h("div", { class: "do-view" });
  const barHost = h("div", { class: "do-bar-host" });
  root.append(tabsHost, resultHost, viewHost, barHost, live);
  clear(container).append(root);

  // ------------------------------------------------------------------ loading

  async function loadSend({ more = false } = {}) {
    const s = S.send;
    s.loading = !more;
    s.error = null;
    if (!more) { s.orders = []; s.next = null; s.held = { review: 0, refunded: 0 }; renderAll(); }
    try {
      let cursor = more ? s.next : null;
      let guard = 0;
      let sendable = 0;
      do {
        const page = await fetchOrders({ tab: "unfulfilled" }, { cursor, limit: PAGE });
        if (!alive) return;
        const held = M.heldBack(page.orders);
        s.held = { review: s.held.review + held.review, refunded: s.held.refunded + held.refunded };
        const fresh = page.orders.filter(M.isSendable);
        sendable += fresh.length;
        s.orders = M.mergeOrders(s.orders, fresh);
        s.next = page.nextCursor;
        cursor = page.nextCursor;
        guard++;
      } while (cursor && sendable < 20 && guard < 4); // a page full of held-back orders should not look like an empty list
      s.selected = M.selectionReducer(s.selected, { type: "prune", ids: s.orders.map((o) => o.id) });
    } catch (err) {
      if (!alive) return;
      s.error = err;
    }
    s.loading = false;
    renderAll();
  }

  async function loadSent({ more = false } = {}) {
    const s = S.sent;
    s.loading = !more;
    s.error = null;
    if (!more) { s.orders = []; s.next = null; if (S.view === "sent") renderView(); }
    try {
      const page = await fetchOrders({ tab: "exported" }, { cursor: more ? s.next : null, limit: PAGE });
      if (!alive) return;
      s.orders = M.mergeOrders(s.orders, page.orders);
      s.next = page.nextCursor;
      s.selected = M.selectionReducer(s.selected, { type: "prune", ids: s.orders.map((o) => o.id) });
    } catch (err) {
      if (!alive) return;
      s.error = err;
    }
    s.loading = false;
    renderAll();
  }

  // ------------------------------------------------------------------ shell

  const countOf = (list, next) => (list.loading ? undefined : `${number(list.orders.length)}${next ? "+" : ""}`);

  function renderTabs() {
    if (ctx.only) return;
    mountFilter(tabsHost, [
      { id: "send", label: "To send", count: countOf(S.send, S.send.next) },
      { id: "sent", label: "Sent to supplier", count: countOf(S.sent, S.sent.next) },
    ], S.view, (id) => { S.view = id; setQuery({ view: id === "sent" ? "exported" : "" }); renderAll(); }, { label: "Orders for DSers" });
  }
  function renderAll() {
    if (!alive) return;
    renderTabs();
    renderResult();
    renderView();
  }
  function renderView() {
    if (!alive) return;
    clear(viewHost).append(S.view === "send" ? sendView() : sentView());
    renderBar();
  }

  // ------------------------------------------------------------------ shared row pieces

  function selectAllRow(list, ids, noun) {
    const st = M.selectAllState(ids, list.selected);
    const cb = h("input", { type: "checkbox", class: "cbx", "aria-label": `Select all ${ids.length} ${noun} on this page`, checked: st.checked, onchange: (e) => {
      list.selected = M.selectionReducer(list.selected, e.target.checked ? { type: "all", ids } : { type: "none" });
      for (const [id, li] of rowEls) { const on = list.selected.has(id); li.classList.toggle("sel", on); const c = li.querySelector(".do-ck input"); if (c) c.checked = on; }
      renderBar();
      syncSelectAll();
    } });
    cb.indeterminate = st.indeterminate;
    const count = h("span", { class: "mu" });
    function syncSelectAll() {
      const s2 = M.selectAllState(ids, list.selected);
      cb.checked = s2.checked;
      cb.indeterminate = s2.indeterminate;
      count.textContent = s2.count ? `${s2.count} selected` : "";
    }
    syncSelectAll();
    list.syncAll = syncSelectAll;
    return h("div", { class: "do-all" }, h("label", { class: "ck do-ck do-ck-all" }, cb, h("span", null, `Select all ${ids.length} on this page`)), count);
  }

  function orderFacts(o, extra) {
    const items = o.itemCount === null || o.itemCount === undefined ? "" : `${o.itemCount} ${o.itemCount === 1 ? "item" : "items"}`;
    return [countryName(o.shipCountry) || "No country", items, totalOf(o), extra].filter(Boolean).join(" · ");
  }

  function checkbox(list, o) {
    return h("label", { class: "ck do-ck" }, h("input", { type: "checkbox", class: "cbx", checked: list.selected.has(o.id), "aria-label": `Select ${refOf(o)}`, onchange: (e) => {
      list.selected = M.selectionReducer(list.selected, { type: "toggle", id: o.id, on: e.target.checked });
      const li = rowEls.get(o.id);
      if (li) li.classList.toggle("sel", e.target.checked);
      list.syncAll && list.syncAll();
      renderBar();
    } }));
  }

  const emptyBox = (title, body, action) => h("section", { class: "pn" }, emptyState(title, body, action));

  // ------------------------------------------------------------------ "To send"

  function sendView() {
    const s = S.send;
    rowEls.clear();
    if (s.loading) return spinner("Loading orders waiting for DSers…");
    if (s.error) return errorState(s.error, () => loadSend());
    const wrap = h("div", { class: "pg" });
    const heldNotes = [];
    if (s.held.review > 0) heldNotes.push(h("p", null, `${s.held.review} ${s.held.review === 1 ? "order needs" : "orders need"} a review first, so ${s.held.review === 1 ? "it is" : "they are"} not listed. `, h("a", { href: "#/orders?tab=review" }, "Review them"), "."));
    if (s.held.refunded > 0) heldNotes.push(h("p", null, `${s.held.refunded} ${s.held.refunded === 1 ? "order is" : "orders are"} refunded or disputed, so ${s.held.refunded === 1 ? "it is" : "they are"} not listed.`));
    if (heldNotes.length) wrap.append(callout("warn", ...heldNotes));

    if (!s.orders.length) {
      wrap.append(emptyBox("Nothing waiting to go to DSers", "New paid orders appear here as soon as they come in.", S.sent.orders.length ? button(`See ${S.sent.orders.length}${S.sent.next ? "+" : ""} sent to DSers`, { onClick: () => show("sent") }) : null));
      return wrap;
    }
    const ids = s.orders.map((o) => o.id);
    wrap.append(
      h("section", { class: "pn flush", "aria-label": "Orders waiting to go to DSers" },
        selectAllRow(s, ids, "orders"),
        h("ul", { class: "do-list" }, s.orders.map((o) => sendRow(o))),
        s.next && h("div", { class: "more do-more" }, button("Load more orders", { onClick: asyncClick(() => loadSend({ more: true })) }))));
    return wrap;
  }

  function sendRow(o) {
    const s = S.send;
    const c = s.checks.get(o.id);
    const li = h("li", { class: "do-row" + (s.selected.has(o.id) ? " sel" : ""), "data-id": o.id });
    append(li, [
      h("div", { class: "do-main" },
        checkbox(s, o),
        h("div", { class: "do-id" },
          h("a", { class: "do-ref", href: orderHref(o) }, refOf(o)),
          h("span", null, c && c.customerName ? c.customerName : o.customerName || o.customerEmail || "No name"),
          h("span", { class: "mu" }, orderFacts(o, listDateText(o)))),
        h("div", { class: "do-state" }, c ? statusBadge(c) : h("span", { class: "mu" }, "Not checked yet"))),
      c && checkDetail(o, c)]);
    rowEls.set(o.id, li);
    return li;
  }

  function listDateText(o) {
    const t = dateTime(o.createdAt);
    return t === "–" ? "" : `Placed ${t}`;
  }

  function repaintRow(id, { focusHead = false } = {}) {
    const o = S.send.orders.find((x) => x.id === id);
    const old = rowEls.get(id);
    if (!o || !old) return;
    const nu = sendRow(o);
    old.replaceWith(nu);
    if (focusHead) { const hd = nu.querySelector(".do-head"); hd && hd.focus(); }
  }

  function checkDetail(o, c) {
    const g = M.groupIssues(c.issues);
    return h("div", { class: "do-detail" },
      h("p", { class: "do-head", tabindex: "-1" }, M.checkHeadline(c)),
      S.send.rowNotes.has(o.id) && callout("warn", h("b", null, "Saved. One more thing:"), h("p", null, S.send.rowNotes.get(o.id))),
      g.blocks.length > 0 && issueGroup(o, "bad", "Must fix", g.blocks),
      g.warns.length > 0 && issueGroup(o, "warn", "Worth a look", g.warns),
      g.infos.length > 0 && issueGroup(o, "", "For your information", g.infos),
      previewBlock(o, c));
  }

  /** One group of what the check found, as a shared callout (bad = must fix, warn = worth a look, plain = for your information). */
  function issueGroup(o, tone, title, list) {
    return callout(tone, h("h3", { class: "ph2" }, title), h("ul", { class: "do-issues" }, list.map((i) => issueItem(o, i))));
  }

  function issueItem(o, issue) {
    const act = M.issueAction(issue);
    const key = `${issue.code}:${issue.field || ""}`;
    const fixing = S.send.fixing && S.send.fixing.orderId === o.id && S.send.fixing.key === key;
    const will = M.willSendText(issue);
    const li = h("li", { class: "do-issue" },
      h("div", { class: "do-msg" },
        h("p", null, issue.message),
        will && h("p", null, "We will send: ", codeChip(will))),
      h("div", { class: "do-act" }, actionControl(o, issue, act, key, fixing)));
    if (fixing) li.append(fixForm(o, issue, act.field, key));
    return li;
  }

  function actionControl(o, issue, act, key, fixing) {
    if (act.kind === "fix") {
      const def = M.FIX_FIELDS[act.field];
      const fb = button(fixing ? "Close" : "Fix", { small: true, icon: "edit", class: "do-fixbtn", ariaLabel: `Fix ${def.label.toLowerCase()} for ${refOf(o)}`, onClick: () => { S.send.fixing = fixing ? null : { orderId: o.id, key }; repaintRow(o.id); if (S.send.fixing) { const f = rowEls.get(o.id).querySelector(".do-fix input"); f && f.focus(); } } });
      fb.setAttribute("aria-expanded", String(!!fixing));
      return fb;
    }
    if (act.kind === "products") return h("a", { class: "b s", href: "#/products/suppliers/links?part=products" }, "Open Products");
    if (act.kind === "order") return h("a", { class: "b s", href: orderHref(o) }, "Open order");
    return null;
  }

  function fixForm(o, issue, fieldKey, key) {
    const def = M.FIX_FIELDS[fieldKey];
    const id = `fix-${o.id}-${fieldKey}`;
    const inp = h("input", { class: "in", type: "text", disabled: true, placeholder: "Loading the current value…", maxlength: 200, autocomplete: def.autocomplete || "off", inputmode: def.inputmode });
    const err = h("p", { class: "fld-err", id: `${id}-e`, role: "alert" });
    const save = button("Save and check again", { primary: true, type: "submit", disabled: true });
    const close = () => { S.send.fixing = null; repaintRow(o.id); const b = rowEls.get(o.id).querySelector(".do-fixbtn"); b && b.focus(); };
    const fld = field(def.label, inp, { id, hint: def.hint || "Enter the corrected value." });
    fld.append(err);
    inp.setAttribute("aria-describedby", `${id}-h ${id}-e`);
    const form = h("form", { class: "pn do-fix", novalidate: true,
      onkeydown: (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } },
      onsubmit: async (e) => {
        e.preventDefault();
        err.textContent = "";
        const v = M.buildShippingEdit(fieldKey, inp.value);
        if (!v.ok) { err.textContent = v.error; inp.focus(); return; }
        save.disabled = true;
        inp.disabled = true;
        save.lastChild.textContent = "Saving…";
        let saved = null;
        try {
          saved = await api.editShipping(o.id, v.body);
        } catch (ex) {
          if (!alive) return;
          err.textContent = `Could not save: ${ex.message || "something went wrong"}`;
          save.disabled = false; inp.disabled = false; save.lastChild.textContent = "Save and check again";
          return;
        }
        if (!alive) return;
        orderCache.delete(o.id);
        if (saved && saved.warning) S.send.rowNotes.set(o.id, String(saved.warning)); else S.send.rowNotes.delete(o.id);
        if (fieldKey === "country") o.shipCountry = v.body.country;
        S.send.fixing = null;
        try {
          await recheck([o.id], { focus: o.id });
          toast(`${refOf(o)} saved and checked again`);
        } catch (ex) {
          S.send.checks.delete(o.id); // the saved address changed, so the old result no longer applies
          repaintRow(o.id);
          renderBar();
          toast(`Saved, but the check failed: ${ex.message || "try Check again"}`, "error");
        }
      } },
      fld,
      h("div", { class: "row" }, save, button("Cancel", { onClick: close })));
    (async () => {
      let order = orderCache.get(o.id);
      if (!order) {
        try { order = (await fetchOrder(o.id)).order; orderCache.set(o.id, order); } catch { order = null; }
      }
      if (!alive || !form.isConnected) return;
      inp.disabled = false;
      save.disabled = false;
      inp.placeholder = "";
      if (order) inp.value = M.prefillValue(order, fieldKey);
      else err.textContent = "Could not load the current value. You can still type the new one.";
      inp.focus();
      inp.select();
    })();
    return form;
  }

  function previewBlock(o, c) {
    const rows = M.previewRows(c);
    if (!rows.length) return disclosure("What DSers will receive", h("p", { class: "mu" }, "No preview is available for this order."));
    return disclosure("What DSers will receive", [
      h("p", { class: "mu" }, "The first item row of this order, as it will appear in the file. Empty cells stay empty."),
      h("dl", { class: "kv" }, rows.map((r) => [h("dt", null, r.header), h("dd", null, r.empty ? h("span", { class: "mu" }, "(empty)") : r.value)]))]);
  }

  // ------------------------------------------------------------------ checking

  async function recheck(ids, { focus = "" } = {}) {
    const s = S.send;
    const res = [];
    for (const part of M.chunk(ids, M.CHECK_CHUNK)) {
      const r = await api.checkOrders(part);
      if (!alive) return;
      for (const c of (r && r.checks) || []) s.checks.set(c.orderId, c);
      res.push(r);
    }
    for (const id of ids) if (rowEls.has(id)) repaintRow(id, { focusHead: id === focus });
    renderBar();
    const sum = M.summarizeChecks(ids.map((id) => s.checks.get(id)).filter(Boolean));
    say(`Checked ${ids.length} ${ids.length === 1 ? "order" : "orders"}. ${M.summaryLine(sum)}.`);
  }

  async function onCheck() {
    const s = S.send;
    const sel = s.orders.filter((o) => s.selected.has(o.id)).map((o) => o.id);
    const todo = M.splitSelection(sel, s.checks).unchecked;
    const ids = todo.length ? todo : sel;
    s.busy = "check";
    renderBar();
    try {
      const parts = M.chunk(ids, M.CHECK_CHUNK);
      let done = 0;
      for (const part of parts) {
        s.progress = ids.length > M.CHECK_CHUNK ? `Checking ${done + part.length} of ${ids.length}…` : "Checking…";
        renderBar();
        await recheck(part);
        if (!alive) return;
        done += part.length;
      }
    } catch (err) {
      if (alive) toast(err.message || "The check did not finish", "error");
    } finally {
      if (alive) { s.busy = ""; s.progress = ""; renderBar(); }
    }
  }

  // ------------------------------------------------------------------ sending

  function confirmSend({ n, blocked, unchecked, later }) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; resolve(v); } m.close(); };
      const picker = formatPicker(M.readFormat(), () => {}, "dsers-send-fmt");
      const fact = (name, ...t) => h("li", null, icon(name, 16), h("span", null, ...t));
      const facts = [
        fact("check", h("b", null, `${n} will be sent`), " and marked Sent to supplier."),
        blocked > 0 && fact("alert", h("b", null, `${blocked} blocked`), ` ${blocked === 1 ? "stays" : "stay"} behind. Fix ${blocked === 1 ? "it" : "them"}, then send in the next file.`),
        unchecked > 0 && fact("alert", h("b", null, `${unchecked} not checked yet`), ` ${unchecked === 1 ? "stays" : "stay"} behind.`),
        later > 0 && fact("alert", h("b", null, `${later} more`), ` do not fit in this file (${M.EXPORT_CAP} orders per file). Send again for ${later === 1 ? "it" : "them"}.`)];
      const body = h("div", { class: "ds-form" },
        h("p", null, `${M.plural(n, "order")} will be marked Sent to supplier and a file will download. Orders with problems stay behind.`),
        h("ul", { class: "ds-facts" }, facts),
        picker.el,
        h("p", { class: "mu" }, "Sending does not place or pay for anything. You do that in DSers after uploading the file."));
      const m = modal({ title: "Send to DSers", body, onClose: () => { if (!done) { done = true; resolve(null); } },
        actions: [button("Cancel", { onClick: () => finish(null) }), button(`Send ${n === 1 ? "1 order" : `${n} orders`} and download`, { primary: true, onClick: () => finish({ format: picker.value() }) })] });
    });
  }

  /** Nobody can see this list: another page, or another tab of Fulfilment. What happens is then said in a message. */
  const away = () => !alive || !resultHost.isConnected;

  async function onSend() {
    const s = S.send;
    const sel = s.orders.filter((o) => s.selected.has(o.id)).map((o) => o.id);
    const split = M.splitSelection(sel, s.checks);
    if (!split.send.length) return;
    const plan = M.planSend(split.send);
    const choice = await confirmSend({ n: plan.now.length, blocked: split.blocked.length, unchecked: split.unchecked.length, later: plan.later.length });
    if (!choice || !alive) return;
    s.busy = "send";
    s.progress = "Sending…";
    renderBar();
    let payload = null;
    try {
      payload = await api.exportOrders(plan.now);
    } catch (err) {
      const failure = M.exportFailure(err);
      if (away()) toast([`${failure.title}.`, failure.message, ...failure.reasons].join(" "), "error");
      if (!alive) return undefined;
      S.result = { kind: "failed", failure };
      s.busy = ""; s.progress = "";
      renderAll();
      if (failure.unsure) { refresh(); loadSend(); loadSent(); } // show what really happened
      return scrollToResult();
    }
    // From here the orders are marked as sent, so the file is made even if the person has gone to another page.
    const result = { kind: "sent", payload, count: payload.count, requested: plan.now.length, later: plan.later.length, format: choice.format, blob: null, fileName: `${payload.fileBase}.${choice.format}`, buildError: "" };
    S.result = result;
    s.progress = "Building the file…";
    renderBar();
    try {
      const file = await buildAndSave(payload, choice.format);
      result.blob = file.blob;
      result.fileName = file.fileName;
    } catch (err) {
      result.buildError = err.message || "The file could not be built.";
    }
    if (away()) toast(result.buildError ? "The orders were sent, but the file did not download. Download it from Supplier files." : `${M.plural(payload.count, "order")} sent. The file was downloaded.`, result.buildError ? "error" : "ok");
    if (!alive) return undefined;
    s.busy = ""; s.progress = "";
    for (const id of plan.now) { s.checks.delete(id); }
    refresh();
    say(`${M.plural(payload.count, "order")} sent to DSers.`);
    await Promise.all([loadSend(), loadSent()]);
    scrollToResult();
  }

  function scrollToResult() {
    const el = resultHost.querySelector(".do-result");
    if (el) { el.focus({ preventScroll: true }); el.scrollIntoView({ block: "start", behavior: window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); }
  }

  function renderResult() {
    const r = S.result;
    clear(resultHost);
    if (!r) return;
    const dismiss = button("Dismiss", { small: true, onClick: () => { S.result = null; renderResult(); } });
    const headRow = (title) => h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "do-res-h" }, title), dismiss);
    if (r.kind === "bulk") {
      resultHost.append(h("section", { class: "pn do-result", tabindex: "-1", "aria-labelledby": "do-res-h" },
        headRow(r.stopped ? `Stopped after ${r.done} of ${r.requested}` : `${M.plural(r.done, "order")} ${r.phrase}, ${r.skipped.length} left as ${r.skipped.length === 1 ? "it was" : "they were"}`),
        callout("bad", r.stopped && h("p", null, r.stopped), r.skipped.length > 0 && h("ul", null, r.skipped.map((x) => h("li", null, x))), h("p", null, "Orders that were skipped are still in the list, unchanged."))));
      return;
    }
    if (r.kind === "failed") {
      const f = r.failure;
      resultHost.append(h("section", { class: "pn do-result", tabindex: "-1", "aria-labelledby": "do-res-h" },
        headRow(f.title),
        callout("bad",
          f.nothing ? h("p", null, f.raced ? "Someone else sent these orders first, or they changed while the file was being made. Nothing was sent from here." : "None of the selected orders could be sent. Nothing changed, and the orders are still in the To send list.") : h("p", null, f.message),
          f.reasons.length > 0 ? h("ul", null, f.reasons.map((x) => h("li", null, x))) : f.nothing ? h("p", null, f.message) : null),
        h("p", { class: "mu" }, "Fix the blocked orders using the Fix buttons, check them again, then send.")));
      return;
    }
    const left = Math.max(0, r.requested - r.count);
    const steps = M.sentToDsersSteps();
    resultHost.append(h("section", { class: "pn do-result", tabindex: "-1", "aria-labelledby": "do-res-h" },
      headRow(`${M.plural(r.count, "order")} sent to DSers`),
      r.buildError
        ? callout("bad", h("b", null, "The orders are marked Sent to supplier, but the file did not download."), h("p", null, r.buildError), h("p", null, "Use Download again. It builds the same file from the orders."))
        : callout("ok", "Your file downloaded: ", h("b", null, r.fileName)),
      left > 0 && callout("warn", `${M.plural(left, "order")} did not go in the file and ${left === 1 ? "is" : "are"} still in To send.`),
      r.later > 0 && callout("warn", `${M.plural(r.later, "more order")} did not fit in this file. Select ${r.later === 1 ? "it" : "them"} and send again.`),
      r.payload.warnings && r.payload.warnings.length > 0 && callout("warn", h("b", null, "About this file"), h("ul", null, r.payload.warnings.map((w) => h("li", null, w)))),
      h("div", { class: "row" },
        button(r.blob ? "Download again" : "Try the download again", { icon: "download", primary: !r.blob, onClick: asyncClick(async () => {
          if (!r.blob) { const f = await buildAndSave(r.payload, r.format); r.blob = f.blob; r.fileName = f.fileName; r.buildError = ""; renderResult(); toast("File downloaded"); return; }
          const lib = await M.loadSheetLib();
          lib.saveBlob(r.blob, r.fileName);
        }) }),
        button("See sent orders", { onClick: () => show("sent") })),
      h("div", { class: "ds-form" },
        h("h3", { class: "ph2" }, "What to do next"),
        h("ol", { class: "ds-ol" }, steps.map((t) => h("li", null, t))))));
  }

  // ------------------------------------------------------------------ "Sent to supplier"

  function sentView() {
    const s = S.sent;
    rowEls.clear();
    if (s.loading) return spinner("Loading orders sent to DSers…");
    if (s.error) return errorState(s.error, () => loadSent());
    if (!s.orders.length) return emptyBox("No orders are waiting for DSers", "Orders you send to DSers appear here until you mark them as ordered.");
    const ids = s.orders.map((o) => o.id);
    return h("div", { class: "pg" },
      h("p", { class: "mu" }, "Once you have placed and paid for these orders in DSers, mark them as ordered. If the file was wrong, undo the send."),
      h("section", { class: "pn flush", "aria-label": "Orders sent to DSers" },
        selectAllRow(s, ids, "orders"),
        h("ul", { class: "do-list" }, s.orders.map((o) => {
          const li = h("li", { class: "do-row" + (s.selected.has(o.id) ? " sel" : ""), "data-id": o.id },
            h("div", { class: "do-main" },
              checkbox(s, o),
              h("div", { class: "do-id" },
                h("a", { class: "do-ref", href: orderHref(o) }, refOf(o)),
                h("span", null, o.customerName || o.customerEmail || "No name"),
                h("span", { class: "mu" }, orderFacts(o, listDateText(o)))),
              h("div", { class: "do-state" }, M.moneyBack(o) ? iconBadge(`${o.paymentStatus === "refunded" ? "Refunded" : "Disputed"}: do not order it`, "r", "alert") : o.needsReview ? iconBadge("Needs review", "y", "alert") : iconBadge("Sent to supplier", "bl", "upload"))));
          rowEls.set(o.id, li);
          return li;
        })),
        s.next && h("div", { class: "more do-more" }, button("Load more orders", { onClick: asyncClick(() => loadSent({ more: true })) }))));
  }

  async function runBulk(ids, size, fn, label) {
    let done = 0;
    const errors = [];
    let stopped = "";
    for (const part of M.chunk(ids, size)) {
      S.sent.progress = `${label} ${Math.min(done + part.length, ids.length)} of ${ids.length}…`;
      renderBar();
      try {
        const out = M.bulkOutcome(await fn(part), part.length);
        done += out.done;
        errors.push(...out.errors);
      } catch (err) {
        stopped = err.message || "Something went wrong";
        break;
      }
    }
    if (!alive || (away() && (stopped || errors.length))) toast(stopped || errors.length ? `${done} of ${ids.length} orders changed. ${stopped || "Some were left as they were."}` : `${M.plural(done, "order")} changed`, stopped || errors.length ? "error" : "ok");
    return { done, errors, stopped };
  }

  async function onMarkOrdered() {
    const s = S.sent;
    const picked = s.orders.filter((o) => s.selected.has(o.id));
    const ids = picked.filter((o) => !M.moneyBack(o) && !o.needsReview).map((o) => o.id);
    const left = picked.length - ids.length;
    if (!ids.length) { if (left) toast("Not changed: refunded, disputed and held orders should not be ordered.", "error"); return; }
    const ok = await confirmDialog({ title: ids.length === 1 ? "Mark 1 order as ordered?" : `Mark ${ids.length} orders as ordered?`, message: `Only do this once you have placed and paid for the order in DSers. This does not place anything for you.${left ? ` Left out: ${M.plural(left, "order")} that ${left === 1 ? "is" : "are"} refunded, disputed or held for review.` : ""}`, confirmLabel: ids.length === 1 ? "Mark as ordered" : `Mark ${ids.length} as ordered` });
    if (!ok || !alive) return;
    s.busy = "mark";
    const r = await runBulk(ids, M.MARK_CHUNK, api.markOrdered, "Marking");
    if (!alive || !r) return;
    s.busy = ""; s.progress = "";
    await finishBulk(r, "marked as ordered", ids.length);
  }

  async function onUndo() {
    const s = S.sent;
    const ids = s.orders.filter((o) => s.selected.has(o.id)).map((o) => o.id);
    if (!ids.length) return;
    const ok = await confirmDialog({ title: ids.length === 1 ? "Undo send for 1 order?" : `Undo send for ${ids.length} orders?`, message: `${ids.length === 1 ? "This order goes" : "These orders go"} back to the To send list. If you already uploaded the file to DSers, delete ${ids.length === 1 ? "this order" : "these orders"} there too, or you could buy ${ids.length === 1 ? "it" : "them"} twice.`, confirmLabel: "Undo send", danger: true });
    if (!ok || !alive) return;
    s.busy = "undo";
    const r = await runBulk(ids, M.RELEASE_CHUNK, api.releaseOrders, "Undoing");
    if (!alive || !r) return;
    s.busy = ""; s.progress = "";
    await finishBulk(r, "back in To send", ids.length);
  }

  async function finishBulk(r, phrase, requested) {
    refresh();
    S.sent.selected = new Set();
    if (r.stopped || r.errors.length) {
      S.result = { kind: "bulk", done: r.done, requested, phrase, skipped: r.errors, stopped: r.stopped };
      toast(r.stopped ? `Stopped after ${r.done} of ${requested}` : `${r.done} ${phrase}. ${M.plural(r.errors.length, "order")} left as ${r.errors.length === 1 ? "it was" : "they were"}.`, "error");
    } else toast(`${M.plural(r.done, "order")} ${phrase}`);
    say(`${M.plural(r.done, "order")} ${phrase}.`);
    await Promise.all([loadSent(), loadSend()]);
  }

  // ------------------------------------------------------------------ sticky action bar

  function renderBar() {
    if (!alive) return;
    clear(barHost);
    if (S.view === "send") {
      const s = S.send;
      const sel = s.orders.filter((o) => s.selected.has(o.id)).map((o) => o.id);
      if (!sel.length && !s.busy) return;
      const split = M.splitSelection(sel, s.checks);
      const sum = M.summarizeChecks(sel.map((id) => s.checks.get(id)).filter(Boolean));
      const busy = !!s.busy;
      const needCheck = split.unchecked.length > 0;
      const checkBtn = button(needCheck ? (split.unchecked.length === 1 ? "Check 1 order" : `Check ${split.unchecked.length} orders`) : "Check again", { small: true, icon: "check", primary: needCheck && split.send.length === 0, disabled: busy || !sel.length, onClick: onCheck });
      const sendBtn = button(M.sendLabel(Math.min(split.send.length, M.EXPORT_CAP)), { small: true, icon: "upload", primary: !(needCheck && split.send.length === 0), disabled: busy || split.send.length === 0, onClick: onSend, title: split.send.length ? "" : "Check the selected orders first. Orders that pass can be sent." });
      barHost.append(bulkBar("Actions for the selected orders",
        h("strong", null, s.busy ? (s.progress || "Working…") : `${sel.length} selected`),
        !s.busy && h("span", { class: "mu" }, M.summaryLine(sum, split.unchecked.length) || "Not checked yet"),
        split.send.length > M.EXPORT_CAP && h("span", { class: "mu" }, `${M.EXPORT_CAP} orders go in each file. The rest stay selected for the next one.`),
        h("span", { class: "grow" }),
        button("Clear", { small: true, disabled: busy, onClick: () => { s.selected = new Set(); for (const [id, li] of rowEls) { li.classList.remove("sel"); const c = li.querySelector(".do-ck input"); if (c) c.checked = false; } s.syncAll && s.syncAll(); renderBar(); } }),
        checkBtn, sendBtn));
      return;
    }
    const s = S.sent;
    const sel = s.orders.filter((o) => s.selected.has(o.id));
    if (!sel.length && !s.busy) return;
    const busy = !!s.busy;
    barHost.append(bulkBar("Actions for the selected orders",
      h("strong", null, s.busy ? (s.progress || "Working…") : `${sel.length} selected`),
      h("span", { class: "grow" }),
      button("Clear", { small: true, disabled: busy, onClick: () => { s.selected = new Set(); renderView(); } }),
      button("Undo send", { small: true, disabled: busy, onClick: onUndo }),
      button(sel.length === 1 ? "Mark 1 as ordered" : `Mark ${sel.length} as ordered`, { small: true, primary: true, icon: "check", disabled: busy, onClick: onMarkOrdered })));
  }

  // ------------------------------------------------------------------ go
  renderAll();
  loadSend();
  loadSent();
  const stop = () => { alive = false; };
  stop.setView = (v) => { if (S.view !== v) { S.view = v; renderAll(); } };
  return stop;
}
