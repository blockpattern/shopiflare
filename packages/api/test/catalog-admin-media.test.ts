import { beforeEach, describe, expect, it } from "vitest";
import { type Harness, fileBytes, harness, upload } from "./catalog-admin-helpers.ts";

let h: Harness;
beforeEach(() => {
  h = harness();
});

const post = (hh: Harness, type: string, bytes: Uint8Array, query = "", extra: Record<string, string> = {}) =>
  hh.call("POST", `/api/admin/media${query}`, { headers: { "content-type": type, "x-shopiflare": "1", "content-length": String(bytes.byteLength), ...extra }, raw: bytes });

describe("POST /media", () => {
  it("stores the file in R2 and an index row; key is media/YYYY/MM/<uuid>.<ext>; no version bump", async () => {
    const before = h.version();
    const a = await upload(h, "webp", "?name=C%3A%5Cphotos%5Cfront.jpg&width=800&height=600&alt=Front%20view");
    expect(a.r2Key).toMatch(/^media\/\d{4}\/\d{2}\/[0-9a-f-]{36}\.webp$/);
    expect(a).toMatchObject({ kind: "image", contentType: "image/webp", bytes: 64, width: 800, height: 600, altText: "Front view", originalName: "front.jpg", uploadedBy: "owner@example.com", usedBy: 0 });
    expect(a.url).toBe(`/media/${a.r2Key}`);
    expect(h.bucket.objects.get(a.r2Key)?.contentType).toBe("image/webp");
    expect(h.db.count("media_assets")).toBe(1);
    expect(h.version()).toBe(before);
    expect(h.audit("media.upload")).toHaveLength(1);
  });

  it("uses <group>-<width> keys for width variants and refuses a repeated variant", async () => {
    const group = "11111111-2222-3333-4444-555555555555";
    const a = await upload(h, "webp", `?group=${group}&width=640`);
    expect(a.r2Key).toMatch(new RegExp(`^media/\\d{4}/\\d{2}/${group}-640\\.webp$`));
    const dup = await post(h, "image/webp", fileBytes("webp"), `?group=${group}&width=640`);
    expect(dup.status).toBe(409);
    expect((await post(h, "image/webp", fileBytes("webp"), "?group=not-a-uuid")).status).toBe(400);
  });

  it("uses MEDIA_BASE_URL for the public url when set", async () => {
    h.env.MEDIA_BASE_URL = "https://cdn.example.test/";
    const a = await upload(h, "png");
    expect(a.url).toBe(`https://cdn.example.test/${a.r2Key}`);
  });

  it("accepts the whitelisted types and rejects others", async () => {
    for (const t of ["webp", "jpeg", "png", "avif"] as const) expect((await upload(h, t)).kind).toBe("image");
    expect((await upload(h, "mp4")).kind).toBe("video");
    for (const bad of ["image/gif", "image/svg+xml", "text/html", "application/pdf", "application/octet-stream", ""]) {
      const r = await post(h, bad, fileBytes("webp"));
      expect(r.status, bad).toBe(415);
    }
  });

  it("checks magic bytes against the declared type", async () => {
    const r = await post(h, "image/webp", fileBytes("png"));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("content_mismatch");
    expect((await post(h, "video/mp4", new TextEncoder().encode("<html><script>alert(1)</script></html>"))).body.error).toBe("content_mismatch");
    expect(h.bucket.objects.size).toBe(0);
  });

  it("enforces size caps from Content-Length (images 5 MB, video 50 MB) before reading the body", async () => {
    const tooBigImage = await h.call("POST", "/api/admin/media", { headers: { "content-type": "image/webp", "x-shopiflare": "1", "content-length": String(5 * 1024 * 1024 + 1) }, raw: fileBytes("webp") });
    expect(tooBigImage.status).toBe(413);
    expect(tooBigImage.body).toMatchObject({ error: "too_large", maxBytes: 5 * 1024 * 1024 });
    const tooBigVideo = await h.call("POST", "/api/admin/media", { headers: { "content-type": "video/mp4", "x-shopiflare": "1", "content-length": String(50 * 1024 * 1024 + 1) }, raw: fileBytes("mp4") });
    expect(tooBigVideo.status).toBe(413);
    // Just under the video cap is accepted by the size check (a 6 MB video is fine; the same size as an image is not).
    const big = new Uint8Array(6 * 1024 * 1024);
    big.set(fileBytes("mp4"));
    expect((await post(h, "video/mp4", big)).status).toBe(200);
    const bigImage = new Uint8Array(6 * 1024 * 1024);
    bigImage.set(fileBytes("webp"));
    expect((await post(h, "image/webp", bigImage)).status).toBe(413);
  });

  it("needs the X-Shopiflare header, a body, and answers 503 media_not_configured without R2", async () => {
    const noHeader = await h.call("POST", "/api/admin/media", { headers: { "content-type": "image/webp", "content-length": "64", "x-no-xhr": "1" }, raw: fileBytes("webp") });
    expect(noHeader.status).toBe(400);
    expect(noHeader.body.error).toBe("xhr_required");
    expect((await post(h, "image/webp", new Uint8Array(0))).status).toBe(411);
    const unbound = harness({ media: false });
    const r = await post(unbound, "image/webp", fileBytes("webp"));
    expect(r.status).toBe(503);
    expect(r.body.error).toBe("media_not_configured");
    expect(unbound.db.count("media_assets")).toBe(0);
  });

  it("rolls the R2 object back when the index insert fails", async () => {
    h.db.raw.exec("CREATE TRIGGER fail_media BEFORE INSERT ON media_assets BEGIN SELECT RAISE(ABORT, 'boom'); END");
    await expect(post(h, "image/webp", fileBytes("webp"))).resolves.toMatchObject({ status: 500 });
    expect(h.bucket.objects.size).toBe(0);
  });
});

describe("media library", () => {
  it("lists newest first with filters and a keyset cursor", async () => {
    const a = await upload(h, "webp", "?name=alpha.webp&alt=Red%20car");
    const b = await upload(h, "jpeg", "?name=beta.jpg");
    const c = await upload(h, "mp4", "?name=clip.mp4");
    const p1 = (await h.call("GET", "/api/admin/media?limit=2")).body;
    expect(p1.items.map((i: any) => i.id)).toEqual([c.id, b.id]);
    const p2 = (await h.call("GET", `/api/admin/media?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`)).body;
    expect(p2.items.map((i: any) => i.id)).toEqual([a.id]);
    expect(p2.nextCursor).toBeNull();
    expect((await h.call("GET", "/api/admin/media?kind=video")).body.items.map((i: any) => i.id)).toEqual([c.id]);
    expect((await h.call("GET", "/api/admin/media?q=RED")).body.items.map((i: any) => i.id)).toEqual([a.id]);
    expect((await h.call("GET", "/api/admin/media?q=beta")).body.items.map((i: any) => i.id)).toEqual([b.id]);
    expect((await h.call("GET", "/api/admin/media?kind=gif")).status).toBe(400);
    expect((await h.call("GET", "/api/admin/media?limit=0")).status).toBe(400);
  });

  it("updates alt text and counts usage across products, collections, logo and content", async () => {
    const a = await upload(h, "webp");
    expect((await h.call("PATCH", `/api/admin/media/${a.id}`, { body: { alt: "A new alt" } })).body.altText).toBe("A new alt");
    expect((await h.call("PATCH", `/api/admin/media/${a.id}`, { body: {} })).status).toBe(400);
    expect((await h.call("PATCH", "/api/admin/media/nope", { body: { alt: "x" } })).status).toBe(404);
    expect(h.audit("media.alt")).toHaveLength(1);

    expect((await h.call("GET", `/api/admin/media/${a.id}/usage`)).body.items).toEqual([]);
    await h.call("POST", "/api/admin/products/prd_go_max/media", { body: { r2Key: a.r2Key, altText: "Hero" } });
    await h.call("PATCH", "/api/admin/collections/col_handhelds", { body: { imageR2Key: a.r2Key } });
    h.db.raw.exec(`UPDATE brands SET logo_r2_key = '${a.r2Key}' WHERE id = 1`);
    h.db.raw.exec(`INSERT INTO content_blocks (brand_id, key, value_json) VALUES (1, 'home_sections', '{"hero":"${a.r2Key}"}')`);
    const usage = (await h.call("GET", `/api/admin/media/${a.id}/usage`)).body.items;
    expect(usage.map((u: any) => u.type).sort()).toEqual(["brand", "collection", "content", "product"]);
    const listed = (await h.call("GET", "/api/admin/media")).body.items[0];
    expect(listed.usedBy).toBe(4);
    expect((await h.call("GET", "/api/admin/media/nope/usage")).status).toBe(404);
  });

  it("counts a file used in a product or category page layout, so it cannot be deleted from under the page", async () => {
    const v = await upload(h, "mp4");
    h.db.raw.exec(`UPDATE products SET page_layout_json = '{"sections":[{"id":"f","type":"feature","enabled":true,"data":{"videoFile":{"r2Key":"${v.r2Key}"}}}]}' WHERE id = 'prd_go_max'`);
    h.db.raw.exec(`UPDATE collections SET page_layout_json = '{"sections":[{"id":"f","type":"feature","enabled":true,"data":{"videoFile":{"r2Key":"${v.r2Key}"}}}]}' WHERE id = 'col_handhelds'`);
    const usage = (await h.call("GET", `/api/admin/media/${v.id}/usage`)).body.items;
    expect(usage.map((u: any) => `${u.type}:${u.id}`).sort()).toEqual(["collection:col_handhelds", "product:prd_go_max"]);
    expect(usage[0].title).toMatch(/page layout/);
    expect((await h.call("DELETE", `/api/admin/media/${v.id}`)).status).toBe(409);
  });

  it("deletes only unused assets (refusal lists the usage) and removes the R2 object", async () => {
    const used = await upload(h, "webp");
    const free = await upload(h, "png");
    await h.call("POST", "/api/admin/products/prd_go_max/media", { body: { r2Key: used.r2Key, altText: "Hero" } });
    const refused = await h.call("DELETE", `/api/admin/media/${used.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: "in_use", usage: [{ type: "product", id: "prd_go_max" }] });
    expect(h.bucket.objects.has(used.r2Key)).toBe(true);
    const ok = await h.call("DELETE", `/api/admin/media/${free.id}`, { as: "staff" });
    expect(ok.body).toEqual({ ok: true, r2Deleted: true });
    expect(h.bucket.objects.has(free.r2Key)).toBe(false);
    expect(h.db.count("media_assets")).toBe(1);
    expect(h.audit("media.delete")).toHaveLength(1);
    expect((await h.call("DELETE", `/api/admin/media/${free.id}`)).status).toBe(404);
  });

  it("still deletes the row when the R2 delete fails (and says so)", async () => {
    const a = await upload(h, "webp");
    h.bucket.failDelete = true;
    expect((await h.call("DELETE", `/api/admin/media/${a.id}`)).body).toEqual({ ok: true, r2Deleted: false });
    expect(h.db.count("media_assets")).toBe(0);
  });
});

describe("product media", () => {
  it("links library assets, https images and YouTube videos; alt text required; orders; cap; variant link", async () => {
    const img = await upload(h, "webp");
    const vid = await upload(h, "mp4");
    const before = h.version();
    const a = (await h.call("POST", "/api/admin/products/prd_go_max/media", { as: "staff", body: { r2Key: img.r2Key, altText: "Front", variantId: "var_go_max" } })).body;
    expect(a).toMatchObject({ kind: "image", r2Key: img.r2Key, altText: "Front", sortOrder: 0, variantId: "var_go_max", url: `/media/${img.r2Key}` });
    const b = (await h.call("POST", "/api/admin/products/prd_go_max/media", { body: { r2Key: vid.r2Key, altText: "Demo clip" } })).body;
    expect(b).toMatchObject({ kind: "video_r2", sortOrder: 1 });
    const yt = (await h.call("POST", "/api/admin/products/prd_go_max/media", { body: { youtube: "https://youtu.be/dQw4w9WgXcQ?t=5", altText: "Review" } })).body;
    expect(yt).toMatchObject({ kind: "video_youtube", youtubeId: "dQw4w9WgXcQ", externalUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", url: null });
    const ext = (await h.call("POST", "/api/admin/products/prd_go_max/media", { body: { externalUrl: "https://example.com/p.jpg", altText: "External" } })).body;
    expect(ext).toMatchObject({ kind: "image", externalUrl: "https://example.com/p.jpg" });
    expect(h.version()).toBe(before + 4);

    const bad = (body: unknown) => h.call("POST", "/api/admin/products/prd_go_max/media", { body });
    expect((await bad({ r2Key: img.r2Key })).status).toBe(400); // alt required
    expect((await bad({ r2Key: img.r2Key, altText: "  " })).status).toBe(400);
    expect((await bad({ altText: "x" })).body.error).toBe("invalid_input"); // no source
    expect((await bad({ r2Key: img.r2Key, youtube: "dQw4w9WgXcQ", altText: "x" })).body.error).toBe("invalid_input"); // two sources
    expect((await bad({ r2Key: "media/2026/01/ghost.webp", altText: "x" })).body.error).toBe("asset_not_found");
    expect((await bad({ youtube: "https://example.com/watch", altText: "x" })).body.error).toBe("invalid_youtube");
    expect((await bad({ externalUrl: "http://insecure.example/p.jpg", altText: "x" })).status).toBe(400);
    expect((await bad({ r2Key: img.r2Key, altText: "x", variantId: "var_go_ultra" })).body.error).toBe("variant_not_in_product");
    expect((await bad({ r2Key: img.r2Key, kind: "video_r2", altText: "x" })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/nope/media", { body: { r2Key: img.r2Key, altText: "x" } })).status).toBe(404);
    expect(h.audit("product_media.add")).toHaveLength(4);

    // update, reorder, delete
    expect((await h.call("PATCH", `/api/admin/products/prd_go_max/media/${a.id}`, { body: { altText: "Front view", variantId: null } })).body).toMatchObject({ altText: "Front view", variantId: null });
    expect((await h.call("PATCH", `/api/admin/products/prd_go_max/media/${a.id}`, { body: { altText: "" } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/media/reorder", { body: { ids: [ext.id, yt.id, b.id, a.id] } })).body).toEqual({ ok: true });
    const editor = (await h.call("GET", "/api/admin/products/prd_go_max")).body;
    expect(editor.media.map((m: any) => m.id)).toEqual([ext.id, yt.id, b.id, a.id]);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/media/reorder", { body: { ids: [a.id] } })).status).toBe(400);
    expect((await h.call("DELETE", `/api/admin/products/prd_go_max/media/${a.id}`)).body).toEqual({ ok: true });
    expect(h.db.count("media_assets")).toBe(2); // the library asset is untouched
    expect((await h.call("DELETE", `/api/admin/products/prd_go_max/media/${a.id}`)).status).toBe(404);
    expect((await h.call("DELETE", `/api/admin/products/prd_go_ultra/media/${b.id}`)).status).toBe(404); // another product's media
  });

  it("stores a video thumbnail (poster): library image only, uploaded video only, replaceable, clearable", async () => {
    const img = await upload(h, "webp");
    const img2 = await upload(h, "webp");
    const vid = await upload(h, "mp4");
    const add = (body: unknown) => h.call("POST", "/api/admin/products/prd_go_max/media", { body });
    const v = (await add({ r2Key: vid.r2Key, altText: "Demo", posterR2Key: img.r2Key })).body;
    expect(v).toMatchObject({ kind: "video_r2", posterR2Key: img.r2Key, posterUrl: `/media/${img.r2Key}` });
    const plain = (await add({ r2Key: vid.r2Key, altText: "No poster" })).body;
    expect(plain).toMatchObject({ posterR2Key: null, posterUrl: null });
    expect((await add({ r2Key: img.r2Key, altText: "x", posterR2Key: img2.r2Key })).status).toBe(400); // an image cannot have a poster
    expect((await add({ r2Key: vid.r2Key, altText: "x", posterR2Key: vid.r2Key })).body.error).toBe("asset_wrong_kind"); // poster must be an image
    expect((await add({ r2Key: vid.r2Key, altText: "x", posterR2Key: "media/2026/01/ghost.webp" })).body.error).toBe("asset_not_found");
    const patch = (id: string, body: unknown) => h.call("PATCH", `/api/admin/products/prd_go_max/media/${id}`, { body });
    expect((await patch(plain.id, { posterR2Key: img2.r2Key })).body).toMatchObject({ posterR2Key: img2.r2Key, altText: "No poster" });
    expect((await patch(plain.id, { altText: "Renamed" })).body).toMatchObject({ posterR2Key: img2.r2Key, altText: "Renamed" }); // untouched when omitted
    expect((await patch(plain.id, { posterR2Key: null })).body).toMatchObject({ posterR2Key: null });
    expect((await patch(plain.id, { posterR2Key: vid.r2Key })).body.error).toBe("asset_wrong_kind");
    const editor = (await h.call("GET", "/api/admin/products/prd_go_max")).body;
    expect(editor.media.find((m: any) => m.id === v.id)).toMatchObject({ posterR2Key: img.r2Key, posterUrl: `/media/${img.r2Key}` });
    // an image tile cannot be given a poster
    const pic = (await add({ r2Key: img.r2Key, altText: "Pic" })).body;
    expect((await patch(pic.id, { posterR2Key: img2.r2Key })).status).toBe(400);
    // the poster counts as a use of the library image
    const assets = (await h.call("GET", "/api/admin/media")).body;
    const used = (assets.items ?? assets).find((a: any) => a.r2Key === img.r2Key);
    expect(used.usedBy).toBeGreaterThanOrEqual(2);
  });

  it("caps media per product at 30 and refuses marker alt text on a live product", async () => {
    for (let i = 0; i < 30; i++) h.db.raw.exec(`INSERT INTO product_media (id, brand_id, product_id, kind, external_url, alt_text, sort_order) VALUES ('m${i}', 1, 'prd_go_max', 'image', 'https://e.test/${i}.jpg', 'a', ${i})`);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/media", { body: { externalUrl: "https://e.test/x.jpg", altText: "x" } })).body.error).toBe("too_many_media");
    h.db.raw.exec("UPDATE products SET status = 'active' WHERE id = 'prd_go_ultra'");
    expect((await h.call("POST", "/api/admin/products/prd_go_ultra/media", { body: { externalUrl: "https://e.test/x.jpg", altText: "[CONFIRM: what is this]" } })).status).toBe(422);
  });
});

describe("product content", () => {
  it("adds, sanitises, updates, reorders and deletes FAQ / in the box / accordion items", async () => {
    const add = (body: unknown) => h.call("POST", "/api/admin/products/prd_go_max/content", { body });
    const q1 = (await add({ kind: "faq", title: "Does it ship fast?", bodyHtml: '<p onclick="x()">Yes <a href="javascript:alert(1)">click</a> <b>bold</b></p><script>bad()</script>' })).body;
    expect(q1.bodyHtml).toBe("<p>Yes click <b>bold</b></p>");
    const q2 = (await add({ kind: "faq", title: "Second", bodyHtml: "<p>2</p>" })).body;
    const box = (await add({ kind: "in_box", title: "Handheld", bodyHtml: "<p>1x</p>" })).body;
    expect(q2.sortOrder).toBe(1);
    expect(box.sortOrder).toBe(0); // order is per kind
    expect((await add({ kind: "feature", title: "x", bodyHtml: "" })).status).toBe(400);
    expect((await add({ kind: "faq", title: "", bodyHtml: "" })).status).toBe(400);
    expect((await h.call("PATCH", `/api/admin/products/prd_go_max/content/${q1.id}`, { body: { title: "Renamed" } })).body).toMatchObject({ title: "Renamed", bodyHtml: "<p>Yes click <b>bold</b></p>" });
    expect((await h.call("POST", "/api/admin/products/prd_go_max/content/reorder", { body: { kind: "faq", ids: [q2.id, q1.id] } })).body).toEqual({ ok: true });
    expect((await h.call("POST", "/api/admin/products/prd_go_max/content/reorder", { body: { kind: "faq", ids: [q2.id] } })).status).toBe(400);
    expect((await h.call("POST", "/api/admin/products/prd_go_max/content/reorder", { body: { kind: "faq", ids: [q2.id, box.id] } })).status).toBe(400);
    const editor = (await h.call("GET", "/api/admin/products/prd_go_max")).body;
    expect(editor.content.faq.map((c: any) => c.id)).toEqual([q2.id, q1.id]);
    expect(editor.content.inBox).toHaveLength(1);
    expect((await h.call("DELETE", `/api/admin/products/prd_go_max/content/${q2.id}`)).body).toEqual({ ok: true });
    expect((await h.call("DELETE", `/api/admin/products/prd_go_max/content/${q2.id}`)).status).toBe(404);
    expect(h.audit("product_content.add")).toHaveLength(3);
  });

  it("allows [CONFIRM in drafts but not on a live product, and caps items per kind", async () => {
    expect((await h.call("POST", "/api/admin/products/prd_go_max/content", { body: { kind: "faq", title: "Q", bodyHtml: "<p>[CONFIRM: answer]</p>" } })).status).toBe(200);
    h.db.raw.exec("UPDATE products SET status = 'active' WHERE id = 'prd_go_ultra'");
    expect((await h.call("POST", "/api/admin/products/prd_go_ultra/content", { body: { kind: "faq", title: "Q", bodyHtml: "<p>[TODO]</p>" } })).body.error).toBe("contains_unconfirmed_claims");
    for (let i = 0; i < 20; i++) h.db.raw.exec(`INSERT INTO product_content (id, brand_id, product_id, kind, title, body_html, sort_order) VALUES ('c${i}', 1, 'prd_go_max_case', 'accordion', 't', 'b', ${i})`);
    expect((await h.call("POST", "/api/admin/products/prd_go_max_case/content", { body: { kind: "accordion", title: "t", bodyHtml: "b" } })).body.error).toBe("too_many_items");
  });
});

describe("collections", () => {
  it("lists with product counts in order, creates with generated slug, updates, and bumps the version", async () => {
    const list = (await h.call("GET", "/api/admin/collections")).body;
    expect(list.items.map((c: any) => [c.id, c.productCount])).toEqual([["col_handhelds", 2], ["col_loot", 1]]);
    const before = h.version();
    const c = (await h.call("POST", "/api/admin/collections", { as: "staff", body: { title: "Retro Gear!", descriptionHtml: "<p>Hi</p><iframe src=x></iframe>" } })).body;
    expect(c).toMatchObject({ slug: "retro-gear", sortOrder: 3, active: true, productCount: 0, descriptionHtml: "<p>Hi</p>" });
    expect((await h.call("POST", "/api/admin/collections", { body: { title: "Retro Gear" } })).body.slug).toBe("retro-gear-2");
    expect((await h.call("POST", "/api/admin/collections", { body: { title: "X", slug: "retro-gear" } })).body.error).toBe("slug_taken");
    expect(h.version()).toBe(before + 2);
    const u = (await h.call("PATCH", `/api/admin/collections/${c.id}`, { body: { title: "Retro", slug: "retro", active: false } })).body;
    expect(u).toMatchObject({ title: "Retro", slug: "retro", active: false });
    expect((await h.call("PATCH", `/api/admin/collections/${c.id}`, { body: { slug: "handhelds" } })).body.error).toBe("slug_taken");
    expect((await h.call("PATCH", `/api/admin/collections/${c.id}`, { body: { imageR2Key: "media/ghost.webp" } })).body.error).toBe("asset_not_found");
    expect((await h.call("GET", `/api/admin/collections/${c.id}`)).body.id).toBe(c.id);
    expect((await h.call("GET", "/api/admin/collections/nope")).status).toBe(404);
    expect(h.audit("collection.create")).toHaveLength(2);
  });

  it("sets an image from the library, refuses a video, reorders, and deletes only empty collections", async () => {
    const img = await upload(h, "webp");
    const vid = await upload(h, "mp4");
    expect((await h.call("PATCH", "/api/admin/collections/col_handhelds", { body: { imageR2Key: img.r2Key } })).body).toMatchObject({ imageR2Key: img.r2Key, imageUrl: `/media/${img.r2Key}` });
    expect((await h.call("PATCH", "/api/admin/collections/col_handhelds", { body: { imageR2Key: vid.r2Key } })).body.error).toBe("asset_wrong_kind");
    expect((await h.call("PATCH", "/api/admin/collections/col_handhelds", { body: { imageR2Key: null } })).body.imageR2Key).toBeNull();
    expect((await h.call("POST", "/api/admin/collections/reorder", { body: { ids: ["col_loot", "col_handhelds"] } })).body).toEqual({ ok: true });
    expect((await h.call("GET", "/api/admin/collections")).body.items.map((c: any) => c.id)).toEqual(["col_loot", "col_handhelds"]);
    expect((await h.call("POST", "/api/admin/collections/reorder", { body: { ids: ["col_loot"] } })).status).toBe(400);
    expect((await h.call("DELETE", "/api/admin/collections/col_handhelds")).body.error).toBe("in_use");
    const empty = (await h.call("POST", "/api/admin/collections", { body: { title: "Temp" } })).body.id;
    expect((await h.call("DELETE", `/api/admin/collections/${empty}`)).body).toEqual({ ok: true });
    expect((await h.call("DELETE", `/api/admin/collections/${empty}`)).status).toBe(404);
    expect((await h.call("POST", "/api/admin/collections", { body: { title: "[CONFIRM: name]" } })).status).toBe(422);
  });

  it("pages with a keyset cursor", async () => {
    const p1 = (await h.call("GET", "/api/admin/collections?limit=1")).body;
    expect(p1.items).toHaveLength(1);
    const p2 = (await h.call("GET", `/api/admin/collections?limit=1&cursor=${encodeURIComponent(p1.nextCursor)}`)).body;
    expect(p2.items.map((c: any) => c.id)).toEqual(["col_loot"]);
    expect(p2.nextCursor).toBeNull();
  });
});
