// Online store > Themes: pick the store's look from the themes installed in this store. Colours and options are in Design, Style. Every picture is this
// store's own page in that theme, drawn by the storefront's code (lib/preview.js). Nothing changes for visitors until "Use this theme".
// Endpoints (packages/api/src/admin/routes/theme.ts, preview.ts), owner-only to change:
//   GET /api/admin/theme            -> { selectable, activeId, defaultId, themes[{ manifest{id,name,description,bestFor?,settings[]}, active, values{}, assetBase }] }
//   PUT /api/admin/theme/active     { themeId }                 -> the same overview
//   POST /api/admin/preview         -> { html, path, found, sample }
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { PREVIEW_PAGES, pageRequest, previewDialog, segmented, startWidth, widthSwitch } from "../lib/preview.js";
import { isOwner, state } from "../lib/state.js";
import { button, confirmDialog, toast } from "../lib/ui.js";
import { notice, storefrontBase } from "./ops-kit.js";
import { themeCards } from "./theme-parts.js";

export async function mountTheme(host, env) {
  env.setDirty(() => false);
  const owner = isOwner();
  let data = await api.get("/api/admin/theme");
  const viewStore = () => h("a", { class: "ext", href: storefrontBase(state) || "/", target: "_blank", rel: "noopener" }, "View the store");
  if (!data.selectable) {
    host.append(h("div", { class: "c-narrow" }, notice("This store has a design of its own, written in code, so there is nothing to choose here. ", "info", h("a", { href: "#/store/code" }, "How to change it")), h("p", { class: "mu" }, viewStore())));
    return;
  }
  const view = { page: "home", width: startWidth() };
  let cards = null;
  const cardsHost = h("div");

  async function use(t) {
    if (!(await confirmDialog({ title: `Use ${t.manifest.name}?`, message: "Visitors see the new look within a minute. Your products, pages, menus and wording stay as they are, and you can switch back at any time.", confirmLabel: `Use ${t.manifest.name}` }))) return false;
    try { data = await api.put("/api/admin/theme/active", { themeId: t.manifest.id }); toast(`${t.manifest.name} is now your theme. The store updates within a minute.`); } catch (err) { toast(err.message || "Could not change the theme", "error"); return false; }
    drawCards();
    return true;
  }

  /** A large look at a theme that is not in use, with the owner's own pages. */
  const openPreview = (t) => previewDialog({
    title: `Preview: ${t.manifest.name}`, frameTitle: `Preview of your store in ${t.manifest.name}`, pages: PREVIEW_PAGES, page: view.page, width: view.width,
    body: (page) => ({ themeId: t.manifest.id, settings: t.values, ...pageRequest(page) }),
    actions: (close) => [!t.active && button("Use this theme", { primary: true, onClick: async () => { if (await use(t)) close(); } })],
  });

  function drawCards() {
    cards = themeCards({ themes: data.themes, owner, view, onUse: use, onPreview: openPreview, styleHref: "#/store/design?page=style" });
    clear(cardsHost).append(cards.el);
    cards.refresh();
  }

  host.append(h("div", null,
    h("p", { class: "mu" }, "Choose how the store looks. Your products, pages, prices and policy wording stay exactly as they are when you switch."),
    owner && h("div", { class: "pvw-bar" }, segmented("Page to show", PREVIEW_PAGES, view.page, (p) => { view.page = p; cards.refresh(); }), widthSwitch(view.width, (w) => { view.width = w; cards.refresh(); })),
    cardsHost, h("p", null, "None of these fit? ", h("a", { href: "#/store/code" }, "Have your own design coded"), "."), h("p", { class: "hint mu" }, viewStore(), " Saved changes can take up to a minute to appear for visitors.")));
  drawCards();
}
