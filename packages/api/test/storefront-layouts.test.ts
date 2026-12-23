import { describe, expect, it } from "vitest";
import { bumpVersion, makeHarness, setBlock } from "./storefront-harness.ts";

const set = (h: ReturnType<typeof makeHarness>, table: "products" | "collections", where: string, json: unknown) => {
  h.db.raw.prepare(`UPDATE ${table} SET page_layout_json = ? WHERE ${where}`).run(json === null ? null : typeof json === "string" ? json : JSON.stringify(json));
  bumpVersion(h);
};
const sec = (id: string, type: string, data: Record<string, unknown> = {}, enabled = true) => ({ id, type, enabled, data });

describe("product page layout on the storefront", () => {
  it("passes no layout until one is saved, so the theme keeps the built-in order", async () => {
    const h = makeHarness();
    await h.site("/products/alpha");
    expect(h.theme.last().data.layout).toBeNull();
    expect(h.theme.last().data.relatedBySection).toEqual({});
  });

  it("passes the saved sections in order, drops hidden ones and fills policy placeholders", async () => {
    const h = makeHarness();
    setBlock(h.db, "policy_copy", { dispatch: "Dispatches soon", deliveryFootnote: "n", warranty: "w", returns: "r", shipping: "Shipping included" });
    set(h, "products", "id = 'prd_a'", { sections: [sec("t", "text", { tone: "plain", title: "Delivery", body: "We say: {dispatch}" }), sec("hidden", "text", { title: "Hidden", body: "x" }, false), sec("specs", "p_specs", { display: "accordion" })] });
    const res = await h.site("/products/alpha");
    expect(res.status).toBe(200);
    const layout = h.theme.last().data.layout as { id: string; type: string; data: any }[];
    expect(layout.map((s) => s.id)).toEqual(["t", "specs"]);
    expect(layout[0]!.data.body).toBe("We say: Dispatches soon");
    expect(layout[1]!.data).toMatchObject({ display: "accordion", title: "Specifications" });
  });

  it("shapes generic sections like the homepage does: a YouTube id becomes a video link, markdown becomes HTML", async () => {
    const h = makeHarness();
    set(h, "products", "id = 'prd_a'", { sections: [sec("f", "feature", { title: "", youtubeId: "dQw4w9WgXcQ", poster: { r2Key: "media/2026/12/p.webp", externalUrl: null, alt: "" }, items: [] }), sec("t", "text", { tone: "plain", title: "T", body: "**Bold** text" })] });
    await h.site("/products/alpha");
    const layout = h.theme.last().data.layout as { id: string; data: any }[];
    expect(layout[0]!.data.videoUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(layout[1]!.data.bodyHtml).toContain("<strong>Bold</strong>");
  });

  it("resolves a Pairs well with section that picks its own products, never the page's own product", async () => {
    const h = makeHarness();
    set(h, "products", "id = 'prd_a'", { sections: [sec("rel", "p_related", { source: "slugs", slugs: ["charlie", "alpha", "missing", "draft-one"] })] });
    await h.site("/products/alpha");
    const picked = h.theme.last().data.relatedBySection.rel as { slug: string }[];
    expect(picked.map((p) => p.slug)).toEqual(["charlie"]);
  });

  it("ignores a stored layout that no longer parses instead of breaking the page", async () => {
    const h = makeHarness();
    set(h, "products", "id = 'prd_a'", "{not json");
    expect((await h.site("/products/alpha")).status).toBe(200);
    expect(h.theme.last().data.layout).toBeNull();
    set(h, "products", "id = 'prd_a'", { sections: [sec("x", "hero", {})] });
    expect((await h.site("/products/alpha")).status).toBe(200);
    expect(h.theme.last().data.layout).toBeNull();
  });

  it("serves a fresh page after the content version moves (edge cache is keyed by it)", async () => {
    const h = makeHarness();
    await h.site("/products/alpha");
    set(h, "products", "id = 'prd_a'", { sections: [sec("t", "text", { title: "New", body: "b" })] });
    await h.site("/products/alpha");
    expect((h.theme.last().data.layout as unknown[]).length).toBe(1);
  });
});

describe("designed pages on the storefront", () => {
  const page = (h: ReturnType<typeof makeHarness>, json: unknown) => {
    h.db.raw.exec("INSERT INTO pages (id, brand_id, slug, title, kind, body_md) VALUES ('pgx', 1, 'about-us', 'About us', 'page', 'Markdown text')");
    h.db.raw.prepare("UPDATE pages SET page_layout_json = ? WHERE id = 'pgx'").run(json === null ? null : JSON.stringify(json));
    bumpVersion(h);
  };
  it("passes no layout until one is saved, so the page shows its Markdown text", async () => {
    const h = makeHarness();
    page(h, null);
    expect((await h.site("/pages/about-us")).status).toBe(200);
    expect(h.theme.last().data.layout).toBeNull();
  });
  it("passes the saved sections in order, drops hidden ones, shapes text like the homepage and ignores a layout that no longer parses", async () => {
    const h = makeHarness();
    page(h, { sections: [sec("t", "text", { tone: "plain", title: "Who we are", body: "**Bold** words" }), sec("off", "text", { title: "Hidden", body: "x" }, false), sec("h", "header", { title: "Heading", bodyHtml: "<p>hi</p>" })] });
    await h.site("/pages/about-us");
    const layout = h.theme.last().data.layout as { id: string; data: any }[];
    expect(layout.map((s) => s.id)).toEqual(["t", "h"]);
    expect(layout[0]!.data.bodyHtml).toContain("<strong>Bold</strong>");
    page2(h, { sections: [sec("bad", "c_products")] });
    await h.site("/pages/about-us");
    expect(h.theme.last().data.layout).toBeNull();
  });
  const page2 = (h: ReturnType<typeof makeHarness>, json: unknown) => {
    h.db.raw.prepare("UPDATE pages SET page_layout_json = ? WHERE id = 'pgx'").run(JSON.stringify(json));
    bumpVersion(h);
  };
  it("never gives a policy page a layout", async () => {
    const h = makeHarness();
    h.db.raw.exec("INSERT INTO pages (id, brand_id, slug, title, kind, body_md) VALUES ('pgp', 1, 'returns', 'Returns', 'policy', 'x')");
    h.db.raw.prepare("UPDATE pages SET page_layout_json = ? WHERE id = 'pgp'").run(JSON.stringify({ sections: [sec("t", "text", { body: "hi" })] }));
    bumpVersion(h);
    await h.site("/policies/returns");
    expect(h.theme.last().data.layout).toBeNull();
  });
});

describe("category page layout on the storefront", () => {
  it("passes no layout by default, and the saved sections for one category only", async () => {
    const h = makeHarness();
    await h.site("/collections/handhelds");
    expect(h.theme.last().data.layout).toBeNull();
    set(h, "collections", "slug = 'handhelds'", { sections: [sec("t", "text", { title: "Intro", body: "b" }), sec("products", "c_products", { kicker: "" })] });
    await h.site("/collections/handhelds");
    expect((h.theme.last().data.layout as { id: string }[]).map((s) => s.id)).toEqual(["t", "products"]);
    await h.site("/collections/loot");
    expect(h.theme.last().data.layout).toBeNull();
    await h.site("/collections/all");
    expect(h.theme.last().data.layout).toBeNull();
  });
});

describe("header section through the loader", () => {
  it("reaches the theme with sanitised text and its width, on product and category pages", async () => {
    const h = makeHarness();
    set(h, "products", "id = 'prd_a'", { sections: [sec("hd", "header", { kicker: "K", title: "T", bodyHtml: "<p>Hi <b>there</b><script>alert(1)</script></p>", width: "full" })] });
    await h.site("/products/alpha");
    const d = (h.theme.last().data.layout as { type: string; data: any }[])[0]!;
    expect(d.type).toBe("header");
    expect(d.data).toMatchObject({ kicker: "K", title: "T", width: "full" });
    expect(d.data.bodyHtml).toContain("<b>there</b>");
    expect(d.data.bodyHtml).not.toContain("script");
    set(h, "collections", "slug = 'handhelds'", { sections: [sec("hd", "header", { title: "Pick one" }), sec("products", "c_products", {})] });
    await h.site("/collections/handhelds");
    expect((h.theme.last().data.layout as { type: string; data: any }[])[0]).toMatchObject({ type: "header", data: { title: "Pick one", width: "reading" } });
  });
  it("is a Home section type too", async () => {
    const { HomeSectionSchema } = await import("../src/content/schemas.ts");
    expect(HomeSectionSchema.parse({ id: "h1", type: "header", data: { title: "T" } }).data).toMatchObject({ title: "T", width: "reading", bodyHtml: "" });
  });
});

describe("feature block data through the loader", () => {
  it("keeps the new layout fields, sanitises formatted text and uses it over the plain text", async () => {
    const h = makeHarness();
    set(h, "products", "id = 'prd_a'", { sections: [sec("f", "feature", { layout: "media_right", title: "T", bodyHtml: "<p>Hi <b>there</b><script>alert(1)</script></p>", body: "plain", mediaWidth: "wide", mobileOrder: "text_first", tone: "ink", poster: { r2Key: "media/2026/12/p.webp", externalUrl: null, alt: "Alt" } })] });
    await h.site("/products/alpha");
    const d = (h.theme.last().data.layout as { data: any }[])[0]!.data;
    expect(d).toMatchObject({ layout: "media_right", mediaWidth: "wide", mobileOrder: "text_first", tone: "ink" });
    expect(d.bodyHtml).toContain("<b>there</b>");
    expect(d.bodyHtml).not.toContain("script");
    expect(d.bodyHtml).not.toContain("plain");
  });

  it("passes a library video, autoplay and dots to the theme, and drops a video that is only a web address", async () => {
    const h = makeHarness();
    set(h, "products", "id = 'prd_a'", { sections: [
      sec("f", "feature", { layout: "media_left", title: "T", videoFile: { r2Key: "media/2026/12/clip.mp4", externalUrl: null, alt: "" }, autoplay: true, dots: true, tone: "ink" }),
      sec("g", "feature", { layout: "media_left", title: "U", videoFile: { r2Key: null, externalUrl: "https://x.test/a.mp4", alt: "" }, autoplay: true }),
    ] });
    await h.site("/products/alpha");
    const [a, b] = (h.theme.last().data.layout as { data: any }[]).map((x) => x.data);
    expect(a).toMatchObject({ autoplay: true, dots: true, videoFile: { r2Key: "media/2026/12/clip.mp4" } });
    expect(b.videoFile).toBeNull();
    const { FeatureData } = await import("../src/content/schemas.ts");
    expect(FeatureData.parse({})).toMatchObject({ videoFile: null, autoplay: false, dots: false, borders: true, mediaShape: null });
    expect(FeatureData.parse({ mediaShape: "square" }).mediaShape).toBe("square");
    expect(FeatureData.safeParse({ mediaShape: "round" }).success).toBe(false);
    expect(FeatureData.parse({})).toMatchObject({ mediaFrame: null, mediaCorners: null, paddingTop: null, paddingBottom: null });
    expect(FeatureData.parse({ mediaFrame: "red", mediaCorners: "square", paddingTop: "none", paddingBottom: "large" })).toMatchObject({ mediaFrame: "red", mediaCorners: "square", paddingTop: "none", paddingBottom: "large" });
    for (const bad of [{ mediaFrame: "glow" }, { mediaCorners: "pill" }, { paddingTop: "huge" }, { paddingBottom: "standard" }]) expect(FeatureData.safeParse(bad).success).toBe(false);
    expect(FeatureData.parse({ borders: false }).borders).toBe(false);
    expect(FeatureData.safeParse({ autoplay: "yes" }).success).toBe(false);
  });

  it("falls back to the plain text, and an unknown layout is refused when saving", async () => {
    const h = makeHarness();
    set(h, "products", "id = 'prd_a'", { sections: [sec("f", "feature", { layout: "media_left", body: "Line one.\n\nLine two." })] });
    await h.site("/products/alpha");
    expect((h.theme.last().data.layout as { data: any }[])[0]!.data.bodyHtml).toContain("<p>Line one.</p>");
    const { FeatureData } = await import("../src/content/schemas.ts");
    expect(FeatureData.safeParse({ layout: "grid" }).success).toBe(false);
    expect(FeatureData.parse({}).layout).toBeNull();
  });
});
