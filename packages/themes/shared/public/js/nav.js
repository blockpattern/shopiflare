// Header menus (<details data-sf-menu>) and the currency switcher.
//
// Currency in this engine (packages/api/src/services/storefront-context.ts, resolveCurrency): the page currency comes from the visitor's
// country, and `?currency=XXX` overrides it for that one request. There is no cookie and no server-side memory, so a choice made with a
// plain link would be forgotten on the next page. To keep the choice, this script stores it in localStorage (STORAGE.currency) when the
// shopper picks a currency, then (a) sends the shopper to the same page with ?currency= if they arrive on a page in another currency,
// and (b) adds ?currency= to the page's internal links and GET forms. Without this script the switcher still works page by page.
import { ATTR, STORAGE, sel } from "./contract.js";
import { $$, getStorage } from "./dom.js";

const CUR = /^[A-Z]{3}$/;

/** Menus: one open at a time; close on Escape (focus back to the summary), on an outside click, and when focus leaves. */
export function initMenus(scope = document) {
  const menus = $$(`details${sel("menu")}`, scope);
  const closeAll = (except) => menus.forEach((d) => { if (d !== except && d.open) d.open = false; });
  menus.forEach((d) => {
    d.addEventListener("toggle", () => { if (d.open) closeAll(d); });
    d.addEventListener("focusout", (e) => { if (d.open && e.relatedTarget && !d.contains(e.relatedTarget)) d.open = false; });
  });
  document.addEventListener("click", (e) => closeAll(e.target instanceof Element ? e.target.closest(`details${sel("menu")}`) : null));
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const open = menus.find((d) => d.open);
    if (open) { open.open = false; const s = open.querySelector("summary"); if (s) s.focus(); }
  });
}

/**
 * Pure: what to do about the currency on this page.
 *   {action: "store", currency}    the URL asked for a currency the page really is in: remember it
 *   {action: "redirect", currency} the shopper chose a currency before, but this page is in another: go to ?currency=
 *   {action: "none"}
 * `offered` is the list of currencies the switcher offers; nothing outside it is ever stored or requested.
 */
export function currencyPlan({ search, pageCurrency, preferred, offered }) {
  const asked = (new URLSearchParams(search).get("currency") || "").toUpperCase();
  if (asked) return asked === pageCurrency && offered.includes(asked) ? { action: "store", currency: asked } : { action: "none" };
  if (preferred && CUR.test(preferred) && offered.includes(preferred) && preferred !== pageCurrency) return { action: "redirect", currency: preferred };
  return { action: "none" };
}

const SKIP = /^\/(api|s|media|_admin)(\/|$)/;

/** Adds ?currency= to internal links and GET forms under `root` (only those that do not already carry one). */
export function carryCurrency(root, currency) {
  if (!CUR.test(currency)) return;
  for (const a of $$("a[href]", root)) {
    if (a.hasAttribute(ATTR.currencyOption)) continue;
    const raw = a.getAttribute("href") || "";
    if (!raw.startsWith("/") || raw.startsWith("//") || SKIP.test(raw)) continue;
    const url = new URL(raw, "https://x.invalid");
    if (url.searchParams.has("currency")) continue;
    url.searchParams.set("currency", currency);
    a.setAttribute("href", `${url.pathname}${url.search}${url.hash}`);
  }
  for (const f of $$("form", root)) {
    const method = (f.getAttribute("method") || "get").toLowerCase();
    const action = f.getAttribute("action") || "";
    if (method !== "get" || (action && (!action.startsWith("/") || action.startsWith("//") || SKIP.test(action)))) continue;
    if (f.querySelector('input[name="currency"]')) continue;
    const input = document.createElement("input");
    input.type = "hidden"; input.name = "currency"; input.value = currency;
    f.append(input);
  }
}

/** Returns true when the page is being replaced (a redirect started), so the caller can skip the rest. */
export function initCurrency(opts = {}) {
  const switches = $$(sel("currencySwitch"));
  const options = $$(sel("currencyOption"));
  if (switches.length === 0 && options.length === 0 && !opts.always) return false;
  const storage = opts.storage === undefined ? getStorage() : opts.storage;
  const win = opts.window || window;
  const offered = options.map((o) => (o.getAttribute(ATTR.currencyOption) || "").toUpperCase()).filter((c) => CUR.test(c));
  const pageCurrency = document.body.getAttribute(ATTR.currency) || "";
  let preferred = ""; try { preferred = (storage && storage.getItem(STORAGE.currency)) || ""; } catch { preferred = ""; }
  const plan = currencyPlan({ search: win.location.search, pageCurrency, preferred, offered });
  if (plan.action === "redirect") {
    const url = new URL(win.location.href);
    url.searchParams.set("currency", plan.currency);
    win.location.replace(url.toString());
    return true;
  }
  const remember = (c) => { try { if (storage && CUR.test(c)) storage.setItem(STORAGE.currency, c); } catch { /* storage blocked: the choice lasts for one page */ } };
  if (plan.action === "store") { remember(plan.currency); preferred = plan.currency; }
  for (const o of options) o.addEventListener("click", () => remember((o.getAttribute(ATTR.currencyOption) || "").toUpperCase()));
  if (preferred && preferred === pageCurrency && offered.includes(preferred)) carryCurrency(document, preferred);
  return false;
}
