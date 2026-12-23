// The design workspace: an editor on the left, the store as it would look on the right, and one way to publish. It hosts the editors for the
// home page, product and category pages, menus, footer, policies, the ticker and the theme's style. An editor only knows its own fields; it gets
//   env.load(key)    -> the published version (design-docs.js)
//   env.doc({ key, label, href, get, saved, set, problems, committed, target? })  -> { touch() }   call it last: it may put a kept draft back
//        get() the edited value ready to publish, saved() the published one in the same shape, set(value) shows another value,
//        raw() and setRaw(v) the editor's own state, unfinished rows included, for undo; norm(v) any stored version in get()'s shape
//        problems() what stops it from being published, committed(raw) after publishing, target() the page to preview
// Everything else is here: drafts kept in this browser, undo, discard, history, publishing one or several things, and the preview.
import { api } from "../lib/api.js";
import { allDrafts, dropDraft, getDraft, putDraft, timeline } from "../lib/drafts.js";
import { dateTime } from "../lib/format.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { setGuard } from "../lib/leave.js";
import { PREVIEW_PAGES, pageRequest, previewDialog, previewFrame, segmented, startWidth, widthSwitch } from "../lib/preview.js";
import { navigate, onLeave, setQuery } from "../lib/router.js";
import { isOwner, state } from "../lib/state.js";
import { button, checkbox, confirmDialog, modal, spinner, tabs, toast } from "../lib/ui.js";
import { errorLines, warningsText } from "./content-api.js";
import { docFor, previewPart, usable } from "./design-docs.js";
import { confirmLeave, loadErrorBox, notice } from "./ops-kit.js";
import { clone, same } from "./ops-logic.js";

/** workspace(ctx, { sub, parts: [{ id, label, mount, choose? }], param, label }) -> Node. `choose`: the preview offers Home, Category and Product. */
export function workspace(ctx, { sub, parts, param = "part", label }) {
  let part = parts.find((p) => p.id === ctx.query.get(param)) || parts[0];
  let seq = 0;
  let kept = true;           // false when this browser cannot store drafts
  let docs = new Map();      // the documents on screen: key -> { def, ops, base }
  let loaded = new Map();    // key -> stamp of what env.load read
  let snapTimer = null;
  let publishing = false;
  const past = timeline();
  const view = { page: part.start || "home", width: startWidth() };

  // ---- pieces of the page
  const tabBar = h("div");
  const status = h("div", { class: "dw-st" });
  const notes = h("div");
  const body = h("div", { class: "c-body dw-b" });
  const frame = previewFrame({
    width: view.width, title: () => "Preview of your store with your unpublished changes", body: previewBody,
    missing: "This page has nothing to show yet.",
    why: () => here().flatMap((d) => d.def.problems())[0],
    onPage: (r) => pages.show(r.path === "/" ? "home" : r.path.startsWith("/collections/") ? "category" : r.path.startsWith("/products/") ? "product" : ""),
  });
  const pages = segmented("Page to preview", PREVIEW_PAGES, view.page, (p) => { view.page = p; frame.page(); });
  const right = h("section", { class: "dw-r", "aria-label": "Live preview" },
    h("div", { class: "pvw-bar" }, h("h2", { class: "ph2 grow" }, "Live preview"), pages, widthSwitch(view.width, (w) => { view.width = w; frame.setWidth(w); })), frame.el);
  const left = h("div", { class: "dw-l" }, notes, body);
  const grid = h("div", { class: "dw-g" }, left, right);
  const turn = h("div", { class: "dw-turn" }, segmented("Show", [["edit", "Edit"], ["preview", "Preview"]], "edit", (v) => { grid.classList.toggle("see", v === "preview"); if (v === "preview") frame.refresh(true); }));

  const undoBtn = h("button", { type: "button", class: "b", "aria-label": "Undo", title: "Undo", disabled: true, onclick: () => step("undo") }, icon("undo", 16));
  const redoBtn = h("button", { type: "button", class: "b", "aria-label": "Redo", title: "Redo", disabled: true, onclick: () => step("redo") }, icon("redo", 16));
  const discardBtn = button("Discard", { disabled: true, onClick: discard });
  const publishBtn = button("Publish", { primary: true, disabled: true, onClick: publish });
  publishBtn.dataset.save = "";
  const mine = [undoBtn, redoBtn, button("History", { onClick: openHistory }), discardBtn, publishBtn];

  // ---- what is unpublished
  const dirty = (d) => !same(d.def.get(), d.def.saved());
  const here = () => [...docs.values()].filter((d) => !d.waiting && dirty(d));
  /** Every unpublished edit: the ones on this page as they are now, and the ones kept from other pages. */
  function pending() {
    const out = Object.values(allDrafts()).filter((d) => usable(d.key, d.value) && (!docs.has(d.key) || docs.get(d.key).waiting || (!dirty(docs.get(d.key)) && !docs.get(d.key).mine)));
    for (const d of here()) out.push(record(d));
    return out;
  }
  const record = (d) => ({ key: d.def.key, label: d.def.label, href: d.def.href, value: clone(d.def.get()), base: d.base, ok: !d.def.problems().length });

  function previewBody() {
    const first = [...docs.values()].find((d) => d.def.target);
    const target = part.choose || !first ? pageRequest(view.page) : first.def.target();
    const req = { ...target };
    const owner = isOwner();
    for (const p of pending()) {
      // Unfinished edits from other pages stay out. The one on screen is tried: if the page cannot be drawn with it, the note says what is missing.
      if ((!p.ok && !docs.has(p.key)) || (p.key.startsWith("theme:") && !owner)) continue;
      const piece = previewPart(p.key, p.value);
      if (piece.blocks) req.blocks = { ...req.blocks, ...piece.blocks };
      if (piece.menus) req.menus = piece.menus;
      if (piece.themeId && activeTheme === piece.themeId) Object.assign(req, piece);
      if (first && p.key === first.def.key && p.key.startsWith("layout:")) req.layout = p.value;
    }
    return req;
  }
  let activeTheme = null;
  if (isOwner()) api.get("/api/admin/theme").then((t) => { if (t.selectable) { activeTheme = t.activeId; frame.refresh(); } }).catch(() => {});

  // ---- after every edit
  const rawOf = (d) => (d.def.raw ? d.def.raw() : d.def.get());
  const setRaw = (d, v) => (d.def.setRaw || d.def.set)(v);
  const snap = () => JSON.stringify([...docs].map(([k, d]) => [k, rawOf(d)]));
  /** Runs something that draws the fields again, and puts the cursor back in the same field. */
  function keepFocus(fn) {
    const was = document.activeElement;
    const all = () => [...body.querySelectorAll("input,textarea,select,button,[contenteditable]")];
    const i = body.contains(was) ? all().indexOf(was) : -1;
    const at = i >= 0 && typeof was.selectionStart === "number" ? [was.selectionStart, was.selectionEnd] : null;
    fn();
    if (i < 0 || body.contains(document.activeElement)) return;
    const el = all()[i];
    if (!el) return;
    el.focus({ preventScroll: true });
    if (at) try { el.setSelectionRange(...at); } catch { /* not a text field */ }
  }
  function touch() {
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => { past.push(snap()); paint(); }, 400); // a burst of typing is one step
    keep(); paint(); frame.refresh();
  }
  /** `mine`: the kept draft came from this tab. Another tab's draft is never removed from here. */
  function keep() {
    let ok = true;
    for (const d of docs.values()) {
      if (d.waiting) continue;
      if (dirty(d)) { ok = putDraft(record(d)) && ok; d.mine = true; } else if (d.mine) { dropDraft(d.def.key); d.mine = false; }
    }
    kept = ok;
  }
  /** With nowhere to keep them, edits on this tab would be lost by moving on. */
  const mayLeave = async () => { keep(); return kept || confirmLeave(() => here().length > 0); };
  function paint() {
    const all = pending();
    const bad = here().some((d) => d.def.problems().length);
    undoBtn.disabled = !past.canUndo && !typing();
    redoBtn.disabled = !past.canRedo;
    discardBtn.disabled = !here().length;
    publishBtn.disabled = publishing || !all.length || (all.length === 1 && bad);
    publishBtn.title = bad && all.length === 1 ? "Fix the problems listed on the page first" : "";
    publishBtn.textContent = all.length > 1 ? `Publish (${all.length})` : "Publish";
    if (all.length > 1) publishBtn.setAttribute("aria-label", `Publish ${all.length} changes`); else publishBtn.removeAttribute("aria-label");
    status.classList.toggle("bad", !kept && all.length > 0);
    const text = !all.length ? "" : kept ? "Not published yet. Your changes are kept in this browser." : "Not published yet. This browser cannot keep drafts, so publish before you leave.";
    if (status.dataset.text !== `${text}${all.length}`) {
      status.dataset.text = `${text}${all.length}`;
      clear(status);
      if (text) status.append(h("span", { role: "status" }, text), button(all.length === 1 ? "1 unpublished change" : `${all.length} unpublished changes`, { small: true, onClick: openPublish }));
    }
  }
  /** True while the last edit is not in the undo list yet. */
  const typing = () => docs.size > 0 && past.now !== undefined && past.now !== snap();
  function step(way) {
    clearTimeout(snapTimer);
    if (way === "undo") past.push(snap());
    const s = past[way]();
    if (s) for (const [k, v] of JSON.parse(s)) { const d = docs.get(k); if (d && !same(rawOf(d), v)) keepFocus(() => setRaw(d, v)); }
    keep(); paint(); frame.refresh();
  }
  function discard() {
    clearTimeout(snapTimer); past.push(snap());
    for (const d of here()) d.def.set(clone(d.def.saved()));
    past.push(snap());
    keep(); paint(); frame.refresh();
    toast("Changes discarded. Undo brings them back.");
  }

  // ---- publishing
  class Changed extends Error {}
  async function send(p, force = false) {
    const ops = docFor(p.key);
    if (!force && ops.stamp(await ops.read()) !== p.base) throw new Changed("Somebody published a different version after you started.");
    const { raw, warnings } = await ops.write(p.value);
    frame.stale();
    const d = docs.get(p.key);
    const stamp = ops.stamp(raw);
    if (d) {
      d.base = stamp; d.mine = true;
      const later = clone(rawOf(d)); const typed = !same(d.def.get(), p.value); // typed while it was saving
      keepFocus(() => { d.def.committed(raw); if (typed) setRaw(d, later); });
    }
    // Off this page meanwhile: only what was published is done. Anything typed after that stays a draft, now based on the new version.
    const left = getDraft(p.key);
    if (left && same(left.value, p.value)) dropDraft(p.key); else if (left && !d) putDraft({ ...left, base: stamp });
    return warnings || [];
  }
  const settle = () => { past.push(snap()); keep(); paint(); frame.refresh(); };
  /** While the editor waits for a choice between two versions, nothing else may touch them. */
  function choosing() {
    if (![...docs.values()].some((d) => d.waiting)) return false;
    toast("First choose which version to keep", "error");
    const b = notes.querySelector("button"); if (b) b.focus();
    return true;
  }
  async function publish() {
    if (choosing()) return;
    const all = pending();
    if (all.length !== 1 || !docs.has(all[0].key)) return openPublish();
    if (publishing) return;
    publishing = true; paint();
    try { toast(`${all[0].label} published.${warningsText(await send(all[0]))} Visitors see it within a minute.`); clear(notes); } catch (err) {
      if (err instanceof Changed) await overwrite(all[0]);
      else clear(notes).append(notice([h("b", null, "Not published. "), errorLines(err).join(" ")], "error"));
    } finally { publishing = false; settle(); }
  }
  async function overwrite(p) {
    if (!(await confirmDialog({ title: "Publish over a newer version?", message: `${p.label} was published by somebody else after you started. Publishing now replaces their version. You can bring it back from History.`, confirmLabel: "Publish mine", danger: true }))) return false;
    try { await send(p, true); toast(`${p.label} published.`); return true; } catch (err) { clear(notes).append(notice([h("b", null, "Not published. "), errorLines(err).join(" ")], "error")); return false; }
  }
  /** The list of everything unpublished, with what happened to each one. */
  function openPublish() {
    if (choosing()) return;
    const rows = pending().map((p) => ({ p, on: p.ok, result: h("p", { class: "mu", role: "status" }, p.ok ? "" : "Has problems to fix first.") }));
    const list = h("ul", { class: "dw-pub" });
    const go = button("Publish", { primary: true, onClick: run });
    const count = () => { const n = rows.filter((r) => r.on).length; go.textContent = `Publish ${n}`; go.disabled = !n; };
    const draw = () => clear(list).append(...rows.map((r) => h("li", null,
      r.done ? h("span", { class: "ck" }, icon("check", 16), h("b", null, r.p.label)) : checkbox(r.on, (on) => { r.on = on; count(); }, h("b", null, r.p.label)),
      r.result,
      !r.done && h("div", { class: "row" }, h("a", { href: r.p.href, onclick: () => m.close() }, "Open"), button("Discard", { small: true, ariaLabel: `Discard the changes to ${r.p.label}`, onClick: () => { const d = docs.get(r.p.key); if (d) d.def.set(clone(d.def.saved())); dropDraft(r.p.key); rows.splice(rows.indexOf(r), 1); settle(); if (rows.length) { draw(); count(); } else m.close(); } })))));
    const m = modal({ title: "Unpublished changes", body: h("div", null, h("p", { class: "mu" }, "Nothing here is visible to visitors yet. Tick what to publish."), list), actions: [button("Close", { onClick: () => m.close() }), go] });
    draw(); count();
    async function run() {
      if (publishing) return;
      publishing = true; go.disabled = true;
      let failed = 0;
      for (const r of rows.filter((x) => x.on && !x.done)) {
        r.result.textContent = "Publishing…";
        try {
          const w = await send(r.p, r.force);
          r.done = true; r.on = false; r.result.textContent = `Published.${warningsText(w)}`;
        } catch (err) { failed++; r.force = err instanceof Changed; r.result.textContent = r.force ? `${err.message} Press Publish again to replace it, or untick it.` : `Not published: ${errorLines(err).join(" ")}`; }
      }
      publishing = false;
      settle(); draw(); count();
      if (!failed && rows.every((r) => r.done || !r.on)) { toast("Published. Visitors see it within a minute."); if (rows.every((r) => r.done)) m.close(); }
    }
  }

  // ---- history
  function openHistory() {
    const list = [...docs.values()];
    if (!list.length || choosing()) return;
    let cur = list[0];
    const host = h("div", { class: "dw-h", "aria-live": "polite" });
    const m = modal({ title: "History", class: "wide", body: h("div", null, list.length > 1 && segmented("What", list.map((d) => [d.def.key, d.def.label]), cur.def.key, (k) => { cur = docs.get(k); draw(); }), host) });
    async function draw() {
      const d = cur;
      const ops = docFor(d.def.key);
      clear(host).append(spinner());
      try {
        const r = await api.get("/api/admin/audit", { ...ops.log, limit: 30 });
        const full = await Promise.all(r.entries.map(async (e) => (e.diff === null && e.diffBytes > 0 ? (await api.get(`/api/admin/audit/${encodeURIComponent(e.id)}`)).entry : e)));
        const some = (v) => Boolean(v) && Object.keys(v).length > 0;
        const rows = full.map((e) => ({ e, value: ops.past(e) })).filter((x) => some(x.value)).slice(0, 20);
        // What was there before the first publish the log knows about.
        const oldest = rows[rows.length - 1];
        if (oldest && !r.nextCursor && rows.length < 20 && some(ops.before(oldest.e))) rows.push({ e: oldest.e, value: ops.before(oldest.e), first: true });
        if (d !== cur) return;
        const now = JSON.stringify(d.def.saved());
        let found = false; // only the newest match is the live one
        clear(host).append(rows.length ? h("ul", { class: "dw-pub" }, rows.map(({ e, value, first }) => {
          const v = d.def.norm(value);
          const live = !found && JSON.stringify(v) === now;
          found = found || live;
          const when = first ? `Before ${dateTime(e.createdAt)}` : dateTime(e.createdAt);
          return h("li", null, h("b", null, when), h("p", { class: "mu" }, `${first ? "The version before the first change kept here" : `Published by ${e.actor}`}${live ? ". This is what visitors see now." : "."}`),
            h("div", { class: "row" },
              button("Preview", { small: true, ariaLabel: `Preview the version: ${when}`, onClick: () => look(d, v, e) }),
              !live && button("Restore", { small: true, ariaLabel: `Restore the version: ${when}`, onClick: () => restore(d, v, m) })));
        })) : h("p", { class: "mu" }, "No earlier versions yet. Each time you publish, the version is kept here."),
        h("p", { class: "hint mu" }, "Restoring puts a version in the editor as an unpublished change. Visitors see it when you publish."));
      } catch (err) { if (d === cur) clear(host).append(loadErrorBox(err, draw)); }
    }
    draw();
  }
  function look(d, value, e) {
    const req = () => ({ ...(d.def.target ? d.def.target() : pageRequest(view.page)), ...previewPart(d.def.key, value), ...(d.def.key.startsWith("layout:") ? { layout: value } : {}) });
    if (d.def.key.startsWith("theme:") && !isOwner()) { toast("Only the owner can preview the look."); return; }
    previewDialog({ title: `${d.def.label}, ${dateTime(e.createdAt)}`, frameTitle: "Preview of an earlier version", body: req, note: "An earlier version, together with everything else as it is published now." });
  }
  function restore(d, value, m) {
    past.push(snap());
    d.def.set(clone(value));
    m.close(); settle();
    toast("That version is back as an unpublished change. Publish to make it live, or Undo.");
  }

  // ---- mounting an editor
  const env = (my, setExtra) => ({
    ctx, state,
    isCurrent: () => my === seq,
    /** Colours show at once, before the page is drawn again. */
    setVars: (manifest, values) => my === seq && frame.setVars(manifest, values),
    goToTab: () => navigate("/store/design?page=everywhere&at=trust-strip"),
    /** Extra header buttons of an editor, before Undo. */
    setActions: setExtra,
    async load(key) { const ops = docFor(key); const raw = await ops.read(); loaded.set(key, ops.stamp(raw)); return raw; },
    /** Another record on the same tab (another product): forget the documents on screen, their drafts stay kept. */
    mayLeave,
    clearDocs() { clearTimeout(snapTimer); keep(); docs = new Map(); loaded = new Map(); clear(notes); body.inert = false; past.reset(""); },
    doc(def) {
      if (my !== seq) return { touch() {} };
      const d = { def, base: loaded.get(def.key) };
      const draft = getDraft(def.key);
      docs.set(def.key, d);
      if (draft && !usable(def.key, draft.value)) spoiled(def);
      else if (draft && draft.base === d.base) { try { def.set(clone(draft.value)); d.mine = true; } catch (err) { console.error(err); def.set(clone(def.saved())); spoiled(def); } }
      else if (draft) conflict(d, draft);
      past.reset(snap());
      paint(); frame.refresh();
      return { touch: () => my === seq && touch() };
    },
  });
  function spoiled(def) { dropDraft(def.key); notes.append(notice(`An unpublished change to ${def.label} could not be read any more and was dropped. The editor shows what is published.`, "warn")); }
  /** Somebody published in between: the editor waits for the choice, so neither version can be lost by typing on. */
  function conflict(d, draft) {
    d.waiting = true; body.inert = true;
    const pick = (mine) => { box.remove(); d.waiting = false; body.inert = [...docs.values()].some((x) => x.waiting); if (mine) { d.def.set(clone(draft.value)); d.mine = true; } else dropDraft(draft.key); settle(); };
    const box = h("div", { class: "pr-box warn", role: "alert" }, icon("alert", 16), h("div", null, h("b", null, `${d.def.label} was published again after your last edit here.`), h("p", null, "The editor shows what is published now. Your own unpublished changes are still kept."),
      h("div", { class: "row" }, button("Use my changes", { small: true, onClick: () => pick(true) }), button("Drop my changes", { small: true, onClick: () => pick(false) }))));
    notes.append(box);
  }

  const drawTabs = () => parts.length > 1 && clear(tabBar).append(tabs(parts.map((p) => ({ id: p.id, label: p.label })), part.id, (id) => go(parts.find((p) => p.id === id)), { label }));
  async function go(next, first = false) {
    if (!first && !(await mayLeave())) return;
    clearTimeout(snapTimer);
    if (!first) { setQuery({ [param]: next.id, item: null, at: null }); }
    part = next;
    const my = ++seq;
    docs = new Map(); loaded = new Map(); past.reset("");
    clear(notes); body.inert = false;
    pages.hidden = !part.choose;
    ctx.setActions(mine);
    drawTabs(); paint();
    clear(body).append(spinner());
    const host = h("div", { class: "c-body" });
    try {
      await part.mount(host, env(my, (n) => my === seq && ctx.setActions([...n, ...mine])));
      if (my === seq) { clear(body).append(host); frame.refresh(true); }
    } catch (err) {
      if (my === seq) clear(body).append(loadErrorBox(err, () => go(part, true)));
    }
  }

  // Drafts are kept, so leaving is safe; only a browser that cannot keep them asks.
  setGuard({ dirty: () => !kept && here().length > 0 });
  const onKey = (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey || document.querySelector(".modal")) return;
    const key = e.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    if (e.target.closest && e.target.closest("input,textarea,[contenteditable]")) return; // the browser's own undo in a text field
    e.preventDefault(); step(key === "y" || e.shiftKey ? "redo" : "undo");
  };
  // Another admin tab changed the kept drafts. If it is the same thing as here, say so; publishing checks the version either way.
  const onOther = (e) => {
    if (e.key !== "shopiflare.design.v1") return;
    for (const d of docs.values()) {
      const other = getDraft(d.def.key);
      if (d.waiting || d.told || !other || !usable(other.key, other.value) || same(other.value, d.def.get())) continue;
      d.told = true;
      const box = notice([h("b", null, `${d.def.label} is also being edited in another tab. `), "Work in one of them: only the last edits are kept.", h("div", { class: "row" }, button("Show the edits from the other tab", { small: true, onClick: () => { box.remove(); d.told = false; const x = getDraft(d.def.key); if (x && usable(x.key, x.value)) { past.push(snap()); d.def.set(clone(x.value)); d.mine = true; settle(); } } }))]);
      notes.append(box);
    }
    paint();
  };
  document.addEventListener("keydown", onKey);
  window.addEventListener("storage", onOther);
  onLeave(() => { clearTimeout(snapTimer); keep(); seq++; document.removeEventListener("keydown", onKey); window.removeEventListener("storage", onOther); });

  go(part, true);
  return h("div", { class: "c-root dw" }, sub && h("p", { class: "mu pg-sub" }, sub), h("div", { class: "dw-head" }, parts.length > 1 && tabBar, h("div", { class: "dw-bar" }, turn, status)), grid);
}
