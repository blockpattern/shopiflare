import { contrastRatio } from "./contrast.ts";
import type { ThemeFieldDef, ThemeListDef, ThemeManifest, ThemeSettingDef } from "./theme.ts";

// Validation and CSS output for theme settings. Every value that reaches a stylesheet passes through here, so a stored or posted
// value can never inject markup or CSS: colours must be #rrggbb, and choices must be one of the manifest's own options.

/** A theme id is also a URL path segment (`/s/themes/<id>/`) and a D1 value. */
export const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

const HEX = /^#[0-9a-fA-F]{6}$/;
const KEY = /^[a-z][a-zA-Z0-9]{0,29}$/;
// What a "css" value of a choice may contain: letters, digits, spaces, commas, quotes, hyphens, dots, percent and slashes (font stacks, radii).
const SAFE_CSS = /^[A-Za-z0-9 ,'"._%/-]{1,120}$/;

function fieldProblems(fields: (ThemeFieldDef | ThemeListDef)[], where: string, inList = false): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  if (!fields.length) out.push(`${where}: has no fields`);
  for (const f of fields) {
    if (!KEY.test(f.key)) out.push(`${where}: field key "${f.key}" must match ${KEY}`);
    if (seen.has(f.key)) out.push(`${where}: duplicate field key "${f.key}"`);
    seen.add(f.key);
    if (f.type === "choice" && !f.options.some((o) => o.value === f.default)) out.push(`${where}: ${f.key}: default is not one of the options`);
    if (f.type === "list") out.push(...(inList ? [`${where}: ${f.key}: a list cannot be inside a list`] : fieldProblems(f.fields as ThemeFieldDef[], `${where}: ${f.key}`, true)));
  }
  return out;
}

/** Checks a manifest's own definitions. Returns problems (empty when the manifest is usable). Run by the theme conformance checks. */
export function manifestProblems(manifest: ThemeManifest): string[] {
  const out: string[] = [];
  if (!THEME_ID_PATTERN.test(manifest.id)) out.push(`manifest id "${manifest.id}" must match ${THEME_ID_PATTERN}`);
  if (!manifest.name.trim()) out.push("manifest name is empty");
  if (!manifest.description.trim()) out.push("manifest description is empty");
  const seen = new Set<string>();
  for (const s of manifest.settings) {
    if (!KEY.test(s.key)) out.push(`setting key "${s.key}" must match ${KEY}`);
    if (seen.has(s.key)) out.push(`duplicate setting key "${s.key}"`);
    seen.add(s.key);
    if (s.type === "color") {
      if (!HEX.test(s.default)) out.push(`setting ${s.key}: default must be #rrggbb`);
    } else {
      if (s.options.length < 2) out.push(`setting ${s.key}: a choice needs at least two options`);
      if (!s.options.some((o) => o.value === s.default)) out.push(`setting ${s.key}: default is not one of the options`);
      for (const o of s.options) if (o.css !== undefined && !SAFE_CSS.test(o.css)) out.push(`setting ${s.key}: option "${o.value}" has unsafe css`);
    }
  }
  for (const c of manifest.contrast ?? []) {
    for (const k of [c.fg, c.bg]) if (!manifest.settings.some((s) => s.key === k && s.type === "color")) out.push(`contrast pair uses "${k}", which is not a colour setting`);
  }
  const ids = new Set<string>();
  for (const s of manifest.sections ?? []) {
    if (!/^[a-z][a-z0-9_]{0,29}$/.test(s.id)) out.push(`section id "${s.id}" may hold lower-case letters, digits and underscores`);
    if (ids.has(s.id)) out.push(`duplicate section id "${s.id}"`);
    ids.add(s.id);
    out.push(...fieldProblems(s.fields, `section ${s.id}`));
  }
  for (const c of manifest.productColours ?? []) if (!/^[a-z0-9-]{1,20}$/.test(c.value)) out.push(`product colour "${c.value}" may hold lower-case letters, digits and hyphens`);
  for (const msg of contrastProblems(manifest, normalizeThemeSettings(manifest, {}))) out.push(`defaults: ${msg}`);
  return out;
}

/** Colour pairs that are too close together to read. Values are the normalised settings. */
export function contrastProblems(manifest: ThemeManifest, values: Record<string, string>): string[] {
  const out: string[] = [];
  for (const c of manifest.contrast ?? []) {
    const fg = values[c.fg];
    const bg = values[c.bg];
    if (!fg || !bg || !HEX.test(fg) || !HEX.test(bg)) continue;
    const min = c.min ?? 4.5;
    const ratio = contrastRatio(fg, bg);
    if (ratio < min) {
      const label = (k: string): string => manifest.settings.find((s) => s.key === k)?.label ?? k;
      out.push(`${label(c.fg)} on ${label(c.bg)} is hard to read (contrast ${ratio.toFixed(1)}:1, needs at least ${min}:1)`);
    }
  }
  return out;
}

/**
 * Values to use for a theme: for each setting in the manifest, the stored value when it is valid, otherwise the default.
 * Unknown keys in `raw` are dropped. `raw` is whatever came from D1 or a request (never trusted).
 */
export function normalizeThemeSettings(manifest: ThemeManifest | undefined, raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!manifest) return out;
  const given = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  for (const def of manifest.settings) {
    const v = given[def.key];
    out[def.key] = typeof v === "string" && isValid(def, v) ? (def.type === "color" ? v.toLowerCase() : v) : def.default;
  }
  return out;
}

function isValid(def: ThemeSettingDef, v: string): boolean {
  return def.type === "color" ? HEX.test(v) : def.options.some((o) => o.value === v);
}

/** Like `normalizeThemeSettings` but reports invalid values instead of replacing them (used when the owner saves). */
export function validateThemeSettings(manifest: ThemeManifest, raw: unknown): { values: Record<string, string>; problems: string[] } {
  const problems: string[] = [];
  const given = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  for (const k of Object.keys(given)) if (!manifest.settings.some((s) => s.key === k)) problems.push(`${k}: not a setting of this theme`);
  for (const def of manifest.settings) {
    const v = given[def.key];
    if (v === undefined) continue;
    if (typeof v !== "string" || !isValid(def, v)) problems.push(`${def.key}: ${def.type === "color" ? "must be a colour like #1a2b3c" : "must be one of the listed options"}`);
  }
  const values = normalizeThemeSettings(manifest, given);
  if (!problems.length) problems.push(...contrastProblems(manifest, values));
  return { values, problems };
}

/** CSS custom properties for the settings, as one `:root{...}` rule. Each setting becomes `--set-<key>` (camelCase to kebab-case). */
export function themeCssVars(manifest: ThemeManifest | undefined, values: Record<string, string> | undefined): string {
  if (!manifest) return "";
  const v = normalizeThemeSettings(manifest, values);
  const parts: string[] = [];
  for (const def of manifest.settings) {
    const name = `--set-${def.key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
    const value = def.type === "color" ? v[def.key]! : (def.options.find((o) => o.value === v[def.key])?.css ?? v[def.key]!);
    parts.push(`${name}:${value}`);
  }
  return parts.length ? `:root{${parts.join(";")}}` : "";
}

/** `<style>` element with the theme's settings, or "" when there is nothing to emit. Put it in `<head>` after the theme stylesheet link. */
export function themeStyleTag(manifest: ThemeManifest | undefined, values: Record<string, string> | undefined): string {
  const css = themeCssVars(manifest, values);
  return css ? `<style id="theme-settings">${css}</style>` : "";
}
