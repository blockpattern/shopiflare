// Content > Pages: list, markdown editor with live side-by-side preview, publish toggle, version history, import.
import { api } from "../lib/api.js";
import { clear, h, raw } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { renderMarkdown } from "../lib/markdown-preview.js";
import { current, setQuery } from "../lib/router.js";
import { badge, button, codeChip, confirmDialog, debounce, emptyState, field, input, modal, select, spinner, table, textarea, toast, toggle, checkbox } from "../lib/ui.js";
import { date, dateTime, relative } from "../lib/format.js";
import { confirmLeave, headerActions, loadErrorBox, notice, problemsBox, setProblems } from "./ops-kit.js";
import { blocksPublishing, clone, findPlaceholders, isSlug, lineDiff, pageProblems, parseImportedPage, same, slugify, splitPastedPages } from "./ops-logic.js";
import { errorLines } from "./content-api.js";
import { mountPageLayouts } from "./content-layouts.js";
import { state } from "../lib/state.js";

// ---------------------------------------------------------------- ADAPTERS (docs/api-admin-operations.md, "Pages")
const normPage = (p) => ({
  id: p.id,
  slug: p.slug,
  title: p.title || "",
  kind: p.kind === "policy" ? "policy" : "page",
  bodyMd: p.bodyMd ?? "",
  published: p.published === true || p.published === 1,
  updatedAt: p.updatedAt ?? null,
});
/** GET /api/admin/pages?cursor= -> { pages: [{ id, slug, title, kind, published, updatedAt, bodyLength }], nextCursor } (all pages: follows the cursor). */
async function listPages() {
  const out = [];
  let cursor;
  for (let i = 0; i < 10; i++) {
    const r = await api.get("/api/admin/pages", { cursor, limit: 100 });
    out.push(...(r.pages || []).map(normPage));
    if (!r.nextCursor) break;
    cursor = r.nextCursor;
  }
  return out;
}
/** GET /api/admin/pages/:id -> { page } */
async function getPage(id) { return normPage((await api.get(`/api/admin/pages/${encodeURIComponent(id)}`)).page); }
/** Create: POST /api/admin/pages { slug, title, kind, bodyMd, published } -> { page }. Update: PUT /api/admin/pages/:id { slug, title, kind, bodyMd, published } -> { page, changed }. */
async function writePage(page, isNew) {
  const body = { slug: page.slug.trim(), title: page.title.trim(), kind: page.kind, bodyMd: page.bodyMd, published: page.published };
  const r = isNew ? await api.post("/api/admin/pages", body) : await api.put(`/api/admin/pages/${encodeURIComponent(page.id)}`, body);
  return normPage(r.page);
}
/** DELETE /api/admin/pages/:id -> { ok } (the last snapshot stays in the audit log and can be restored from the version history of the same id). */
const deletePage = (id) => api.del(`/api/admin/pages/${encodeURIComponent(id)}`);
/** GET /api/admin/pages/:id/versions -> { versions: [{ id, action, actor, createdAt, changed, snapshot: { slug, title, kind, bodyMd, published } }] } (last 10, newest first) */
async function listVersions(id) {
  const r = await api.get(`/api/admin/pages/${encodeURIComponent(id)}/versions`);
  return (r.versions || []).map((v) => ({ id: v.id, actor: v.actor || "", createdAt: v.createdAt, action: v.action || "", changed: v.changed || [], snapshot: v.snapshot ? { ...v.snapshot, bodyMd: v.snapshot.bodyMd ?? "" } : null }));
}
/** POST /api/admin/pages/:id/restore { versionId } -> { page } (the server writes it as a new version). */
const restoreVersion = async (id, versionId) => normPage((await api.post(`/api/admin/pages/${encodeURIComponent(id)}/restore`, { versionId })).page);
/** POST /api/admin/pages/import { pages: [{ slug, title, kind, bodyMd, published }], mode: "create_only" | "upsert" } -> { created, updated, skipped: [slug] }. At most 25 per call; all-or-nothing validation. */
const IMPORT_MAX = 25;
async function importPages(pages, overwrite) {
  return api.post("/api/admin/pages/import", { pages, mode: overwrite ? "upsert" : "create_only" });
}

const pageUrl = (p) => `/${p.kind === "policy" ? "policies" : "pages"}/${p.slug}`;
const blank = () => ({ id: null, slug: "", title: "", kind: "page", bodyMd: "", published: false, updatedAt: null });

export async function mountPages(host, env) {
  let list = null;
  async function showList() {
    env.setActions([]);
    env.setDirty(() => false);
    setQuery({ page: null, new: null });
    clear(host).append(spinner());
    list = await listPages();
    clear(host);
    const newBtn = button("New page", { small: true, icon: "plus", onClick: () => openEditor(null) });
    const importBtn = button("Import pages", { small: true, icon: "upload", onClick: () => openImport() });
    host.append(h("section", { class: "pn" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, "Pages"), h("div", { class: "row" }, importBtn, newBtn)),
      h("p", { class: "mu hint" }, "Policies and static pages, written in Markdown. Unpublished pages are not on the storefront."),
      table([
        { label: "Title", render: (p) => h("b", null, p.title || p.slug) },
        { label: "Address", render: (p) => codeChip(pageUrl(p)) },
        { label: "Type", render: (p) => badge(p.kind === "policy" ? "Policy" : "Page") },
        { label: "Status", render: (p) => badge(p.published ? "Published" : "Draft", p.published ? "g" : "") },
        { label: "Updated", render: (p) => (p.updatedAt ? relative(p.updatedAt) : "–") },
      ], list, { onRowClick: (p) => openEditor(p.id), empty: emptyState("No pages yet", "Create a page or import your policies from Markdown files.", button("Import pages", { primary: true, onClick: () => openImport() })) })));
  }

  async function openEditor(id) {
    setQuery({ page: id || null, new: id ? null : "1" });
    clear(host).append(spinner());
    let page;
    try { page = id ? await getPage(id) : blank(); } catch (err) { clear(host).append(loadErrorBox(err, () => openEditor(id))); env.setActions([]); return; }
    if (!list) { try { list = await listPages(); } catch { list = []; } }
    renderEditor(page, !id);
  }

  function renderEditor(initial, isNew) {
    let saved = clone(initial);
    let p = clone(initial);
    const snapshot = (x) => ({ title: x.title.trim(), kind: x.kind, bodyMd: x.bodyMd, published: x.published, slug: x.slug.trim() });
    // A saved page of type Page is designed with blocks (the same editor as Product pages and Category pages); its layout saves with the page.
    let layout = null;
    const isDirty = () => !same(snapshot(p), snapshot(saved)) || Boolean(layout && layout.isDirty());
    const versionsBtn = button("Version history", { disabled: isNew, onClick: () => openVersions() });
    const deleteBtn = button("Delete", { danger: true, disabled: isNew, onClick: removePage });
    const bar = headerActions(env.setActions, { primaryLabel: "Save page", onSave: save, onDiscard: discard, extra: [versionsBtn, deleteBtn] });
    env.setDirty(() => isDirty());

    const problems = problemsBox([]);
    const blockBox = h("div", { hidden: true });
    const src = textarea({ rows: 24, value: p.bodyMd, "aria-label": "Page text (Markdown)" });
    src.classList.add("mono", "md-src");
    src.setAttribute("aria-label", "Page text (Markdown)");
    src.spellcheck = true;
    const prev = h("div", { class: "md-prev", "aria-label": "Preview", tabindex: "0" });
    const status = h("span", { class: "mu", role: "status" });
    const slugIn = input({ value: p.slug, maxlength: 80, placeholder: "returns-policy", onInput: (e) => { p.slug = e.target.value; touch(); } });
    const titleIn = input({ value: p.title, maxlength: 120, placeholder: "Returns and refunds", onInput: (e) => { p.title = e.target.value; if (isNew && !slugTouched) { p.slug = slugify(p.title); slugIn.value = p.slug; } touch(); } });
    let slugTouched = false;
    slugIn.addEventListener("input", () => { slugTouched = true; });
    const kindSel = select([{ value: "page", label: "Page: designed with blocks (/pages/…)" }, { value: "policy", label: "Policy: Markdown text (/policies/…)" }], p.kind, (e) => { p.kind = e.target.value; drawLayoutNote(); touch(); });
    const pubSw = toggle(p.published, (v) => { p.published = v; touch(); }, "Published");

    const updatePreview = debounce(() => { clear(prev).append(raw(renderMarkdown(p.bodyMd))); if (!p.bodyMd.trim()) prev.append(h("p", { class: "mu" }, "The preview appears here as you type.")); }, 120);
    src.addEventListener("input", () => { p.bodyMd = src.value; touch(); updatePreview(); });

    function problemsNow() {
      const out = pageProblems({ ...p, title: p.title }, { isNew });
      return out;
    }
    function touch() {
      const hits = findPlaceholders(`${p.title}\n${p.bodyMd}`);
      const hard = problemsNow();
      clear(blockBox);
      blockBox.hidden = !hits.length;
      if (hits.length) {
        blockBox.append(h("div", { class: "pr-box error", role: "alert" }, icon("alert", 16), h("div", null, h("strong", null, "This page can't be published yet"), h("p", null, `It still contains unconfirmed text: ${hits.slice(0, 4).join(", ")}${hits.length > 4 ? ", …" : ""}. Replace every [CONFIRM or [TODO placeholder with confirmed wording. You can save the page as a draft in the meantime.`))));
      }
      const publishBlocked = blocksPublishing(p) && p.published;
      const list2 = hard.filter((x) => !x.startsWith("Contains unconfirmed"));
      if (publishBlocked) list2.push("Switch Published off to save this page as a draft, or remove the placeholders.");
      setProblems(problems, list2);
      pubSw.disabled = false;
      status.textContent = isDirty() ? "Unsaved changes" : "All changes saved";
      bar.update(isDirty(), list2.length > 0);
    }

    // toolbar
    const wrap = (before, after = before, ph = "text") => {
      const s = src.selectionStart, e2 = src.selectionEnd;
      const sel = src.value.slice(s, e2) || ph;
      src.setRangeText(before + sel + after, s, e2, "select");
      src.focus();
      src.setSelectionRange(s + before.length, s + before.length + sel.length);
      src.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const linePrefix = (prefix) => {
      const s = src.selectionStart;
      const start = src.value.lastIndexOf("\n", s - 1) + 1;
      src.setRangeText(prefix, start, start, "end");
      src.focus();
      src.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const tb = h("div", { class: "md-tb", role: "toolbar", "aria-label": "Formatting" },
      button("Heading", { small: true, onClick: () => linePrefix("## ") }), button("Bold", { small: true, onClick: () => wrap("**", "**", "bold text") }), button("Italic", { small: true, onClick: () => wrap("*", "*", "italic text") }),
      button("Link", { small: true, onClick: () => wrap("[", "](https://)", "link text") }), button("List", { small: true, onClick: () => linePrefix("- ") }));

    const layoutHost = h("div", { class: "pe-layout-body" });
    const layoutSec = h("section", { class: "pe-sec pe-layout", "aria-labelledby": "pg-layout-h" },
      h("div", { class: "pn-h" }, h("div", null, h("h2", { class: "ph2", id: "pg-layout-h" }, "Page design"), h("p", { class: "mu hint" }, "The blocks under the page title: headings, text, pictures and video, delivery steps, FAQs and signup. Drag to reorder, switch a block off to hide it. Saved with the page."))),
      layoutHost);
    function drawLayoutNote() {
      layoutSec.hidden = p.kind !== "page";
      if (layout) return;
      const designed = saved.kind === "page" && !isNew;
      if (designed) return;
      clear(layoutHost).append(h("p", { class: "mu pn" }, isNew ? "Save the page first, then design it here." : "Save the page as type Page, then design it here."));
    }
    const backBtn = h("button", { type: "button", class: "b s", onclick: async () => { if (await confirmLeave(isDirty)) { env.setDirty(() => false); showList(); } } }, "← All pages");
    clear(host).append(
      h("div", { class: "row between" }, backBtn, !isNew && h("a", { class: "b s", href: `${pageUrl(saved)}`, target: "_blank", rel: "noopener" }, "View on the storefront ", icon("external", 14))),
      problems, blockBox,
      layoutSec,
      h("section", { class: "pn" },
        h("div", { class: "grid3 pg-meta" },
          field("Title", titleIn, { required: true }),
          field("Address", slugIn, { hint: isNew ? "Lowercase letters, numbers and hyphens." : "Changing the address breaks existing links to this page." }),
          field("Type", kindSel)),
        h("div", { class: "row between" }, h("div", { class: "row" }, pubSw, h("span", { class: "mu" }, p.published ? "Visible on the storefront." : "Draft: not visible on the storefront.")), status),
        h("p", { class: "mu hint", hidden: p.kind !== "page" }, "Type Page: the blocks above are the page. The Markdown below is only shown while the page has no blocks."),
        h("div", { class: "md-split" },
          h("div", { class: "md-col" }, h("label", { class: "lb", for: "md-src" }, "Markdown"), tb, src),
          h("div", { class: "md-col" }, h("span", { class: "lb" }, "Preview"), prev)),
        h("p", { class: "hint mu" }, "Supported: # headings, **bold**, *italic*, [links](https://…) (http, https, mailto or a site path), lists, > quotes, tables and code. A single line break is a space; end a line with two spaces for a line break. Images and raw HTML are not supported. Heading 1 (#) is shown as a second-level heading because the page title is the main heading.")));
    src.id = "md-src";
    prev.append(raw(renderMarkdown(p.bodyMd)));
    if (!isNew && saved.kind === "page") {
      const mountEl = h("div");
      layoutHost.append(mountEl);
      const lenv = { ...env, ctx: env.ctx || { query: current().query }, state, setActions: () => {}, setDirty: () => {}, goToTab: () => {}, jump: () => {} };
      mountPageLayouts(mountEl, lenv, "page", { item: { id: saved.id, slug: saved.slug, title: saved.title, status: saved.published ? "active" : "draft" }, quiet: true, onChange: () => touch() })
        .then((hd) => { layout = hd; touch(); })
        .catch((err) => mountEl.append(loadErrorBox(err)));
    }
    drawLayoutNote();
    // keep the "visible on storefront" text in sync
    pubSw.addEventListener("click", () => { const t = pubSw.parentElement.querySelector(".mu"); if (t) t.textContent = p.published ? "Visible on the storefront." : "Draft: not visible on the storefront."; });
    touch();

    async function save() {
      const out = problemsNow().filter((x) => !x.startsWith("Contains unconfirmed"));
      if (blocksPublishing(p) && p.published) out.push("Switch Published off to save this page as a draft, or remove the placeholders.");
      if (layout && layout.isDirty()) { const lp = layout.problems(); if (lp.length) out.push(`Page design: ${lp[0]}`); }
      if (out.length) throw new Error(out[0]);
      try {
        const r = await writePage({ ...p, id: saved.id }, isNew);
        saved = clone(r);
        p = clone(saved);
        if (layout && layout.isDirty()) await layout.save();
      } catch (err) {
        setProblems(problems, errorLines(err), "The server didn't accept this");
        throw err;
      }
      toast(p.published ? "Page saved and published" : "Page saved as a draft");
      list = null;
      if (isNew) { env.setDirty(() => false); openEditor(saved.id); return; }
      renderEditor(saved, false);
    }
    async function removePage() {
      const ok = await confirmDialog({ title: `Delete "${saved.title || saved.slug}"?`, message: "The page disappears from the storefront straight away. Its last text stays in the audit log.", confirmLabel: "Delete page", danger: true });
      if (!ok) return;
      try { await deletePage(saved.id); } catch (err) { toast(err.message, "error"); return; }
      toast("Page deleted");
      list = null;
      env.setDirty(() => false);
      showList();
    }
    function discard() { p = clone(saved); renderEditor(saved, isNew); toast("Changes discarded"); }

    async function openVersions() {
      const body = h("div", { class: "ver" }, spinner());
      const m = modal({ title: "Version history", body });
      try {
        const items = (await listVersions(saved.id)).slice(0, 10);
        clear(body);
        if (!items.length) { body.append(emptyState("No earlier versions", "Versions are recorded each time the page is saved.")); return; }
        body.append(h("p", { class: "mu hint" }, "The last 10 saves, newest first. Restoring puts that version into the editor as an unsaved change: review it, then save."));
        items.forEach((v, i) => {
          const diffHost = h("div", { class: "ver-diff", hidden: true });
          const snap = v.snapshot;
          const row = h("div", { class: "ver-row" },
            h("div", { class: "grow" }, h("b", null, i === 0 ? "Latest save" : `Version ${items.length - i}`), h("div", { class: "mu hint" }, `${dateTime(v.createdAt)}${v.actor ? ` by ${v.actor}` : ""}${v.changed.length ? ` · changed ${v.changed.join(", ")}` : ""}`)),
            snap && button("Compare", { small: true, onClick: () => { diffHost.hidden = !diffHost.hidden; if (!diffHost.hidden && !diffHost.firstChild) diffHost.append(diffView(snap.bodyMd, p.bodyMd)); } }),
            button("Restore", { small: true, onClick: async () => {
              if (snap) { p.bodyMd = snap.bodyMd; if (snap.title) p.title = snap.title; if (snap.kind) p.kind = snap.kind; m.close(); renderEditor(p, isNew); toast("Version loaded into the editor. Save to keep it."); }
              else { try { const r = await restoreVersion(saved.id, v.id); m.close(); toast("Version restored"); list = null; renderEditor(r, false); } catch (err) { toast(err.message, "error"); } }
            } }));
          body.append(row, diffHost);
        });
      } catch (err) { clear(body).append(loadErrorBox(err)); }
    }
  }

  function diffView(from, to) {
    const rows = lineDiff(from, to);
    return h("div", { class: "ldiff", role: "group", "aria-label": "Changes from this version to the current text" }, h("p", { class: "mu hint" }, "Red lines are in this version only. Green lines are in the text now."), ...rows.map((r) => h("div", { class: `ld ${r.kind}` }, h("span", { "aria-hidden": "true" }, r.kind === "add" ? "+" : r.kind === "del" ? "−" : " "), r.kind === "add" ? h("span", { class: "sr-only" }, "Added: ") : r.kind === "del" ? h("span", { class: "sr-only" }, "Removed: ") : null, r.text || " ")));
  }

  function openImport() {
    let drafts = [];
    const paste = textarea({ rows: 8, placeholder: "Paste Markdown here. To paste several pages at once, separate them with a line like <!-- file: returns-policy.md -->", "aria-label": "Pasted Markdown" });
    const files = h("input", { type: "file", multiple: true, accept: ".md,.markdown,.txt,text/markdown,text/plain", "aria-label": "Markdown files", class: "in" });
    const overwrite = { v: false }, publish = { v: false };
    const listHost = h("div", { class: "imp-list", "aria-live": "polite" });
    const result = h("div", { role: "status" });
    const existing = () => new Set((list || []).map((x) => x.slug));
    const importBtn = button("Import", { primary: true, disabled: true, onClick: async (e) => {
      const chosen = drafts.filter((d) => d.on);
      const bad = chosen.filter((d) => !isSlug(d.slug) || !d.title.trim() || !d.bodyMd.trim());
      if (bad.length) { toast("Every page needs a title, text and a valid address.", "error"); return; }
      const dupe = chosen.filter((d, i) => chosen.findIndex((o) => o.slug === d.slug) !== i);
      if (dupe.length) { toast(`Two pages share the address ${dupe[0].slug}.`, "error"); return; }
      if (chosen.length > IMPORT_MAX) { toast(`Import at most ${IMPORT_MAX} pages at a time.`, "error"); return; }
      const b = e.currentTarget; b.disabled = true;
      const payload = chosen.map((d) => ({ slug: d.slug, title: d.title.trim(), kind: d.kind, bodyMd: d.bodyMd, published: publish.v && !findPlaceholders(`${d.title}\n${d.bodyMd}`).length }));
      try {
        const r = await importPages(payload, overwrite.v);
        const skipped = r.skipped || [];
        clear(result).append(h("div", { class: "pr-box ok" }, icon("check", 16), h("div", null, `Imported: ${r.created ?? 0} created, ${r.updated ?? 0} updated, ${skipped.length} skipped.`, skipped.length ? h("p", { class: "mu hint" }, `Skipped because the address already exists: ${skipped.join(", ")}. Tick "Overwrite" to replace them.`) : null)));
        list = null;
        toast("Import finished");
      } catch (err) { clear(result).append(h("div", { class: "pr-box error", role: "alert" }, icon("alert", 16), h("div", null, h("strong", null, "Nothing was imported"), h("ul", null, errorLines(err).map((x) => h("li", null, x)))))); }
      b.disabled = false;
    } });
    function drawDrafts() {
      clear(listHost);
      importBtn.disabled = !drafts.some((d) => d.on);
      if (!drafts.length) return;
      const have = existing();
      listHost.append(h("p", { class: "mu hint" }, "Check each page's address, title and type before importing."),
        ...drafts.map((d) => {
          const hits = findPlaceholders(`${d.title}\n${d.bodyMd}`);
          return h("div", { class: "imp-row" },
            checkbox(d.on, (v) => { d.on = v; importBtn.disabled = !drafts.some((x) => x.on); }, h("span", { class: "sr-only" }, `Import ${d.title}`)),
            h("div", { class: "imp-fields" },
              h("div", { class: "grid3" }, field("Title", input({ value: d.title, onInput: (e) => { d.title = e.target.value; } })), field("Address", input({ value: d.slug, onInput: (e) => { d.slug = e.target.value; } })), field("Type", select([{ value: "policy", label: "Policy" }, { value: "page", label: "Page" }], d.kind, (e) => { d.kind = e.target.value; }))),
              h("div", { class: "row" }, h("span", { class: "mu hint" }, `${d.bodyMd.split(/\n/).length} lines`), have.has(d.slug) && badge(overwrite.v ? "Will overwrite" : "Exists: will be skipped", "y"), hits.length > 0 && badge(`${hits.length} unconfirmed placeholder${hits.length === 1 ? "" : "s"}: stays a draft`, "r"))));
        }));
    }
    const parse = () => {
      const out = [];
      for (const part of splitPastedPages(paste.value)) out.push({ ...parseImportedPage(part.name || "pasted-page.md", part.text), on: true });
      return out;
    };
    files.addEventListener("change", async () => {
      const read = await Promise.all([...files.files].map(async (f) => ({ ...parseImportedPage(f.name, await f.text()), on: true })));
      drafts = [...drafts.filter((d) => !d.fromFile), ...read.map((d) => ({ ...d, fromFile: true }))];
      drawDrafts();
    });
    const readPaste = button("Read pasted text", { small: true, onClick: () => { if (!paste.value.trim()) return; drafts = [...drafts.filter((d) => d.fromFile), ...parse()]; drawDrafts(); } });
    const body = h("div", { class: "imp" },
      h("p", { class: "mu" }, "Import policies and pages from Markdown files. The first # heading becomes the title and the file name becomes the address."),
      field("Markdown files", files, { hint: ".md, .markdown or .txt. Pick as many as you like." }),
      field("Or paste Markdown", paste), h("div", { class: "row" }, readPaste),
      listHost,
      h("div", { class: "row" }, checkbox(false, (v) => { overwrite.v = v; drawDrafts(); }, "Overwrite pages that already exist"), checkbox(false, (v) => { publish.v = v; }, "Publish imported pages right away")),
      notice("Imported pages are saved as drafts unless you tick publish. Pages that still contain [CONFIRM or [TODO placeholders always stay drafts."),
      result);
    const m = modal({ title: "Import pages", body, actions: [button("Close", { onClick: () => m.close() }), importBtn] });
    m.el.classList.add("wide");
    const closeOrig = m.close;
    m.close = () => { closeOrig(); if (!current().query.get("page")) showList().catch(() => {}); };
  }

  const q = current().query;
  if (q.get("page")) await openEditor(q.get("page"));
  else if (q.get("new")) await openEditor(null);
  else await showList();
}
