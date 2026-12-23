import { esc, manifestProblems } from "@shopiflare/shared";
import type { Theme, ThemeSectionDef } from "@shopiflare/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { bundledThemes } from "../../themes/src/index.ts";
import { resetContentVersionCache } from "../src/public/cache.ts";
import { colourFromTags } from "../src/services/storefront-catalog.ts";
import { resetStoreBaseMemo } from "../src/services/storefront-context.ts";
import { handleSite } from "../src/storefront/routes.ts";
import { createThemeRegistry } from "../src/storefront/themes.ts";
import { type Harness, harness } from "./catalog-admin-helpers.ts";

const clean = bundledThemes[0]!;
export const tiles: ThemeSectionDef = {
  id: "tiles", name: "Tiles", description: "Coloured tiles",
  fields: [
    { key: "title", label: "Title", type: "text", max: 20, required: true },
    { key: "body", label: "Text", type: "rich" },
    { key: "button", label: "Button", type: "link" },
    { key: "colour", label: "Colour", type: "choice", default: "sun", options: [{ value: "sun", label: "Yellow" }, { value: "pink", label: "Pink" }] },
    { key: "wide", label: "Wide", type: "switch" },
    { key: "items", label: "Tiles", type: "list", noun: "tile", max: 2, fields: [{ key: "name", label: "Name", type: "text" }, { key: "picture", label: "Picture", type: "image" }] },
  ],
};
const seen: { home?: any; page?: any; product?: any } = {};
const own: Theme = {
  ...clean, id: "own", manifest: { ...clean.manifest!, id: "own", sections: [tiles] },
  home: (_c, d) => { seen.home = d; return `<html><body>${d.sections.map((s) => esc(JSON.stringify(s.data))).join("")}</body></html>`; },
  page: (_c, d) => { seen.page = d; return "<html></html>"; },
  product: (_c, d) => { seen.product = d; return "<html></html>"; },
};
let h: Harness;
beforeEach(() => { h = harness(); });
const get = async (path: string, theme: Theme = own) => {
  resetStoreBaseMemo(h.env); resetContentVersionCache();
  return (await handleSite(new Request(`https://shop.test${path}`), h.env, { themes: createThemeRegistry({ themes: [theme], defaultThemeId: theme.id }), cache: undefined, waitUntil: () => {}, visitorCountry: "AU" }))!;
};
const section = (data: Record<string, unknown>, id = "a", type = "x_tiles") => ({ id, type, enabled: true, data });
const save = (...sections: unknown[]) => h.call("PUT", "/api/admin/content/home_sections", { body: { value: { sections } } });

describe("sections a theme brings itself", () => {
  it("hands the theme every field, of its own type, and nothing else", async () => {
    expect((await save(section({ title: "  Hello {storeName} and a very long rest", body: '<p onclick="x()">Hi <script>1</script></p>', colour: "green", gone: "old field", items: [{ name: "One", picture: { r2Key: "media/a.webp", externalUrl: null, alt: "A" } }, {}, { name: "Three" }] }))).status).toBe(200);
    await get("/");
    expect(seen.home.sections).toHaveLength(1);
    const d = seen.home.sections[0].data;
    expect(Object.keys(d)).toEqual(["title", "body", "button", "colour", "wide", "items"]);
    expect(d.title).toHaveLength(20);
    expect(d.title).toMatch(/^Hello (?!\{)/);
    expect(d.body).not.toMatch(/script|onclick/);
    expect(d).toMatchObject({ button: null, colour: "sun", wide: false, items: [{ name: "One", picture: { r2Key: "media/a.webp", alt: "A" } }, { name: "", picture: null }] });
  });
  it("shows nothing in a theme that does not have it, and keeps the words", async () => {
    await save(section({ title: "Kept" }), { id: "t", type: "text", enabled: true, data: { title: "Built in", body: "x" } });
    const res = await get("/", clean);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Built in");
    expect(text).not.toContain("Kept");
    await get("/");
    expect(seen.home.sections.map((s: any) => s.data.title)).toEqual(["Kept", "Built in"]);
  });
  it("refuses links that run code, unknown shapes, duplicates and unconfirmed claims, and says where", async () => {
    const bad = await save(section({ title: "a", button: { label: "Go", url: "javascript:alert(1)" } }));
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain("sections.0.data.button");
    for (const data of [{ title: 5 }, { "bad key": "x" }, { items: [{ deep: [{ a: "b" }] }] }, { title: "x".repeat(6001) }]) expect((await save(section(data))).status, JSON.stringify(data)).toBe(400);
    expect((await save(section({}, "a", "x_Bad-Name"))).status).toBe(400);
    expect((await save(section({}, "a"), section({}, "a"))).status).toBe(400);
    expect((await save(section({ title: "Ships [CONFIRM days]" }))).status).toBe(422);
    const builtIn = await save({ id: "h", type: "hero", enabled: true, data: {} });
    expect(JSON.stringify(builtIn.body)).toContain("sections.0.data.headline");
  });
  it("works on product, category and designed pages", async () => {
    h.db.raw.exec("INSERT INTO pages (id, brand_id, slug, title, kind, body_md, published) VALUES ('pg', 1, 'about', 'About', 'page', 'x', 1)");
    const body = { layout: { sections: [section({ title: "On a page" })] } };
    expect((await h.call("PUT", "/api/admin/pages/pg/page-layout", { body })).status).toBe(200);
    await get("/pages/about");
    expect(seen.page.layout).toMatchObject([{ type: "x_tiles", data: { title: "On a page", wide: false } }]);
    expect((await h.call("PUT", "/api/admin/products/prd_go_max/page-layout", { body })).status).toBe(200);
    h.db.raw.exec("UPDATE products SET tags = 'badge:P1, Colour: Pink', status = 'active' WHERE id = 'prd_go_max'");
    const slug = (h.db.raw.prepare("SELECT slug FROM products WHERE id = 'prd_go_max'").get() as any).slug;
    await get(`/products/${slug}`);
    expect(seen.product.layout[0].data.title).toBe("On a page");
    expect(seen.product.product.colour).toBe("pink");
  });
  it("catches mistakes in a theme's own list of fields", () => {
    const m = (s: unknown) => manifestProblems({ ...clean.manifest!, sections: [s as ThemeSectionDef] }).join("\n");
    expect(m(tiles)).toBe("");
    expect(m({ ...tiles, id: "Big Tiles" })).toContain("section id");
    expect(m({ ...tiles, fields: [] })).toContain("no fields");
    expect(m({ ...tiles, fields: [tiles.fields[0], tiles.fields[0]] })).toContain("duplicate field");
    expect(m({ ...tiles, fields: [{ ...tiles.fields[5], fields: [tiles.fields[5]] }] })).toContain("inside a list");
    expect(m({ ...tiles, fields: [{ key: "c", label: "C", type: "choice", default: "x", options: [] }] })).toContain("default is not one");
  });
});
it("reads a product's colour from its tags", () => {
  expect(colourFromTags("a, colour:Sun")).toBe("sun");
  expect(colourFromTags('["color: mint"]')).toBe("mint");
  expect(colourFromTags("badge:NEW")).toBeNull();
});
