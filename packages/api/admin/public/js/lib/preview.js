// A picture of the store with changes that are not saved: the server draws the page with the storefront's own code (POST /api/admin/preview)
// and this shows it in a sandboxed frame. The frame may not run scripts, send forms or open windows; links are followed by asking for a new
// preview, so nobody ends up on the real store by accident. Nothing here saves anything.
import { api } from "./api.js";
import { clear, h } from "./h.js";
import { button, debounce, modal, toast } from "./ui.js";

const PAGE_WIDTH = { desktop: 1280, phone: 390 };
export const PREVIEW_PAGES = [["home", "Home"], ["category", "Category"], ["product", "Product"]];
const kindOf = (path) => (path === "/" ? "home" : /^\/collections\//.test(path) ? "category" : /^\/products\//.test(path) ? "product" : "");
/** What to ask for: "home", "category", "product" (the server picks one with something on it), or a path. */
export const pageRequest = (page) => (page === "home" ? { path: "/" } : page === "category" || page === "product" ? { pick: page } : { path: page });
/** `--set-<key>` for each valid value, as shared/theme-settings.ts writes them. */
export function themeVars(manifest, values) {
  return manifest.settings.map((d) => {
    const v = values[d.key];
    const css = d.type === "color" ? (/^#[0-9a-fA-F]{6}$/.test(v) ? v : "") : (d.options.find((o) => o.value === v) || {}).css || v;
    return [`--set-${d.key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, css];
  }).filter(([, v]) => v);
}

/** Esc inside a frame closes the dialog around it, as it does everywhere else. */
const escape = (e) => { if (e.key === "Escape") document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); };
let queue = Promise.resolve(); // small pictures load one after another, so a page with many themes does not ask for all of them at once

/**
 * previewFrame({ body, title, width, thumb, onPage })
 *   body()   what to ask the server for (see services/preview.ts), read on every refresh
 *   title()  the frame's name for screen readers
 *   thumb    a small picture: not focusable, not clickable, hidden from screen readers
 * -> { el, refresh(now), setWidth("desktop"|"phone"), setVars(manifest, values), path() }
 */
export function previewFrame(o) {
  let width = o.width || "desktop";
  let turn = 0;
  let frame = null;
  let shown = "";      // the request that is on screen
  let path = "/";
  let followed = null; // the page a link in the preview led to, until the page switch is used
  const screenEl = h("div", { class: "pv-screen" });
  const note = h("p", { class: "pv-note", role: "status", hidden: true });
  const el = h("div", { class: `pv${o.thumb ? " pv-t" : ""}`, "aria-hidden": o.thumb ? "true" : undefined }, screenEl, !o.thumb && note);
  if (o.thumb) el.inert = true;

  function fit() {
    const w = el.clientWidth;
    if (!w) return;
    const scale = Math.min(1, w / PAGE_WIDTH[width]);
    const height = el.clientHeight || 400;
    screenEl.style.width = `${Math.round(PAGE_WIDTH[width] * scale)}px`;
    for (const f of screenEl.querySelectorAll("iframe")) Object.assign(f.style, { width: `${PAGE_WIDTH[width]}px`, height: `${Math.ceil(height / scale)}px`, transform: `scale(${scale})` });
  }
  if (globalThis.ResizeObserver) new ResizeObserver(fit).observe(el);

  /** What to draw now: the asked page with its changes, or the page a link led to with the same changes. */
  function request() {
    const body = o.body();
    return body && followed && followed !== body.path ? { ...body, pick: undefined, layout: undefined, path: followed } : body;
  }

  function follow(e) {
    const a = e.target.closest && e.target.closest("a[href]");
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute("href");
    if (href.startsWith("#")) { const to = a.ownerDocument.getElementById(href.slice(1)); if (to) to.scrollIntoView(); return; }
    if (!href.startsWith("/") || href.startsWith("//")) { toast("Links to other sites do not open in a preview"); return; }
    if (e.type === "auxclick") return; // no new tab: it would open on the admin's own address
    followed = href.split("#")[0];
    load(request(), { top: true });
  }

  /** Draws the new page behind the old one and swaps them when it is ready, at the same scroll position: no flash while someone is editing. */
  const swap = (html, top, my) => new Promise((done) => {
    const next = h("iframe", { class: "pv-f", sandbox: "allow-same-origin", title: o.title ? o.title() : "Preview", tabindex: o.thumb ? "-1" : undefined });
    const old = frame;
    const y = !top && old && old.contentWindow ? old.contentWindow.scrollY : 0;
    let ready = false;
    const finish = () => {
      if (ready) return;
      ready = true;
      if (my !== turn) { next.remove(); done(); return; } // a newer page is on its way
      const doc = next.contentDocument;
      if (doc) { doc.addEventListener("click", follow, true); doc.addEventListener("auxclick", follow, true); doc.addEventListener("keydown", escape); doc.addEventListener("submit", (e) => e.preventDefault(), true); }
      if (y && next.contentWindow) next.contentWindow.scrollTo(0, y);
      const focused = document.activeElement && document.activeElement !== next && screenEl.contains(document.activeElement);
      for (const f of screenEl.querySelectorAll("iframe")) if (f !== next && f.classList.contains("on")) f.remove();
      next.classList.add("on");
      frame = next;
      if (focused) next.focus();
      done();
    };
    next.addEventListener("load", finish, { once: true });
    setTimeout(finish, 4000); // a slow picture must not hold the page back
    // Every link wants a new window, which the sandbox refuses: where a browser does not report clicks in such a frame (WebKit bugs 218086 and
    // 209653), a link then does nothing instead of opening the admin's address in the frame.
    next.srcdoc = html.replace(/<head[^>]*>/i, (m) => `${m}<base target="_blank">`);
    screenEl.append(next);
    fit();
  });

  async function load(body, { top = false } = {}) {
    const my = ++turn;
    el.setAttribute("aria-busy", "true");
    let r = null;
    let failed = null;
    try { r = await api.post("/api/admin/preview", JSON.parse(JSON.stringify(body))); } catch (err) { failed = err; }
    if (my !== turn) return;
    if (r) {
      await swap(r.html, top, my);
      if (my !== turn) return;
      path = r.path;
      shown = JSON.stringify(body);
      say(r.sample ? "Sample products, not yours. Your own appear here once you add them." : !r.found && o.missing ? o.missing : "");
      if (o.onPage) o.onPage(r);
    } else {
      const words = (failed.status === 400 && o.why && o.why()) || (failed.issues && failed.issues.length ? failed.issues[0] : failed.message);
      if (o.thumb) clear(screenEl).append(h("p", { class: "mu" }, "No preview")); else say(`The preview shows the last version that could be drawn. ${words} `, button("Try again", { small: true, onClick: () => { const b = request(); if (b) load(b); } }));
    }
    el.removeAttribute("aria-busy");
  }
  function say(text, extra) { if (note.textContent === text && !extra) return; clear(note); note.hidden = !text; if (text) note.append(text, ...(extra ? [extra] : [])); }

  const soon = debounce(() => el.isConnected && start(), 500);
  function start() {
    const body = request();
    if (!body || JSON.stringify(body) === shown) { turn++; el.removeAttribute("aria-busy"); return Promise.resolve(); } // also drops an answer that is no longer wanted
    return load(body);
  }
  return {
    el,
    path: () => path,
    say,
    refresh(now = false) { if (o.thumb) { queue = queue.then(async () => { for (let i = 0; i < 20 && !el.isConnected; i++) await new Promise((r) => setTimeout(r, 50)); return el.isConnected ? start() : undefined; }).catch(() => {}); return queue; } if (now) return start(); soon(); },
    /** Something was published: the same request now has another answer, so the next refresh asks again. */
    stale() { shown = ""; },
    /** The page switch was used: back to the page body() asks for. */
    page() { followed = null; return start(); },
    setWidth(w) { width = w; fit(); },
    /** Colours change at once, before the server has drawn the page again. */
    setVars(manifest, values) { const doc = frame && frame.contentDocument; if (doc && doc.documentElement) for (const [k, v] of themeVars(manifest, values)) doc.documentElement.style.setProperty(k, v); },
  };
}

/** A row of buttons where one is on: segmented("Page", [["home","Home"]], "home", (id) => ...) */
export function segmented(label, items, active, onSelect) {
  const buttons = items.map(([id, text]) => h("button", { type: "button", class: "seg-b", "aria-pressed": String(id === active), onclick: () => { buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(items[i][0] === id))); onSelect(id); } }, text));
  const el = h("div", { class: "seg", role: "group", "aria-label": label }, buttons);
  el.show = (id) => buttons.forEach((b, i) => b.setAttribute("aria-pressed", String(items[i][0] === id))); // marks without choosing
  return el;
}
/** Previews start at the width of the screen they are seen on. */
export const startWidth = () => (window.innerWidth <= 640 ? "phone" : "desktop");
export const widthSwitch = (active, onSelect) => segmented("Screen size", [["desktop", "Desktop"], ["phone", "Phone"]], active, onSelect);

/**
 * A large preview in a dialog. previewDialog({ title, frameTitle, body(page), pages?, page?, width?, note, missing, actions?(close) })
 * `pages` adds the page switch; `body` gets the chosen page.
 */
export function previewDialog(o) {
  let page = o.page || (o.pages && o.pages[0][0]);
  const width = o.width || startWidth();
  const pages = o.pages && segmented("Page", o.pages, page, (p) => { page = p; f.page(); });
  const f = previewFrame({ width, title: () => o.frameTitle, missing: o.missing, onPage: (r) => pages && pages.show(kindOf(r.path)), body: () => o.body(page) });
  const m = modal({
    title: o.title, class: "pv-dlg",
    body: h("div", { class: "pvw" }, h("div", { class: "pvw-bar" }, pages, widthSwitch(width, (w) => f.setWidth(w))), f.el),
    actions: [h("p", { class: "mu grow" }, o.note || "Only you can see this. Buttons and forms do not work in a preview."), button("Close", { onClick: () => m.close() }), ...(o.actions ? o.actions(() => m.close()) : [])].filter(Boolean),
  });
  f.refresh(true);
  return m;
}
