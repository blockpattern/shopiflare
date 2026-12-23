// Small DOM helpers shared by the scripts. Text always goes through textContent / setAttribute, never innerHTML, so strings from the
// API can never inject markup.
import { ATTR } from "./contract.js";

/** h("div", {class: "x", "data-a": "1", onclick: fn, hidden: true}, "text", childNode, [more]) */
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  const add = (kid) => {
    if (kid === null || kid === undefined || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(add);
    else el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  };
  kids.forEach(add);
  return el;
}

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';

/** Tabbable elements inside a container, in DOM order, skipping hidden ones and links marked aria-disabled. */
export function focusables(container) {
  return [...container.querySelectorAll(FOCUSABLE)].filter((el) => !el.closest("[hidden]") && el.getAttribute("aria-disabled") !== "true");
}

export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Says something to screen readers politely. Uses the page's live region (`data-sf-live`); makes one when the theme has none.
 * The text is cleared first so repeating the same message is announced again.
 */
export function announce(message) {
  let live = document.querySelector(`[${ATTR.live}]`);
  if (!live) {
    live = h("div", { [ATTR.live]: "", class: "sf-sr-only", role: "status", "aria-live": "polite", "aria-atomic": "true" });
    document.body.append(live);
  }
  live.textContent = "";
  window.setTimeout(() => { live.textContent = message; }, 30);
}

/** localStorage when it works (it can throw when blocked or full), else null. */
export function getStorage(name = "localStorage") {
  try {
    const s = window[name];
    const probe = "sf:probe";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null;
  }
}

/** Safe same-site or https URL for an image; anything else is dropped. */
export function safeUrl(u) {
  return typeof u === "string" && (/^https:\/\//i.test(u) || /^\/(?!\/)/.test(u)) ? u : "";
}
