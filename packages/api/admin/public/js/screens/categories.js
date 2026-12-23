// Categories (the store's collections): list with drag-to-reorder, and an editor for title, handle, description, image and visibility.
// The editor embeds the category's page layout (the same builder as Content > Category pages) and saves it with the category.
// Server: docs/api-admin-catalogue.md ("Collections", "Page layouts").
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { navigate, route } from "../lib/router.js";
import { announce, handleAttrs, moveItem, sortable } from "../lib/drag.js";
import { mediaUrl, pickMedia } from "../lib/media-picker.js";
import { state } from "../lib/state.js";
import { badge, button, confirmDialog, emptyState, errorBox, field, input, toast, toggle } from "../lib/ui.js";
import { hasMarker, slugify } from "./catalog-logic.js";
import { mountPageLayouts } from "./content-layouts.js";
import { headerActions, setDirtyCheck, storefrontBase } from "./ops-kit.js";
import { richEditor } from "./rich-text.js";

const enc = encodeURIComponent;
const clone = (v) => JSON.parse(JSON.stringify(v));
const SLUG_OK = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const X = {
  list: () => api.get("/api/admin/collections", { limit: 100 }),
  get: (id) => api.get(`/api/admin/collections/${enc(id)}`),
  create: (body) => api.post("/api/admin/collections", body),
  update: (id, body) => api.patch(`/api/admin/collections/${enc(id)}`, body),
  remove: (id) => api.del(`/api/admin/collections/${enc(id)}`),
  reorder: (ids) => api.post("/api/admin/collections/reorder", { ids }),
};

/** Server view -> editor draft. */
const toDraft = (c) => ({ id: c.id, title: c.title || "", slug: c.slug || "", descriptionHtml: c.descriptionHtml || "", imageR2Key: c.imageR2Key || null, imageUrl: c.imageUrl || (c.imageR2Key ? mediaUrl(c.imageR2Key) : null), active: c.active !== false, productCount: c.productCount || 0 });
const EDITABLE = ["title", "slug", "descriptionHtml", "imageR2Key", "active"];

/** Problems that stop a save, as { field, text }. Pure: the server checks the same rules. */
export function categoryProblems(d, { isNew }) {
  const out = [];
  if (!d.title.trim()) out.push({ field: "title", text: "Give the category a title." });
  const slug = d.slug.trim();
  if (!slug) out.push({ field: "slug", text: "The web address can use letters, numbers and hyphens." });
  else if (!SLUG_OK.test(slug)) out.push({ field: "slug", text: "Use lower-case letters, numbers and single hyphens only." });
  if (d.active && (hasMarker(d.title) || hasMarker(d.descriptionHtml))) out.push({ field: "descriptionHtml", text: "The title or description still has a [CONFIRM or [TODO marker. Fix it, or switch the category off first." });
  return out;
}

// ============================================================================================ list
route("/products/categories", async (ctx) => {
  ctx.setActions([button("Add category", { primary: true, icon: "plus", onClick: () => navigate("/products/categories/new") })]);
  let items = ((await X.list()).items || []);
  const root = h("div", { class: "cat-root" });
  const list = h("div", { class: "sec-list", role: "list", "aria-label": "Categories" });
  const panel = h("section", { class: "pn", "aria-labelledby": "cl-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "cl-h" }, "Categories")),
    h("p", { class: "mu hint" }, "The order here is the order of the category buttons on the store. Drag the handle to reorder, or focus it and use the arrow keys. Click a category to edit it."),
    list);
  const draw = () => {
    clear(list);
    if (!items.length) { clear(root).append(h("div", { class: "pn" }, emptyState("No categories yet", "Add one to group your products.", button("Add category", { primary: true, icon: "plus", onClick: () => navigate("/products/categories/new") })))); return; }
    clear(root).append(panel);
    items.forEach((c) => {
      const main = h("button", { type: "button", class: "sec-main", onclick: () => navigate(`/products/categories/${enc(c.id)}`) },
        h("b", null, c.title),
        h("div", { class: "mu sec-desc" }, `${c.productCount} ${c.productCount === 1 ? "product" : "products"} · /collections/${c.slug}`));
      list.append(h("div", { class: "sec-row" + (c.active ? "" : " off"), role: "listitem", "data-id": c.id },
        h("button", { ...handleAttrs(`Reorder ${c.title}`), disabled: items.length < 2 }, icon("drag", 18)),
        main,
        badge(c.active ? "Shown" : "Hidden", c.active ? "g" : "y")));
    });
  };
  sortable(list, {
    items: () => [...list.querySelectorAll(":scope > .sec-row")], handle: ".drag",
    onReorder: async (from, to) => {
      const before = items;
      items = moveItem(items, from, to);
      draw();
      try { await X.reorder(items.map((c) => c.id)); announce("Category moved"); toast("Order saved"); }
      catch (err) { items = before; draw(); toast(err.message || "Couldn't save the new order", "error"); }
    },
  });
  draw();
  return root;
});

// ============================================================================================ editor
route("/products/categories/new", (ctx) => buildEditor(ctx, null));
route("/products/categories/:id", (ctx) => buildEditor(ctx, ctx.params.id));

async function buildEditor(ctx, id) {
  const loaded = id ? await X.get(id) : null;
  let base = loaded ? toDraft(loaded) : { id: null, title: "", slug: "", descriptionHtml: "", imageR2Key: null, imageUrl: null, active: false, productCount: 0 };
  let draft = clone(base);
  let slugTouched = Boolean(id);
  let layout = null; // handle of the embedded page layout builder
  const fieldsChanged = () => EDITABLE.some((k) => draft[k] !== base[k]);
  const dirty = () => fieldsChanged() || Boolean(layout && layout.isDirty());
  const isNew = !id;

  const root = h("div", { class: "cat-ed" });
  const errs = new Map(); // field -> message element

  // ---- fields
  const titleIn = input({ value: draft.title, maxlength: 120, onInput: (e) => {
    draft.title = e.target.value;
    if (!slugTouched) { draft.slug = slugify(draft.title); slugIn.value = draft.slug; }
    refresh();
  } });
  const slugIn = input({ value: draft.slug, maxlength: 80, onInput: (e) => { slugTouched = true; draft.slug = e.target.value.trim().toLowerCase(); refresh(); } });
  const desc = richEditor({ value: draft.descriptionHtml, label: "Description", id: "cat-desc", rows: 5, onChange: (v) => { draft.descriptionHtml = v; refresh(); } });
  const activeSw = toggle(draft.active, (on) => { draft.active = on; refresh(); }, "Shown on the store");
  const imgHost = h("div", { class: "cat-img-box" });
  const drawImage = () => {
    clear(imgHost);
    imgHost.append(
      draft.imageUrl ? h("img", { class: "cat-img-pv", src: draft.imageUrl, alt: "", width: 160, height: 120 }) : h("div", { class: "cat-img-pv cat-img-none mu" }, "No image"),
      h("div", { class: "row" },
        button(draft.imageUrl ? "Change image" : "Choose image", { small: true, icon: "media", onClick: async () => {
          const a = await pickMedia({ kind: "image" });
          if (a) { draft.imageR2Key = a.r2Key; draft.imageUrl = a.url || mediaUrl(a.r2Key); drawImage(); refresh(); }
        } }),
        draft.imageUrl ? button("Remove", { small: true, onClick: () => { draft.imageR2Key = null; draft.imageUrl = null; drawImage(); refresh(); } }) : null));
  };
  drawImage();
  const fieldErr = (name) => { const p = h("p", { class: "fld-err", role: "alert", hidden: true }); errs.set(name, p); return p; };
  const setErrors = (list) => {
    for (const p of errs.values()) { p.hidden = true; p.textContent = ""; }
    for (const e of list) { const p = errs.get(e.field); if (p) { p.textContent = e.text; p.hidden = false; } }
  };

  const bar = headerActions(ctx.setActions, {
    primaryLabel: isNew ? "Create category" : "Save category",
    onSave: save,
    onDiscard: async () => { if (await confirmDialog({ title: "Discard your changes?", message: "Everything you changed since the last save is lost.", confirmLabel: "Discard", danger: true })) { setDirtyCheck(null); location.reload(); } },
    extra: isNew ? [] : [h("a", { class: "b", href: `${storefrontBase(state)}/collections/${enc(base.slug)}${base.active ? "" : "?preview=draft"}`, target: "_blank", rel: "noopener", title: base.active ? "Open on the store" : "Preview (hidden categories are only visible to signed-in staff)" }, icon("eye", 16), base.active ? "View on store" : "Preview")],
  });
  function refresh() {
    // Rules are reported when saving (a new category can be created as soon as something is typed).
    bar.update(dirty(), false);
    setDirtyCheck(() => dirty());
  }

  // ---- layout (existing categories only)
  const layoutHost = h("div", { class: "pe-layout-body" });
  const layoutSec = h("section", { class: "pe-sec pe-layout", id: "pe-layout", "aria-labelledby": "pe-layout-h" },
    h("div", { class: "pn-h" }, h("div", null, h("h2", { class: "ph2", id: "pe-layout-h" }, "Page layout"), h("p", { class: "mu hint" }, "The sections below the title and description: the product grid and any extra blocks. The same editor is in Online store, Design; either one changes this page. Saved with the category.")), h("a", { class: "b s", href: `#/store/design?page=category&item=${enc(base.slug || "")}`, hidden: isNew }, "Open in Design")),
    layoutHost);
  if (isNew) layoutHost.append(h("p", { class: "mu pn" }, "Create the category first, then arrange its page here."));
  else {
    const mountEl = h("div");
    layoutHost.append(mountEl);
    mountPageLayouts(mountEl, { ctx, state, setActions: () => {}, setDirty: () => {}, goToTab: () => {}, isCurrent: () => root.isConnected, jump: () => {} }, "collection", {
      item: { id, slug: base.slug, title: base.title, status: base.active ? "active" : "draft" },
      quiet: true,
      onChange: () => refresh(),
    }).then((hd) => { layout = hd; refresh(); }).catch((err) => mountEl.append(errorBox(err)));
  }

  // ---- save
  async function save() {
    const problems = categoryProblems(draft, { isNew });
    setErrors(problems);
    if (problems.length) throw new Error(problems[0].text);
    if (layout && layout.isDirty()) {
      const lp = layout.problems();
      if (lp.length) throw new Error(`Page layout: ${lp[0]}`);
    }
    try {
      if (isNew) {
        const body = { title: draft.title.trim(), slug: draft.slug.trim(), descriptionHtml: draft.descriptionHtml || null, imageR2Key: draft.imageR2Key, active: draft.active };
        const r = await X.create(body);
        toast("Category created");
        setDirtyCheck(null);
        navigate(`/products/categories/${enc(r.id)}`);
        return;
      }
      const patch = {};
      if (draft.title !== base.title) patch.title = draft.title.trim();
      if (draft.slug !== base.slug) patch.slug = draft.slug.trim();
      if (draft.descriptionHtml !== base.descriptionHtml) patch.descriptionHtml = draft.descriptionHtml || null;
      if (draft.imageR2Key !== base.imageR2Key) patch.imageR2Key = draft.imageR2Key;
      if (draft.active !== base.active) patch.active = draft.active;
      if (Object.keys(patch).length) {
        const r = await X.update(id, patch);
        base = { ...toDraft(r), productCount: base.productCount };
        draft = clone(base);
      }
      if (layout) {
        if (layout.isDirty()) await layout.save();
        layout.retarget(base.slug);
      }
      toast("Saved");
      setDirtyCheck(null);
      refresh();
    } catch (err) {
      if (err.status === 409 && err.code === "slug_taken") setErrors([{ field: "slug", text: "Another category already uses that web address." }]);
      else if (err.status === 422) setErrors([{ field: "descriptionHtml", text: err.message || "Remove the [CONFIRM or [TODO marker first." }]);
      throw err;
    }
  }

  // ---- delete
  const delBtn = isNew ? null : button("Delete category", { danger: true, icon: "trash", disabled: base.productCount > 0, title: base.productCount > 0 ? "Move its products to another category first" : undefined, onClick: async () => {
    if (!(await confirmDialog({ title: "Delete this category?", message: "The category and its page layout are removed. Its web address stops working. This can't be undone.", confirmLabel: "Delete category", danger: true }))) return;
    try { await X.remove(id); setDirtyCheck(null); toast("Category deleted"); navigate("/products/categories"); }
    catch (err) { toast(err.status === 409 ? "Move this category's products to another category first." : err.message || "Couldn't delete", "error"); }
  } });

  const form = h("section", { class: "pn", "aria-labelledby": "ce-h" },
    h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ce-h" }, "Details")),
    field("Title", titleIn, { required: true }), fieldErr("title"),
    field("Web address", slugIn, { required: true, hint: isNew ? "The last part of the category's address: /collections/… Filled in from the title." : "The last part of the category's address: /collections/… Changing it breaks links to the old address; they are not redirected." }), fieldErr("slug"),
    desc, fieldErr("descriptionHtml"),
    h("p", { class: "mu hint" }, "Shown under the category title on its page."),
    h("div", { class: "fld" }, h("span", { class: "lb" }, "Image"), imgHost, h("p", { class: "hint mu" }, "Used on the home page category cards.")),
    h("div", { class: "fld" }, h("span", { class: "lb" }, "Shown on the store"), activeSw, h("p", { class: "hint mu" }, isNew ? "Starts hidden. Switch it on once it has products and is ready." : "Off hides the category from the store. Its products stay where they are.")));
  const side = h("div", { class: "pe-col" },
    isNew ? null : h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Products"), h("p", null, `${base.productCount} ${base.productCount === 1 ? "product" : "products"} in this category.`), h("a", { class: "b s", href: `#/products?collection=${enc(id)}` }, "View them")),
    delBtn ? h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Danger zone"), delBtn) : null);
  root.append(h("div", { class: "crumb mu" }, h("a", { href: "#/products/categories" }, "Categories"), " ›"), h("div", { class: "split pe-split" }, h("div", { class: "pe-col" }, form), side), layoutSec);
  ctx.setTitle(draft.title || "New category");
  refresh();
  return root;
}

