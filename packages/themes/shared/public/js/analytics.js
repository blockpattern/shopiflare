// First-party, cookieless page analytics. Sends small beacons to POST /api/t (packages/api/src/analytics/ingest.ts); the Worker works out
// country, device, browser and OS itself. Nothing is stored on the shopper's device except the owner's own opt-out flag
// (STORAGE.ignoreAnalytics, set by visiting any storefront URL with ?analytics=ignore, cleared by ?analytics=track).
//
// Privacy behaviour (docs/notes/analytics-plan.md): the engine records nothing when the request carries Do Not Track (DNT: 1) or Global Privacy
// Control (Sec-GPC: 1). This script also checks both in the browser and does not even send. No cookie, no consent banner is needed for
// this tracker (the plan says so, and says to check your markets' rules; that is not legal advice).
// Beacon body: {e: "pv"|"ping"|"cart", p: path, r: referrer, q: {utm_source, utm_medium, utm_campaign, gclid, fbclid}, w: width, l: language, d: engaged ms}.
// Only the path (no query, no hash) is sent. gclid and fbclid are unique per click, so only their presence is sent ("1").
import { API, EVENTS, STORAGE } from "./contract.js";

/** Pure: should this page view be reported at all? `env` is {pathname, search, doNotTrack, gpc, ignoreFlag}. */
export function shouldTrack(env) {
  if (/^\/(api|_admin|media)(\/|$)|^\/s\//.test(env.pathname)) return false;
  if (new URLSearchParams(env.search).get("preview") === "draft") return false; // the admin's live preview
  if (env.doNotTrack === "1" || env.doNotTrack === "yes" || env.gpc === true) return false;
  return env.ignoreFlag !== "1";
}

/** Pure: the campaign parameters worth sending. */
export function campaignParams(search) {
  const sp = new URLSearchParams(search);
  const q = {};
  for (const k of ["utm_source", "utm_medium", "utm_campaign"]) { const v = sp.get(k); if (v) q[k] = v.slice(0, 100); }
  for (const k of ["gclid", "fbclid"]) if (sp.has(k)) q[k] = "1";
  return q;
}

/** Pure: the JSON the beacon carries. */
export function beaconBody(kind, ctx) {
  return JSON.stringify({ e: kind, p: ctx.pathname, r: ctx.referrer, q: ctx.q, w: ctx.width, l: ctx.language, d: ctx.engagedMs });
}

export function initAnalytics(opts = {}) {
  try {
    const win = opts.window || window;
    const doc = opts.document || document;
    const nav = opts.navigator || win.navigator;
    const store = (fn) => { try { return fn(win.localStorage); } catch { return undefined; } };
    const sp = new URLSearchParams(win.location.search);
    const mode = sp.get("analytics");
    if (mode === "ignore" || mode === "track") {
      store((s) => (mode === "ignore" ? s.setItem(STORAGE.ignoreAnalytics, "1") : s.removeItem(STORAGE.ignoreAnalytics)));
      return { tracking: false, reason: "switch" }; // the switch URL itself is never counted
    }
    const env = { pathname: win.location.pathname || "/", search: win.location.search, doNotTrack: nav.doNotTrack, gpc: nav.globalPrivacyControl, ignoreFlag: store((s) => s.getItem(STORAGE.ignoreAnalytics)) };
    if (!shouldTrack(env)) return { tracking: false, reason: "opted-out" };
    const q = campaignParams(win.location.search);
    const sendFn = opts.send || ((body) => {
      let ok = false;
      // A text/plain Blob keeps this a "simple" request (no preflight); sendBeacon survives the page closing.
      try { ok = !!(nav.sendBeacon && nav.sendBeacon(API.beacon, new Blob([body], { type: "text/plain;charset=UTF-8" }))); } catch { /* fall through */ }
      if (!ok && typeof win.fetch === "function") win.fetch(API.beacon, { method: "POST", body, keepalive: true, credentials: "omit" }).catch(() => {});
    });
    const send = (kind, engagedMs) => {
      try { sendFn(beaconBody(kind, { pathname: env.pathname, referrer: doc.referrer, q, width: win.innerWidth, language: nav.language, engagedMs })); } catch { /* analytics never surfaces errors */ }
    };
    const start = () => {
      send("pv");
      // Engaged time is the time the page was visible. One ping is sent, when the page is first hidden or on pagehide (the reliable
      // "leaving" signals). Under one second is not worth a request.
      const now = () => win.performance.now();
      let acc = 0; let since = doc.visibilityState === "visible" ? now() : null; let sent = false;
      const ping = () => {
        if (since !== null) { acc += now() - since; since = null; }
        if (sent || acc < 1000) return;
        sent = true;
        send("ping", Math.round(acc));
      };
      doc.addEventListener("visibilitychange", () => { if (doc.visibilityState === "hidden") ping(); else if (since === null) since = now(); });
      win.addEventListener("pagehide", ping);
      // One "cart" beacon per page load is enough for the funnel (the server only needs to know this visit added something).
      let carted = false;
      doc.addEventListener(EVENTS.added, (ev) => {
        const st = ev && ev.detail && ev.detail.status;
        if (carted || (st !== "added" && st !== "capped")) return;
        carted = true;
        send("cart");
      });
    };
    // A prerendered page reports when it is actually shown.
    if (doc.prerendering) doc.addEventListener("prerenderingchange", start, { once: true }); else start();
    return { tracking: true };
  } catch {
    return { tracking: false, reason: "error" };
  }
}
