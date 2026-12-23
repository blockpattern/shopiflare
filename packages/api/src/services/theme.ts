import { getBrandId, normalizeThemeSettings, validateThemeSettings } from "@shopiflare/shared";
import type { ThemeManifest } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import type { ThemeRegistry } from "../storefront/themes.ts";
import { Actor, auditStatement, bumpVersionStatement } from "./audit.ts";

// Theme choice and customisation (Settings > Theme). The pick and the per-theme values live on the `brands` row
// (`theme_id`, `theme_settings_json`, migration 0018). Every change bumps `content_version`, so cached pages are replaced
// within the edge-cache window and the store never mixes two looks. Values are validated against the theme's own manifest
// (colours must be #rrggbb, choices must be listed options): nothing the owner types reaches a stylesheet unchecked.

interface BrandThemeRow {
  theme_id: string | null;
  theme_settings_json: string | null;
}

async function loadRow(env: Env): Promise<BrandThemeRow> {
  const row = await env.DB.prepare("SELECT theme_id, theme_settings_json FROM brands WHERE id = ?").bind(getBrandId(env)).first<BrandThemeRow>();
  if (!row) throw new ServiceError("not_found", "brand not found", 404);
  return row;
}

function allSettings(json: string | null): Record<string, Record<string, unknown>> {
  if (!json) return {};
  try {
    const v: unknown = JSON.parse(json);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, Record<string, unknown>>) : {};
  } catch {
    return {};
  }
}

export interface ThemeOverview {
  /** False when the install ships a single fixed theme: there is nothing to pick. */
  selectable: boolean;
  /** The theme in use (the default when none was picked or the pick no longer exists). */
  activeId: string;
  defaultId: string;
  themes: { manifest: ThemeManifest; active: boolean; /** Current values merged with defaults. */ values: Record<string, string>; /** Where its stylesheet and images are served. */ assetBase: string }[];
}

export async function themeOverview(env: Env, registry: ThemeRegistry): Promise<ThemeOverview> {
  const row = await loadRow(env);
  const active = (row.theme_id ? registry.get(row.theme_id) : undefined) ?? registry.get(registry.defaultId);
  const stored = allSettings(row.theme_settings_json);
  return {
    selectable: registry.selectable,
    activeId: active?.id ?? "",
    defaultId: registry.defaultId,
    themes: registry.themes.flatMap((t) =>
      t.manifest ? [{ manifest: t.manifest, active: t.id === active?.id, values: normalizeThemeSettings(t.manifest, stored[t.id]), assetBase: `/s/themes/${t.id}` }] : [],
    ),
  };
}

const SelectInput = z.object({ actor: Actor, themeId: z.string().trim().min(1).max(40) }).strict();

/** Makes `themeId` the store's theme. It must be one of the installed themes. Keeps every theme's saved values. */
export async function selectTheme(env: Env, registry: ThemeRegistry, rawInput: unknown): Promise<ThemeOverview> {
  const input = SelectInput.parse(rawInput);
  requireSelectable(registry);
  if (!registry.get(input.themeId)) throw new ServiceError("unknown_theme", `"${input.themeId}" is not an installed theme`, 400);
  const before = await loadRow(env);
  if (before.theme_id !== input.themeId) {
    await env.DB.batch([
      env.DB.prepare("UPDATE brands SET theme_id = ? WHERE id = ?").bind(input.themeId, getBrandId(env)),
      auditStatement(env, input.actor, "theme.select", "brand", String(getBrandId(env)), { from: before.theme_id, to: input.themeId }),
      bumpVersionStatement(env),
    ]);
  }
  return themeOverview(env, registry);
}

const SettingsInput = z.object({ actor: Actor, themeId: z.string().trim().min(1).max(40), values: z.record(z.string(), z.unknown()) }).strict();

/** Saves customisation values for one theme (any installed theme, not only the active one). Replaces that theme's saved values. */
export async function updateThemeSettings(env: Env, registry: ThemeRegistry, rawInput: unknown): Promise<ThemeOverview> {
  const input = SettingsInput.parse(rawInput);
  requireSelectable(registry);
  const theme = registry.get(input.themeId);
  if (!theme?.manifest) throw new ServiceError("unknown_theme", `"${input.themeId}" is not a customisable installed theme`, 400);
  const { values, problems } = validateThemeSettings(theme.manifest, input.values);
  if (problems.length) throw new ServiceError("invalid_settings", problems.join("; "), 400, { problems });
  const before = await loadRow(env);
  const all = allSettings(before.theme_settings_json);
  const next = { ...all, [theme.id]: values };
  await env.DB.batch([
    env.DB.prepare("UPDATE brands SET theme_settings_json = ? WHERE id = ?").bind(JSON.stringify(next), getBrandId(env)),
    auditStatement(env, input.actor, "theme.settings", "brand", String(getBrandId(env)), { theme: theme.id, values, before: all[theme.id] ?? null }),
    bumpVersionStatement(env),
  ]);
  return themeOverview(env, registry);
}

function requireSelectable(registry: ThemeRegistry): void {
  if (!registry.selectable) throw new ServiceError("themes_not_selectable", "this store uses a single fixed theme", 409);
}
