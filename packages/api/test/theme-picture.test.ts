import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { bundledThemes } from "../../themes/src/index.ts";
import { createWorker } from "../src/index.ts";
import { ShimD1 } from "./d1-shim.ts";

const { manifest: _none, ...own } = bundledThemes[0]!;
const all = [...bundledThemes, { ...own, id: "house" }];

async function home(theme: string, hero: Record<string, unknown> | null): Promise<string> {
  const db = new ShimD1(new URL("../../../demo/seed/", import.meta.url));
  db.raw.prepare("UPDATE brands SET theme_id = ?").run(theme);
  if (hero) db.raw.prepare("UPDATE content_blocks SET value_json = ? WHERE key = 'home_sections'").run(JSON.stringify({ sections: [{ id: "h", type: "hero", data: { headline: "Hi", ...hero } }, { id: "c", type: "collections", data: {} }, { id: "e", type: "email_signup", data: { title: "News" } }] }));
  else db.raw.exec("DELETE FROM content_blocks WHERE key = 'home_sections'");
  const res = await createWorker({ themes: all, defaultThemeId: "clean" }).fetch!(new Request("https://localhost/") as never, { DB: db, BRAND_ID: "1" } as never, { waitUntil() {}, passThroughOnException() {} } as never);
  return res.text();
}
const mine = { r2Key: "media/mine.webp", externalUrl: null, alt: "Mine" };

describe("the opening picture that comes with a theme", () => {
  it.each(bundledThemes.map((t) => t.id))("%s has one, and a new store opens with it", async (id) => {
    const p = bundledThemes.find((t) => t.id === id)!.manifest!.picture!;
    expect(existsSync(fileURLToPath(new URL(`../../themes/themes/${id}/public/${p.file}`, import.meta.url)))).toBe(true);
    for (const html of [await home(id, null), await home(id, {})]) { expect(html).toContain(`src="/s/themes/${id}/${p.file}"`); expect(html).toContain(p.alt); }
  });
  it("gives way to the owner's own picture, to a featured product, and to no picture at all", async () => {
    expect(await home("studio", { image: mine })).not.toContain("/s/themes/studio/hero.webp");
    expect(await home("studio", { backgroundImage: mine })).not.toContain("/s/themes/studio/hero.webp");
    expect(await home("studio", { featuredProductSlug: "sample-desk-lamp" })).not.toContain("/s/themes/studio/hero.webp");
    expect(await home("studio", { themePicture: false })).not.toContain("/s/themes/studio/hero.webp");
  });
  it("is not there for a theme without a manifest", async () => { expect(await home("house", {})).not.toContain("hero.webp"); });
  it("a new store says nothing in the first store's voice", async () => {
    for (const t of bundledThemes) expect(await home(t.id, null)).not.toMatch(/SHOP ALL|VIEW ALL|SIGN ME UP|LEVEL SELECT|QUEST LOG|POWER-UPS/);
    expect(await home("clean", {})).toContain("Sign up");
  });
});
