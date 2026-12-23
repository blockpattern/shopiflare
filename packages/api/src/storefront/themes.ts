import { THEME_ID_PATTERN, manifestProblems, normalizeThemeSettings } from "@shopiflare/shared";
import type { Theme, ThemeManifest } from "@shopiflare/shared";

// The set of themes an install offers, and which one a request uses.
//
// Two modes, chosen by how the install calls `createWorker`:
//  - `{ theme }`  (single theme): that theme is used for every request, the `brands.theme_id` column is ignored, and the theme's
//    files are served from `/s`. This is how an install with its own theme behaves, and it is exactly the behaviour before
//    themes could be chosen.
//  - `{ themes, defaultThemeId }`  (selectable): the owner picks one in the admin. The pick is `brands.theme_id` (already loaded with
//    the rest of the brand row, so it costs no extra D1 query). An id that is not in the list (a theme that was removed from the
//    install) falls back to the default, so removing a theme can never take the store down.

export interface ThemeRegistry {
  readonly selectable: boolean;
  readonly defaultId: string;
  readonly themes: readonly Theme[];
  get(id: string): Theme | undefined;
}

export type ThemeOptions = { theme: Theme } | { themes: readonly Theme[]; defaultThemeId: string };

export function createThemeRegistry(options: ThemeOptions): ThemeRegistry {
  if ("theme" in options) {
    const only = options.theme;
    return { selectable: false, defaultId: only.id, themes: [only], get: (id) => (id === only.id ? only : undefined) };
  }
  const list = options.themes;
  const byId = new Map<string, Theme>();
  for (const t of list) {
    if (!THEME_ID_PATTERN.test(t.id)) throw new Error(`theme id "${t.id}" must match ${THEME_ID_PATTERN}`);
    if (byId.has(t.id)) throw new Error(`duplicate theme id "${t.id}"`);
    if (t.manifest) {
      if (t.manifest.id !== t.id) throw new Error(`theme "${t.id}": manifest id is "${t.manifest.id}"`);
      const problems = manifestProblems(t.manifest);
      if (problems.length) throw new Error(`theme "${t.id}": ${problems.join("; ")}`);
    }
    byId.set(t.id, t);
  }
  if (!byId.has(options.defaultThemeId)) throw new Error(`defaultThemeId "${options.defaultThemeId}" is not in themes`);
  return { selectable: true, defaultId: options.defaultThemeId, themes: [...list], get: (id) => byId.get(id) };
}

export interface ActiveTheme {
  theme: Theme;
  /** Where this theme's static files are served. */
  assetBase: string;
  /** Validated settings merged with the theme's defaults. Undefined when the theme has no manifest or the install is single-theme. */
  settings: Record<string, string> | undefined;
}

/** The theme for a request, from the brand row's `theme_id` and `theme_settings_json`. Never throws: bad stored values fall back. */
export function resolveActiveTheme(registry: ThemeRegistry, themeId: string | null, settingsJson: string | null): ActiveTheme {
  if (!registry.selectable) {
    const theme = registry.get(registry.defaultId)!;
    return { theme, assetBase: "/s", settings: undefined };
  }
  const theme = (themeId ? registry.get(themeId) : undefined) ?? registry.get(registry.defaultId)!;
  let raw: unknown = null;
  // Settings are stored per theme: { "<themeId>": { key: value } }, so switching themes keeps each theme's own values.
  if (settingsJson) {
    try {
      const all: unknown = JSON.parse(settingsJson);
      if (all && typeof all === "object" && !Array.isArray(all)) raw = (all as Record<string, unknown>)[theme.id];
    } catch {
      raw = null;
    }
  }
  return { theme, assetBase: `/s/themes/${theme.id}`, settings: theme.manifest ? normalizeThemeSettings(theme.manifest, raw) : undefined };
}

export function manifestsOf(registry: ThemeRegistry): ThemeManifest[] {
  return registry.themes.flatMap((t) => (t.manifest ? [t.manifest] : []));
}

/** A registry with no themes: what admin routes get when the install did not pass one (tests, tools). */
export const EMPTY_THEMES: ThemeRegistry = { selectable: false, defaultId: "", themes: [], get: () => undefined };
