import { beforeEach, describe, expect, it, vi } from "vitest";
import bold from "../../themes/themes/bold/index.ts";
import clean from "../../themes/themes/clean/index.ts";
import warm from "../../themes/themes/warm/index.ts";
import { renderFixture } from "@shopiflare/shared";
import type { Theme } from "@shopiflare/shared";
import { handleAdmin } from "../src/admin/routes.ts";
import { checkOrders, exportOrders as dsersExport, orderSummary } from "../src/dsers/orders.ts";
import { listDsersVariants } from "../src/dsers/products.ts";
import type { Env } from "../src/env.ts";
import { handlePublicApi } from "../src/public/api.ts";
import { resetContentVersionCache } from "../src/public/cache.ts";
import { createCheckoutSession } from "../src/services/checkout.ts";
import { getDashboard } from "../src/services/dashboard.ts";
import { flushOutbox } from "../src/services/email.ts";
import { exportOrders } from "../src/services/exports.ts";
import { attachment, downloadFile } from "../src/services/order-files.ts";
import { MAX_FILE_BYTES, PART_BYTES, fileType, filesBucket } from "../src/services/product-files.ts";
import { resetStoreBaseMemo } from "../src/services/storefront-context.ts";
import { handleSite, renderPreview } from "../src/storefront/routes.ts";
import { createThemeRegistry } from "../src/storefront/themes.ts";
import { DEFAULT_HANDLERS, handleStripeWebhook } from "../src/stripe/webhook.ts";
import { ShimD1 } from "./d1-shim.ts";
import { FakeR2 } from "./fake-r2.ts";

// Digital products from upload to download, through the real routes, the real webhook (signed) and real SQL.

const SECRET = "whsec_test_files";
const ADMIN = "admin.example.test";
const SHOP = "https://shop.test";
const DAY = 86_400_000;

let db: ShimD1;
let env: Env;
let r2: FakeR2;
let evt = 0;

const rows = (sql: string, ...p: (string | number)[]): any[] => db.raw.prepare(sql).all(...p) as any[];
const row = (sql: string, ...p: (string | number)[]): any => rows(sql, ...p)[0];

async function admin(method: string, path: string, body?: unknown, as: "owner" | "staff" = "owner"): Promise<{ status: number; body: any }> {
  env.DEV_ADMIN_EMAIL = `${as}@example.com`;
  const headers = new Headers({ "x-shopiflare": "1" });
  const init: RequestInit = { method, headers };
  if (body instanceof Uint8Array) {
    headers.set("content-length", String(body.byteLength));
    init.body = body as BodyInit;
  } else if (body !== undefined) {
    headers.set("content-type", "application/json");
    init.body = JSON.stringify(body);
  }
  const res = await handleAdmin(new Request(`https://${ADMIN}/api/admin${path}`, init), env, {});
  return { status: res.status, body: await res.json() };
}

/** Uploads like the browser does: start, every part, complete. */
async function upload(productId: string, name: string, content: string | Uint8Array, extra: Record<string, unknown> = {}, as: "owner" | "staff" = "owner"): Promise<any> {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const start = await admin("POST", `/products/${productId}/files`, { name, sizeBytes: bytes.byteLength, ...extra }, as);
  if (start.status !== 200) return start;
  const parts = [];
  for (let n = 1; n <= start.body.parts; n++) {
    const part = await admin("PUT", `/product-files/${start.body.id}/parts/${n}`, bytes.slice((n - 1) * start.body.partBytes, n * start.body.partBytes), as);
    if (part.status !== 200) return part;
    parts.push(part.body);
  }
  return admin("POST", `/product-files/${start.body.id}/complete`, { parts }, as);
}

const DIGITAL = { variant: "var_dig", price: 1500 };
const POSTED = { variant: "var_box", price: 5000 };
type Line = { variant: string; price: number };

async function webhook(type: string, object: Record<string, unknown>, id = `evt_${++evt}`): Promise<Response> {
  const body = JSON.stringify({ id, type, data: { object } });
  const now = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${now}.${body}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  return handleStripeWebhook(new Request(`${SHOP}/api/stripe/webhook`, { method: "POST", body, headers: { "Stripe-Signature": `t=${now},v1=${sig}` } }), env, DEFAULT_HANDLERS, now);
}

const session = (id: string, lines: Line[], over: Record<string, unknown> = {}): Record<string, unknown> => {
  const total = lines.reduce((n, l) => n + l.price, 0);
  return {
    id, payment_status: "paid", payment_intent: `pi_${id}`, currency: "aud", amount_subtotal: total, amount_total: total,
    metadata: { brand_id: "1", cart_v: "1", ...Object.fromEntries(lines.map((l, i) => [`l${i + 1}`, `${l.variant}:1:${l.price}`])) },
    customer_details: { email: "bea@example.com", name: "Bea Buyer", phone: null, address: { country: "AU", postal_code: "2000", line1: "1 Card St", city: "Sydney" } },
    ...over,
  };
};
const POSTAL = { collected_information: { shipping_details: { name: "Bea Buyer", address: { line1: "1 St", city: "Sydney", state: "NSW", postal_code: "2000", country: "AU" } } } };

async function buy(id: string, lines: Line[] = [DIGITAL], over: Record<string, unknown> = {}): Promise<any> {
  const res = await webhook("checkout.session.completed", session(id, lines, over));
  expect(res.status).toBe(200);
  return row("SELECT * FROM orders WHERE stripe_session_id = ?", id);
}
const filesOf = (orderId: string): any[] => rows("SELECT * FROM order_files WHERE order_id = ? ORDER BY rowid", orderId);

const registry = (theme: Theme) => createThemeRegistry({ theme });
async function site(path: string, init: RequestInit = {}, theme: Theme = clean): Promise<Response> {
  resetStoreBaseMemo(env);
  resetContentVersionCache();
  return (await handleSite(new Request(`${SHOP}${path}`, init), env, { themes: registry(theme), cache: undefined, waitUntil: () => {}, visitorCountry: "AU" }))!;
}
const linkOf = (order: any, file = filesOf(order.id)[0]): string => `/order/${order.public_token}/files/${file.token}`;
const used = (orderId: string): number => filesOf(orderId)[0].used;

beforeEach(async () => {
  vi.useRealTimers();
  db = new ShimD1();
  r2 = new FakeR2();
  env = { DB: db as unknown as D1Database, ASSETS: {} as Fetcher, MEDIA: r2 as unknown as R2Bucket, STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_SECRET_KEY: "sk_test_fake", ADMIN_HOSTNAME: ADMIN, ENVIRONMENT: "development", DEV_ADMIN_EMAIL: "owner@example.com" };
  db.raw.exec(`
    INSERT INTO staff (brand_id, email, role) VALUES (1, 'owner@example.com', 'owner'), (1, 'staff@example.com', 'staff');
    INSERT INTO products (id, brand_id, slug, title, description_html, delivery_note, status, requires_shipping) VALUES
      ('prd_dig', 1, 'guide', 'The Guide', '<p>A guide.</p>', 'DELIVERY-NOTE', 'active', 0), ('prd_box', 1, 'box', 'The Box', '<p>A box.</p>', NULL, 'active', 1);
    INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, in_stock) VALUES ('var_dig', 1, 'prd_dig', 'DIG', 'Default', 1000, 1), ('var_box', 1, 'prd_box', 'BOX', 'Default', 3000, 1);
    INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES ('var_dig', 1, 'AUD', 1500, 'auto'), ('var_dig', 1, 'USD', 1000, 'auto'), ('var_box', 1, 'AUD', 5000, 'auto'), ('var_box', 1, 'USD', 3000, 'auto');
  `);
  const sup = row("SELECT id FROM suppliers WHERE kind = 'dsers' LIMIT 1").id;
  db.raw.prepare("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_sku, unit_cost_usd_minor) VALUES ('src_box', 1, 'var_box', ?, 'SB', 100)").run(sup);
  expect((await upload("prd_dig", "Guide.pdf", "hello, this is the guide")).status).toBe(200);
});

describe("uploading", () => {
  it("keeps files under a private prefix that /media never serves, and never tells the browser the key", async () => {
    const f = row("SELECT * FROM product_files");
    expect(f).toMatchObject({ state: "ready", name: "Guide.pdf", size_bytes: 24, upload_id: null, variant_id: null });
    expect(f.r2_key).toMatch(/^files\/[0-9a-f]{48}\//);
    expect(r2.objects.has(f.r2_key)).toBe(true);
    for (const path of [`/media/${f.r2_key}`, `/media/media/../${f.r2_key}`, `/media/${encodeURIComponent(f.r2_key)}`]) {
      expect((await handlePublicApi(new Request(`${SHOP}${path}`), env, { waitUntil: () => {}, visitorCountry: null }))?.status ?? 404, path).toBe(404);
    }
    const list = await admin("GET", "/products/prd_dig/files");
    expect(JSON.stringify(list.body)).not.toContain(f.r2_key);
    expect(list.body).toMatchObject({ files: [{ name: "Guide.pdf", type: "PDF", sizeBytes: 24, sold: 0 }], storage: { ready: true } });
  });

  it("takes a big file in parts of one size and puts it together", async () => {
    const big = new Uint8Array(PART_BYTES * 2 + 5).fill(7);
    big[PART_BYTES] = 1;
    big[big.length - 1] = 9;
    const res = await upload("prd_dig", "big.zip", big);
    expect(res.status).toBe(200);
    const stored = r2.objects.get(row("SELECT r2_key FROM product_files WHERE id = ?", res.body.file.id).r2_key)!;
    expect(stored.byteLength).toBe(big.byteLength);
    expect([stored[0], stored[PART_BYTES], stored[stored.length - 1]]).toEqual([7, 1, 9]);
  });

  it("refuses parts of the wrong size, parts that do not exist, and a finish with parts missing", async () => {
    const start = (await admin("POST", "/products/prd_dig/files", { name: "b.zip", sizeBytes: PART_BYTES + 10 })).body;
    expect(start).toMatchObject({ parts: 2, partBytes: PART_BYTES });
    const at = `/product-files/${start.id}`;
    expect((await admin("PUT", `${at}/parts/1`, new Uint8Array(10))).body.error).toBe("wrong_part_size");
    expect((await admin("PUT", `${at}/parts/3`, new Uint8Array(10))).body.error).toBe("invalid_part");
    const last = await admin("PUT", `${at}/parts/2`, new Uint8Array(10));
    expect(last.status).toBe(200);
    expect((await admin("POST", `${at}/complete`, { parts: [last.body] })).body.error).toBe("parts_missing");
    expect((await admin("POST", `${at}/complete`, { parts: [{ partNumber: 1, etag: "made-up" }, last.body] })).body.error).toBe("upload_failed");
    expect(row("SELECT COUNT(*) AS n FROM product_files WHERE id = ?", start.id).n).toBe(0);
  });

  it("states and enforces the largest size, and refuses empty files, too many files and odd names", async () => {
    expect((await admin("POST", "/products/prd_dig/files", { name: "a.zip", sizeBytes: MAX_FILE_BYTES + 1 })).status).toBe(400);
    expect((await admin("POST", "/products/prd_dig/files", { name: "a.zip", sizeBytes: 0 })).status).toBe(400);
    expect((await admin("POST", "/products/prd_dig/files", { name: "   ", sizeBytes: 1 })).status).toBe(400);
    expect((await upload("prd_dig", "C:\\me\\../../evil\r\n.pdf", "x")).body.file.name).toBe("evil.pdf");
    for (let i = 0; i < 18; i++) db.raw.prepare("INSERT INTO product_files (id, product_id, name, size_bytes, r2_key, state, created_by) VALUES (?, 'prd_dig', 'n', 1, ?, 'ready', 'x')").run(`f${i}`, `files/x/${i}`);
    expect((await admin("POST", "/products/prd_dig/files", { name: "a.zip", sizeBytes: 1 })).body.error).toBe("too_many_files");
  });

  it("cleans up a stopped upload at once, and a forgotten one after a day", async () => {
    const one = (await admin("POST", "/products/prd_dig/files", { name: "a.zip", sizeBytes: 5 })).body;
    expect((await admin("DELETE", `/product-files/${one.id}`)).status).toBe(200);
    expect(r2.aborted).toHaveLength(1);
    const two = (await admin("POST", "/products/prd_dig/files", { name: "b.zip", sizeBytes: 5 })).body;
    await admin("GET", "/products/prd_dig/files");
    expect(r2.aborted).toHaveLength(1); // still going
    db.raw.prepare("UPDATE product_files SET created_at = datetime('now', '-2 days') WHERE id = ?").run(two.id);
    await admin("GET", "/products/prd_dig/files");
    expect(r2.aborted).toHaveLength(2);
    expect(r2.uploads.size).toBe(0);
    expect(row("SELECT COUNT(*) AS n FROM product_files WHERE state = 'uploading'").n).toBe(0);
  });

  it("refuses to use a media bucket with a public address, and takes the FILES bucket instead", async () => {
    env.MEDIA_BASE_URL = "https://media.example.com";
    expect(filesBucket(env).problem).toBe("public_bucket");
    const no = await admin("POST", "/products/prd_dig/files", { name: "a.zip", sizeBytes: 1 });
    expect(no).toMatchObject({ status: 503, body: { error: "files_bucket_public" } });
    expect(no.body.message).toMatch(/bind it as FILES/);
    const order = await buy("cs_test_before");
    const own = new FakeR2();
    env.FILES = own as unknown as R2Bucket;
    expect((await upload("prd_dig", "b.pdf", "second")).status).toBe(200);
    expect(own.objects.size).toBe(1);
    expect(await (await site(linkOf(order))).text()).toBe("hello, this is the guide"); // sold from MEDIA before FILES was there
  });

  it("lets staff add files, but only an owner replaces or removes one on a published product or changes whether it is posted", async () => {
    const id = row("SELECT id FROM product_files").id;
    expect((await upload("prd_dig", "extra.pdf", "x", {}, "staff")).status).toBe(200);
    expect((await admin("POST", "/products/prd_dig/files", { name: "n.pdf", sizeBytes: 1, replaces: id }, "staff")).status).toBe(403);
    expect((await admin("DELETE", `/product-files/${id}`, undefined, "staff")).status).toBe(403);
    expect((await admin("PATCH", "/products/prd_dig", { requiresShipping: true }, "staff")).status).toBe(403);
    expect((await admin("PUT", "/settings/downloads", { limit: 3, days: 3 }, "staff")).status).toBe(403);
    expect((await admin("PATCH", "/products/prd_dig", { requiresShipping: true })).body.product.requiresShipping).toBe(true);
  });

  it("lets only an owner take a published product's file away from some variants, or finish a replacement started on a draft", async () => {
    db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, in_stock) VALUES ('var_dig2', 1, 'prd_dig', 'DIG2', 'Two', 1000, 1)");
    const f = row("SELECT * FROM product_files");
    expect((await admin("PATCH", `/product-files/${f.id}`, { name: "Guide 2.pdf" }, "staff")).status).toBe(200);
    expect((await admin("PATCH", `/product-files/${f.id}`, { variantId: "var_dig2" }, "staff")).status).toBe(403);

    db.raw.exec("UPDATE products SET status = 'draft' WHERE id = 'prd_dig'");
    const start = await admin("POST", "/products/prd_dig/files", { name: "Other.pdf", sizeBytes: 5, replaces: f.id }, "staff");
    const part = await admin("PUT", `/product-files/${start.body.id}/parts/1`, new TextEncoder().encode("other"), "staff");
    db.raw.exec("UPDATE products SET status = 'active' WHERE id = 'prd_dig'");
    expect((await admin("POST", `/product-files/${start.body.id}/complete`, { parts: [part.body] }, "staff")).status).toBe(403);
    expect(row("SELECT name FROM product_files WHERE id = ?", f.id).name).toBe("Guide 2.pdf");
    expect((await admin("POST", `/product-files/${start.body.id}/complete`, { parts: [part.body] })).status).toBe(200);
  });

  it("hands the new file to earlier buyers after a replacement, and keeps a removed file for them", async () => {
    const order = await buy("cs_test_r");
    const file = row("SELECT * FROM product_files");
    expect((await upload("prd_dig", "Guide v2.pdf", "the second edition", { replaces: file.id })).body.file).toMatchObject({ id: file.id, name: "Guide v2.pdf", sold: 1 });
    expect(r2.objects.has(file.r2_key)).toBe(false);
    const res = await site(linkOf(order));
    expect(res.headers.get("content-disposition")).toContain('filename="Guide v2.pdf"');
    expect(await res.text()).toBe("the second edition");
    expect((await admin("DELETE", `/product-files/${file.id}`)).body).toEqual({ ok: true, kept: true });
    expect((await admin("GET", "/products/prd_dig/files")).body.files).toEqual([]);
    expect(await (await site(linkOf(order))).text()).toBe("the second edition");
    const unsold = (await upload("prd_box", "x.pdf", "x")).body.file.id;
    expect((await admin("DELETE", `/product-files/${unsold}`)).body.kept).toBe(false);
    expect(r2.objects.size).toBe(1);
  });

  it("removes nothing a buyer needs when a variant is deleted", async () => {
    const order = await buy("cs_test_v");
    const id = row("SELECT id FROM product_files").id;
    db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES ('var_new', 1, 'prd_dig', 'DIG2', 'New', 1000)");
    await admin("PATCH", `/product-files/${id}`, { variantId: "var_new" });
    expect((await admin("DELETE", "/variants/var_new")).status).toBe(200);
    expect(await (await site(linkOf(order))).text()).toBe("hello, this is the guide");
  });

  it("does not publish a digital product with a variant that has nothing to download", async () => {
    db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES ('var_new', 1, 'prd_dig', 'DIG2', 'New', 1000); INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) SELECT 'var_new', 1, currency, 100, 'auto' FROM brand_currencies; UPDATE products SET status = 'draft' WHERE id = 'prd_dig'");
    db.raw.exec("INSERT OR IGNORE INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) SELECT 'var_dig', 1, currency, 100, 'auto' FROM brand_currencies");
    const id = row("SELECT id FROM product_files").id;
    expect((await admin("GET", "/products/prd_dig")).body).toMatchObject({ publish: { ready: true }, flags: [] });
    await admin("PATCH", `/product-files/${id}`, { variantId: "var_dig" });
    const editor = (await admin("GET", "/products/prd_dig")).body;
    expect(editor.publish.problems).toEqual(["the digital product has a variant with no file to download"]);
    expect(editor.flags).toContain("missing_file");
    expect((await admin("POST", "/products/prd_dig/status", { status: "active" })).status).toBeGreaterThanOrEqual(400);
    const listed = (await admin("GET", "/products?attention=1")).body.items.find((p: any) => p.id === "prd_dig");
    expect(listed).toMatchObject({ flags: ["missing_file"], requiresShipping: false });
  });
});

describe("checkout", () => {
  const params = async (variants: string[]): Promise<URLSearchParams> => {
    let sent = new URLSearchParams();
    const fetchImpl = (async (_u: string, init: RequestInit) => { sent = new URLSearchParams(String(init.body)); return new Response(JSON.stringify({ id: "cs_1", client_secret: "s" })); }) as unknown as typeof fetch;
    await createCheckoutSession(env, { items: variants.map((variantId) => ({ variantId, quantity: 1 })), currency: "AUD" }, { fetchImpl });
    return sent;
  };
  const asksAddress = (p: URLSearchParams): boolean => [...p.keys()].some((k) => k.startsWith("shipping_address_collection"));

  it("asks for an address only when something is posted", async () => {
    const files = await params(["var_dig"]);
    expect(asksAddress(files)).toBe(false);
    expect(files.has("phone_number_collection[enabled]")).toBe(false);
    const mixed = await params(["var_dig", "var_box"]);
    expect(asksAddress(mixed)).toBe(true);
    expect(mixed.get("phone_number_collection[enabled]")).toBe("true");
  });

  it("tells the cart when it holds only files, and says nothing otherwise", async () => {
    const quote = async (ids: string[]) => (await handlePublicApi(new Request(`${SHOP}/api/cart/quote`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ items: ids.map((variantId) => ({ variantId, quantity: 1 })), currency: "AUD" }) }), env, { waitUntil: () => {}, visitorCountry: null }))!.json() as Promise<any>;
    expect((await quote(["var_dig"])).digitalOnly).toBe(true);
    expect((await quote(["var_dig"])).lines[0]).toMatchObject({ digital: true, quantity: 1 });
    for (const ids of [["var_box"], ["var_dig", "var_box"], ["var_dig", "var_gone"]]) expect("digitalOnly" in (await quote(ids)), ids.join()).toBe(false);
  });
});

describe("the order", () => {
  it("gives a file-only order its files, no address and nothing to send", async () => {
    const o = await buy("cs_test_1");
    expect(o).toMatchObject({ needs_review: 0, note: null, fulfillment_status: "delivered", requires_shipping: 0, ship_country: "AU", ship_line1: "", ship_city: "" });
    expect(filesOf(o.id)).toHaveLength(1);
    expect(filesOf(o.id)[0]).toMatchObject({ name: "Guide.pdf", used: 0, max_downloads: 5 });
    expect(filesOf(o.id)[0].token).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const days = (Date.parse(`${filesOf(o.id)[0].expires_at.replace(" ", "T")}Z`) - Date.now()) / DAY;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect(rows("SELECT type FROM order_events WHERE order_id = ? ORDER BY rowid", o.id).map((e) => e.type)).toEqual(["created", "delivered"]);
  });

  it("creates nothing twice: the same event again, and a second event for the same session", async () => {
    const s = session("cs_test_2", [DIGITAL]);
    await webhook("checkout.session.completed", s, "evt_same");
    expect(await (await webhook("checkout.session.completed", s, "evt_same")).json()).toMatchObject({ duplicate: true });
    await webhook("checkout.session.async_payment_succeeded", s);
    expect(row("SELECT COUNT(*) AS n FROM orders").n).toBe(1);
    expect(row("SELECT COUNT(*) AS n FROM order_files").n).toBe(1);
    expect(row("SELECT COUNT(*) AS n FROM order_events WHERE type = 'delivered'").n).toBe(1);
  });

  it("checks the card's country against the countries the store sells to, when Stripe gives one", async () => {
    const far = await buy("cs_test_far", [DIGITAL], { customer_details: { email: "x@example.com", name: "X", address: { country: "KP" } } });
    expect(far.needs_review).toBe(1);
    expect(far.note).toContain("billing country KP is not allowed");
    expect((await buy("cs_test_none", [DIGITAL], { customer_details: { email: "x@example.com", name: null, address: null } })).needs_review).toBe(0);
  });

  it("keeps the address rule for a mixed cart, and only its box is for sending", async () => {
    const lost = await buy("cs_test_m0", [DIGITAL, POSTED], { customer_details: { email: "x@example.com", name: "X" } });
    expect(lost.note).toContain("incomplete shipping address");
    const o = await buy("cs_test_m1", [DIGITAL, POSTED], { ...POSTAL, customer_details: { email: "b@example.com", name: "Bea", phone: "+61400000000" } });
    expect(o).toMatchObject({ needs_review: 0, fulfillment_status: "unfulfilled", requires_shipping: 1 });
    expect(filesOf(o.id)).toHaveLength(1);
    expect(rows("SELECT type FROM order_events WHERE order_id = ?", o.id).map((e) => e.type)).toEqual(["created"]);
    expect(await (await site(linkOf(o))).text()).toBe("hello, this is the guide");
    const { checks } = await checkOrders(env, [o.id]);
    expect(checks[0]).toMatchObject({ itemCount: 1 });
    const file = await dsersExport(env, { orderIds: [o.id], actor: "owner@example.com" });
    expect(file.rows).toHaveLength(1);
    expect(JSON.stringify(file.rows)).toContain("BOX");
    expect(JSON.stringify(file.rows)).not.toContain("DIG");
  });

  it("leaves file-only orders out of every list of things to send", async () => {
    const files = await buy("cs_test_f1");
    const mixed = await buy("cs_test_f2", [DIGITAL, POSTED], { ...POSTAL });
    expect(await orderSummary(env)).toMatchObject({ toSend: 1, needsReview: 0, exported: 0, ordered: 0, shippedLast30Days: 0 });
    const dash = await getDashboard(env);
    expect(dash.unfulfilledCount).toBe(1);
    expect(dash.attention.find((a) => a.key === "orders_to_fulfil")?.count).toBe(1);
    const list = (await admin("GET", "/order-search?status=unfulfilled")).body.orders;
    expect(list.map((o: any) => o.id)).toEqual([mixed.id]);
    expect((await checkOrders(env, [files.id])).checks[0]!.status).toBe("blocked");
    await expect(dsersExport(env, { orderIds: [files.id], actor: "a" })).rejects.toThrow(/can be exported/);
    // The CSV for other suppliers: the box, and never the file, even if an order of files were pushed back to "unfulfilled" behind our back.
    db.raw.prepare("UPDATE orders SET fulfillment_status = 'unfulfilled' WHERE id = ?").run(files.id);
    const columns = JSON.stringify([{ header: "Order", field: "order.number" }, { header: "SKU", field: "item.sku" }]);
    db.raw.prepare("INSERT INTO export_profiles (id, brand_id, supplier_id, kind, columns_json) VALUES ('prof_t', 1, (SELECT id FROM suppliers LIMIT 1), 'dsers_orders', ?)").run(columns);
    const out = await exportOrders(env, { actor: "a", profileId: "prof_t" });
    expect(out.orderCount).toBe(1);
    expect(out.csv).toContain("BOX");
    expect(out.csv).not.toContain("DIG");
  });

  it("cannot be moved to a step that sends something, but can be cancelled and brought back", async () => {
    const o = await buy("cs_test_t");
    for (const to of ["unfulfilled", "exported", "ordered", "shipped"]) expect((await admin("POST", `/orders/${o.id}/transition`, { to, allowBackward: true, trackingNumber: "T" })).status, to).toBeGreaterThanOrEqual(400);
    expect((await admin("POST", `/orders/${o.id}/transition`, { to: "cancelled", allowBackward: true })).status).toBe(200);
    expect((await site(linkOf(o))).status).toBe(410);
    expect((await admin("POST", `/orders/${o.id}/transition`, { to: "delivered", allowBackward: true })).status).toBe(200);
    expect((await site(linkOf(o))).status).toBe(200);
  });

  it("keeps digital products out of the supplier's screens", async () => {
    db.raw.exec("INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_sku, unit_cost_usd_minor) SELECT 'src_dig', 1, 'var_dig', id, 'SD', 1 FROM suppliers WHERE kind = 'dsers' LIMIT 1");
    const all = JSON.stringify(await listDsersVariants(env, {}));
    expect(all).toContain("var_box");
    expect(all).not.toContain("var_dig");
    expect(JSON.stringify((await admin("GET", "/reports/variants-without-source")).body)).not.toContain("var_dig");
  });

  it("never loses an order whose file is missing: it is flagged, the customer is told, and the owner can put it right", async () => {
    db.raw.exec("DELETE FROM product_files");
    const o = await buy("cs_test_x");
    expect(o).toMatchObject({ needs_review: 1, fulfillment_status: "delivered" });
    expect(o.note).toContain('"The Guide" has no file to download');
    expect(rows("SELECT type FROM order_events WHERE order_id = ?", o.id).map((e) => e.type)).toEqual(["created"]);
    expect(await (await site(`/order/${o.public_token}`)).text()).toContain("This file is not ready yet.");
    expect((await admin("GET", `/orders/${o.id}`)).body.files).toEqual({ files: [], missing: ["The Guide"] });
    expect((await admin("POST", `/orders/${o.id}/files/send`)).body.error).toBe("no_files");
    await upload("prd_dig", "Late.pdf", "better late");
    const sent = (await admin("POST", `/orders/${o.id}/files/send`)).body;
    expect(sent).toMatchObject({ files: [{ name: "Late.pdf", state: "open" }], missing: [], email: null });
    expect(row("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND type = 'delivered'", o.id).n).toBe(1);
    expect(await (await site(linkOf(o))).text()).toBe("better late");
  });

  it("gives each variant its own files and the shared ones, once each", async () => {
    db.raw.exec("INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES ('var_pro', 1, 'prd_dig', 'PRO', 'Pro', 2000)");
    await upload("prd_dig", "Pro.zip", "pro", { variantId: "var_pro" });
    expect((await admin("POST", "/products/prd_dig/files", { name: "a.zip", sizeBytes: 1, variantId: "var_box" })).body.error).toBe("variant_not_found");
    expect(filesOf((await buy("cs_test_b")).id).map((f) => f.name)).toEqual(["Guide.pdf"]);
    expect(filesOf((await buy("cs_test_p", [DIGITAL, { variant: "var_pro", price: 2000 }])).id).map((f) => f.name)).toEqual(["Guide.pdf", "Pro.zip"]);
  });
});

describe("downloading", () => {
  it("streams the file with safe headers", async () => {
    const o = await buy("cs_test_d");
    const res = await site(linkOf(o));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("hello, this is the guide");
    expect(Object.fromEntries(res.headers)).toMatchObject({
      "content-type": "application/pdf", "content-disposition": `attachment; filename="Guide.pdf"; filename*=UTF-8''Guide.pdf`, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
      "content-length": "24", "accept-ranges": "bytes", "referrer-policy": "no-referrer",
    });
    expect(used(o.id)).toBe(1);
  });

  it("writes any file name so it cannot break out of the header", () => {
    expect(attachment('a"; x=\r\n<b>.html')).toBe(`attachment; filename="a__ x=<b>.html"; filename*=UTF-8''a%22%3B%20x%3D__%3Cb%3E.html`);
    expect(attachment("Übung 日本.pdf")).toContain("filename*=UTF-8''%C3%9Cbung%20%E6%97%A5%E6%9C%AC.pdf");
    expect(attachment("\ud800.pdf")).toContain("filename*=UTF-8''_.pdf");
    expect([fileType("a.tar.gz"), fileType("README"), fileType("x.verylongext")]).toEqual(["GZ", "File", "File"]);
  });

  it("counts a download once: not for HEAD, a double tap, or the later parts of a paused one", async () => {
    const o = await buy("cs_test_c");
    const token = filesOf(o.id)[0].token;
    const t0 = Date.now();
    const get = (at: number, headers: Record<string, string> = {}, method = "GET") => downloadFile(env, o.public_token, token, new Request(SHOP, { method, headers }), t0 + at * 1000);
    const body = async (p: ReturnType<typeof get>) => { const r = await p; if (r.kind !== "file") return r.kind; return `${r.response.status} ${r.response.headers.get("content-range")} ${await r.response.text()}`; };

    expect(await body(get(0, {}, "HEAD"))).toBe("200 null ");
    expect(used(o.id)).toBe(0);
    expect(await body(get(0, { range: "bytes=0-1" }))).toBe("206 bytes 0-1/24 he");
    expect(await body(get(1, { range: "bytes=0-" }))).toBe("206 bytes 0-23/24 hello, this is the guide");
    expect(await body(get(600, { range: "bytes=7-" }))).toBe("206 bytes 7-23/24 this is the guide");
    expect(await body(get(600, { range: "bytes=-5" }))).toBe("206 bytes 19-23/24 guide");
    expect(used(o.id)).toBe(1);
    expect(await body(get(700))).toContain("200");
    expect(used(o.id)).toBe(2);
    // Skipping the first byte is not a way round the limit once there is no recent download to continue.
    expect(await body(get(700 + 90_000, { range: "bytes=1-" }))).toContain("206");
    expect(used(o.id)).toBe(3);
    expect(await body(get(700 + 90_001, { range: "bytes=99-" }))).toBe("416 bytes */24 ");
    expect(await body(get(700 + 90_002, { range: "bytes=0-1,4-5" }))).toContain("200 null");
  });

  it("starts again from the beginning when the file was replaced in the middle of a download", async () => {
    const o = await buy("cs_test_e");
    const first = await site(linkOf(o));
    const etag = first.headers.get("etag")!;
    expect((await site(linkOf(o), { headers: { range: "bytes=5-", "if-range": etag } })).status).toBe(206);
    await upload("prd_dig", "v2.pdf", "new words", { replaces: row("SELECT id FROM product_files").id });
    const again = await site(linkOf(o), { headers: { range: "bytes=5-", "if-range": etag } });
    expect(again.status).toBe(200);
    expect(await again.text()).toBe("new words");
  });

  it("stops at the limit with a page in the store's look, lets the last download finish, and opens again when more are allowed", async () => {
    await admin("PUT", "/settings/downloads", { limit: 1, days: null });
    const o = await buy("cs_test_l");
    expect(filesOf(o.id)[0]).toMatchObject({ max_downloads: 1, expires_at: null });
    expect((await site(linkOf(o))).status).toBe(200);
    db.raw.exec("UPDATE order_files SET last_started_at = last_started_at - 60");
    expect((await site(linkOf(o), { headers: { range: "bytes=10-" } })).status).toBe(206);
    const no = await site(linkOf(o));
    const html = await no.text();
    expect(no.status).toBe(410);
    expect(no.headers.get("content-disposition")).toBeNull();
    expect(html).toContain("No downloads left");
    expect(html).toContain("/contact");
    expect(await (await site(`/order/${o.public_token}`)).text()).toContain("This file has been downloaded the most times it can be.");
    expect((await admin("GET", `/orders/${o.id}`)).body.files.files[0]).toMatchObject({ used: 1, limit: 1, state: "used_up" });
    expect((await admin("POST", `/orders/${o.id}/files/allow`, undefined, "staff")).body.files[0]).toMatchObject({ used: 1, limit: 2, state: "open" });
    expect((await site(linkOf(o))).status).toBe(200);
    expect(row("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'order.files_allow'").n).toBe(1);
  });

  it("two people cannot share the last download", async () => {
    await admin("PUT", "/settings/downloads", { limit: 1, days: 30 });
    const o = await buy("cs_test_race");
    const token = filesOf(o.id)[0].token;
    const at = Date.now();
    const go = (ms: number) => downloadFile(env, o.public_token, token, new Request(SHOP), at + ms);
    // Both read the row before either counts; the second is a minute later, so it is not the same start.
    const results = await Promise.all([go(0), go(60_000)]);
    expect(results.map((r) => r.kind).sort()).toEqual(["closed", "file"]);
    expect(used(o.id)).toBe(1);
  });

  it("ends after the days are over", async () => {
    const o = await buy("cs_test_days");
    db.raw.exec("UPDATE order_files SET expires_at = datetime('now', '-1 minute')");
    const res = await site(linkOf(o));
    expect(res.status).toBe(410);
    expect(await res.text()).toContain("The time to download this file has passed.");
    expect(used(o.id)).toBe(0);
  });

  it("closes on a full refund made in Stripe, and stays open on a partial one", async () => {
    const o = await buy("cs_test_ref");
    const link = linkOf(o);
    const status = async () => (await site(link)).status;
    await webhook("charge.refunded", { payment_intent: "pi_cs_test_ref", amount_refunded: 500, currency: "aud" });
    expect(await status()).toBe(200);
    await webhook("charge.refunded", { payment_intent: "pi_cs_test_ref", amount_refunded: 1500, currency: "aud" });
    expect(await status()).toBe(410);
    expect(await (await site(link)).text()).toContain("This order was refunded, so its files are closed.");
    const page = await (await site(`/order/${o.public_token}`)).text();
    expect(page).toContain("This order was refunded");
    expect(page).not.toContain(link);
    expect((await admin("POST", `/orders/${o.id}/files/allow`)).body.error).toBe("order_refunded");
    expect((await admin("POST", `/orders/${o.id}/files/send`)).body.error).toBe("order_refunded");
  });

  // Stripe retries a missed event for days, so the refund can arrive first (the store was down when the customer paid, and the owner refunded).
  it("is closed from the start when the refund or the dispute arrived before the order", async () => {
    await webhook("charge.refunded", { payment_intent: "pi_cs_test_late", amount_refunded: 500, currency: "aud" });
    await webhook("charge.refunded", { payment_intent: "pi_cs_test_late", amount_refunded: 1500, currency: "aud" });
    const o = await buy("cs_test_late");
    expect(o).toMatchObject({ payment_status: "refunded", refunded_minor: 1500, needs_review: 1 });
    expect((await site(linkOf(o))).status).toBe(410);

    await webhook("charge.refunded", { payment_intent: "pi_cs_test_part", amount_refunded: 500, currency: "aud" });
    const part = await buy("cs_test_part");
    expect(part).toMatchObject({ payment_status: "partially_refunded", refunded_minor: 500 });
    expect((await site(linkOf(part))).status).toBe(200);

    await webhook("charge.dispute.created", { payment_intent: "pi_cs_test_ldis", reason: "fraudulent", amount: 1500 });
    const d = await buy("cs_test_ldis");
    expect(d).toMatchObject({ payment_status: "disputed", needs_review: 1 });
    expect((await site(linkOf(d))).status).toBe(403);

    expect(await buy("cs_test_normal")).toMatchObject({ payment_status: "paid", refunded_minor: 0, needs_review: 0 });
  });

  it("closes on a full refund made in the admin, and opens again when that refund fails", async () => {
    const o = await buy("cs_test_adm");
    const fetchImpl = (async () => new Response(JSON.stringify({ id: "re_1", status: "succeeded", amount: 1500 }))) as unknown as typeof fetch;
    env.DEV_ADMIN_EMAIL = "owner@example.com";
    const res = await handleAdmin(new Request(`https://${ADMIN}/api/admin/orders/${o.id}/refunds`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), env, { fetchImpl });
    expect(res.status).toBe(200);
    expect((await site(linkOf(o))).status).toBe(410);
    await webhook("refund.failed", { id: "re_1", failure_reason: "expired_or_canceled_card" });
    expect((await site(linkOf(o))).status).toBe(200);
  });

  it("closes on a dispute, and only an owner opens it again", async () => {
    const o = await buy("cs_test_dis");
    await webhook("charge.dispute.created", { payment_intent: "pi_cs_test_dis", reason: "fraudulent", amount: 1500 });
    const res = await site(linkOf(o));
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("on hold");
    expect((await admin("POST", `/orders/${o.id}/files/allow`, undefined, "staff")).status).toBe(403);
    expect((await admin("POST", `/orders/${o.id}/files/allow`)).status).toBe(200);
    expect((await site(linkOf(o))).status).toBe(200);
  });

  it("cannot be guessed: a wrong half, another order's file and nonsense all get the same not-found page", async () => {
    const a = await buy("cs_test_g1");
    const b = await buy("cs_test_g2");
    const wrong = [`/order/${a.public_token}/files/${filesOf(b.id)[0].token}`, `/order/${"A".repeat(24)}/files/${filesOf(a.id)[0].token}`, `/order/${a.public_token}/files/${"A".repeat(24)}`, `/order/${a.public_token}/files/${filesOf(a.id)[0].id.slice(0, 40)}`, `/order/${a.public_token}/files/x`];
    const pages = [];
    for (const path of wrong) {
      const res = await site(path);
      expect(res.status, path).toBe(404);
      pages.push((await res.text()).split(path).join(""));
    }
    expect(new Set(pages.slice(0, 3)).size).toBe(1);
    db.raw.prepare("UPDATE order_files SET brand_id = 1").run();
    expect(used(a.id) + used(b.id)).toBe(0);
  });

  it("is limited per visitor", async () => {
    const o = await buy("cs_test_rate");
    const headers = { "cf-connecting-ip": "203.0.113.9" };
    let last = 0;
    for (let i = 0; i < 121; i++) last = (await site(`/order/${o.public_token}/files/${"B".repeat(24)}`, { headers })).status;
    expect(last).toBe(429);
    expect((await site(linkOf(o), { headers: { "cf-connecting-ip": "203.0.113.10" } })).status).toBe(200);
  });

  it("does not use up a download when storage has lost the file", async () => {
    const o = await buy("cs_test_lost");
    r2.objects.clear();
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    expect((await site(linkOf(o))).status).toBe(503);
    expect(used(o.id)).toBe(0);
  });

  it("a preview never hands out a file", async () => {
    const o = await buy("cs_test_prev");
    expect((await site(`${linkOf(o)}?preview=draft`)).status).toBe(404);
    expect(await renderPreview(env, registry(clean), { path: linkOf(o) })).toBeNull();
    expect((await site(linkOf(o), { method: "POST" })).status).toBe(405);
  });
});

describe("the confirmation email", () => {
  const send = async (id: string): Promise<{ text: string; html: string }> => {
    env.RESEND_API_KEY = "re_test_fake";
    env.EMAIL_FROM = "Shop <orders@example.com>";
    let sent: any;
    await buy(id);
    await flushOutbox(env, { fetchImpl: (async (_u: string, init: RequestInit) => { sent = JSON.parse(String(init.body)); return new Response(JSON.stringify({ id: "em_1" })); }) as unknown as typeof fetch });
    return sent;
  };

  it("has the links, with what is allowed", async () => {
    const { text, html } = await send("cs_test_m");
    const o = row("SELECT * FROM orders");
    const domain = row("SELECT domain FROM brands").domain;
    expect(text).toContain(`Your files\n\nGuide.pdf (1 KB)\n5 of 5 downloads left, until `);
    expect(text).toContain(`https://${domain}${linkOf(o)}`);
    expect(html).toContain(`<a href="https://${domain}${linkOf(o)}">`);
    expect(text).not.toContain("{{");
  });

  it("has them even when the owner's own wording has no place for them", async () => {
    await admin("PUT", "/settings/emails", { templates: { order_confirmation: { subject: "Hi {{downloads}}", body: "Thanks. {{store_name}}" } } });
    const { text } = await send("cs_test_own");
    expect(text).toMatch(/^Thanks\. .+\n\nYour files\n\nGuide\.pdf/);
  });

  it("is unchanged for an order without files", async () => {
    env.RESEND_API_KEY = "re_test_fake";
    env.EMAIL_FROM = "Shop <orders@example.com>";
    let text = "";
    await buy("cs_test_box", [POSTED], POSTAL);
    await flushOutbox(env, { fetchImpl: (async (_u: string, init: RequestInit) => { text = JSON.parse(String(init.body)).text; return new Response("{}"); }) as unknown as typeof fetch });
    expect(text).toMatch(/Total: AUD 50\.00\n\nYou can follow your order any time here: /);
  });
});

describe("the store's pages", () => {
  const block = (v: Record<string, string>) => db.raw.prepare("INSERT INTO content_blocks (brand_id, key, value_json) VALUES (1, 'policy_copy', ?) ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json").run(JSON.stringify(v));

  for (const theme of [clean, bold, warm]) {
    it(`${theme.id}: a digital product says what it is and nothing about delivery`, async () => {
      block({ dispatch: "DISPATCH-LINE", deliveryFootnote: "FOOTNOTE-LINE", warranty: "WARRANTY-LINE", returns: "RETURNS-LINE", shipping: "Shipping included" });
      const main = (html: string): string => html.slice(html.indexOf("<main"), html.indexOf("</main>"));
      const page = await (await site("/products/guide", {}, theme)).text();
      expect(main(page)).toContain("Digital download");
      expect(main(page)).toContain("PDF, 1 KB.");
      for (const no of ["DISPATCH-LINE", "FOOTNOTE-LINE", "Shipping included", "DELIVERY-NOTE"]) expect(main(page), no).not.toContain(no);
      expect(main(page)).toContain("WARRANTY-LINE");
      expect(page).not.toContain("OfferShippingDetails");
      const box = await (await site("/products/box", {}, theme)).text();
      expect(main(box)).toContain("DISPATCH-LINE");
      expect(main(box)).not.toContain("Digital download");
      expect(box).toContain("OfferShippingDetails");
    });

    it(`${theme.id}: the thank-you page and the order page list the files and no parcel`, async () => {
      const o = await buy("cs_test_page0001");
      for (const path of ["/checkout/success?session_id=cs_test_page0001", `/order/${o.public_token}`]) {
        const html = await (await site(path, {}, theme)).text();
        expect(html).toContain("Your files");
        expect(html).toContain(`href="${linkOf(o)}"`);
        expect(html).toContain("5 of 5 downloads left");
        expect(html).not.toContain("Delivering to");
        expect(html).not.toContain("Dispatched");
      }
    });

    it(`${theme.id}: marks the delivery lines at checkout only when the store sells files`, async () => {
      expect(await (await site("/checkout", {}, theme)).text()).toContain("data-sf-posted>Delivery addresses");
      db.raw.exec("UPDATE products SET requires_shipping = 1");
      expect(await (await site("/checkout", {}, theme)).text()).not.toContain("data-sf-posted");
      expect(renderFixture(theme, "checkout")).not.toContain("data-sf-posted");
    });
  }

  it("escapes a file name", async () => {
    await upload("prd_dig", "<img src=x onerror=alert(1)>.pdf", "x");
    const o = await buy("cs_test_esc");
    const html = await (await site(`/order/${o.public_token}`)).text();
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;.pdf");
    expect(html).not.toContain("<img src=x");
  });

  it("asks the database for nothing more on the pages of a store without digital products", async () => {
    db.raw.exec("UPDATE products SET requires_shipping = 1");
    const o = await buy("cs_test_plain001", [POSTED], POSTAL);
    const seen: string[] = [];
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => { seen.push(sql); return prepare(sql); };
    for (const path of ["/", "/collections/all", "/products/box", `/order/${o.public_token}`]) await site(path);
    // The product query names the table behind `CASE WHEN requires_shipping = 0`; no statement of its own reads it.
    expect(seen.filter((s) => /FROM (order_files|product_files)/.test(s) && !/CASE WHEN p\.requires_shipping = 0 THEN/.test(s))).toEqual([]);
  });
});

describe("backups", () => {
  it("never go to a bucket with a public address, where the keys of files and the customers' details could be fetched", async () => {
    env.MEDIA_BASE_URL = "https://media.shop.test";
    expect((await admin("GET", "/backup")).body.r2).toBe(false);
    expect((await admin("GET", "/backup/export?table=product_files&r2=1")).status).toBe(503);
    expect((await admin("GET", "/backup/export?table=product_files")).status).toBe(200);
    const own = new FakeR2();
    env.FILES = own as unknown as R2Bucket;
    const res = await admin("GET", "/backup/export?table=product_files&r2=1");
    expect([...own.objects.keys()]).toEqual([res.body.r2Key]);
    expect([...r2.objects.keys()].filter((k) => k.startsWith("backups/"))).toEqual([]);
  });
  it("hold the two tables", async () => {
    await buy("cs_test_bak");
    const names = (await admin("GET", "/backup")).body.tables.filter((t: any) => /_files$/.test(t.name));
    expect(names).toEqual([{ name: "product_files", rows: 1 }, { name: "order_files", rows: 1 }]);
  });
});
