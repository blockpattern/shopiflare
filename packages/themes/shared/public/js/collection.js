// Collection page: sort and "load more".
//
// The engine pages collections on the server: GET /collections/<slug>?sort=featured|price_asc|price_desc|title&cursor=<opaque>
// (services/storefront-catalog.ts). `cursor` comes from the "next" link the page already contains. Load more fetches that page, takes its
// product grid and appends it, so no JSON endpoint is needed and the engine's own sorting and paging stay the single source of truth.
// Without this script both are plain links and a GET form.
import { ATTR, TEXT, sel } from "./contract.js";
import { $, $$, announce } from "./dom.js";
import { carryCurrency } from "./nav.js";

export function initCollection(root, opts = {}) {
  const fetchFn = opts.fetch || ((...a) => fetch(...a));
  const grid = $(sel("grid"), root);
  if (!grid) return null;

  // Sort: change submits the form (a real GET form; the no-JS button lives in <noscript>).
  $$(sel("autosubmit"), root).forEach((s) => s.addEventListener("change", () => { if (s.form) s.form.requestSubmit(); }));

  const moreBox = () => $(sel("more"), root);
  root.addEventListener("click", async (e) => {
    const link = e.target instanceof Element ? e.target.closest(sel("loadMore")) : null;
    if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if (link.getAttribute("data-sf-fallback") === "1") return; // second click after a failure: let the browser follow the link
    e.preventDefault();
    if (link.getAttribute("aria-busy") === "true") return;
    link.setAttribute("aria-busy", "true");
    try {
      const res = await fetchFn(link.href, { headers: { accept: "text/html" }, credentials: "same-origin" });
      if (!res.ok) throw new Error(String(res.status));
      const doc = new DOMParser().parseFromString(await res.text(), "text/html");
      const next = $(sel("grid"), doc);
      if (!next) throw new Error("no grid");
      const items = [...next.children].map((c) => document.importNode(c, true));
      grid.append(...items);
      const incoming = $(sel("more"), doc);
      const box = moreBox();
      if (box) { if (incoming) box.replaceChildren(...[...incoming.childNodes].map((n) => document.importNode(n, true))); else box.remove(); }
      const cur = new URL(window.location.href).searchParams.get("currency");
      if (cur) carryCurrency(grid, cur.toUpperCase());
      announce(TEXT.loadedMore(items.length));
      const first = items[0] && items[0].querySelector("a[href]");
      if (first) first.focus({ preventScroll: false });
    } catch {
      link.removeAttribute("aria-busy");
      link.setAttribute("data-sf-fallback", "1");
      const box = moreBox();
      if (box) { let msg = box.querySelector("[data-sf-more-error]"); if (!msg) { msg = document.createElement("p"); msg.setAttribute("data-sf-more-error", ""); msg.setAttribute("role", "alert"); box.append(msg); } msg.textContent = TEXT.loadMoreFailed; }
    }
  });
  return { grid };
}
