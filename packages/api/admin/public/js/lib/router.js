// Hash router. Screens register routes: route("/orders/:id", (ctx) => Node | Promise<Node>). Which module holds a route, its title and its
// place in the menu come from registry.js; the module is fetched the first time one of its pages is opened.
// ctx = { params, query: URLSearchParams, setTitle(text), setActions(nodes) }. Navigating away cancels late renders.
import { compile, pageById, pageFor, redirectFor } from "../registry.js";
import { goToAnchor } from "./anchors.js";
import { clear, h } from "./h.js";
import { install as installGuard, pageIsDirty } from "./leave.js";
import { usesDsers } from "./state.js";

const routes = [];
let outlet = null;
let hooks = { title() {}, actions() {}, page() {} };
let token = 0;
let leaving = [];

/** Runs fn once, when the person leaves the page being drawn. */
export const onLeave = (fn) => leaving.push(fn);

export function route(pattern, handler) { routes.push({ pattern, handler, ...compile(pattern) }); }
export function mount(el, h2) { outlet = el; hooks = { ...hooks, ...h2 }; installGuard(); window.addEventListener("hashchange", render); return render(); }
/** Going to the page that is already open draws it again, unless that would drop unsaved edits. */
export const navigate = (path) => { if (location.hash !== "#" + path) location.hash = path; else if (!pageIsDirty()) render(); };
export function current() { const raw = location.hash.slice(1) || "/"; const [path, q] = raw.split("?"); return { path, query: new URLSearchParams(q || "") }; }
/** Replace query params without adding history entries (filters, tabs). */
export function setQuery(params) {
  const { path, query } = current();
  for (const [k, v] of Object.entries(params)) (v === null || v === undefined || v === "" ? query.delete(k) : query.set(k, String(v)));
  const s = query.toString();
  history.replaceState(null, "", `#${path}${s ? "?" + s : ""}`);
}

/** Draws the current page again with fresh data. The focus and the scroll position stay where they are, unless the focused element is gone. */
export const redraw = () => render({ quiet: true });

async function render({ quiet = false } = {}) {
  const my = ++token;
  for (const fn of leaving.splice(0)) { try { fn(); } catch (e) { console.error(e); } }
  const old = current();
  // An old address becomes the new one in place, so Back does not bounce between them.
  const moved = redirectFor(old.path, old.query);
  if (moved) history.replaceState(null, "", `#${moved}`);
  let { path, query } = current();
  let page = pageFor(path);
  // The DSers pages are not for a store without a DSers supplier: an old link opens the page above them.
  if (page && page.when === "dsers" && !usesDsers()) { history.replaceState(null, "", `#${pageById(page.parent).path}`); ({ path, query } = current()); page = pageFor(path); }
  if (!page) {
    hooks.page(null);
    hooks.title("Page not found");
    hooks.actions([]);
    clear(outlet).append(h("div", { class: "empty" }, h("strong", null, "Page not found"), h("p", { class: "mu" }, path), h("a", { class: "b", href: "#/" }, "Go to Home")));
    return;
  }
  hooks.page(page);
  hooks.title(page.label);
  hooks.actions([]);
  clear(outlet).append(h("div", { class: "spin", role: "status" }, h("span", { class: "spin-dot" }), "Loading…"));
  try {
    await page.load();
    if (my !== token) return;
    const r = routes.find((x) => x.pattern === page.path);
    if (!r) throw new Error(`No screen is registered for ${page.path}`);
    const m = r.re.exec(path);
    const params = {};
    r.names.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1])));
    const live = () => my === token;
    const node = await r.handler({ params, query, setTitle: (t) => live() && hooks.title(t), setActions: (n) => live() && hooks.actions(n) });
    if (!live()) return;
    clear(outlet).append(node);
    if (!document.documentElement.classList.contains("has-dialog") && (!quiet || document.activeElement === document.body)) outlet.focus({ preventScroll: true });
    if (!quiet) window.scrollTo(0, 0);
    const at = query.get("at");
    if (at) goToAnchor(document.getElementById("app") || outlet, at, { alive: live, path });
  } catch (err) {
    if (my !== token) return;
    clear(outlet).append(h("div", { class: "errbox", role: "alert" }, h("div", null, h("strong", null, "Couldn't load this"), h("p", null, err.message || String(err)))));
  }
}
