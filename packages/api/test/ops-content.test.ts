import { describe, expect, it } from "vitest";
import { DEFAULT_MARQUEE } from "../src/content/schemas.ts";
import { harness } from "./ops-harness.ts";

const version = (h: ReturnType<typeof harness>) => (h.rows("SELECT content_version AS v FROM brands WHERE id = 1")[0].v as number);

describe("content blocks", () => {
  it("lists, reads defaults, saves, normalises, audits and bumps the version", async () => {
    const h = harness();
    const list = (await h.json("GET", "/api/admin/content")).body.blocks;
    expect(list.map((b: any) => b.key)).toEqual(["marquee", "announcement", "home_sections", "footer", "trust_strip", "policy_copy", "theme"]);
    const got = (await h.json("GET", "/api/admin/content/marquee")).body;
    expect(got).toMatchObject({ isDefault: true, value: DEFAULT_MARQUEE, invalidStored: false });
    const v0 = version(h);
    const saved = await h.json("PUT", "/api/admin/content/marquee", { body: { value: { items: ["FREE TRACKED SHIPPING", "12-MONTH WARRANTY"] } } });
    expect(saved.status).toBe(200);
    expect(saved.body.value).toMatchObject({ enabled: true, speedSeconds: 38, genuineSale: false });
    expect(saved.body.contentVersion).toBe(v0 + 1);
    expect(version(h)).toBe(v0 + 1);
    expect((await h.json("GET", "/api/admin/content/marquee")).body).toMatchObject({ isDefault: false, updatedBy: "owner@example.com" });
    const a = h.rows("SELECT * FROM audit_log WHERE action = 'content.save' AND entity_id = 'marquee'");
    expect(a).toHaveLength(1);
    expect(JSON.parse(a[0].diff_json).after.items).toHaveLength(2);
    expect((await h.json("GET", "/api/admin/content/nonsense")).status).toBe(404);
    expect((await h.json("PUT", "/api/admin/content/nonsense", { body: { value: {} } })).status).toBe(404);
  });

  it("validates against the schema and requires a value", async () => {
    const h = harness();
    const v0 = version(h);
    const bad = await h.json("PUT", "/api/admin/content/marquee", { body: { value: { items: "x" } } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe("invalid_input");
    expect((await h.json("PUT", "/api/admin/content/announcement", { body: { value: { enabled: true, text: "Hi", url: "javascript:alert(1)" } } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/content/marquee", { body: {} })).status).toBe(400);
    expect(version(h)).toBe(v0);
    expect(h.rows("SELECT * FROM content_blocks")).toHaveLength(0);
  });

  it("blocks SALE / % OFF marquee items unless genuineSale is true", async () => {
    const h = harness();
    for (const item of ["SALE", "20% OFF EVERYTHING", "Summer sale now on", "CLEARANCE"]) {
      const r = await h.json("PUT", "/api/admin/content/marquee", { body: { value: { items: ["A", item] } } });
      expect(r.status, item).toBe(400);
      expect(r.body.issues.join(" ")).toContain("genuineSale");
    }
    const ok = await h.json("PUT", "/api/admin/content/marquee", { body: { value: { items: ["SALE ENDS SUNDAY"], genuineSale: true } } });
    expect(ok.status).toBe(200);
    expect(ok.body.value.genuineSale).toBe(true);
  });

  it("rejects [CONFIRM and [TODO text anywhere in a block (422 with paths)", async () => {
    const h = harness();
    const r = await h.json("PUT", "/api/admin/content/policy_copy", {
      body: { value: { dispatch: "Dispatches in 1 day", deliveryFootnote: "*x", warranty: "[CONFIRM 12 months]", returns: "Faulty only", shipping: "Shipping included" } },
    });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ error: "unconfirmed_claims", problems: ["value.warranty"] });
    const t = await h.json("PUT", "/api/admin/content/marquee", { body: { value: { items: ["[todo something]"] } } });
    expect(t.status).toBe(422);
    expect(h.rows("SELECT * FROM content_blocks")).toHaveLength(0);
  });

  it("warns about home sections that point at missing or inactive products", async () => {
    const h = harness();
    const r = await h.json("PUT", "/api/admin/content/home_sections", {
      body: { value: { sections: [{ id: "feat", type: "product_row", data: { title: "Picks", source: "slugs", productSlugs: ["no-such-thing"] } }] } },
    });
    expect(r.status).toBe(200);
    expect(r.body.warnings.join(" ")).toContain("no-such-thing");
    const dup = await h.json("PUT", "/api/admin/content/home_sections", {
      body: { value: { sections: [{ id: "a", type: "trust_strip", data: {} }, { id: "a", type: "trust_strip", data: {} }] } },
    });
    expect(dup.status).toBe(400);
  });

  it("stores flat theme settings and resets a block to its default", async () => {
    const h = harness();
    expect((await h.json("PUT", "/api/admin/content/theme", { body: { value: { accent: "red", dense: true } } })).status).toBe(200);
    expect((await h.json("PUT", "/api/admin/content/theme", { body: { value: { nested: { a: 1 } } } })).status).toBe(400);
    const v0 = version(h);
    expect((await h.json("DELETE", "/api/admin/content/theme")).body.ok).toBe(true);
    expect(version(h)).toBe(v0 + 1);
    expect((await h.json("GET", "/api/admin/content/theme")).body.isDefault).toBe(true);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'content.reset'")).toHaveLength(1);
  });

  it("reports a stored value that no longer validates", async () => {
    const h = harness();
    h.db.raw.exec("INSERT INTO content_blocks (brand_id, key, value_json) VALUES (1, 'marquee', '{\"items\": 5}')");
    const g = (await h.json("GET", "/api/admin/content/marquee")).body;
    expect(g.invalidStored).toBe(true);
    expect(g.value).toMatchObject({ items: DEFAULT_MARQUEE.items });
  });
});

describe("pages", () => {
  const page = (over: Record<string, unknown> = {}) => ({ slug: "about", title: "About", bodyMd: "# About\n\nHello", published: true, ...over });

  it("creates, reads, lists, updates, deletes; bumps the version only for public changes", async () => {
    const h = harness();
    const v0 = version(h);
    const created = (await h.json("POST", "/api/admin/pages", { body: page() })).body.page;
    expect(created).toMatchObject({ slug: "about", kind: "page", published: true });
    expect(version(h)).toBe(v0 + 1);
    const draft = (await h.json("POST", "/api/admin/pages", { body: page({ slug: "draft-one", title: "Draft", published: false }) })).body.page;
    expect(version(h)).toBe(v0 + 1); // a draft is not public
    expect((await h.json("GET", `/api/admin/pages/${created.id}`)).body.page.bodyMd).toContain("Hello");
    const list = (await h.json("GET", "/api/admin/pages?limit=1")).body;
    expect(list.pages).toHaveLength(1);
    expect(list.pages[0]).not.toHaveProperty("bodyMd");
    expect(list.pages[0].bodyLength).toBeGreaterThan(0);
    expect((await h.json("GET", `/api/admin/pages?limit=1&cursor=${list.nextCursor}`)).body.pages[0].slug).toBe("draft-one");
    expect((await h.json("GET", "/api/admin/pages?published=0")).body.pages.map((p: any) => p.slug)).toEqual(["draft-one"]);
    const upd = await h.json("PUT", `/api/admin/pages/${draft.id}`, { body: { published: true, bodyMd: "Now live" } });
    expect(upd.body.changed.sort()).toEqual(["bodyMd", "published"]);
    expect(version(h)).toBe(v0 + 2);
    const noop = await h.json("PUT", `/api/admin/pages/${draft.id}`, { body: { title: "Draft" } });
    expect(noop.body.changed).toEqual([]);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'page.update'")).toHaveLength(1);
    expect((await h.json("DELETE", `/api/admin/pages/${draft.id}`)).body.ok).toBe(true);
    expect((await h.json("GET", `/api/admin/pages/${draft.id}`)).status).toBe(404);
    expect(version(h)).toBe(v0 + 3);
  });

  it("validates slug, uniqueness, kind and size", async () => {
    const h = harness();
    await h.json("POST", "/api/admin/pages", { body: page() });
    expect((await h.json("POST", "/api/admin/pages", { body: page() })).body.error).toBe("slug_taken");
    expect((await h.json("POST", "/api/admin/pages", { body: page({ slug: "Bad Slug!" }) })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/pages", { body: page({ slug: "p2", kind: "weird" }) })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/pages", { body: page({ slug: "p3", bodyMd: "x".repeat(200_001) }) })).status).toBe(400);
    const other = (await h.json("POST", "/api/admin/pages", { body: page({ slug: "other" }) })).body.page;
    expect((await h.json("PUT", `/api/admin/pages/${other.id}`, { body: { slug: "about" } })).body.error).toBe("slug_taken");
    expect((await h.json("PUT", "/api/admin/pages/nope", { body: { title: "x" } })).status).toBe(404);
    expect((await h.json("DELETE", "/api/admin/pages/nope")).status).toBe(404);
  });

  it("allows markers in a draft but never in a published page", async () => {
    const h = harness();
    expect((await h.json("POST", "/api/admin/pages", { body: page({ published: true, bodyMd: "Warranty [CONFIRM months]" }) })).status).toBe(422);
    const d = (await h.json("POST", "/api/admin/pages", { body: page({ published: false, bodyMd: "Warranty [CONFIRM months]" }) })).body.page;
    expect(d.published).toBe(false);
    const pub = await h.json("PUT", `/api/admin/pages/${d.id}`, { body: { published: true } });
    expect(pub.status).toBe(422);
    expect(pub.body.error).toBe("unconfirmed_claims");
    expect((await h.json("PUT", `/api/admin/pages/${d.id}`, { body: { published: true, bodyMd: "Warranty is 12 months" } })).status).toBe(200);
  });

  it("keeps the last 10 versions in the audit log and restores one (also after deletion)", async () => {
    const h = harness();
    const p = (await h.json("POST", "/api/admin/pages", { body: page({ bodyMd: "v0" }) })).body.page;
    for (let i = 1; i <= 12; i++) await h.json("PUT", `/api/admin/pages/${p.id}`, { body: { bodyMd: `v${i}` } });
    const versions = (await h.json("GET", `/api/admin/pages/${p.id}/versions`)).body.versions;
    expect(versions).toHaveLength(10);
    expect(versions[0].snapshot.bodyMd).toBe("v12");
    expect(versions[0].changed).toEqual(["bodyMd"]);
    expect(versions[9].snapshot.bodyMd).toBe("v3");
    const v5 = versions.find((v: any) => v.snapshot.bodyMd === "v5");
    const restored = await h.json("POST", `/api/admin/pages/${p.id}/restore`, { body: { versionId: v5.id } });
    expect(restored.body.page.bodyMd).toBe("v5");
    expect((await h.json("GET", `/api/admin/pages/${p.id}/versions`)).body.versions[0].action).toBe("page.restore");
    await h.json("DELETE", `/api/admin/pages/${p.id}`);
    expect((await h.json("GET", `/api/admin/pages/${p.id}`)).status).toBe(404);
    const back = await h.json("POST", `/api/admin/pages/${p.id}/restore`, { body: { versionId: v5.id } });
    expect(back.body.page).toMatchObject({ id: p.id, slug: "about", bodyMd: "v5" });
    expect((await h.json("POST", `/api/admin/pages/${p.id}/restore`, { body: { versionId: "aud_missing" } })).status).toBe(404);
  });

  it("imports many pages in one call; any problem applies nothing; upsert updates", async () => {
    const h = harness();
    const v0 = version(h);
    const res = await h.json("POST", "/api/admin/pages/import", {
      body: { pages: [page({ slug: "a", title: "A" }), page({ slug: "b", title: "B", kind: "policy" }), page({ slug: "c", title: "C", published: false })] },
    });
    expect(res.body).toEqual({ created: 3, updated: 0, skipped: [] });
    expect(version(h)).toBe(v0 + 1);
    expect(h.rows("SELECT kind FROM pages WHERE slug = 'b'")[0].kind).toBe("policy");
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'page.import'")).toHaveLength(1);

    const again = await h.json("POST", "/api/admin/pages/import", { body: { pages: [page({ slug: "a", title: "A2" }), page({ slug: "d", title: "D" })] } });
    expect(again.body).toEqual({ created: 1, updated: 0, skipped: ["a"] });
    const up = await h.json("POST", "/api/admin/pages/import", { body: { mode: "upsert", pages: [page({ slug: "a", title: "A2" })] } });
    expect(up.body).toEqual({ created: 0, updated: 1, skipped: [] });
    expect(h.rows("SELECT title FROM pages WHERE slug = 'a'")[0].title).toBe("A2");

    const before = h.rows("SELECT * FROM pages").length;
    const bad = await h.json("POST", "/api/admin/pages/import", { body: { pages: [page({ slug: "ok1" }), page({ slug: "ok1" }), page({ slug: "mark", bodyMd: "[TODO]" })] } });
    expect(bad.status).toBe(400);
    expect(bad.body.issues.join(" ")).toContain("appears twice");
    expect(bad.body.issues.join(" ")).toContain("[CONFIRM");
    expect((await h.json("POST", "/api/admin/pages/import", { body: { pages: [page({ slug: "BAD" })] } })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/pages/import", { body: { pages: [] } })).status).toBe(400);
    expect(h.rows("SELECT * FROM pages")).toHaveLength(before);
  });
});

describe("navigation", () => {
  it("saves menus in order, replaces only the menus given, validates urls, bumps the version", async () => {
    const h = harness();
    const v0 = version(h);
    const saved = (
      await h.json("PUT", "/api/admin/navigation", {
        body: { header: [{ label: "Shop", url: "/collections/all" }, { label: "Contact", url: "/contact" }], footer: [{ label: "Email", url: "mailto:hi@example.com" }] },
      })
    ).body;
    expect(saved.header.map((i: any) => i.label)).toEqual(["Shop", "Contact"]);
    expect(saved.footer).toHaveLength(1);
    expect(saved.contentVersion).toBe(v0 + 1);
    const reordered = (await h.json("PUT", "/api/admin/navigation", { body: { header: [{ label: "Contact", url: "/contact" }, { label: "Shop", url: "/collections/all" }] } })).body;
    expect(reordered.header.map((i: any) => i.label)).toEqual(["Contact", "Shop"]);
    expect(reordered.footer).toHaveLength(1); // untouched
    expect((await h.json("GET", "/api/admin/navigation")).body.header[0].label).toBe("Contact");
    expect((await h.json("PUT", "/api/admin/navigation", { body: { header: [{ label: "x", url: "javascript:alert(1)" }] } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/navigation", { body: { header: [{ label: "", url: "/x" }] } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/navigation", { body: { header: Array.from({ length: 13 }, (_, i) => ({ label: `L${i}`, url: "/x" })) } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/navigation", { body: { header: [{ label: "[CONFIRM x]", url: "/x" }] } })).status).toBe(422);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'navigation.save'")).toHaveLength(2);
  });
});
