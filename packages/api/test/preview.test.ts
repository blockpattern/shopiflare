import { describe, expect, it } from "vitest";
import { bundledThemes } from "../../themes/src/index.ts";
import { createWorker } from "../src/index.ts";
import { resetContentVersionCache } from "../src/public/cache.ts";
import { resetStoreBaseMemo } from "../src/services/storefront-context.ts";
import { createThemeRegistry } from "../src/storefront/themes.ts";
import { harness } from "./ops-harness.ts";

const options = { themes: bundledThemes, defaultThemeId: "clean" };
const boot = (single = false) => {
  const o = single ? { theme: bundledThemes[0]! } : options;
  const h = harness({ themes: createThemeRegistry(o) });
  h.db.raw.exec("UPDATE products SET status = 'active'");
  const worker = createWorker(o);
  const preview = (body: object, as?: string) => h.json("POST", "/api/admin/preview", { body, ...(as ? { as } : {}) });
  const visit = async (path: string) => {
    resetContentVersionCache(); resetStoreBaseMemo(h.env);
    const res = await worker.fetch!(new Request(`https://shop.test${path}`) as never, h.env, { waitUntil() {}, passThroughOnException() {} } as never);
    return { status: res.status, text: await res.text() };
  };
  const slug = h.rows("SELECT slug FROM products WHERE id IN (SELECT v.product_id FROM product_variants v JOIN variant_prices pr ON pr.variant_id = v.id) ORDER BY featured DESC, sort_order, slug LIMIT 1")[0]?.slug as string;
  return { h, preview, visit, slug };
};
const dump = (h: ReturnType<typeof harness>) => JSON.stringify(h.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((t) => [t.name, h.rows(`SELECT * FROM "${t.name}"`)]));
const staff = "staff@example.com";

describe("POST /api/admin/preview", () => {
  it("draws the page exactly as the store does when nothing is changed", async () => {
    const { preview, visit, slug } = boot();
    for (const path of ["/", "/collections/all", `/products/${slug}`, "/contact"]) {
      const p = await preview({ path });
      expect(p.status, path).toBe(200);
      expect(p.body.html, path).toBe((await visit(`${path}?preview=draft`)).text);
      expect(p.body).toMatchObject({ path, found: true, sample: false });
    }
  });
  it("shows another theme, colours and unsaved content, and changes nothing", async () => {
    const { h, preview, visit } = boot();
    const publicBefore = (await visit("/")).text;
    const before = dump(h);
    const key = bundledThemes[1]!.manifest!.settings.find((s) => s.type === "color")!.key;
    const css = `--set-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:#123456`;
    const themed = (await preview({ themeId: bundledThemes[1]!.id, settings: { [key]: "#123456" } })).body.html;
    expect(themed).toContain(css);
    expect(themed).toContain(`/s/themes/${bundledThemes[1]!.id}/`);
    const content = (await preview({
      blocks: { home_sections: { sections: [{ id: "x", type: "text", data: { title: "Unsaved headline" } }] }, announcement: { enabled: true, text: "Unsaved notice" }, footer: { tagline: "Unsaved tagline" } },
      menus: { header: [{ label: "Unsaved link", url: "/contact" }] },
    })).body.html;
    for (const t of ["Unsaved headline", "Unsaved notice", "Unsaved tagline", "Unsaved link"]) expect(content).toContain(t);
    expect(dump(h)).toBe(before);
    expect((await visit("/")).text).toBe(publicBefore);
    // and without forgetting the memo: the shared data was not changed in place
    expect((await preview({})).body.html).not.toContain("Unsaved");
  });
  it("shows an unsaved section list, and an unpublished product only when asked", async () => {
    const { h, preview, visit, slug } = boot();
    const layout = { sections: [{ id: "t", type: "text", data: { title: "Unsaved section" } }] };
    expect((await preview({ path: `/products/${slug}`, layout })).body.html).toContain("Unsaved section");
    expect((await preview({ path: "/collections/all", layout: { sections: [{ id: "t", type: "text", data: { title: "Unsaved section" } }, { id: "products", type: "c_products", data: {} }] } })).body.html).toContain("Unsaved section");
    expect((await preview({ path: "/", layout })).status).toBe(400);
    h.db.raw.prepare("UPDATE products SET status = 'draft' WHERE slug = ?").run(slug);
    expect((await visit(`/products/${slug}`)).status).toBe(404);
    expect((await preview({ path: `/products/${slug}` })).body.found).toBe(false);
    expect((await preview({ path: `/products/${slug}`, draft: true })).body.found).toBe(true);
  });
  it("lets staff preview what they can publish, and keeps the look for the owner", async () => {
    const { preview } = boot();
    expect((await preview({ blocks: { announcement: { enabled: true, text: "Hi" } } }, staff)).status).toBe(200);
    expect((await preview({ themeId: "bold" }, staff)).status).toBe(403);
    expect((await preview({ themeId: "clean", settings: {} }, staff)).status).toBe(403);
    expect((await preview({}, "stranger@example.com")).status).toBe(403);
  });
  it("accepts only what a save accepts, but shows hard-to-read colours so the owner sees why", async () => {
    const { preview } = boot();
    const bad = async (body: object) => (await preview(body)).status;
    expect(await bad({ blocks: { announcement: { enabled: true, text: "x", url: "javascript:alert(1)" } } })).toBe(400);
    expect(await bad({ blocks: { theme: {} } })).toBe(400);
    expect(await bad({ menus: { header: [{ label: "x", url: "//evil.example" }] } })).toBe(400);
    expect(await bad({ themeId: "nope" })).toBe(400);
    expect(await bad({ settings: { accent: "#000000" } })).toBe(400);
    const m = bundledThemes[0]!.manifest!;
    const pair = m.contrast![0]!;
    expect(await bad({ themeId: "clean", settings: { [pair.fg]: "red;}</style>" } })).toBe(400);
    expect(await bad({ themeId: "clean", settings: { [pair.fg]: "#ffffff", [pair.bg]: "#ffffff" } })).toBe(200);
  });
  it("never previews customer pages or a payment form", async () => {
    const { h, preview } = boot();
    h.env.STRIPE_PUBLISHABLE_KEY = "pk_live_abcdefghijklmnop";
    for (const path of ["/order/abc", "/checkout/success?session_id=cs_1", "/sitemap.xml", "/api/admin/me", "//evil.example/", "/a\\b", "https://evil.example/"]) expect((await preview({ path })).status, path).toBe(400);
    const checkout = await preview({ path: "/checkout" });
    expect(checkout.status).toBe(200);
    expect(checkout.body.html).not.toContain("pk_live");
  });
  it("stands in labelled samples only while the store has no product, and never on the store itself", async () => {
    const { h, preview, visit, slug } = boot();
    expect((await preview({ pick: "product" })).body).toMatchObject({ path: `/products/${slug}`, sample: false });
    h.db.raw.exec("UPDATE products SET status = 'draft'");
    for (const pick of [undefined, "category", "product"]) {
      const p = (await preview(pick ? { pick } : { blocks: { home_sections: { sections: [{ id: "r", type: "product_row", data: { title: "Row" } }] } } })).body;
      expect(p.sample, pick).toBe(true);
      expect(p.html, pick).toContain("Sample product");
    }
    expect((await visit("/")).text).not.toContain("Sample product");
    expect((await visit("/products/sample-product-1")).status).toBe(404);
  });
  it("works in a store with one fixed theme, for content", async () => {
    const { preview } = boot(true);
    expect((await preview({ blocks: { announcement: { enabled: true, text: "Hello" } } })).body.html).toContain("Hello");
    expect((await preview({ themeId: "clean" })).status).toBe(409);
  });
  it("stays far below the 50-query budget and is not on the store's own address", async () => {
    const { h, preview, visit, slug } = boot();
    let n = 0;
    const prepare = h.db.prepare.bind(h.db);
    h.db.prepare = (s: string) => { n++; return prepare(s); };
    for (const path of ["/", "/collections/all", `/products/${slug}`]) { n = 0; await preview({ path }); expect(n, path).toBeLessThanOrEqual(16); }
    expect((await visit("/api/admin/preview")).status).toBe(404);
  });
});
