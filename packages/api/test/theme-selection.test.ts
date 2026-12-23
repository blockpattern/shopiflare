import { manifestProblems, normalizeThemeSettings, themeCssVars, themeStyleTag, validateThemeSettings } from "@shopiflare/shared";
import type { ThemeManifest } from "@shopiflare/shared";
import { describe, expect, it } from "vitest";
import { resetContentVersionCache } from "../src/public/cache.ts";
import { resetStoreBaseMemo } from "../src/services/storefront-context.ts";
import { createThemeRegistry, resolveActiveTheme } from "../src/storefront/themes.ts";
import { harness } from "./ops-harness.ts";
import { fakeTheme, makeHarness } from "./storefront-harness.ts";

const manifest = (id: string, over: Partial<ThemeManifest> = {}): ThemeManifest => ({
  id,
  name: `Theme ${id}`,
  description: "A test theme.",
  settings: [
    { key: "accent", label: "Accent", type: "color", default: "#112233" },
    { key: "fontBody", label: "Body font", type: "choice", default: "sans", options: [{ value: "sans", label: "Sans", css: "system-ui, sans-serif" }, { value: "serif", label: "Serif", css: "Georgia, serif" }] },
  ],
  ...over,
});
// The Worker memoises store data and the content version per isolate for 30 s (a change shows within that window). Tests that change the
// database directly forget the memos, as a new isolate would.
const forget = (h: { env: unknown }): void => {
  resetContentVersionCache();
  resetStoreBaseMemo(h.env as never);
};
const alpha = () => fakeTheme("alpha", manifest("alpha"));
const beta = () => fakeTheme("beta", manifest("beta"));

describe("theme settings (shared)", () => {
  it("normalises: keeps valid values, replaces invalid ones with defaults, drops unknown keys", () => {
    const m = manifest("alpha");
    expect(normalizeThemeSettings(m, { accent: "#ABCDEF", fontBody: "serif", extra: "x" })).toEqual({ accent: "#abcdef", fontBody: "serif" });
    expect(normalizeThemeSettings(m, { accent: "red", fontBody: "comic" })).toEqual({ accent: "#112233", fontBody: "sans" });
    expect(normalizeThemeSettings(m, null)).toEqual({ accent: "#112233", fontBody: "sans" });
    expect(normalizeThemeSettings(m, ["#ffffff"])).toEqual({ accent: "#112233", fontBody: "sans" });
    expect(normalizeThemeSettings(undefined, { a: "b" })).toEqual({});
  });

  it("reports problems when saving instead of silently replacing", () => {
    const m = manifest("alpha");
    const bad = validateThemeSettings(m, { accent: "url(javascript:x)", fontBody: "comic", nope: "1" });
    expect(bad.problems.sort()).toEqual(["accent: must be a colour like #1a2b3c", "fontBody: must be one of the listed options", "nope: not a setting of this theme"]);
    expect(validateThemeSettings(m, { accent: "#00ff00" }).problems).toEqual([]);
  });

  it("emits CSS custom properties only from validated values", () => {
    const m = manifest("alpha");
    expect(themeCssVars(m, { accent: "#aabbcc", fontBody: "serif" })).toBe(":root{--set-accent:#aabbcc;--set-font-body:Georgia, serif}");
    // a hostile stored value cannot reach the stylesheet
    const css = themeCssVars(m, { accent: "#fff;}</style><script>alert(1)</script>", fontBody: "serif" });
    expect(css).not.toContain("<");
    expect(css).toContain("--set-accent:#112233");
    expect(themeStyleTag(m, undefined)).toBe('<style id="theme-settings">:root{--set-accent:#112233;--set-font-body:system-ui, sans-serif}</style>');
    expect(themeStyleTag(undefined, undefined)).toBe("");
  });

  it("checks a manifest's own definitions", () => {
    expect(manifestProblems(manifest("alpha"))).toEqual([]);
    expect(manifestProblems(manifest("Bad Id"))).toHaveLength(1);
    expect(manifestProblems(manifest("a", { settings: [{ key: "x", label: "x", type: "color", default: "red" }] }))[0]).toContain("#rrggbb");
    expect(manifestProblems(manifest("a", { settings: [{ key: "x", label: "x", type: "choice", default: "q", options: [{ value: "a", label: "a" }, { value: "b", label: "b" }] }] }))[0]).toContain("not one of the options");
    expect(manifestProblems(manifest("a", { settings: [{ key: "x", label: "x", type: "choice", default: "a", options: [{ value: "a", label: "a", css: "red; }" }, { value: "b", label: "b" }] }] }))[0]).toContain("unsafe css");
    const dup = manifest("a", { settings: [{ key: "x", label: "x", type: "color", default: "#000000" }, { key: "x", label: "y", type: "color", default: "#000000" }] });
    expect(manifestProblems(dup)[0]).toContain("duplicate");
  });
});

describe("theme registry", () => {
  it("a single theme is used for everything, from /s, and the stored pick is ignored", () => {
    const one = createThemeRegistry({ theme: alpha() });
    expect(one.selectable).toBe(false);
    const a = resolveActiveTheme(one, "beta", JSON.stringify({ alpha: { accent: "#ffffff" } }));
    expect(a.theme.id).toBe("alpha");
    expect(a.assetBase).toBe("/s");
    expect(a.settings).toBeUndefined();
  });

  it("a selectable install uses the pick, serves its files from /s/themes/<id>, and falls back to the default for an unknown pick", () => {
    const reg = createThemeRegistry({ themes: [alpha(), beta()], defaultThemeId: "alpha" });
    expect(resolveActiveTheme(reg, "beta", null)).toMatchObject({ assetBase: "/s/themes/beta", settings: { accent: "#112233", fontBody: "sans" } });
    expect(resolveActiveTheme(reg, null, null).theme.id).toBe("alpha");
    expect(resolveActiveTheme(reg, "removed-theme", null).theme.id).toBe("alpha");
  });

  it("keeps each theme's own saved values and survives corrupt JSON", () => {
    const reg = createThemeRegistry({ themes: [alpha(), beta()], defaultThemeId: "alpha" });
    const json = JSON.stringify({ alpha: { accent: "#010203" }, beta: { accent: "#0a0b0c" } });
    expect(resolveActiveTheme(reg, "alpha", json).settings?.["accent"]).toBe("#010203");
    expect(resolveActiveTheme(reg, "beta", json).settings?.["accent"]).toBe("#0a0b0c");
    expect(resolveActiveTheme(reg, "beta", "{not json").settings?.["accent"]).toBe("#112233");
    expect(resolveActiveTheme(reg, "beta", "[1,2]").settings?.["accent"]).toBe("#112233");
  });

  it("refuses a bad installation up front", () => {
    expect(() => createThemeRegistry({ themes: [alpha(), alpha()], defaultThemeId: "alpha" })).toThrow(/duplicate/);
    expect(() => createThemeRegistry({ themes: [alpha()], defaultThemeId: "nope" })).toThrow(/defaultThemeId/);
    expect(() => createThemeRegistry({ themes: [fakeTheme("Bad Id")], defaultThemeId: "Bad Id" })).toThrow(/must match/);
    expect(() => createThemeRegistry({ themes: [fakeTheme("alpha", manifest("other"))], defaultThemeId: "alpha" })).toThrow(/manifest id/);
  });
});

describe("storefront", () => {
  it("single-theme install: context is exactly as before (assetBase /s, no theme settings) even if a pick is stored", async () => {
    const h = makeHarness();
    h.db.raw.exec("UPDATE brands SET theme_id = 'beta' WHERE id = 1");
    forget(h);
    await h.site("/", { useCache: false });
    expect(h.theme.last().ctx.assetBase).toBe("/s");
    expect(h.theme.last().ctx.themeSettings).toBeUndefined();
  });

  it("selectable install renders with the picked theme and its settings, then follows a change", async () => {
    const a = alpha();
    const b = beta();
    const h = makeHarness({ selectable: { themes: [a, b], defaultThemeId: "alpha" } });
    await h.site("/", { useCache: false });
    expect(a.calls.length).toBe(1);
    expect(a.last().ctx.assetBase).toBe("/s/themes/alpha");
    h.db.raw.exec(`UPDATE brands SET theme_id = 'beta', theme_settings_json = '{"beta":{"accent":"#445566"}}', content_version = content_version + 1 WHERE id = 1`);
    forget(h);
    await h.site("/", { useCache: false });
    expect(b.calls.length).toBe(1);
    expect(b.last().ctx.assetBase).toBe("/s/themes/beta");
    expect(b.last().ctx.themeSettings).toEqual({ accent: "#445566", fontBody: "sans" });
  });

  it("a removed theme falls back to the default instead of failing", async () => {
    const a = alpha();
    const h = makeHarness({ selectable: { themes: [a, beta()], defaultThemeId: "alpha" } });
    h.db.raw.exec("UPDATE brands SET theme_id = 'gone' WHERE id = 1");
    forget(h);
    const res = await h.site("/", { useCache: false });
    expect(res.status).toBe(200);
    expect(a.calls.length).toBe(1);
  });

  it("the page cache is replaced when the theme changes (content_version moves)", async () => {
    const a = alpha();
    const b = beta();
    const h = makeHarness({ selectable: { themes: [a, b], defaultThemeId: "alpha" } });
    expect(await h.html(await h.site("/"))).toContain('data-page="home"');
    expect(a.calls.length).toBe(1);
    await h.site("/");
    expect(a.calls.length).toBe(1); // served from cache
    h.db.raw.exec("UPDATE brands SET theme_id = 'beta', content_version = content_version + 1 WHERE id = 1");
    forget(h);
    await h.site("/");
    expect(b.calls.length).toBe(1);
  });
});

describe("admin theme routes", () => {
  const reg = () => createThemeRegistry({ themes: [alpha(), beta()], defaultThemeId: "alpha" });

  it("lists themes with the active one and current values", async () => {
    const h = harness({ themes: reg() });
    const { status, body } = await h.json("GET", "/api/admin/theme");
    expect(status).toBe(200);
    expect(body.selectable).toBe(true);
    expect(body.activeId).toBe("alpha");
    expect(body.themes.map((t: any) => [t.manifest.id, t.active, t.assetBase])).toEqual([["alpha", true, "/s/themes/alpha"], ["beta", false, "/s/themes/beta"]]);
    expect(body.themes[0].values).toEqual({ accent: "#112233", fontBody: "sans" });
  });

  it("the owner picks a theme: stored, audited, cache version bumped; staff cannot", async () => {
    const h = harness({ themes: reg() });
    const v0 = h.rows("SELECT content_version v FROM brands WHERE id = 1")[0].v;
    expect((await h.json("PUT", "/api/admin/theme/active", { as: "staff@example.com", body: { themeId: "beta" } })).status).toBe(403);
    const ok = await h.json("PUT", "/api/admin/theme/active", { body: { themeId: "beta" } });
    expect(ok.status).toBe(200);
    expect(ok.body.activeId).toBe("beta");
    expect(h.rows("SELECT theme_id t FROM brands WHERE id = 1")[0].t).toBe("beta");
    expect(h.rows("SELECT content_version v FROM brands WHERE id = 1")[0].v).toBe(v0 + 1);
    expect(h.rows("SELECT actor, action FROM audit_log WHERE action = 'theme.select'")).toEqual([{ actor: "owner@example.com", action: "theme.select" }]);
    // picking the same theme again changes nothing
    await h.json("PUT", "/api/admin/theme/active", { body: { themeId: "beta" } });
    expect(h.rows("SELECT content_version v FROM brands WHERE id = 1")[0].v).toBe(v0 + 1);
  });

  it("rejects an unknown theme and a missing body", async () => {
    const h = harness({ themes: reg() });
    expect((await h.json("PUT", "/api/admin/theme/active", { body: { themeId: "nope" } })).body.error).toBe("unknown_theme");
    expect((await h.json("PUT", "/api/admin/theme/active", { body: {} })).status).toBe(400);
  });

  it("saves validated settings per theme and rejects bad ones without writing", async () => {
    const h = harness({ themes: reg() });
    const bad = await h.json("PUT", "/api/admin/theme/settings", { body: { themeId: "alpha", values: { accent: "javascript:alert(1)" } } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_settings");
    expect(h.rows("SELECT theme_settings_json j FROM brands WHERE id = 1")[0].j).toBeNull();
    const ok = await h.json("PUT", "/api/admin/theme/settings", { body: { themeId: "alpha", values: { accent: "#AA0000", fontBody: "serif" } } });
    expect(ok.status).toBe(200);
    expect(ok.body.themes[0].values).toEqual({ accent: "#aa0000", fontBody: "serif" });
    await h.json("PUT", "/api/admin/theme/settings", { body: { themeId: "beta", values: { accent: "#00aa00" } } });
    const stored = JSON.parse(h.rows("SELECT theme_settings_json j FROM brands WHERE id = 1")[0].j);
    expect(stored.alpha.accent).toBe("#aa0000");
    expect(stored.beta.accent).toBe("#00aa00");
    expect(h.rows("SELECT COUNT(*) c FROM audit_log WHERE action = 'theme.settings'")[0].c).toBe(2);
  });

  it("a single-theme install has nothing to pick", async () => {
    const h = harness({ themes: createThemeRegistry({ theme: alpha() }) });
    const list = await h.json("GET", "/api/admin/theme");
    expect(list.body.selectable).toBe(false);
    expect((await h.json("PUT", "/api/admin/theme/active", { body: { themeId: "alpha" } })).body.error).toBe("themes_not_selectable");
  });
});
