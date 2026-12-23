// Inbox: contact messages (status filter, detail, mark read/replied/archive) and email signups (search, CSV export).
// Not on a board: follows the same visual language as Orders. Sidebar badge = number of new messages.
// ADAPTER (docs/api-admin-operations.md, "Inbox"):
//   GET  /api/admin/inbox/messages?status=open|new|read|replied|archived|all&cursor&limit -> { messages, nextCursor, counts: { new, read, replied, archived } }
//   POST /api/admin/inbox/messages/:id/status { status } -> { message }      DELETE /api/admin/inbox/messages/:id (owner)
//   GET  /api/admin/inbox/signups?q&cursor&limit -> { signups: [{ id, email, source, createdAt }], nextCursor }
//   GET  /api/admin/inbox/signups/export?cursor&limit -> CSV text, header X-Next-Cursor when more remain
//   DELETE /api/admin/inbox/signups/:id
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { dateTime, relative } from "../lib/format.js";
import { hostPage } from "../lib/page.js";
import { route, setQuery } from "../lib/router.js";
import { isOwner } from "../lib/state.js";
import { asyncClick, badge, button, confirmDialog, debounce, emptyState, input, loadMore, select as selectInput, spinner, table, tabs, toast } from "../lib/ui.js";
import { downloadText, loadErrorBox } from "./ops-kit.js";
import { looksLikeOrderRef } from "./ops-logic.js";

const listMessages = (q) => api.get("/api/admin/inbox/messages", q);
const setStatus = async (id, status) => (await api.post(`/api/admin/inbox/messages/${encodeURIComponent(id)}/status`, { status })).message;
const deleteMessage = (id) => api.del(`/api/admin/inbox/messages/${encodeURIComponent(id)}`);
const listSignups = (q) => api.get("/api/admin/inbox/signups", q);
const deleteSignup = (id) => api.del(`/api/admin/inbox/signups/${encodeURIComponent(id)}`);

const FILTERS = [
  { id: "open", label: "Open" },
  { id: "new", label: "New" },
  { id: "replied", label: "Replied" },
  { id: "archived", label: "Archived" },
  { id: "all", label: "All" },
];
const STATUS_TONE = { new: "r", read: "", replied: "g", archived: "" };
const STATUS_LABEL = { new: "New", read: "Read", replied: "Replied", archived: "Archived" };
const TOPIC_LABEL = (t) => String(t || "").replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());

function pushBadge(counts) {
  if (counts) window.dispatchEvent(new CustomEvent("admin:badges", { detail: { inboxCount: counts.new || 0 } }));
}

route("/customers/messages", (ctx) => hostPage(ctx, { sub: "Messages from your store's contact form.", parts: [{ id: "messages", mount: (host) => mountMessages(host, ctx) }] }));
route("/marketing/signups", (ctx) => hostPage(ctx, { sub: "People who signed up on your store.", parts: [{ id: "signups", mount: (host) => mountSignups(host) }] }));

// ======================================================================================= Messages
async function mountMessages(host, ctx) {
  let filter = FILTERS.some((f) => f.id === ctx.query.get("status")) ? ctx.query.get("status") : "open";
  let items = [];
  let next = null;
  let counts = null;
  let selId = ctx.query.get("id") || null;
  const statusHost = h("div");
  const listHost = h("div", { class: "ib-list", role: "list", "aria-label": "Messages" });
  const moreHost = h("div");
  const detail = h("section", { class: "pn ib-detail", "aria-live": "polite" });
  const listPanel = h("section", { class: "pn ib-listpn" }, listHost, moreHost);
  host.append(statusHost, h("div", { class: "ib-two" }, listPanel, detail));

  const countFor = (id) => {
    if (!counts) return null;
    const c = counts;
    return id === "open" ? (c.new || 0) + (c.read || 0) : id === "all" ? (c.new || 0) + (c.read || 0) + (c.replied || 0) + (c.archived || 0) : c[id] || 0;
  };
  function drawStatus() {
    const hadFocus = statusHost.contains(document.activeElement);
    const sel = selectInput(FILTERS.map((f) => { const n = countFor(f.id); return { value: f.id, label: n === null ? f.label : `${f.label} (${n})` }; }), filter, (e) => { filter = e.target.value; setQuery({ status: filter === "open" ? null : filter, id: null }); selId = null; load(true); }, { ariaLabel: "Show messages" });
    clear(statusHost).append(h("div", { class: "bar" }, sel));
    if (hadFocus) sel.focus({ preventScroll: true });
  }

  async function load(reset) {
    if (reset) { items = []; next = null; clear(listHost).append(spinner()); }
    const r = await listMessages({ status: filter, cursor: reset ? undefined : next, limit: 30 });
    items = reset ? r.messages : items.concat(r.messages);
    next = r.nextCursor;
    if (r.counts) { counts = r.counts; pushBadge(counts); }
    drawStatus(); drawList();
    if (!items.find((m) => m.id === selId)) { selId = items[0] ? items[0].id : null; }
    drawDetail();
  }
  function drawList() {
    clear(listHost);
    if (items.length) listHost.setAttribute("role", "list"); else listHost.removeAttribute("role");
    if (!items.length) listHost.append(emptyState(filter === "open" ? "No open messages" : "No messages here", filter === "open" ? "New messages from the contact form appear here." : "Try another filter."));
    for (const m of items) {
      const on = m.id === selId;
      listHost.append(h("button", { type: "button", role: "listitem", class: "ib-item" + (on ? " on" : "") + (m.status === "new" ? " unread" : ""), "aria-current": on ? "true" : undefined, onclick: () => select(m.id) },
        h("div", { class: "row between" }, h("b", { class: "ib-from" }, m.name || m.email), h("span", { class: "mu ib-when" }, relative(m.createdAt))),
        h("div", { class: "ib-topic" }, m.status === "new" && h("span", { class: "dot ib-dot", role: "img", "aria-label": "New" }), TOPIC_LABEL(m.topic) || "Message", m.orderRef && h("span", { class: "mu" }, ` · ${m.orderRef}`)),
        h("div", { class: "mu ib-snip" }, String(m.message || "").replace(/\s+/g, " ").slice(0, 110))));
    }
    clear(moreHost).append(loadMore(!!next, async () => { await load(false); }) || "");
  }
  async function select(id) {
    selId = id; setQuery({ id });
    drawList(); drawDetail();
    const m = items.find((x) => x.id === id);
    if (m && m.status === "new") { try { await update(m, "read", true); } catch { /* leave as new */ } }
  }
  async function update(m, status, quiet) {
    const r = await setStatus(m.id, status);
    Object.assign(m, r);
    // the status moved the message between filters: refresh the counts (the message itself stays visible until the list reloads)
    const c = await listMessages({ status: filter, limit: 1 });
    counts = c.counts || counts; pushBadge(counts);
    if (!quiet) toast(`Marked ${STATUS_LABEL[status].toLowerCase()}`);
    drawStatus(); drawList(); drawDetail();
  }
  function drawDetail() {
    clear(detail);
    const m = items.find((x) => x.id === selId);
    if (!m) { detail.append(emptyState("Select a message", "Pick a message to read it.")); return; }
    const subject = `Re: your message to us${m.orderRef ? ` (order ${m.orderRef})` : ""}`;
    const kv = h("dl", { class: "kv" },
      h("dt", null, "From"), h("dd", null, m.name, " ", h("a", { href: `mailto:${m.email}` }, `<${m.email}>`)),
      h("dt", null, "Topic"), h("dd", null, TOPIC_LABEL(m.topic) || "–"),
      m.orderRef && h("dt", null, "Order"), m.orderRef && h("dd", null, looksLikeOrderRef(m.orderRef) ? h("a", { href: `#/orders?q=${encodeURIComponent(m.orderRef.trim())}` }, m.orderRef) : m.orderRef),
      m.country && h("dt", null, "Country"), m.country && h("dd", null, m.country),
      h("dt", null, "Received"), h("dd", null, dateTime(m.createdAt)));
    const act = (label, status, o = {}) => button(label, { small: true, ...o, onClick: asyncClick(() => update(m, status)) });
    detail.append(
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, TOPIC_LABEL(m.topic) || "Message"), badge(STATUS_LABEL[m.status] || m.status, STATUS_TONE[m.status] || "")),
      kv,
      h("div", { class: "ib-msg", tabindex: "0", "aria-label": "Message text" }, m.message),
      h("p", { class: "hint mu" }, "Replies are sent from your own mailbox: this admin doesn't send email yet. Use Reply, then mark the message replied so it leaves the open list."),
      h("div", { class: "row" },
        h("a", { class: "b p", href: `mailto:${m.email}?subject=${encodeURIComponent(subject)}` }, icon("inbox", 16), "Reply by email"),
        m.status !== "replied" && act("Mark replied", "replied"),
        m.status !== "archived" && act("Archive", "archived"),
        (m.status === "replied" || m.status === "archived" || m.status === "read") && act("Mark as new", "new"),
        isOwner() && button("Delete", { small: true, danger: true, icon: "trash", onClick: async () => {
          const ok = await confirmDialog({ title: "Delete this message?", message: "This permanently erases the message and the sender's details (for a privacy request). It can't be undone.", confirmLabel: "Delete permanently", danger: true });
          if (!ok) return;
          try { await deleteMessage(m.id); } catch (err) { toast(err.message, "error"); return; }
          items = items.filter((x) => x.id !== m.id); selId = items[0] ? items[0].id : null;
          toast("Message deleted");
          const c = await listMessages({ status: filter, limit: 1 }).catch(() => null);
          if (c && c.counts) { counts = c.counts; pushBadge(counts); }
          drawStatus(); drawList(); drawDetail();
        } })));
  }
  drawStatus();
  await load(true);
}

// ======================================================================================= Signups
async function mountSignups(host) {
  let items = [];
  let next = null;
  let q = "";
  const listHost = h("div");
  const moreHost = h("div");
  const search = input({ type: "search", placeholder: "Search email addresses", onInput: debounce((e) => { q = e.target.value.trim(); load(true).catch((err) => toast(err.message, "error")); }, 300) });
  search.setAttribute("aria-label", "Search email addresses");
  search.classList.add("search");
  const exportBtn = button("Export CSV", { icon: "download", onClick: asyncClick(exportCsv) });
  host.append(h("section", { class: "pn" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Email signups"), exportBtn), h("p", { class: "mu hint" }, "People who signed up on the storefront. Only email addresses and the signup source are stored."), h("div", { class: "bar" }, search), listHost, moreHost));

  async function load(reset) {
    if (reset) { items = []; next = null; }
    const r = await listSignups({ q: q || undefined, cursor: reset ? undefined : next, limit: 50 });
    items = reset ? r.signups : items.concat(r.signups);
    next = r.nextCursor;
    draw();
  }
  function draw() {
    clear(listHost).append(table([
      { label: "Email", render: (s) => h("b", null, s.email) },
      { label: "Source", render: (s) => s.source || "–" },
      { label: "Signed up", render: (s) => dateTime(s.createdAt) },
      { label: "", align: "right", render: (s) => h("button", { type: "button", class: "b s", "aria-label": `Delete ${s.email}`, title: "Delete", onclick: async () => {
        const ok = await confirmDialog({ title: "Delete this signup?", message: `${s.email} is removed from the list.`, confirmLabel: "Delete", danger: true });
        if (!ok) return;
        try { await deleteSignup(s.id); items = items.filter((x) => x.id !== s.id); draw(); toast("Signup deleted"); } catch (err) { toast(err.message, "error"); }
      } }, icon("trash", 14)) },
    ], items, { empty: emptyState(q ? "No matches" : "No signups yet", q ? "Try a different search." : "Addresses appear here when visitors use the signup form.") }));
    clear(moreHost).append(loadMore(!!next, async () => { await load(false); }) || "");
  }
  /** Follows X-Next-Cursor so one click exports every address (the server sends up to 5000 rows per call). */
  async function exportCsv() {
    let cursor;
    let csv = "";
    let pages = 0;
    do {
      const url = `/api/admin/inbox/signups/export${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`;
      const res = await fetch(url, { credentials: "same-origin", headers: { accept: "text/csv" } });
      if (!res.ok) { let msg = `HTTP ${res.status}`; try { msg = (await res.json()).message || msg; } catch { /* keep */ } throw new Error(msg); }
      const text = await res.text();
      csv += pages === 0 ? text : text.replace(/^[^\r\n]*\r?\n/, "");
      cursor = res.headers.get("X-Next-Cursor") || undefined;
      pages++;
    } while (cursor && pages < 40);
    downloadText(`email-signups-${new Date().toISOString().slice(0, 10)}.csv`, csv, "text/csv;charset=utf-8");
    toast("Signups exported");
  }
  await load(true);
}
