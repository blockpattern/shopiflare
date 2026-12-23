// The home page section builder (Online store > Design).
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { loadClip, makeClip, pasteProblem, saveClip, watchClip } from "../lib/section-clipboard.js";
import { button, confirmDialog, modal, toast, toggle } from "../lib/ui.js";
import { getBlock } from "./content-api.js";
import { sectionEditor } from "./content-sections.js";
import { problemsBox, setProblems } from "./ops-kit.js";
import { LIMITS, cleanSection, clone, defaultSectionData, describeSection, homeTypes, newSection, sectionMeta, sectionsProblems } from "./ops-logic.js";
import { loadThemeSections } from "../lib/theme-sections.js";
import { announce, handleAttrs, sortable } from "../lib/drag.js";

// ======================================================================================= Homepage
async function mountHomepage(host, env) {
  const [raw] = await Promise.all([env.load("block:home_sections"), loadThemeSections()]);
  const norm = (list) => (list || []).map((s) => ({ id: s.id, type: s.type, enabled: s.enabled !== false, data: { ...defaultSectionData(s.type), ...(s.data || {}) } }));
  let saved = norm(raw && raw.sections);
  let draft = clone(saved);
  let selectedId = null; // null: the list. A section: its fields take the list's place, with a way back.
  let trustCache;
  const loadTrust = () => (trustCache ||= getBlock("trust_strip"));

  const cleaned = (list) => list.map(cleanSection);
  let doc = { touch() {} };
  const problems = problemsBox([], { title: "Before you can publish", tone: "warn" });
  const list = h("div", { class: "sec-list", role: "list", "aria-label": "Homepage sections" });
  const editor = h("section", { class: "pn c-editor", hidden: true });
  const addBtn = button("Add section", { small: true, icon: "plus", onClick: openAdd });
  const pasteSlot = h("span", { class: "paste-slot" });
  function renderPaste() {
    clear(pasteSlot);
    const clip = loadClip();
    const label = clip ? sectionMeta(clip.type).label : "";
    const problem = pasteProblem(clip, homeTypes(), label, "the homepage");
    const b = button("Paste block", { small: true, icon: "copy", title: problem || `Paste the copied ${label}${clip.from ? ` (from ${clip.from})` : ""} after the selected section`, onClick: pasteBlock });
    if (problem) b.classList.add("dim");
    pasteSlot.append(b);
  }
  watchClip(() => pasteSlot.isConnected, renderPaste);
  const left = h("section", { class: "pn", "aria-labelledby": "hs-h" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "hs-h" }, "Home page sections"), h("div", { class: "row" }, pasteSlot, addBtn)), h("p", { class: "mu hint" }, "Drag the handle to reorder, or focus it and use the arrow keys. The switch hides a section without deleting it."), list, problems);

  host.append(h("div", null, left, editor));

  function touch() {
    const sel = draft.find((s) => s.id === selectedId);
    if (sel) refreshRow(sel);
    refreshState();
  }
  function refreshState() {
    const p = sectionsProblems(draft.map(cleanSection));
    setProblems(problems, p, "Before you can publish");
    problems.className = "pr-box warn";
    doc.touch();
  }
  const rows = new Map();
  function refreshRow(s) {
    const r = rows.get(s.id);
    if (!r) return;
    r.desc.textContent = describeSection(s);
  }
  function drawList() {
    clear(list);
    rows.clear();
    if (!draft.length) list.append(h("div", { class: "empty" }, h("strong", null, "No sections yet"), h("p", { class: "mu" }, "Add a hero to get started. With no sections the storefront shows its built-in default homepage.")));
    draft.forEach((s, i) => {
      const meta = sectionMeta(s.type);
      const desc = h("div", { class: "mu sec-desc" }, describeSection(s));
      const sw = toggle(s.enabled, (on) => { s.enabled = on; row.classList.toggle("off", !on); refreshState(); });
      sw.setAttribute("aria-label", `Show ${meta.label} on the homepage`);
      const main = h("button", { type: "button", class: "sec-main", "aria-current": String(s.id === selectedId), onclick: () => select(s.id) }, h("b", null, meta.label), desc);
      const row = h("div", { class: "sec-row" + (s.id === selectedId ? " sel" : "") + (s.enabled ? "" : " off"), role: "listitem" }, h("button", { ...handleAttrs(`Reorder ${meta.label}`), disabled: draft.length < 2 }, icon("drag", 18)), main, sw);
      rows.set(s.id, { row, desc });
      list.append(row);
    });
  }
  function select(id) {
    const was = selectedId;
    selectedId = id; drawList(); drawEditor();
    if (id) { editor.querySelector("h2").focus(); editor.scrollIntoView({ block: "nearest" }); } else { const r = rows.get(was); (r ? r.row.querySelector(".sec-main") : addBtn).focus(); }
  }
  function drawEditor() {
    clear(editor);
    const s = draft.find((x) => x.id === selectedId);
    editor.hidden = !s; left.hidden = Boolean(s);
    if (!s) return;
    const meta = sectionMeta(s.type);
    editor.append(
      h("button", { type: "button", class: "b s sec-back", onclick: () => select(null) }, icon("chevron", 14), "All sections"),
      h("div", { class: "pn-h" }, h("div", null, h("h2", { class: "ph2", tabindex: "-1" }, meta.label), h("p", { class: "mu hint" }, meta.desc)), h("div", { class: "row" }, button("Copy", { small: true, icon: "copy", title: "Copy this block, exactly as it is now, to paste on another page", onClick: () => copyBlock(s) }), button("Remove", { small: true, danger: true, icon: "trash", onClick: () => removeSection(s) }))),
      h("div", { class: "c-form" }, sectionEditor(s, { touch, loadTrust, goToTab: (t) => env.goToTab(t) })),
    );
  }
  function copyBlock(s) {
    saveClip(makeClip(s, "the homepage"));
    toast(`Copied ${sectionMeta(s.type).label}. Open another page and choose Paste block.`);
  }
  function pasteBlock() {
    const clip = loadClip();
    const label = clip ? sectionMeta(clip.type).label : "";
    const problem = pasteProblem(clip, homeTypes(), label, "the homepage");
    if (problem) { toast(problem, "error"); return; }
    if (draft.length >= LIMITS.sections) { toast(`A page can have at most ${LIMITS.sections} sections.`, "error"); return; }
    const s = newSection(clip.type);
    s.data = { ...s.data, ...clone(clip.data) };
    s.enabled = clip.enabled;
    const at = draft.findIndex((x) => x.id === selectedId);
    draft.splice(at >= 0 ? at + 1 : draft.length, 0, s);
    selectedId = s.id;
    drawList(); drawEditor(); refreshState();
    announce(`${label} block pasted`);
    toast(`Pasted ${label}${clip.from ? ` from ${clip.from}` : ""}. It goes live when you publish.`);
  }
  async function removeSection(s) {
    const ok = await confirmDialog({ title: `Remove ${sectionMeta(s.type).label}?`, message: "It is removed from the home page when you publish. Undo brings it back.", confirmLabel: "Remove", danger: true });
    if (!ok) return;
    const i = draft.findIndex((x) => x.id === s.id);
    draft.splice(i, 1);
    selectedId = null;
    drawList(); drawEditor(); refreshState(); addBtn.focus();
    announce("Section removed");
  }
  function openAdd() {
    const m = modal({
      title: "Add a section",
      body: h("div", { class: "add-grid", role: "list" }, homeTypes().map((t) => h("button", { type: "button", role: "listitem", class: "add-card", onclick: () => {
        const s = newSection(t);
        draft.push(s);
        selectedId = s.id;
        m.close();
        drawList(); drawEditor(); refreshState();
        announce(`${sectionMeta(t).label} section added`);
      } }, h("b", null, sectionMeta(t).label), h("span", { class: "mu" }, sectionMeta(t).desc)))),
    });
  }
  sortable(list, { items: () => [...list.querySelectorAll(":scope > .sec-row")], handle: ".drag", onReorder: (from, to) => { const [x] = draft.splice(from, 1); draft.splice(to, 0, x); drawList(); refreshState(); } });

  const show = (list2) => { draft = norm(list2); if (!draft.some((x) => x.id === selectedId)) selectedId = null; drawList(); drawEditor(); refreshState(); };
  drawList(); drawEditor(); refreshState(); renderPaste();
  doc = env.doc({
    key: "block:home_sections", label: "Home page", href: "#/store/design?page=home",
    raw: () => clone(draft), setRaw: (v) => show(v), norm: (v) => ({ sections: cleaned(norm(v.sections)) }),
    get: () => ({ sections: cleaned(draft) }), saved: () => ({ sections: cleaned(saved) }),
    set: (v) => show(v.sections),
    problems: () => sectionsProblems(cleaned(draft)),
    committed: (value) => { saved = norm(value.sections); show(value.sections); },
    target: () => ({ path: "/" }),
  });
}
export { mountHomepage };
