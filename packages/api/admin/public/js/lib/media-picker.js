// Media library access shared by the Media screen, the product editor and the feature-block editor.
//
//   pickMedia({ kind: "image" | "video" }) -> Promise<{ r2Key, url, alt, width, height } | null>
//
// ADAPTER: every call to the media endpoints is in the first section of this file (and the shapes are normalised by
// `normAsset`), so conforming to docs/api-admin-catalogue.md means editing only that section.
import { api } from "./api.js";
import { h } from "./h.js";
import { checkFile, formatBytes, groupVariants, makeVariants, progressOf } from "./image.js";
import { icon } from "./icons.js";
import { button, debounce, emptyState, modal, toast } from "./ui.js";

// ------------------------------------------------------------------ adapter (assumed endpoints)
/** Server row -> the shape the UI uses. Accepts camelCase or snake_case. */
export function normAsset(a) {
  const r2Key = a.r2Key ?? a.r2_key ?? a.key ?? "";
  const kind = a.kind === "video" || String(a.contentType ?? a.content_type ?? "").startsWith("video/") ? "video" : "image";
  return {
    id: a.id,
    r2Key,
    kind,
    url: a.url || mediaUrl(r2Key),
    alt: a.alt ?? a.altText ?? a.alt_text ?? "",
    width: a.width ?? null,
    height: a.height ?? null,
    bytes: a.bytes ?? null,
    contentType: a.contentType ?? a.content_type ?? "",
    name: a.originalName ?? a.original_name ?? a.name ?? "",
    usedBy: a.usedBy ?? a.used_by ?? a.usage ?? 0,
    createdAt: a.createdAt ?? a.created_at ?? "",
  };
}
/**
 * Fallback public URL for an R2 key, used only when the server gave no `url`. The Worker serves `/media/` + key
 * (so a key of `media/2026/12/x.webp` is at `/media/media/2026/12/x.webp`). Always prefer the server-provided url.
 */
export function mediaUrl(r2Key) {
  if (!r2Key) return "";
  if (/^https?:\/\//.test(r2Key) || r2Key.startsWith("/")) return r2Key;
  return "/media/" + r2Key;
}
/** GET /api/admin/media?kind=&q=&cursor=&limit= -> { items, nextCursor } */
export async function listMedia({ kind, q, cursor, limit = 40 } = {}) {
  const r = await api.get("/api/admin/media", { kind, q, cursor, limit });
  const items = (r.items || r.assets || r.media || []).map(normAsset);
  return { items, nextCursor: r.nextCursor ?? r.next_cursor ?? null };
}
/** PATCH /api/admin/media/:id { alt } */
export const updateMediaAlt = (id, alt) => api.patch(`/api/admin/media/${encodeURIComponent(id)}`, { alt, altText: alt });
/** DELETE /api/admin/media/:id (the server refuses when the asset is in use) */
export const deleteMedia = (id) => api.del(`/api/admin/media/${encodeURIComponent(id)}`);
/** GET /api/admin/media/:id/usage -> { items:[{type,title,id}] } (the "used by" list) */
export async function mediaUsage(id) {
  const r = await api.get(`/api/admin/media/${encodeURIComponent(id)}/usage`);
  return r.items || r.usage || [];
}
/**
 * POST /api/admin/media : raw body, X-Shopiflare header (added by api.upload), content type of the blob.
 * Query: name, width, height, alt, group (shared by all width variants of one image). Responds with the asset row.
 */
export async function uploadBlob(blob, meta = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(meta)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const r = await api.upload(`/api/admin/media?${q}`, blob);
  return normAsset(r.asset || r.item || r);
}
/** Is this error the "R2 bucket not bound" setup problem? */
export const isMediaNotConfigured = (err) => !!err && (err.code === "media_not_configured" || (err.status === 503 && /media/i.test(err.message || "")));
export const MEDIA_SETUP_TEXT = "Media storage isn't set up yet. Create the R2 bucket, bind it to the Worker as MEDIA, and redeploy. Until then images and videos can't be uploaded.";

// ------------------------------------------------------------------ upload orchestration
/**
 * Prepares and uploads one file. Images are resized to WebP width variants in the browser, then each variant is
 * uploaded; the largest is returned as the asset to reference (smaller ones are siblings in the same group).
 * onProgress(0..1, label). Returns the normalised asset of the largest variant.
 */
export async function uploadFile(file, { kind = "image", alt = "", onProgress } = {}) {
  const bad = checkFile(file, kind);
  if (bad) throw new Error(bad);
  const say = onProgress || (() => {});
  if (kind === "video") {
    say(0.05, "Uploading video…");
    const a = await uploadBlob(file, { name: file.name, alt });
    say(1, "Done");
    return a;
  }
  say(0.02, "Resizing…");
  const variants = await makeVariants(file, { onProgress: (d, t) => say(0.05 + 0.35 * progressOf(d, t), "Converting to WebP…") });
  const group = crypto.randomUUID();
  let first = null;
  for (let i = 0; i < variants.length; i++) {
    const v = variants[i];
    say(0.4 + 0.6 * progressOf(i, variants.length), `Uploading ${v.width}px (${formatBytes(v.blob.size)})…`);
    const asset = await uploadBlob(v.blob, { name: v.name, width: v.width, height: v.height, alt, group });
    if (!first) first = asset;
  }
  say(1, "Done");
  return first;
}

// ------------------------------------------------------------------ the picker modal
/** Returns { r2Key, url, alt, width, height } or null when cancelled. */
export function pickMedia({ kind = "image" } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let tab = "library";
    let selected = null;
    let items = [];
    let nextCursor = null;
    let q = "";
    let notConfigured = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } m.close(); };

    const search = h("input", { class: "in", type: "search", placeholder: "Search by name or alt text", "aria-label": "Search media", oninput: debounce(() => { q = search.value.trim(); load(true); }, 300) });
    const grid = h("div", { class: "mp-grid", role: "listbox", "aria-label": kind === "video" ? "Videos" : "Images", "aria-live": "polite" });
    const more = h("div", { class: "more" });
    const chooseBtn = button("Choose", { primary: true, disabled: true, onClick: () => selected && finish({ r2Key: selected.r2Key, url: selected.url, alt: selected.alt, width: selected.width, height: selected.height }) });
    const libPane = h("div", { class: "mp-pane" }, h("div", { class: "mp-search" }, search), grid, more);
    const upPane = h("div", { class: "mp-pane", hidden: true });
    const tabLib = h("button", { type: "button", role: "tab", class: "tab on", "aria-selected": "true", onclick: () => setTab("library") }, "Library");
    const tabUp = h("button", { type: "button", role: "tab", class: "tab", "aria-selected": "false", onclick: () => setTab("upload") }, "Upload new");
    const tabs = h("div", { class: "tabs", role: "tablist" }, tabLib, tabUp);

    function setTab(t) {
      tab = t;
      tabLib.classList.toggle("on", t === "library"); tabLib.setAttribute("aria-selected", String(t === "library"));
      tabUp.classList.toggle("on", t === "upload"); tabUp.setAttribute("aria-selected", String(t === "upload"));
      libPane.hidden = t !== "library"; upPane.hidden = t !== "upload";
      chooseBtn.hidden = t !== "library";
      if (t === "upload" && !upPane.firstChild) buildUpload();
    }

    function renderGrid() {
      grid.replaceChildren();
      if (notConfigured) { grid.append(h("div", { class: "mp-empty" }, emptyState("Media storage isn't set up", MEDIA_SETUP_TEXT))); return; }
      if (!items.length) { grid.append(h("div", { class: "mp-empty" }, emptyState(q ? "No matches" : `No ${kind === "video" ? "videos" : "images"} yet`, q ? "Try a different search." : "Use the Upload tab to add one."))); return; }
      for (const a of items) {
        const on = selected && selected.id === a.id;
        const cell = h("button", { type: "button", role: "option", class: "mp-cell" + (on ? " on" : ""), "aria-selected": String(!!on), title: a.name || a.alt, ondblclick: () => { selected = a; finish({ r2Key: a.r2Key, url: a.url, alt: a.alt, width: a.width, height: a.height }); }, onclick: () => { selected = a; chooseBtn.disabled = false; renderGrid(); grid.querySelector(".mp-cell.on")?.focus(); } },
          a.kind === "video" ? h("span", { class: "mp-vid" }, icon("media", 22), "Video") : h("img", { src: a.url, alt: "", loading: "lazy" }),
          h("span", { class: "mp-cap" }, a.alt || a.name || "No description"));
        grid.append(cell);
      }
    }
    async function load(reset) {
      if (reset) { items = []; nextCursor = null; }
      try {
        const r = await listMedia({ kind, q, cursor: reset ? undefined : nextCursor });
        // Width variants of one upload are one entry here; the widest is what gets referenced.
        items = (reset ? r.items : items.concat(r.items));
        items = groupVariants(items).map((g) => g.primary);
        nextCursor = r.nextCursor;
        notConfigured = false;
      } catch (err) {
        if (isMediaNotConfigured(err)) notConfigured = true;
        else { grid.replaceChildren(h("div", { class: "errbox", role: "alert" }, icon("alert", 18), h("div", null, h("strong", null, "Couldn't load the library"), h("p", null, err.message)))); return; }
      }
      renderGrid();
      more.replaceChildren();
      if (nextCursor) more.append(button("Load more", { onClick: () => load(false) }));
    }

    function buildUpload() {
      const alt = h("input", { class: "in", type: "text", id: "mp-alt", placeholder: kind === "video" ? "Describe the video" : "Describe the image for people using screen readers", maxlength: 200 });
      const file = h("input", { type: "file", id: "mp-file", accept: kind === "video" ? "video/mp4" : "image/jpeg,image/png,image/webp,image/avif", class: "mp-file" });
      const status = h("p", { class: "mu", "aria-live": "polite", role: "status" });
      const bar = h("div", { class: "pbar", hidden: true }, h("span"));
      const go = button("Upload", { primary: true, icon: "upload", onClick: async () => {
        const f = file.files && file.files[0];
        if (!f) { status.textContent = "Choose a file first."; return; }
        if (!alt.value.trim()) { status.textContent = "Add a short description (alt text) first."; alt.focus(); return; }
        go.disabled = true; bar.hidden = false;
        try {
          const a = await uploadFile(f, { kind, alt: alt.value.trim(), onProgress: (p, label) => { bar.firstChild.style.width = `${Math.round(p * 100)}%`; status.textContent = label; } });
          toast("Uploaded");
          selected = a;
          finish({ r2Key: a.r2Key, url: a.url, alt: a.alt || alt.value.trim(), width: a.width, height: a.height });
        } catch (err) {
          status.textContent = isMediaNotConfigured(err) ? MEDIA_SETUP_TEXT : err.message;
          go.disabled = false; bar.hidden = true;
        }
      } });
      upPane.append(
        h("div", { class: "fld" }, h("label", { class: "lb", for: "mp-file" }, kind === "video" ? "Video file (MP4)" : "Image file"), file, h("p", { class: "hint mu" }, kind === "video" ? "MP4 only. Add a poster image separately." : "It is resized and converted to WebP in your browser before upload.")),
        h("div", { class: "fld" }, h("label", { class: "lb", for: "mp-alt" }, "Alt text", h("span", { class: "req", "aria-hidden": "true" }, " *")), alt),
        bar, status, h("div", null, go));
    }

    const body = h("div", { class: "mp" }, tabs, libPane, upPane);
    const m = modal({ title: kind === "video" ? "Choose a video" : "Choose an image", body, actions: [button("Cancel", { onClick: () => finish(null) }), chooseBtn], onClose: () => { if (!done) { done = true; resolve(null); } } });
    m.el.classList.add("mp-modal");
    // Arrow keys move the selection through the grid (it behaves like a listbox).
    grid.addEventListener("keydown", (e) => {
      const cells = [...grid.querySelectorAll(".mp-cell")];
      const i = cells.indexOf(document.activeElement);
      if (i < 0) return;
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 4, ArrowUp: -4 }[e.key];
      if (step) { e.preventDefault(); cells[Math.max(0, Math.min(cells.length - 1, i + step))].focus(); }
    });
    load(true);
    search.focus();
  });
}
