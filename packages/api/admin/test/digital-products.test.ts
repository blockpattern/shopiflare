import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { formatBytes } from "../../../shared/src/index.ts";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";

// Digital products in the admin: the uploader on its own, then the real screens against the real Worker.
let a: Admin;
let U: any;
const DAY = "2099-01-21 00:00:00";
beforeAll(async () => {
  a = await bootAdmin({ setup: (db) => db.raw.exec(`
    UPDATE products SET requires_shipping = 0 WHERE id = 'prd_bottle';
    INSERT INTO product_files (id, product_id, name, size_bytes, r2_key, state, created_by) VALUES ('fil_1', 'prd_bottle', 'Guide <b>.pdf', 2516582, 'files/x/1', 'ready', 'x');
    INSERT INTO orders (id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor, fulfillment_status, requires_shipping) VALUES ('ord_f', 1001, 'cs_f', 'kari@example.net', 'Kari Sample', '', '', '', 'US', 'USD', 2400, 2400, 'delivered', 0);
    INSERT INTO order_items (id, order_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor, requires_shipping) VALUES ('oit_f', 'ord_f', 'prd_bottle', 'var_bottle', 'S', 'The Guide', 'Default', 1, 2400, 0);
    INSERT INTO order_files (id, order_id, file_id, product_id, name, size_bytes, r2_key, token, used, max_downloads, expires_at) VALUES ('ofl_1', 'ord_f', 'fil_1', 'prd_bottle', 'Guide <b>.pdf', 2516582, 'files/x/1', 'tok', 5, 5, '${DAY}');`) });
  // @ts-expect-error plain JS module
  U = await import("../public/js/lib/file-upload.js");
}, 30_000);
afterAll(() => a.dom.window.close());

const press = async (label: string, root = "main") => { const b = a.$$(`${root} button`).find((x) => x.textContent.trim() === label); expect(b, label).toBeTruthy(); b.click(); await sleep(20); await a.settle(); };

describe("the uploader", () => {
  const run = async (put: (n: number) => Promise<unknown> | unknown, after?: (s: any) => void) => {
    const real = globalThis.fetch; // the admin's, set by bootAdmin: not there yet while this file is being read
    const calls: string[] = [];
    let n = 0;
    globalThis.fetch = (async (url: string, init: any) => {
      calls.push(`${init.method} ${url.replace("/api/admin", "")} ${init.body ?? ""}`);
      return new Response(JSON.stringify(url.endsWith("/files") ? { id: "fil_9", parts: 3, partBytes: 4 } : { ok: true, file: { id: "fil_9" } }));
    }) as never;
    const seen: number[] = [];
    try {
      const send = U.sendProductFile("p", new File(["0123456789"], "a.zip"), { onProgress: (p: number) => seen.push(p), pause: async () => {}, put: async (url: string, blob: Blob) => { calls.push(`PUT ${url.split("/").pop()} ${await blob.text()}`); await put(++n); return { partNumber: Number(url.split("/").pop()), etag: `e${url.split("/").pop()}` }; } });
      after?.(send);
      const result = await send.promise.then((v: any) => v, (e: any) => e);
      return { calls, seen, result };
    } finally { globalThis.fetch = real; }
  };
  const lost = () => new U_ApiError(0, { error: "network" });
  let U_ApiError: any;
  // @ts-expect-error plain JS module
  beforeAll(async () => { U_ApiError = (await import("../public/js/lib/api.js")).ApiError; });

  it("sends equal parts in order, tries a lost one again, and finishes with every etag", async () => {
    const r = await run((n) => { if (n === 2) throw lost(); });
    expect(r.calls.filter((c) => c.startsWith("PUT"))).toEqual(["PUT 1 0123", "PUT 2 4567", "PUT 2 4567", "PUT 3 89"]);
    expect(r.calls.at(-1)).toContain('"parts":[{"partNumber":1,"etag":"e1"},{"partNumber":2,"etag":"e2"},{"partNumber":3,"etag":"e3"}]');
    expect(r.result).toEqual({ id: "fil_9" });
    expect(r.seen.at(-1)).toBe(1);
  });
  it("gives up on an answer that will not change, or after four tries, and drops what was sent", async () => {
    const no = await run(() => { throw new U_ApiError(400, { error: "wrong_part_size" }); });
    expect(no.calls.filter((c) => c.startsWith("PUT"))).toHaveLength(1);
    expect(no.calls.at(-1)).toMatch(/^DELETE \/product-files\/fil_9/);
    const four = await run(() => { throw lost(); });
    expect(four.calls.filter((c) => c.startsWith("PUT"))).toHaveLength(4);
    expect(four.result.code).toBe("network");
  });
  it("stops when asked", async () => {
    let s: any;
    const r = await run((n) => { if (n === 2) s.stop(); }, (x) => { s = x; });
    expect(r.result.name).toBe("AbortError");
    expect(r.calls.at(-1)).toMatch(/^DELETE/);
  });
  it("writes sizes like the store does", () => {
    for (const n of [0, 1, 900, 1024, 10_300, 1_047_000, 1_048_576, 2_516_582, 40_000_000, 2 ** 31]) expect(U.fileSize(n), String(n)).toBe(formatBytes(n));
    expect(U.fileSize(2_516_582)).toBe("2.4 MB");
  });
});

describe("the product editor", () => {
  it("shows the files, hides what is about posting, and brings it back with the switch", async () => {
    await a.go("#/products/prd_bottle");
    const row = a.$("#pe-files .pf-row");
    expect(row.textContent).toContain("Guide <b>.pdf");
    expect(row.textContent).toContain("2.4 MB · in 1 order");
    const supplier = a.$$("section").find((s) => s.querySelector("h2")?.textContent === "Supplier");
    expect(supplier.hidden).toBe(true);
    expect(a.$(".pe-vt").textContent).not.toContain("Cost");
    a.$("#pe-files .swb").click();
    await sleep(10);
    expect(supplier.hidden).toBe(false);
    expect(a.$(".pe-vt").textContent).toContain("Cost");
    expect(a.$("#pe-files .pf-row")).toBeNull();
    await press("Save changes");
    expect((a.db.raw.prepare("SELECT requires_shipping AS r FROM products WHERE id = 'prd_bottle'").get() as any).r).toBe(1);
  });
});

describe("the order page", () => {
  it("shows the files in place of fulfilment, address and tracking", async () => {
    await a.go("#/orders/ord_f");
    const heads = a.$$("main h2").map((x) => x.textContent);
    expect(heads).toContain("Files");
    for (const no of ["Fulfilment", "Shipping address", "Tracking"]) expect(heads).not.toContain(no);
    expect(a.$(".of-list").textContent).toContain("5 of 5 downloads used");
    expect(a.$(".of-list").textContent).toContain("None left");
    expect(a.$("main").textContent).not.toMatch(/false|undefined|Packing slip/);
  });
  it("allows more downloads", async () => {
    await press("Allow more downloads");
    await press("Allow more", ".modal");
    expect((a.db.raw.prepare("SELECT max_downloads AS m FROM order_files").get() as any).m).toBe(10);
    expect(a.$(".of-list").textContent).toContain("5 of 10 downloads used");
  });
});

describe("settings", () => {
  it("saves the limits, and empty means no limit", async () => {
    await a.go("#/settings/checkout");
    const box = (label: string) => a.$$(".lb").find((l) => l.textContent.startsWith(label)).closest(".fld").querySelector("input");
    const type = (el: any, v: string) => { el.value = v; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
    type(box("Downloads per file"), "3");
    type(box("Days to download"), "");
    a.$$(".ph-actions button").find((b) => b.textContent.startsWith("Save")).click();
    await sleep(20); await a.settle();
    expect(JSON.parse((a.db.raw.prepare("SELECT value_json AS v FROM content_blocks WHERE key = 'settings.downloads'").get() as any).v)).toEqual({ limit: 3, days: null });
  });
});
