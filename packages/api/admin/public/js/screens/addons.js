// Settings > Add-ons: what this store has installed, what there is to get, and each add-on's own page.
//   GET /api/admin/addons -> { installed: [{ id, name, version, description, page, endpoint }] }
// An add-on's page is /_admin/addons/<id>/index.js with `mount(host, kit)`. The kit is what such a page may use: only add to it.
import { api } from "../lib/api.js";
import { append, clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { uploadFile } from "../lib/media-picker.js";
import { hostPage } from "../lib/page.js";
import { navigate, route } from "../lib/router.js";
import { isOwner, state } from "../lib/state.js";
import * as ui from "../lib/ui.js";
import { errorLines } from "./content-api.js";
import { copyText } from "./orders-ui.js";
import { loadErrorBox, notice, problemsBox, setProblems } from "./ops-kit.js";

/** Where add-ons are sold. Empty until the shop is open: the page then says so and links nowhere. */
export const SHOP_URL = "";
/** What there is to get. No prices here: they are on the shop's page, so an older store never shows a wrong one. */
export const CATALOGUE = [
  { id: "shopify", name: "Shopify Migration", text: "Import products, variants, images and prices." },
  { id: "mcp", name: "MCP Server", text: "Connect Claude Code and other AI tools to your store." },
  { id: "reviews", name: "Reviews", text: "Collect and display verified customer reviews." },
  { id: "email", name: "Email Marketing", text: "Newsletters, abandoned carts, back in stock and welcome emails." },
];
/** Not for sale yet. Shown by name so an owner knows what is on the way. */
export const PLANNED = [
  ["Link Continuity", "Redirect old URLs to their new pages."],
  ["Print on Demand", "Custom products, fulfilled by Printful."],
  ["Discounts & Bundles", "Discount codes, bundles and free gifts."],
  ["Sales Channels", "Sync products to Instagram, TikTok and Pinterest."],
];

const kit = { api, append, clear, h, icon, uploadFile, navigate, isOwner, state, ui, errorLines, copyText, notice, problemsBox, setProblems };
const { badge, emptyState } = ui;
const panel = (id, title, ...body) => h("section", { class: "pn", "aria-labelledby": id }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id }, title)), ...body);

async function mountList(host, env) {
  env.setDirty(() => false);
  const { installed } = await api.get("/api/admin/addons");
  const has = new Set(installed.map((a) => a.id));
  const more = CATALOGUE.filter((a) => !has.has(a.id));
  append(host, [h("div", { class: "c-narrow" },
    panel("ad-in", "In this store", installed.length
      ? h("ul", { class: "cl" }, installed.map((a) => h("li", null, h("span", { class: "ico ok" }, icon("check", 16)),
        h("div", { class: "grow" }, h("b", null, a.name, " ", h("span", { class: "mu" }, a.version)), h("small", null, a.description), a.problem && h("small", { class: "bad" }, `Something went wrong last time: ${a.problem}`)),
        a.page && h("a", { class: "b s", href: `#/settings/addons/${a.id}`, "aria-label": `Open ${a.name}` }, "Open"))))
      : emptyState("No add-ons yet", "Your store has everything it needs to sell. Add-ons are extras for a particular job.")),
    more.length > 0 && panel("ad-get", "Add-ons you can get",
      h("p", { class: "mu" }, "Shopiflare is free. Add-ons are paid for once, with no subscription, and what you buy keeps working."),
      h("ul", { class: "cl" }, more.map((a) => h("li", null, h("span", { class: "ico" }, icon("plus", 16)),
        h("div", { class: "grow" }, h("b", null, a.name), h("small", null, a.text)),
        SHOP_URL ? h("a", { class: "b s", href: `${SHOP_URL}/addons/${a.id}`, target: "_blank", rel: "noopener", "aria-label": `${a.name}: see the price (opens a new tab)` }, "See the price") : badge("Not on sale yet")))),
      !SHOP_URL && h("p", { class: "mu" }, "The add-on shop is not open yet.")),
    panel("ad-next", "Coming Soon",
      h("ul", { class: "cl" }, PLANNED.map(([name, text]) => h("li", null, h("div", { class: "grow" }, h("b", null, name), h("small", null, text)))))),
    panel("ad-how", "How to add one",
      h("ol", { class: "ob-howto" },
        h("li", null, "Buy it and download the file."),
        h("li", null, "Open a terminal in your store's folder and run ", h("code", { class: "cc" }, "pnpm addon add"), " followed by a space and the file's location. On most computers you can drag the file into the window."),
        h("li", null, "Look at it on your computer with ", h("code", { class: "cc" }, "pnpm dev"), ", then put it online with ", h("code", { class: "cc" }, "pnpm go-live"), " (or the way you usually publish).")),
      h("p", { class: "mu" }, "Add-ons are code that runs in your store. Only add files you got from Shopiflare or from somebody you trust.")))]);
}

/** Loads an add-on's own styles once, before its page is drawn. An add-on without any is fine. */
function stylesheet(href) {
  if ([...document.styleSheets].some((x) => x.href && x.href.endsWith(href))) return Promise.resolve();
  return new Promise((done) => document.head.append(h("link", { rel: "stylesheet", href, onload: done, onerror: (e) => { e.target.remove(); done(); } })));
}

async function mountOne(host, env) {
  env.setDirty(() => false);
  const id = env.ctx.params.id;
  const a = (await api.get("/api/admin/addons")).installed.find((x) => x.id === id);
  if (!a || !a.page) { host.append(emptyState("This add-on is not in your store", "It may have been removed.", h("a", { class: "b", href: "#/settings/addons" }, "Back to Add-ons"))); return; }
  env.ctx.setTitle(a.name);
  await stylesheet(`/_admin/addons/${id}/addon.css`);
  let page;
  try { page = await import(`/_admin/addons/${id}/index.js`); } catch { host.append(loadErrorBox(new Error("The add-on's files are missing. Run `pnpm build:assets` in your store's folder and put it online again."), () => navigate(`/settings/addons/${id}`))); return; }
  await page.mount(host, { ...kit, addon: a, setDirty: env.setDirty, isCurrent: env.isCurrent });
}

route("/settings/addons", (ctx) => hostPage(ctx, { sub: "Extras for your store.", parts: [{ id: "list", mount: mountList }] }));
route("/settings/addons/:id", (ctx) => hostPage(ctx, { parts: [{ id: "one", mount: mountOne }] }));
