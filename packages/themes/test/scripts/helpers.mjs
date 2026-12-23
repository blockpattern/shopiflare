// Test helpers for the storefront scripts (run under jsdom).
import { vi } from "vitest";

export const JS = "../../shared/public/js";

/** A fetch-shaped response. */
export const res = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => { if (typeof body === "string") throw new SyntaxError("not json"); return body; },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

/** fetch stand-in. `routes` maps a path (no query) to a response, or to a function (url, init, call) => response. Records every call. */
export function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    let body;
    try { body = init.body ? JSON.parse(init.body) : undefined; } catch { body = init.body; }
    const call = { url: String(url), init, body };
    calls.push(call);
    const route = routes[String(url).split("?")[0]] ?? routes[new URL(String(url), "http://localhost").pathname];
    if (!route) throw new Error(`no route for ${url}`);
    if (route instanceof Error) throw route;
    return typeof route === "function" ? route(url, init, call) : route;
  };
  fn.calls = calls;
  return fn;
}

/** The scripts add listeners to `document` and `window`. This records them and returns a function that removes them again. */
export function trackListeners() {
  const rec = [];
  const wrap = (target) => {
    const orig = target.addEventListener;
    const own = Object.hasOwn(target, "addEventListener");
    target.addEventListener = function (...a) { rec.push([target, a]); return orig.apply(this, a); };
    return () => { if (own) target.addEventListener = orig; else delete target.addEventListener; };
  };
  const undo = [wrap(document), wrap(window)];
  return () => {
    for (const [t, a] of rec) t.removeEventListener(a[0], a[1], a[2]);
    undo.forEach((u) => u());
  };
}

/** Browser APIs that jsdom leaves out. */
export function stubBrowser() {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
  window.scrollTo = vi.fn();
}

/** A storage that throws on every use, like a browser with storage blocked. */
export const blockedStorage = {
  getItem() { throw new Error("blocked"); },
  setItem() { throw new Error("blocked"); },
  removeItem() { throw new Error("blocked"); },
};

export const flush = () => new Promise((r) => setTimeout(r, 0));
