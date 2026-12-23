// Content > Product pages and Category pages: the same section builder as the homepage, for each product and each category.
// A page keeps its fixed top (gallery and buy box on a product, title and description on a category); everything below is a list
// of sections the owner orders, switches on and off, adds to and edits. Server: docs/api-admin-operations.md ("Page layouts").
// The same builder is embedded in the Product editor (Page layout section) with `opts.item`: one product, no picker, and no header
// buttons; the editor saves it together with the product (it gets back { isDirty, problems, save, ... }).
import { api } from "../lib/api.js";
import { announce, handleAttrs, sortable } from "../lib/drag.js";
import { setQuery } from "../lib/router.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { state } from "../lib/state.js";
import { loadClip, makeClip, pasteProblem, saveClip, watchClip } from "../lib/section-clipboard.js";
import { button, confirmDialog, field, modal, select, toast, toggle } from "../lib/ui.js";
import { errorLines, getBlock, putBlockFull } from "./content-api.js";
import { productPicker, sectionEditor } from "./content-sections.js";
import { hasOwnDesign, loadThemeSections } from "../lib/theme-sections.js";
import { problemsBox, selectField, setProblems, storefrontBase, textField } from "./ops-kit.js";
import {
  LIMITS, RELATED_MAX, RELATED_SOURCES, SECTION_WIDTHS, SPEC_DISPLAYS, POLICY_FIELDS, cleanPageSection, clone, describePageSection, newPageSection,
  normPageSections, pageAddTypes, pageLayoutProblems, pageTypeMeta, policyProblems, same,
} from "./ops-logic.js";

const enc = encodeURIComponent;
const KINDS = {
  product: { noun: "product", plural: "products", tab: "product-pages", base: "/api/admin/products", fixed: "The photo gallery, price and Add to cart box stay at the top of every product page." },
  collection: { noun: "category", plural: "categories", tab: "category-pages", base: "/api/admin/collections", fixed: "The category title and description stay at the top of every category page." },
  page: {
    noun: "page", plural: "pages", tab: "pages", base: "/api/admin/pages", path: "pages", fixed: "The page title stays at the top of the page.",
    defaultNote: "This page shows its Markdown text for now. Add a section and publish, and the blocks replace the text.",
    resetLabel: "Back to the Markdown text", resetTitle: "Go back to the Markdown text?", resetMessage: "The blocks are removed and the page shows its Markdown text again.",
  },
};

// ---------------------------------------------------------------- server adapters
const A = {
  list: async (kind) => {
    // The products list allows 50 per request and the categories list 100: page until there is no cursor (at most 6 pages).
    const out = [];
    let cursor;
    for (let i = 0; i < 6; i++) {
      const r = await api.get(KINDS[kind].base, { limit: kind === "product" ? 50 : 100, ...(cursor ? { cursor } : {}) });
      out.push(...(r.items || []).map((x) => ({ id: x.id, slug: x.slug, title: x.title, status: x.status || "" })));
      cursor = r.nextCursor;
      if (!cursor) break;
    }
    return out;
  },
  get: (kind, id) => api.get(`${KINDS[kind].base}/${enc(id)}/page-layout`),
  put: (kind, id, layout) => api.put(`${KINDS[kind].base}/${enc(id)}/page-layout`, { layout }),
  reset: (kind, id) => api.del(`${KINDS[kind].base}/${enc(id)}/page-layout`),
};

// ---------------------------------------------------------------- editors for the page-only section types
const heading = (d, t, { kicker = true } = {}) => [
  ...(kicker && hasOwnDesign() ? [textField("Small label", d, "kicker", t, { max: 40, hint: "The little label above the heading. Empty hides it." })] : []),
  textField("Heading", d, "title", t, { max: 80, hint: "Empty hides the heading." }),
];
const note = (...parts) => h("p", { class: "hint mu sec-note" }, ...parts);
/** A link to where a product page section's text is edited: scrolls inside the Product editor, or opens the editor from the Content screen. */
const editLink = (env, sec, label) => (env.embedded
  ? h("a", { href: `#pe-${sec}`, onclick: (ev) => { ev.preventDefault(); env.jump(sec); } }, label)
  : h("a", { href: `#/products/${enc(env.itemId)}?sec=${sec}` }, label));
const openTrustStrip = () => { const u = new URL(location.href); u.hash = "#/store/design?page=everywhere&at=trust-strip"; window.open(u.href, "_blank", "noopener"); };

const PAGE_EDITORS = {
  p_about(d, env) {
    return [
      note("Shows the product description. Edit the text in ", editLink(env, "details", "Details"), "; the heading is edited here."),
      ...heading(d, env.touch),
      hasOwnDesign() && selectField("Width", SECTION_WIDTHS, d, "width", env.touch, { hint: "Reading width is the narrow column used now. Full width spans the page, in line with feature blocks." }),
    ].filter(Boolean);
  },
  p_specs(d, env) {
    const t = env.touch;
    const open = h("div");
    const drawOpen = () => {
      clear(open);
      if (d.display === "accordion") open.append(field("Open or closed", select([{ value: "false", label: "Closed until the visitor opens it" }, { value: "true", label: "Open when the page loads" }], String(d.open === true), (e) => { d.open = e.target.value === "true"; t(); })));
    };
    drawOpen();
    return [
      note("The spec list comes from ", editLink(env, "details", "Details > Specifications"), "."),
      selectField("How to show it", SPEC_DISPLAYS, d, "display", t, { onChange: drawOpen, hint: "An accordion folds the specs into a single heading line the visitor taps." }),
      open,
      textField("Heading", d, "title", t, { max: 80, hint: "Empty hides the heading (table). An accordion always needs a heading to tap." }),
      hasOwnDesign() && textField("Small label", d, "kicker", t, { max: 40, hint: "Table only. Empty hides it." }),
      hasOwnDesign() && selectField("Width", SECTION_WIDTHS, d, "width", t, { hint: "Reading width is the narrow column used now. Full width spans the page, in line with feature blocks." }),
    ].filter(Boolean);
  },
  p_questions(d, env) {
    return [note("Shows this product's questions and answers (", editLink(env, "content", "FAQ and extras"), "). Hidden automatically when the product has none."), ...heading(d, env.touch)];
  },
  p_related(d, env) {
    const t = env.touch;
    d.slugs ||= [];
    const pick = h("div");
    const draw = () => {
      clear(pick);
      if (d.source === "slugs") pick.append(h("div", { class: "fld" }, h("span", { class: "lb" }, `Products shown (in this order, up to ${RELATED_MAX})`), productPicker(d.slugs, t, { max: RELATED_MAX })));
      else pick.append(note("Uses the Related products list in ", editLink(env, "details", "Details"), ". With none there, it shows other products from the same category."));
    };
    draw();
    return [
      selectField("Which products", RELATED_SOURCES, d, "source", t, { onChange: draw }),
      pick,
      ...heading(d, t),
    ];
  },
  c_products(d, env) {
    const t = env.touch;
    const signup = h("div");
    const drawSignup = () => {
      clear(signup);
      if (d.showSignup !== false) signup.append(textField("Signup card title", d, "signupTitle", t, { max: 60 }), textField("Signup card text", d, "signupText", t, { max: 200, multiline: true, rows: 2, hint: "Say what people will get. Don't promise offers you can't deliver." }));
    };
    drawSignup();
    return [
      note("The product grid with the category links and the sort box. A category page has exactly one. Move it up or down to put other sections above or below it."),
      hasOwnDesign() && textField("Small label above the title", d, "kicker", t, { max: 40, hint: "Empty hides it." }),
      hasOwnDesign() && textField("Empty category title", d, "emptyTitle", t, { max: 60, hint: "Shown when the category has no products." }),
      textField("Empty category text", d, "emptyText", t, { max: 200 }),
      hasOwnDesign() && h("div", { class: "fld" }, h("span", { class: "lb" }, "Email signup card at the end of the grid"), toggle(d.showSignup !== false, (on) => { d.showSignup = on; t(); drawSignup(); })),
      hasOwnDesign() && signup,
    ].filter(Boolean);
  },
};

// ---------------------------------------------------------------- mount
/** kind: "product" | "collection". */
export async function mountPageLayouts(host, env, kind, opts = {}) {
  const K = KINDS[kind];
  const embedded = Boolean(opts.item);
  await loadThemeSections();
  const items = embedded ? [opts.item] : await A.list(kind);
  if (!items.length) {
    host.append(h("div", { class: "pn" }, h("div", { class: "empty" }, h("strong", null, `No ${K.plural} yet`), h("p", { class: "mu" }, `Add a ${K.noun} first, then come back here to arrange its page.`))));
    return;
  }
  const wanted = env.ctx.query.get("item");
  let current = embedded ? opts.item : (items.find((x) => x.id === wanted || x.slug === wanted) || items[0]);

  let info = null;        // GET page-layout result: { id, slug, title, layout, effective, usingDefault }
  let saved = [];         // normalised sections as last saved (or the built-in default)
  let draft = [];
  let usingDefault = true;
  let selectedId = null;
  let seqLoad = 0;
  let ownLayout = false;          // in the workspace: this page keeps a layout of its own, even if it equals the built-in one
  let standardNow = () => false;

  const cleaned = (list) => list.map(cleanPageSection);
  const isDirty = () => !same(cleaned(draft), cleaned(saved));
  let doc = { touch() {} }; // the design workspace (workspace.js); an embedded builder is saved by its own page instead

  // ---- chrome
  const problems = problemsBox([], { title: "Before you can publish", tone: "warn" });
  const pickerHost = h("div", { class: "pl-picker" });
  const body = h("div");
  host.append(...(embedded ? [body] : [pickerHost, body]));

  const picker = embedded ? null : select(items.map((x) => ({ value: x.id, label: `${x.title}${x.status && x.status !== "active" ? ` (${x.status})` : ""}` })), current.id, async (e) => {
    const next = items.find((x) => x.id === e.target.value);
    if (!embedded && !(await env.mayLeave())) { picker.value = current.id; return; }
    current = next; setQuery({ item: next.slug });
    await load();
  });
  if (!embedded) pickerHost.append(h("div", { class: "pn pl-pick" }, field(`Which ${K.noun}`, picker, { hint: K.fixed })));

  // The page's own text (a product's description and specifications, a category's title, description and image) is edited in its editor; one click away.
  const editDetails = embedded ? null : h("a", { class: "b s" }, icon("eye", 14), `Edit ${K.noun} details`);
  // ---- load
  async function load() {
    const my = ++seqLoad;
    if (editDetails) editDetails.setAttribute("href", `#/${kind === "product" ? "products" : "categories"}/${enc(current.id)}`);
    clear(body).append(h("p", { class: "mu" }, "Loading…"));
    if (!embedded) env.clearDocs();
    const key = `layout:${kind}:${current.id}`;
    const r = embedded ? await A.get(kind, current.id) : await env.load(key);
    if (my !== seqLoad) return;
    info = r;
    usingDefault = r.usingDefault;
    saved = normPageSections(r.effective.sections);
    draft = clone(saved);
    selectedId = embedded && draft[0] ? draft[0].id : null;
    drawLayout();
    if (embedded) return;
    const item = current;
    const standard = cleaned(normPageSections(r.builtIn.sections));
    // The same sections as the built-in layout mean "no layout of its own": publishing that takes the page back to it.
    const value = (list2, own) => { const sections = cleaned(list2); return !own && same(sections, standard) ? { sections, builtIn: true } : { sections }; };
    standardNow = () => !ownLayout && same(cleaned(draft), standard);
    ownLayout = !usingDefault;
    doc = env.doc({
      key, label: `${item.title} page`, href: `#/store/design?page=${kind === "product" ? "product" : "category"}&item=${enc(item.slug)}`,
      raw: () => ({ list: clone(draft), own: ownLayout }), setRaw: (v) => { draft = v.list; ownLayout = v.own; if (!draft.some((x) => x.id === selectedId)) selectedId = null; drawLayout(); },
      norm: (v) => value(normPageSections(v.sections), !v.builtIn),
      get: () => value(draft, ownLayout), saved: () => value(saved, !usingDefault),
      set: (v) => { draft = normPageSections(v.sections); ownLayout = v.builtIn ? false : !usingDefault; if (!draft.some((x) => x.id === selectedId)) selectedId = null; drawLayout(); },
      problems: () => pageLayoutProblems(kind, cleaned(draft)),
      committed: (raw) => { info = raw; usingDefault = raw.usingDefault; ownLayout = !usingDefault; saved = normPageSections(raw.effective.sections); draft = clone(saved); if (!draft.some((x) => x.id === selectedId)) selectedId = null; drawLayout(); },
      target: () => ({ path: `/${kind === "product" ? "products" : "collections"}/${enc(item.slug)}`, ...(kind === "product" && item.status !== "active" ? { draft: true } : {}) }),
    });
  }
  // ---- preview (only where the builder is part of another page; the workspace has its own)
  const frame = h("iframe", { class: "pv-frame", title: "Page preview", loading: "lazy" });
  const frameWrap = h("div", { class: "pv-wrap" }, frame);
  const previewUrl = (bust) => `${storefrontBase(state)}/${kind === "product" ? "products" : kind === "page" ? "pages" : "collections"}/${enc(current.slug)}?preview=draft${bust ? `&_=${Date.now()}` : ""}`;
  const dBtn = button("Desktop", { small: true, onClick: () => setMobile(false) });
  const mBtn = button("Mobile", { small: true, onClick: () => setMobile(true) });
  function setMobile(on) { frameWrap.classList.toggle("mobile", on); dBtn.classList.toggle("p", !on); mBtn.classList.toggle("p", on); dBtn.setAttribute("aria-pressed", String(!on)); mBtn.setAttribute("aria-pressed", String(on)); }
  setMobile(false);
  const previewPanel = () => h("section", { class: "pn", "aria-labelledby": "pl-pv-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "pl-pv-h" }, "Live preview"), h("div", { class: "row" }, dBtn, mBtn, button("Refresh", { small: true, onClick: () => { frame.src = previewUrl(true); } }), h("a", { class: "b s", href: previewUrl(), target: "_blank", rel: "noopener" }, "Open ", icon("external", 14)))),
    h("p", { class: "mu hint" }, "Shows the published page. It refreshes automatically after you publish."),
    frameWrap);

  // ---- layout view
  const list = h("div", { class: "sec-list", role: "list", "aria-label": "Page sections" });
  const editor = h("section", { class: "pn c-editor" });
  const rows = new Map();
  const touchEnv = () => { const s = draft.find((x) => x.id === selectedId); if (s) { const r = rows.get(s.id); if (r) r.desc.textContent = describePageSection(s); } refreshState(); };
  function refreshState() {
    const p = pageLayoutProblems(kind, cleaned(draft));
    setProblems(problems, p, "Before you can publish");
    problems.className = "pr-box warn";
    if (embedded) { if (opts.onChange) opts.onChange(); } else { resetBtn.hidden = standardNow(); doc.touch(); }
  }
  function drawList() {
    clear(list); rows.clear();
    draft.forEach((s) => {
      const meta = pageTypeMeta(s.type);
      const desc = h("div", { class: "mu sec-desc" }, describePageSection(s));
      const sw = toggle(s.enabled, (on) => { s.enabled = on; row.classList.toggle("off", !on); refreshState(); });
      sw.setAttribute("aria-label", `Show ${meta.label} on the page`);
      const main = h("button", { type: "button", class: "sec-main", "aria-current": String(s.id === selectedId), onclick: () => pick(s.id) }, h("b", null, meta.label), desc);
      const row = h("div", { class: "sec-row" + (s.id === selectedId ? " sel" : "") + (s.enabled ? "" : " off"), role: "listitem" }, h("button", { ...handleAttrs(`Reorder ${meta.label}`), disabled: draft.length < 2 }, icon("drag", 18)), main, sw);
      rows.set(s.id, { row, desc });
      list.append(row);
    });
  }
  /** In the workspace a section's fields take the list's place, with a way back; embedded, both are shown side by side. */
  function pick(id) {
    const was = selectedId;
    selectedId = id; drawList(); drawEditor();
    if (embedded) return;
    if (id) { editor.querySelector("h2").focus(); editor.scrollIntoView({ block: "nearest" }); } else { const r = rows.get(was); (r ? r.row.querySelector(".sec-main") : addBtn).focus(); }
  }
  function drawEditor() {
    clear(editor);
    const s = draft.find((x) => x.id === selectedId);
    if (!embedded) { editor.hidden = !s; if (leftPanel) leftPanel.hidden = Boolean(s); if (!s) return; }
    if (!s) { editor.append(h("div", { class: "empty" }, h("strong", null, "Select a section"), h("p", { class: "mu" }, "Pick a section on the left to edit it."))); return; }
    const meta = pageTypeMeta(s.type);
    const removable = s.type !== "c_products";
    const e2 = { touch: touchEnv, loadTrust: () => getBlock("trust_strip"), goToTab: (t) => (embedded ? openTrustStrip() : env.goToTab(t)), embedded, itemId: current.id, jump: (sec) => env.jump && env.jump(sec) };
    let form;
    if (PAGE_EDITORS[s.type]) form = PAGE_EDITORS[s.type](s.data, e2);
    else form = sectionEditor(s, e2);
    if (!embedded) editor.append(h("button", { type: "button", class: "b s sec-back", onclick: () => pick(null) }, icon("chevron", 14), "All sections"));
    editor.append(
      h("div", { class: "pn-h" }, h("div", null, h("h2", { class: "ph2", tabindex: "-1" }, meta.label), h("p", { class: "mu hint" }, meta.desc)), removable ? h("div", { class: "row" },
        button("Copy", { small: true, icon: "copy", title: "Copy this block, exactly as it is now, to paste on another page", onClick: () => copyBlock(s) }),
        button("Remove", { small: true, danger: true, icon: "trash", onClick: () => removeSection(s) })) : null),
      h("div", { class: "c-form" }, form),
    );
  }
  async function removeSection(s) {
    const ok = await confirmDialog({ title: `Remove ${pageTypeMeta(s.type).label}?`, message: "It is removed from the page when you publish. Discard your changes to bring it back.", confirmLabel: "Remove", danger: true });
    if (!ok) return;
    const i = draft.findIndex((x) => x.id === s.id);
    draft.splice(i, 1);
    selectedId = embedded ? (draft[i] || draft[i - 1] || {}).id || null : null;
    drawLayout(); if (!embedded) addBtn.focus(); announce("Section removed");
  }
  function addSection(s) {
    draft.push(s); selectedId = s.id; drawLayout();
    list.lastElementChild && list.lastElementChild.scrollIntoView({ block: "nearest" });
  }
  // ---- copy and paste blocks between pages (the clipboard is shared with the homepage and the other page builders)
  const where = kind === "product" ? "a product page" : "a category page";
  function copyBlock(s) {
    saveClip(makeClip(s, current.title));
    toast(`Copied ${pageTypeMeta(s.type).label}. Open another page and choose Paste block.`);
  }
  function pasteBlock() {
    const clip = loadClip();
    const label = clip ? pageTypeMeta(clip.type).label : "";
    const problem = pasteProblem(clip, pageAddTypes(kind), label, where);
    if (problem) { toast(problem, "error"); return; }
    if (draft.length >= LIMITS.sections) { toast(`A page can have at most ${LIMITS.sections} sections.`, "error"); return; }
    const s = newPageSection(clip.type, clone(clip.data));
    s.enabled = clip.enabled;
    const at = draft.findIndex((x) => x.id === selectedId);
    draft.splice(at >= 0 ? at + 1 : draft.length, 0, s);
    selectedId = s.id;
    drawLayout();
    const row = rows.get(s.id);
    row && row.row.scrollIntoView({ block: "nearest" });
    announce(`${label} block pasted`);
    toast(`Pasted ${label}${clip.from ? ` from ${clip.from}` : ""}. It goes live when you save or publish.`);
  }
  const pasteSlot = h("span", { class: "paste-slot" });
  function renderPaste() {
    clear(pasteSlot);
    const clip = loadClip();
    const label = clip ? pageTypeMeta(clip.type).label : "";
    const problem = pasteProblem(clip, pageAddTypes(kind), label, where);
    const b = button("Paste block", { small: true, icon: "copy", title: problem || `Paste the copied ${label}${clip.from ? ` (from ${clip.from})` : ""} after the selected block`, onClick: pasteBlock });
    if (problem) b.classList.add("dim");
    pasteSlot.append(b);
  }
  watchClip(() => pasteSlot.isConnected, renderPaste);

  function openAdd() {
    const m = modal({
      title: "Add a section",
      body: h("div", { class: "add-grid", role: "list" }, pageAddTypes(kind).map((t) => h("button", { type: "button", role: "listitem", class: "add-card", onclick: () => { m.close(); addSection(newPageSection(t)); announce(`${pageTypeMeta(t).label} section added`); } }, h("b", null, pageTypeMeta(t).label), h("span", { class: "mu" }, pageTypeMeta(t).desc)))),
    });
  }
  function deliveryPanel() {
    if (kind !== "product" || !embedded) return null;
    const box = h("div", { class: "pl-delivery" });
    const keys = POLICY_FIELDS.filter((p) => p.key === "dispatch" || p.key === "deliveryFootnote");
    getBlock("policy_copy").then((raw) => {
      let full = raw || {};
      const d = Object.fromEntries(keys.map((p) => [p.key, full[p.key] || ""]));
      let base = clone(d);
      const msg = h("p", { class: "fld-err", role: "alert", hidden: true });
      const saveBtn = button("Save delivery text", { small: true, primary: true, disabled: true, onClick: async () => {
        const next = { ...full, dispatch: String(d.dispatch).trim(), deliveryFootnote: String(d.deliveryFootnote).trim() };
        const p = policyProblems(next);
        if (p.length) { msg.textContent = p[0]; msg.hidden = false; return; }
        saveBtn.disabled = true;
        try { const r = await putBlockFull("policy_copy", next); full = r.value; base = clone(d); msg.hidden = true; toast("Delivery text published"); }
        catch (err) { msg.textContent = errorLines(err)[0]; msg.hidden = false; saveBtn.disabled = false; }
      } });
      const touch = () => { saveBtn.disabled = same(d, base); };
      clear(box).append(
        h("h3", { class: "ph3" }, "Delivery text in the buy box"),
        h("p", { class: "mu hint" }, "This is the line under Add to cart. It is shared by every product, the cart and checkout, and is the same wording as Online store, Policies. Include the * where the footnote applies."),
        ...keys.map((p) => textField(p.label, d, p.key, touch, { max: p.max, multiline: true, rows: p.rows, hint: p.hint })),
        msg, saveBtn);
    }).catch(() => clear(box).append(h("p", { class: "mu" }, "Couldn't load the delivery text.")));
    return box;
  }
  const addBtn = button("Add section", { small: true, icon: "plus", onClick: openAdd });
  let leftPanel = null;
  function drawLayout() {
    clear(body);
    resetBtn.hidden = embedded ? usingDefault : standardNow();
    const left = h("section", { class: "pn", "aria-labelledby": "pl-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "pl-h" }, embedded ? "Sections" : `${current.title} page`), h("div", { class: "row" }, embedded ? resetBtn : null, pasteSlot, addBtn)),
      h("p", { class: "mu hint" }, `${K.fixed} Drag the handle to reorder, or focus it and use the arrow keys. The switch hides a section without deleting it.`),
      usingDefault ? h("p", { class: "mu hint pl-default" }, K.defaultNote || "Using the built-in layout. Change anything and publish to save a custom layout for this page.") : null,
      list, problems,
    );
    leftPanel = left;
    body.append(...[h("div", { class: embedded ? "c-two" : "" }, left, editor), deliveryPanel(), embedded ? previewPanel() : kind === "product" && h("p", { class: "hint mu" }, "The delivery line under Add to cart is the same on every product. Change it in ", h("a", { href: "#/store/policies" }, "Policies"), ".")].filter(Boolean));
    if (embedded) frame.src = previewUrl();
    drawList(); drawEditor(); refreshState(); renderPaste();
  }
  sortable(list, { items: () => [...list.querySelectorAll(":scope > .sec-row")], handle: ".drag", onReorder: (from, to) => { const [x] = draft.splice(from, 1); draft.splice(to, 0, x); drawList(); refreshState(); } });

  // ---- save, discard, reset
  async function save() {
    const out = cleaned(draft);
    const p = pageLayoutProblems(kind, out);
    if (p.length) { setProblems(problems, p, "Before you can publish"); problems.className = "pr-box warn"; throw new Error(p[0]); }
    let r;
    try { r = await A.put(kind, current.id, { sections: out }); }
    catch (err) { setProblems(problems, errorLines(err), "The server didn't accept this"); problems.className = "pr-box error"; throw err; }
    info = r; usingDefault = r.usingDefault; saved = normPageSections(r.effective.sections); draft = clone(saved);
    if (!draft.some((s) => s.id === selectedId)) selectedId = draft[0] ? draft[0].id : null;
    drawLayout();
    if (!opts.quiet) toast("Page published.");
    setTimeout(() => { frame.src = previewUrl(true); }, 400);
  }
  function discard() { draft = clone(saved); if (!draft.some((s) => s.id === selectedId)) selectedId = draft[0] ? draft[0].id : null; drawLayout(); toast("Changes discarded"); }
  const resetBtn = button(K.resetLabel || "Back to the built-in layout", { small: true, onClick: async () => {
    if (!embedded) { draft = normPageSections(info.builtIn.sections); ownLayout = false; selectedId = null; drawLayout(); toast("The built-in layout is back as an unpublished change. Publish to make it live, or Undo."); return; }
    if (!(await confirmDialog({ title: K.resetTitle || "Go back to the built-in layout?", message: K.resetMessage || "This page returns to the standard order with the standard wording.", confirmLabel: "Reset page", danger: true }))) return;
    try { const r = await A.reset(kind, current.id); info = r; usingDefault = true; saved = normPageSections(r.effective.sections); draft = clone(saved); selectedId = draft[0] ? draft[0].id : null; drawLayout(); toast("Page reset"); setTimeout(() => { frame.src = previewUrl(true); }, 400); }
    catch (err) { toast(err.message || "Couldn't reset the page", "error"); }
  } });
  if (!embedded) {
    pickerHost.firstChild.append(h("div", { class: "pl-reset" }, editDetails, resetBtn));
  }

  await load();
  if (opts.restore && Array.isArray(opts.restore)) { draft = clone(opts.restore); selectedId = draft.some((x) => x.id === selectedId) ? selectedId : (draft[0] ? draft[0].id : null); drawLayout(); }
  return {
    isDirty,
    problems: () => pageLayoutProblems(kind, cleaned(draft)),
    save,
    discard,
    exportDraft: () => (isDirty() ? clone(draft) : null),
    /** The product's handle changed: point the preview at the new address. */
    retarget: (slug) => { current = { ...current, slug }; frame.src = previewUrl(true); },
  };
}

export const mountProductPages = (host, env) => mountPageLayouts(host, env, "product");
export const mountCategoryPages = (host, env) => mountPageLayouts(host, env, "collection");
export { KINDS };
