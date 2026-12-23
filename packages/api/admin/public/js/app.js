import { api } from "./lib/api.js";
import { clear, h } from "./lib/h.js";
import { icon } from "./lib/icons.js";
import { current, mount, navigate, setQuery } from "./lib/router.js";
import { applyTabBranding, brandName, logoUrl } from "./lib/branding.js";
import { boot, state, usesDsers } from "./lib/state.js";
import { AREAS, conditions, crumbs, menuPages, pageById } from "./registry.js";
import { storefrontBase } from "./screens/ops-kit.js";
import { refreshBadges } from "./screens/orders-api.js";
import { checkbox, toast } from "./lib/ui.js";
import { searchButton, setSlash, slashOn } from "./lib/search-box.js";
import { listenForHelp, openShortcuts } from "./lib/shortcuts.js";
import { initTableStacking } from "./lib/stack.js";
import { bootOnboarding, closeSetup, openSetup, setupText } from "./screens/onboarding.js";

const app = document.getElementById("app");

const THEME_MODES = [["auto", "Auto", "auto"], ["light", "Light", "sun"], ["dark", "Dark", "moon"]];
/** Auto / Light / Dark switch in the account menu. Auto follows the device. */
function themeSwitch() {
  const api = window.adminTheme;
  if (!api) return null;
  const buttons = THEME_MODES.map(([mode, label, ic]) => h("button", { type: "button", class: "ts-b", "aria-label": `${label} colours`, title: `${label} colours`, onclick: () => api.set(mode) }, icon(ic, 15)));
  const paint = () => buttons.forEach((b, i) => { const on = THEME_MODES[i][0] === api.mode(); b.setAttribute("aria-pressed", String(on)); });
  window.addEventListener("admin:theme", paint);
  paint();
  return h("div", { class: "ts", role: "group", "aria-label": "Admin appearance" }, h("span", { class: "ts-l mu" }, "Appearance"), h("div", { class: "ts-g" }, buttons));
}

initTableStacking();
listenForHelp();

async function start() {
  try {
    await boot();
  } catch (err) {
    clear(app).append(h("div", { class: "boot" }, h("h1", null, "Can't open the admin"), h("p", null, err.status === 403 ? "Your account is not set up as staff for this store." : err.status === 503 ? "The admin is not configured yet (Cloudflare Access settings are missing)." : err.message)));
    return;
  }
  const title = h("h1", { class: "ph-title" }, "");
  const crumbsEl = h("nav", { class: "crumbs", "aria-label": "Breadcrumb", hidden: true });
  const actions = h("div", { class: "ph-actions" });
  const outlet = h("main", { id: "main", class: "outlet", tabindex: "-1" });
  // Sidebar brand: the admin logo (Settings > Brand), else the store logo, else a plain icon. Follows changes made in Settings.
  const logoBox = h("span", { class: "logo" });
  const nameEl = h("span", { class: "brand-name" });
  const paintBrand = () => {
    const src = logoUrl(state.me.branding && state.me.branding.logoR2Key);
    clear(logoBox);
    logoBox.classList.toggle("has-img", Boolean(src));
    if (src) {
      const img = h("img", { src, alt: "", width: 30, height: 30 });
      img.addEventListener("error", () => { logoBox.classList.remove("has-img"); clear(logoBox).append(icon("products", 18)); }, { once: true });
      logoBox.append(img);
    } else logoBox.append(icon("products", 18));
    nameEl.textContent = brandName();
  };
  paintBrand();
  applyTabBranding();
  window.addEventListener("admin:branding", paintBrand);
  const cond = conditions({ role: state.me.role, selectableThemes: null });
  Object.defineProperty(cond, "dsers", { get: usesDsers }); // adding such a supplier changes it at once
  let page = null;

  // ---- menu: eight areas; the open one lists its pages
  const nav = h("nav", { "aria-label": "Main" });
  const badgeEls = {};
  function drawNav() {
    clear(nav).append(...AREAS.map((area) => {
      const pages = menuPages(area.id, cond);
      const open = Boolean(page && page.area === area.id);
      const sole = pages.length === 1;
      const badge = h("span", { class: "bd r", hidden: true });
      if (area.badge) badgeEls[area.badge] = badge;
      const here = (p) => Boolean(page && (page.id === p.id || page.parent === p.id || (page.parent && (menuParent(page) || {}).id === p.id)));
      const link = h("a", { class: "nv" + (open ? " on" : ""), href: "#" + pages[0].path, "aria-current": open && sole ? "page" : undefined }, icon(area.icon, 18), h("span", { class: "grow" }, area.label), badge);
      return h("div", { class: "nv-g" }, link, open && !sole && h("div", { class: "nv-s", role: "group", "aria-label": area.label }, pages.map((p) => h("a", { class: "nv2" + (here(p) ? " on" : ""), href: "#" + p.path, "aria-current": here(p) ? "page" : undefined }, p.label))));
    }));
    paintBadges();
  }
  /** The listed page a child page belongs to, however deep. */
  const menuParent = (p) => { let x = p; while (x && x.nav === false && x.parent) x = pageById(x.parent); return x; };
  const BADGE_WORDS = { reviewCount: "orders need review", inboxCount: "new messages" };
  function paintBadges() {
    for (const [key, el] of Object.entries(badgeEls)) {
      const v = state.badges[key] || 0;
      el.hidden = !v;
      clear(el).append(v ? String(v) : "", v ? h("span", { class: "sr" }, ` ${BADGE_WORDS[key]}`) : "");
    }
  }

  // ---- phone menu: a drawer that takes the focus and closes with Esc
  const col = h("div", { class: "col" });
  const menuBtn = h("button", { class: "b s menu", type: "button", "aria-label": "Menu", "aria-controls": "side", "aria-expanded": "false", onclick: () => setMenu(true) }, icon("menu", 18));
  function setMenu(open, focusBack = true) {
    const was = document.body.classList.contains("nav-open");
    if (was === open) return;
    document.body.classList.toggle("nav-open", open);
    menuBtn.setAttribute("aria-expanded", String(open));
    col.inert = open;
    if (open) (nav.querySelector("[aria-current]") || nav.querySelector("a")).focus(); else if (focusBack) menuBtn.focus();
  }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.body.classList.contains("nav-open")) { e.preventDefault(); setMenu(false); } });
  if (window.matchMedia) window.matchMedia("(min-width:901px)").addEventListener("change", (e) => e.matches && setMenu(false, false));
  window.addEventListener("admin:dialog", () => setMenu(false, false));
  nav.addEventListener("click", (e) => { if (e.target.closest("a")) setMenu(false, false); });
  const side = h("aside", { class: "side", id: "side" }, h("div", { class: "brand" }, logoBox, nameEl), nav);

  // ---- top bar: setup progress, the store, the account
  const setupCount = h("b", { class: "num" });
  const setupLink = h("button", { type: "button", class: "b s setup-chip", hidden: true, title: "Setup guide", "aria-haspopup": "dialog", onclick: () => openSetup() }, icon("check", 14), h("span", null, "Setup ", setupCount));
  const viewStore = h("a", { class: "b s", href: storefrontBase(state) || "/", target: "_blank", rel: "noopener", title: "View store", "aria-label": "View store" }, h("span", null, "View store"), icon("external", 14));
  const account = h("details", { class: "acct" },
    h("summary", { class: "b s", "aria-label": `Account: ${state.me.email}` }, h("span", { "aria-hidden": "true" }, (state.me.email || "?").slice(0, 1).toUpperCase()), icon("chevron", 14)),
    h("div", { class: "acct-m pn" }, h("div", null, h("div", { class: "who-e" }, state.me.email), h("div", { class: "mu" }, state.me.role === "owner" ? "Owner" : "Staff")), themeSwitch(), checkbox(slashOn(), setSlash, "Press / to search, ? for shortcuts"), h("button", { type: "button", class: "acct-l", onclick: () => { account.open = false; openShortcuts(); } }, "Keyboard shortcuts"), h("button", { type: "button", class: "acct-l", onclick: () => { account.open = false; openSetup(); } }, "Setup guide")));
  document.addEventListener("click", (e) => { if (account.open && (!account.contains(e.target) || e.target.closest("a"))) account.open = false; });
  account.addEventListener("keydown", (e) => { if (e.key === "Escape" && account.open) { e.stopPropagation(); account.open = false; account.querySelector("summary").focus(); } });
  const top = h("header", { class: "top" }, menuBtn, searchButton(cond), h("div", { class: "grow" }), setupLink, viewStore, account);
  const head = h("div", { class: "ph" }, h("div", { class: "ph-t" }, crumbsEl, title), actions);
  col.append(top, head, outlet);
  clear(app).append(h("a", { class: "skip", href: "#main", onclick: (e) => { e.preventDefault(); outlet.focus(); } }, "Skip to content"), h("div", { class: "shell" }, side, col), h("div", { class: "scrim", onclick: () => setMenu(false) }));

  window.addEventListener("admin:badges", (e) => {
    Object.assign(state.badges, e.detail || {});
    paintBadges();
    const left = state.badges.setupCount || 0;
    setupLink.hidden = !left;
    setupCount.textContent = setupText();
    setupLink.setAttribute("aria-label", `Setup guide, ${setupText()} steps done`);
  });
  refreshBadges();
  // A store with one fixed theme has nothing to choose, so Themes leaves the menu.
  api.get("/api/admin/theme").then((t) => { cond.selectableThemes = Boolean(t.selectable); drawNav(); }).catch(() => {});

  // First visit: open the guide by itself (once per browser, owner only). A failure here never stops the admin from opening.
  const firstVisit = await bootOnboarding(location.hash);

  mount(outlet, {
    page(p) {
      setMenu(false, false); // however the page changed: a menu link, Back, or a dialog
      page = p;
      drawNav();
      const trail = p ? crumbs(p) : [];
      crumbsEl.hidden = !trail.length;
      clear(crumbsEl).append(h("ol", null, trail.map((c) => h("li", null, c.path ? h("a", { href: "#" + c.path }, c.label) : c.label))));
    },
    title(t) { title.textContent = t; document.title = t ? `${t} · ${brandName()} admin` : `${brandName()} admin`; },
    actions(nodes) { clear(actions).append(...nodes.filter(Boolean)); },
  });
  // The guide has an address (`?setup=payments` on Home), so it can be linked to and Back closes it.
  const followSetup = () => { const step = current().query.get("setup"); if (step) openSetup(step, () => current().query.get("setup") && setQuery({ setup: null })); else closeSetup(); };
  window.addEventListener("hashchange", followSetup);
  if (firstVisit) openSetup(); else followSetup();
}
window.addEventListener("unhandledrejection", (e) => { if (e.reason && e.reason.name !== "AbortError") toast(e.reason.message || "Something went wrong", "error"); });
start();
export { navigate };
