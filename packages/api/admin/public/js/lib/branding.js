// The admin's own branding: the store name and a small logo in the sidebar, the browser tab title and the tab icon.
// Source: /api/admin/me -> branding { name, logoR2Key } (the admin logo from Settings > Brand, else the store logo, else none).
import { state } from "./state.js";

/**
 * R2 key -> public URL. The Worker serves `/media/` + the key and keys start with `media/`, so a key of
 * `media/2026/12/x.webp` lives at `/media/media/2026/12/x.webp` (same rule as lib/media-picker.js). Empty string for no key.
 */
export function logoUrl(key) {
  return key ? "/media/" + key : "";
}

/** Brand name for the sidebar and tab: what Settings holds, else the public store config, else "Store". */
export function brandName() {
  return (state.me && state.me.branding && state.me.branding.name) || (state.store && state.store.name) || "Store";
}

/** Sets the tab title and the tab icon from the current branding. Safe to call again after a change. */
export function applyTabBranding() {
  document.title = `${brandName()} admin`;
  const src = logoUrl(state.me && state.me.branding && state.me.branding.logoR2Key);
  let link = document.querySelector('link[rel="icon"]');
  if (!link) { link = document.createElement("link"); link.rel = "icon"; document.head.append(link); }
  // Keep the page's built-in icon so removing the logo goes back to it.
  if (!link.dataset.fallback) link.dataset.fallback = link.getAttribute("href") || "";
  link.setAttribute("href", src || link.dataset.fallback);
}

/** Called by Settings after a save so the sidebar and tab follow without a reload. */
export function setBranding(brand) {
  if (!state.me) return;
  state.me.branding = { ...state.me.branding, name: brand.name, logoR2Key: brand.adminLogoR2Key || brand.logoR2Key || null };
  applyTabBranding();
  window.dispatchEvent(new CustomEvent("admin:branding"));
}
