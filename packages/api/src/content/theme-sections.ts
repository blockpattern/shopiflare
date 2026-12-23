import type { MediaRef, ThemeFieldDef, ThemeListDef, ThemeSectionDef } from "@shopiflare/shared";
import { z } from "zod";
import { sanitizeHtml } from "../services/products-html.ts";
import { MediaSchema, SafeUrlSchema, SectionId, Text } from "./schema-parts.ts";

// Sections a theme brings itself (ThemeManifest.sections). On a page their type is `x_<id>`.
//
// Saving checks the shape only, not the theme: the words must survive while another theme is in use, and a theme may change its fields later.
// Showing goes through the active theme's own definition: every field it names is present and of its type, everything else is left out,
// and a section the active theme does not have is not shown.

const Key = z.string().regex(/^[a-z][a-zA-Z0-9]{0,29}$/);
const Value = z.union([z.string().max(6000), z.boolean(), z.null(), z.object({ label: Text(60).min(1), url: SafeUrlSchema }).strict(), MediaSchema.strict()]);
const few = (o: object): boolean => Object.keys(o).length <= 30;
const Group = z.record(Key, Value).refine(few, "too many fields");
const Section = z.object({
  id: SectionId,
  type: z.string().regex(/^x_[a-z][a-z0-9_]{0,29}$/),
  enabled: z.boolean().default(true),
  data: z.record(Key, z.union([Value, z.array(Group).max(40)])).refine(few, "too many fields").default({}),
});
export type ThemeSectionConfig = { id: string; type: `x_${string}`; enabled: boolean; data: Record<string, unknown> };

export const isThemeSection = (v: unknown): boolean => typeof (v as { type?: unknown } | null)?.type === "string" && (v as { type: string }).type.startsWith("x_");

/** The built-in sections of a page, or one of a theme's own. Errors keep pointing at the field that is wrong. */
export function orThemeSection<T extends z.ZodType>(builtIn: T): z.ZodType<z.output<T> | ThemeSectionConfig, unknown> {
  return z.unknown().transform((v, ctx) => {
    const r = (isThemeSection(v) ? Section : builtIn).safeParse(v);
    if (r.success) return r.data as z.output<T> | ThemeSectionConfig;
    for (const i of r.error.issues) ctx.addIssue(i as never);
    return z.NEVER;
  });
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function viewField(f: ThemeFieldDef, v: unknown): unknown {
  switch (f.type) {
    case "text":
      return str(v).trim().slice(0, f.max ?? 6000);
    case "rich":
      return str(v) ? sanitizeHtml(str(v)) : "";
    case "choice":
      return f.options.some((o) => o.value === v) ? v : f.default;
    case "switch":
      return typeof v === "boolean" ? v : (f.default ?? false);
    case "link": {
      const l = obj(v);
      return str(l["label"]) && SafeUrlSchema.safeParse(l["url"]).success ? { label: l["label"], url: l["url"] } : null;
    }
    case "image": {
      const m = MediaSchema.safeParse(v);
      if (!m.success || !(m.data.r2Key || m.data.externalUrl)) return null;
      return { r2Key: m.data.r2Key, externalUrl: m.data.externalUrl, alt: m.data.alt } satisfies MediaRef;
    }
  }
}
const viewGroup = (fields: (ThemeFieldDef | ThemeListDef)[], data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(fields.map((f) => [f.key, f.type === "list" ? (Array.isArray(data[f.key]) ? (data[f.key] as unknown[]) : []).slice(0, f.max ?? 40).map((x) => viewGroup(f.fields, obj(x))) : viewField(f, data[f.key])]));

/** What the theme reads, or null when the active theme has no such section. */
export function viewThemeSection(s: { id: string; type: string; data: unknown }, defs: readonly ThemeSectionDef[] | undefined): { id: string; type: `x_${string}`; data: Record<string, unknown> } | null {
  const def = defs?.find((d) => `x_${d.id}` === s.type);
  return def ? { id: s.id, type: s.type as `x_${string}`, data: viewGroup(def.fields, obj(s.data)) } : null;
}
