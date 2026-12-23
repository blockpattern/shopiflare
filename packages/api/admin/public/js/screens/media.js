import { h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { date, plural } from "../lib/format.js";
import { route } from "../lib/router.js";
import { state } from "../lib/state.js";
import { button, confirmDialog, debounce, emptyState, errorBox, input, modal, select, spinner, toast } from "../lib/ui.js";
import { IMAGE_TYPES, VIDEO_TYPES, checkFile, formatBytes, groupVariants } from "../lib/image.js";
import { mediaUsageHref } from "./ops-logic.js";
import { MEDIA_SETUP_TEXT, deleteMedia, isMediaNotConfigured, listMedia, mediaUsage, updateMediaAlt, uploadFile } from "../lib/media-picker.js";

// All endpoint access is in lib/media-picker.js (adapter section): listMedia, uploadFile, updateMediaAlt, deleteMedia, mediaUsage.

const USAGE_TYPE = { product: "Product", collection: "Category", brand: "Store logo", content: "Content", page: "Page" };

route("/store/files", async (ctx) => {
  const view = { kind: ctx.query.get("kind") || "", q: ctx.query.get("q") || "" };
  let groups = [];
  let raw = [];
  let next = null;
  let setup = false;
  let error = null;
  let loading = true;

  const root = h("div", { class: "md" });
  const gridHost = h("div", { "aria-live": "polite" });
  const queueHost = h("div", { class: "md-queue" });
  const moreHost = h("div");
  const files = h("input", { type: "file", multiple: true, accept: [...IMAGE_TYPES, ...VIDEO_TYPES].join(","), class: "sr-only", id: "md-files", "aria-label": "Choose images or videos to upload", onchange: () => { addFiles([...files.files]); files.value = ""; } });
  const drop = h("div", { class: "md-drop" },
    icon("upload", 24),
    h("strong", null, "Upload images and videos"),
    h("p", { class: "mu" }, "Images are resized and converted to WebP in your browser (1600, 800 and 400 pixels wide) before they are uploaded. Videos must be MP4."),
    h("label", { class: "b p", for: "md-files", tabindex: 0, role: "button", onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); files.click(); } } }, icon("plus", 16), "Choose files"));
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); addFiles([...(e.dataTransfer ? e.dataTransfer.files : [])]); });

  const search = input({ type: "search", value: view.q, placeholder: "Search by file name or description", ariaLabel: "Search media", onInput: debounce(() => { view.q = search.value.trim(); sync(); load(true); }, 300) });
  search.classList.add("search");
  const kindSel = select([{ value: "", label: "All types" }, { value: "image", label: "Images" }, { value: "video", label: "Videos" }], view.kind, () => { view.kind = kindSel.value; sync(); load(true); }, { ariaLabel: "Type" });
  const sync = () => { const p = new URLSearchParams(); if (view.kind) p.set("kind", view.kind); if (view.q) p.set("q", view.q); history.replaceState(null, "", `#/store/files${p.toString() ? "?" + p : ""}`); };

  // ------------------------------------------------------------------ upload queue
  const jobs = [];
  function addFiles(list) {
    if (!list.length) return;
    for (const f of list) {
      const kind = VIDEO_TYPES.includes(f.type) ? "video" : "image";
      const bad = checkFile(f, kind);
      const job = { id: Math.random().toString(36).slice(2), file: f, kind, alt: "", state: bad ? "error" : "ready", message: bad || "", progress: 0, preview: kind === "image" && !bad ? URL.createObjectURL(f) : "" };
      jobs.push(job);
    }
    renderQueue();
    queueHost.querySelector("input.in")?.focus();
  }
  let running = false;
  async function runAll() {
    if (running) return;
    running = true; renderQueue();
    let ok = 0;
    for (const job of jobs.filter((j) => j.state === "ready")) {
      job.state = "working"; renderQueue();
      try {
        await uploadFile(job.file, { kind: job.kind, alt: job.alt.trim(), onProgress: (p, label) => { job.progress = p; job.message = label; updateJob(job); } });
        job.state = "done"; job.message = "Uploaded"; ok++;
      } catch (err) {
        job.state = "error"; job.message = isMediaNotConfigured(err) ? MEDIA_SETUP_TEXT : err.message || "Upload failed";
        if (isMediaNotConfigured(err)) { setup = true; }
      }
      renderQueue();
    }
    running = false;
    if (ok) { toast(`${plural(ok, "file")} uploaded`); for (let i = jobs.length - 1; i >= 0; i--) if (jobs[i].state === "done") { jobs[i].preview && URL.revokeObjectURL(jobs[i].preview); jobs.splice(i, 1); } load(true); }
    renderQueue();
  }
  const jobEls = new Map();
  function updateJob(job) {
    const el = jobEls.get(job.id);
    if (!el) return;
    el.querySelector(".pbar span").style.width = `${Math.round(job.progress * 100)}%`;
    el.querySelector(".md-st").textContent = job.message;
  }
  function renderQueue() {
    jobEls.clear();
    if (!jobs.length) { queueHost.replaceChildren(); return; }
    const ready = jobs.filter((j) => j.state === "ready").length;
    const els = jobs.map((j) => {
      const alt = h("input", { class: "in", value: j.alt, placeholder: j.kind === "video" ? "Describe the video (optional here, required where it is used)" : "Describe the image (optional here, required where it is used)", "aria-label": `Description for ${j.file.name}`, disabled: j.state !== "ready", maxlength: 300, oninput: () => { j.alt = alt.value; } });
      const el = h("div", { class: "md-job" + (j.state === "error" ? " err" : "") },
        j.preview ? h("img", { class: "th", src: j.preview, alt: "" }) : h("span", { class: "th pg-nothumb" }, icon("media", 20)),
        h("div", { class: "md-job-t" },
          h("div", { class: "row between" }, h("span", { class: "md-job-n" }, j.file.name, h("span", { class: "mu" }, ` · ${formatBytes(j.file.size)}`)), j.state === "ready" || j.state === "error" ? h("button", { type: "button", class: "b s", "aria-label": `Remove ${j.file.name}`, onclick: () => { jobs.splice(jobs.indexOf(j), 1); j.preview && URL.revokeObjectURL(j.preview); renderQueue(); } }, icon("close", 14)) : null),
          j.state === "ready" ? alt : null,
          j.state === "working" || j.state === "done" ? h("div", { class: "pbar", role: "progressbar", "aria-label": `Uploading ${j.file.name}`, "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(j.progress * 100) }, h("span", { style: { width: `${Math.round((j.state === "done" ? 1 : j.progress) * 100)}%` } })) : null,
          h("div", { class: "md-st " + (j.state === "error" ? "pr-bad" : "mu"), role: j.state === "error" ? "alert" : undefined }, j.state === "ready" ? "Ready to upload" : j.message)));
      jobEls.set(j.id, el);
      return el;
    });
    queueHost.replaceChildren(...els, h("div", { class: "row" }, button(ready ? `Upload ${plural(ready, "file")}` : "Nothing to upload", { primary: true, icon: "upload", disabled: !ready || running, onClick: runAll }), button("Clear list", { disabled: running, onClick: () => { jobs.forEach((j) => j.preview && URL.revokeObjectURL(j.preview)); jobs.length = 0; renderQueue(); } })));
  }

  // ------------------------------------------------------------------ library
  async function load(reset) {
    if (reset) { raw = []; next = null; loading = true; error = null; renderGrid(); }
    try {
      const r = await listMedia({ kind: view.kind || undefined, q: view.q || undefined, cursor: reset ? undefined : next, limit: 48 });
      raw = reset ? r.items : raw.concat(r.items); next = r.nextCursor; setup = false; error = null;
      groups = groupVariants(raw);
    } catch (err) { if (isMediaNotConfigured(err)) setup = true; else error = err; }
    loading = false; renderGrid();
  }
  function renderGrid() {
    gridHost.replaceChildren(); moreHost.replaceChildren();
    if (setup) { gridHost.append(h("section", { class: "pn setup", role: "alert" }, icon("alert", 22), h("h2", { class: "ph2" }, "Media storage isn't set up yet"), h("p", null, MEDIA_SETUP_TEXT), h("p", { class: "mu" }, "In Cloudflare, create an R2 bucket, add it to the Worker's bindings with the name MEDIA, and deploy again. You can use this page as soon as that is done."))); return; }
    if (loading) { gridHost.append(spinner("Loading media…")); return; }
    if (error) { gridHost.append(errorBox(error.status === 403 ? new Error("You don't have access to the media library.") : error, () => load(true))); return; }
    if (!groups.length) { gridHost.append(h("section", { class: "pn" }, view.q || view.kind ? emptyState("No matches", "Try a different search or type.", button("Clear filters", { onClick: () => { view.q = ""; view.kind = ""; search.value = ""; kindSel.value = ""; sync(); load(true); } })) : emptyState("No media yet", "Upload images or videos above. They can then be used on products and feature blocks."))); return; }
    gridHost.append(h("div", { class: "md-grid" }, groups.map((g) => {
      const a = g.primary;
      return h("button", { type: "button", class: "md-card", "aria-label": `${a.name || a.r2Key}. ${a.alt ? "Description: " + a.alt : "No description"}. ${g.usedBy ? "Used by " + g.usedBy : "Not used"}. Open details`, onclick: () => details(g) },
        a.kind === "video" ? h("span", { class: "md-vid" }, icon("media", 28), "Video") : h("img", { class: "md-thumb", src: a.url, alt: "", loading: "lazy" }),
        h("span", { class: "md-meta" }, h("span", { class: "md-name" }, a.name || a.r2Key.split("/").pop()), h("span", { class: "mu" }, `${a.width && a.height ? a.width + "×" + a.height + " · " : ""}${formatBytes(a.bytes)}${g.all.length > 1 ? ` · ${g.all.length} sizes` : ""}`), a.alt ? h("span", { class: "mu md-alt" }, a.alt) : h("span", { class: "md-alt-missing" }, "No description"), h("span", { class: g.usedBy ? "" : "mu" }, g.usedBy ? `Used by ${g.usedBy}` : "Not used")));
    })));
    if (next) moreHost.append(h("div", { class: "more" }, button("Load more", { onClick: () => load(false) })));
  }

  async function details(g) {
    const a = g.primary;
    const alt = h("input", { class: "in", value: a.alt, maxlength: 300, id: "md-alt", placeholder: "Describe the " + (a.kind === "video" ? "video" : "image") });
    const useHost = h("div", { class: "mu" }, "Checking where it is used…");
    const delBtn = button("Delete", { danger: true, icon: "trash", disabled: true, onClick: async () => {
      if (!(await confirmDialog({ title: "Delete this file?", message: `${g.all.length > 1 ? `All ${g.all.length} sizes are` : "It is"} removed from storage permanently.`, confirmLabel: "Delete", danger: true }))) return;
      try { for (const x of g.all) await deleteMedia(x.id); m.close(); toast("Deleted"); load(true); } catch (err) { toast(err.status === 409 ? "It's in use, so it can't be deleted." : err.message, "error"); }
    } });
    const save = button("Save description", { primary: true, onClick: async () => {
      try { for (const x of g.all) await updateMediaAlt(x.id, alt.value.trim()); a.alt = alt.value.trim(); toast("Saved. Places that already use this file keep their own description."); renderGrid(); } catch (err) { toast(err.message, "error"); }
    } });
    const info = h("dl", { class: "kv" }, ...[["File", a.name || a.r2Key.split("/").pop()], ["Type", a.contentType], ["Size", formatBytes(a.bytes)], a.width ? ["Dimensions", `${a.width} × ${a.height}`] : null, g.all.length > 1 ? ["Sizes", g.all.map((x) => x.width).sort((p, q) => q - p).join(", ") + " px"] : null, ["Added", date(a.createdAt)], ["Key", a.r2Key]].filter(Boolean).flatMap(([k, v]) => [h("dt", null, k), h("dd", null, v)]));
    const m = modal({ title: "Media details", body: h("div", { class: "md-detail" },
      h("div", null, a.kind === "video" ? h("video", { class: "md-prev", src: a.url, controls: true, preload: "metadata" }) : h("img", { class: "md-prev", src: a.url, alt: a.alt || "" })),
      h("div", { class: "pr-form" }, h("div", { class: "fld" }, h("label", { class: "lb", for: "md-alt" }, "Description (alt text)"), alt), info, h("div", null, h("strong", null, "Used by"), useHost))), actions: [delBtn, h("span", { class: "grow" }), button("Close", { onClick: () => m.close() }), save] });
    m.el.style.width = "min(820px,100%)";
    try {
      const lists = await Promise.all(g.all.map((x) => mediaUsage(x.id).catch(() => [])));
      const items = lists.flat();
      useHost.className = "md-use";
      useHost.replaceChildren(items.length ? h("ul", null, items.map((u) => { const href = mediaUsageHref(u); const label = `${USAGE_TYPE[u.type] || u.type}: ${u.title || u.id}`; return h("li", null, href ? h("a", { href, onclick: () => m.close() }, label) : label); })) : h("p", { class: "mu" }, "Nothing uses this file yet."));
      delBtn.disabled = items.length > 0;
      if (items.length) delBtn.title = "Remove it from everything that uses it first";
    } catch (err) { useHost.textContent = "Couldn't check usage: " + err.message; }
  }

  ctx.setActions([]);
  root.append(
    h("p", { class: "mu pg-sub" }, `Images and videos for ${(state.store && state.store.name) || "the store"}.`),
    h("section", { class: "pn" }, drop, files, queueHost),
    h("div", { class: "bar" }, search, kindSel),
    gridHost, moreHost);
  await load(true);
  return root;
});
