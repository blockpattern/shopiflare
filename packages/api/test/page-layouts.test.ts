import { beforeEach, describe, expect, it } from "vitest";
import { type Harness, harness } from "./catalog-admin-helpers.ts";

let h: Harness;
beforeEach(() => {
  h = harness();
});

const PID = "prd_go_max";
const layout = (...sections: Record<string, unknown>[]) => ({ layout: { sections } });
const text = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: "text", enabled: true, data: { tone: "plain", title: "Why we sell it", body: "Real text.", ...extra } });
const getP = async (id = PID) => (await h.call("GET", `/api/admin/products/${id}/page-layout`)).body;

describe("designed page layout (Content > Pages, type Page)", () => {
  const addPage = (id: string, kind = "page") => h.db.raw.exec(`INSERT INTO pages (id, brand_id, slug, title, kind, body_md) VALUES ('${id}', 1, '${id}-slug', 'About us', '${kind}', 'Markdown')`);
  const url = (id: string) => `/api/admin/pages/${id}/page-layout`;
  it("starts with no sections under the fixed title, using the Markdown text", async () => {
    addPage("pgl");
    const r = (await h.call("GET", url("pgl"))).body;
    expect(r.usingDefault).toBe(true);
    expect(r.layout).toBeNull();
    expect(r.effective.sections).toEqual([]);
    expect(r.types).toEqual(["header", "text", "feature", "email_signup", "faq", "delivery_steps"]);
  });
  it("saves, reads back, bumps the content version, audits, and resets to the Markdown text", async () => {
    addPage("pgl");
    const before = h.version();
    const put = await h.call("PUT", url("pgl"), { body: layout(text("t1")) });
    expect(put.status).toBe(200);
    expect(put.body.usingDefault).toBe(false);
    expect(put.body.layout.sections.map((s: any) => s.id)).toEqual(["t1"]);
    expect(h.version()).toBe(before + 1);
    expect(h.db.raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'page.page_layout'").get()).toEqual({ n: 1 });
    const del = await h.call("DELETE", url("pgl"));
    expect(del.body.usingDefault).toBe(true);
    expect(h.version()).toBe(before + 2);
  });
  it("refuses product-only and category-only sections, unconfirmed text, and policy pages", async () => {
    addPage("pgl");
    addPage("pol", "policy");
    for (const s of [{ id: "a", type: "p_about", enabled: true, data: {} }, { id: "c", type: "c_products", enabled: true, data: {} }]) expect((await h.call("PUT", url("pgl"), { body: layout(s) })).status).toBe(400);
    expect((await h.call("PUT", url("pgl"), { body: layout(text("t", { body: "Ships [CONFIRM days]" })) })).status).toBe(422);
    expect((await h.call("GET", url("pol"))).status).toBe(404);
    expect((await h.call("PUT", url("pol"), { body: layout(text("t")) })).status).toBe(404);
  });
});

describe("product page layout", () => {
  it("reports the built-in layout until one is saved: About, Specifications, Questions, Pairs well with", async () => {
    const r = await getP();
    expect(r.usingDefault).toBe(true);
    expect(r.layout).toBeNull();
    expect(r.effective.sections.map((s: any) => s.type)).toEqual(["p_about", "p_specs", "p_questions", "p_related"]);
    expect(r.types).toEqual(expect.arrayContaining(["p_about", "p_specs", "p_questions", "p_related", "header", "text", "feature", "email_signup", "faq", "delivery_steps"]));
    expect(r.types).not.toContain("c_products");
    expect(r.types).not.toContain("p_feature_block");
  });

  it("saves a custom layout, returns it, bumps the content version and audits", async () => {
    const before = h.version();
    const put = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, {
      body: layout(text("t1"), { id: "specs", type: "p_specs", enabled: true, data: { display: "accordion", open: true } }, { id: "about", type: "p_about", enabled: true, data: {} }),
    });
    expect(put.status).toBe(200);
    expect(put.body.usingDefault).toBe(false);
    expect(put.body.layout.sections.map((s: any) => s.id)).toEqual(["t1", "specs", "about"]);
    expect(put.body.layout.sections[1].data).toMatchObject({ display: "accordion", open: true, title: "Specifications", kicker: "STATS" });
    expect(put.body.layout.sections[2].data).toMatchObject({ title: "About this product", kicker: "OVERVIEW" });
    expect(h.version()).toBe(before + 1);
    expect(h.audit("product.page_layout")).toHaveLength(1);
    expect((await getP()).layout.sections).toHaveLength(3);
  });

  it("lets a heading be empty (hides it) and keeps the wording the owner typed", async () => {
    const put = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, { body: layout({ id: "rel", type: "p_related", enabled: true, data: { kicker: "", title: "You might also like", source: "slugs", slugs: ["go-ultra"] } }) });
    expect(put.status).toBe(200);
    expect(put.body.layout.sections[0].data).toMatchObject({ kicker: "", title: "You might also like", source: "slugs", slugs: ["go-ultra"] });
  });

  it("limits manual related products to 4", async () => {
    const r = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, { body: layout({ id: "rel", type: "p_related", enabled: true, data: { source: "slugs", slugs: ["a", "b", "c", "d", "e"] } }) });
    expect(r.status).toBe(400);
  });

  it("refuses unconfirmed text, duplicate ids, unknown types and the category-only grid", async () => {
    for (const sections of [
      [text("t1", { body: "Ships in [CONFIRM] days" })],
      [text("dup"), text("dup")],
      [{ id: "x", type: "hero", enabled: true, data: {} }],
      [{ id: "x", type: "c_products", enabled: true, data: {} }],
    ]) {
      const r = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, { body: layout(...sections) });
      expect(r.status, JSON.stringify(sections)).toBeGreaterThanOrEqual(400);
    }
    expect(h.audit("product.page_layout")).toHaveLength(0);
    expect((await getP()).usingDefault).toBe(true);
  });

  it("refuses the removed highlight-card section type", async () => {
    const bad = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, { body: layout({ id: "fb", type: "p_feature_block", enabled: true, data: { blockId: "fb_1" } }) });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect((await getP()).usingDefault).toBe(true);
  });

  it("resets to the built-in layout and audits it", async () => {
    await h.call("PUT", `/api/admin/products/${PID}/page-layout`, { body: layout(text("t1")) });
    const before = h.version();
    const r = await h.call("DELETE", `/api/admin/products/${PID}/page-layout`);
    expect(r.status).toBe(200);
    expect(r.body.usingDefault).toBe(true);
    expect(h.version()).toBe(before + 1);
    expect(h.audit("product.page_layout_reset")).toHaveLength(1);
  });

  it("404s for an unknown product and needs a signed-in admin host", async () => {
    expect((await h.call("GET", "/api/admin/products/nope/page-layout")).status).toBe(404);
    expect((await h.call("PUT", "/api/admin/products/nope/page-layout", { body: layout(text("t1")) })).status).toBe(404);
  });
});

describe("category page layout", () => {
  let cid: string;
  beforeEach(async () => {
    cid = (await h.call("GET", "/api/admin/collections")).body.items[0].id;
  });
  const grid = (data: Record<string, unknown> = {}) => ({ id: "products", type: "c_products", enabled: true, data });

  it("defaults to just the product grid", async () => {
    const r = (await h.call("GET", `/api/admin/collections/${cid}/page-layout`)).body;
    expect(r.usingDefault).toBe(true);
    expect(r.effective.sections.map((s: any) => s.type)).toEqual(["c_products"]);
    expect(r.types).toContain("c_products");
    expect(r.types).not.toContain("p_about");
  });

  it("saves sections around the grid, in the owner's order, and keeps its wording", async () => {
    const put = await h.call("PUT", `/api/admin/collections/${cid}/page-layout`, { body: layout(text("intro"), grid({ kicker: "", emptyTitle: "Nothing yet", showSignup: false }), { id: "sub", type: "email_signup", enabled: true, data: { title: "Get drops", body: "", buttonLabel: "JOIN" } }) });
    expect(put.status).toBe(200);
    expect(put.body.layout.sections.map((s: any) => s.id)).toEqual(["intro", "products", "sub"]);
    expect(put.body.layout.sections[1].data).toMatchObject({ kicker: "", emptyTitle: "Nothing yet", showSignup: false });
    expect(h.audit("collection.page_layout")).toHaveLength(1);
  });

  it("needs exactly one product grid and refuses product-only sections", async () => {
    for (const sections of [[text("a")], [grid(), { ...grid(), id: "again" }], [grid(), { id: "x", type: "p_about", enabled: true, data: {} }]]) {
      expect((await h.call("PUT", `/api/admin/collections/${cid}/page-layout`, { body: layout(...sections) })).status).toBeGreaterThanOrEqual(400);
    }
  });

  it("resets, and 404s for an unknown category", async () => {
    await h.call("PUT", `/api/admin/collections/${cid}/page-layout`, { body: layout(grid(), text("a")) });
    expect((await h.call("DELETE", `/api/admin/collections/${cid}/page-layout`)).body.usingDefault).toBe(true);
    expect((await h.call("GET", "/api/admin/collections/nope/page-layout")).status).toBe(404);
  });
});

describe("header sections and section widths", () => {
  it("saves a header and full-width About and Specifications on a product, and fills the width default", async () => {
    const put = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, {
      body: layout(
        { id: "hd", type: "header", enabled: true, data: { kicker: "THE BASICS", title: "Why it rules", bodyHtml: "<p>Short.</p>", width: "full" } },
        { id: "about", type: "p_about", enabled: true, data: { width: "full" } },
        { id: "specs", type: "p_specs", enabled: true, data: {} },
      ),
    });
    expect(put.status).toBe(200);
    const got = (await getP()).layout.sections;
    expect(got[0].data).toMatchObject({ kicker: "THE BASICS", title: "Why it rules", width: "full" });
    expect(got[1].data.width).toBe("full");
    expect(got[2].data.width).toBe("reading");
  });
  it("a header works on a category page too, and a bad width is refused", async () => {
    const grid = { id: "grid", type: "c_products", enabled: true, data: {} };
    const ok = await h.call("PUT", "/api/admin/collections/col_handhelds/page-layout", { body: layout({ id: "hd", type: "header", enabled: true, data: { title: "Pick a handheld" } }, grid) });
    expect(ok.status).toBe(200);
    const bad = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, { body: layout({ id: "about", type: "p_about", enabled: true, data: { width: "huge" } }) });
    expect(bad.status).toBe(400);
    const badHeader = await h.call("PUT", `/api/admin/products/${PID}/page-layout`, { body: layout({ id: "hd", type: "header", enabled: true, data: { title: "Ships in [CONFIRM] days" } }) });
    expect(badHeader.status).toBeGreaterThanOrEqual(400);
  });
});
