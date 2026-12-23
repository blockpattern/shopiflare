import { describe, expect, it } from "vitest";
import { MAX_QUANTITY_PER_LINE } from "../src/services/checkout.ts";
import { type Harness, makeHarness } from "./storefront-harness.ts";

async function body(res: Response | null): Promise<Record<string, unknown>> {
  return (await res!.json()) as Record<string, unknown>;
}

type Line = { variantId: string; productSlug: string | null; title: string; variantTitle: string; quantity: number; unitAmountMinor: number | null; lineTotalMinor: number | null; available: boolean; reason: string | null; image: { url: string | null; alt: string } | null };

describe("POST /api/cart/quote", () => {
  const quote = (h: Harness, items: unknown, currency = "USD", extra: Record<string, unknown> = {}) => h.json("/api/cart/quote", { items, currency, ...extra });

  it("prices every line from the database and sums the available ones (integer minor units)", async () => {
    const h = makeHarness();
    const res = await quote(h, [{ variantId: "var_a1", quantity: 2 }, { variantId: "var_c1", quantity: 3 }]);
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toBe("no-store");
    const q = await body(res);
    expect(q).toMatchObject({ currency: "USD", currencySymbol: "$", subtotalMinor: 2 * 10000 + 3 * 2599, allAvailable: true, maxQuantityPerLine: MAX_QUANTITY_PER_LINE });
    const lines = q["lines"] as Line[];
    expect(lines.map((l) => [l.variantId, l.quantity, l.unitAmountMinor, l.lineTotalMinor, l.available])).toEqual([
      ["var_a1", 2, 10000, 20000, true],
      ["var_c1", 3, 2599, 7797, true],
    ]);
    expect(lines[0]).toMatchObject({ title: "Alpha <b>One</b>", variantTitle: "Black / 64 GB", productSlug: "alpha" });
    expect(lines[0]!.image).toMatchObject({ url: "/media/media/2026/12/a-1.webp", alt: "Alpha front" });
    expect(lines[1]!.variantTitle).toBe(""); // "Default" is not shown
  });

  it("quotes in the requested enabled currency", async () => {
    const h = makeHarness();
    const q = await body(await quote(h, [{ variantId: "var_a1", quantity: 1 }, { variantId: "var_b1", quantity: 1 }], "AUD"));
    expect(q).toMatchObject({ currency: "AUD", currencySymbol: "A$", subtotalMinor: 15099 + 22599 });
  });

  it("returns unavailable lines flagged and leaves them out of the subtotal", async () => {
    const h = makeHarness();
    const q = await body(
      await quote(h, [
        { variantId: "var_a1", quantity: 1 }, // fine
        { variantId: "var_c2", quantity: 1 }, // sold out
        { variantId: "var_d1", quantity: 1 }, // product is a draft
        { variantId: "var_missing", quantity: 1 }, // does not exist
        { variantId: "var_e1", quantity: 1 }, // active product, variant has no price
      ]),
    );
    const lines = Object.fromEntries((q["lines"] as Line[]).map((l) => [l.variantId, l]));
    expect(lines["var_c2"]).toMatchObject({ available: false, reason: "sold_out", unitAmountMinor: 2599 });
    expect(lines["var_d1"]).toMatchObject({ available: false, reason: "removed", unitAmountMinor: null, lineTotalMinor: null });
    expect(lines["var_missing"]).toMatchObject({ available: false, reason: "removed" });
    expect(lines["var_e1"]).toMatchObject({ available: false, reason: "price", unitAmountMinor: null });
    expect(q).toMatchObject({ subtotalMinor: 10000, allAvailable: false });
    // an unavailable line must not leak a draft product's title or slug
    expect(JSON.stringify(lines["var_d1"])).not.toContain("Draft");
    expect(lines["var_d1"]!.productSlug).toBeNull();
  });

  it("a variant priced in USD only is a price problem in AUD, not a crash", async () => {
    const h = makeHarness();
    h.db.raw.exec("DELETE FROM variant_prices WHERE variant_id = 'var_b1' AND currency = 'AUD'");
    const q = await body(await quote(h, [{ variantId: "var_b1", quantity: 1 }], "AUD"));
    expect((q["lines"] as Line[])[0]).toMatchObject({ available: false, reason: "price" });
    expect(q["subtotalMinor"]).toBe(0);
  });

  it("never trusts client prices: extra price fields are ignored and the database wins", async () => {
    const h = makeHarness();
    const q = await body(
      await h.json("/api/cart/quote", {
        currency: "USD",
        subtotalMinor: 1,
        items: [{ variantId: "var_a1", quantity: 1, unitAmountMinor: 1, priceMinor: 1, price: 0.01, amount: 1 }],
      }),
    );
    expect(q["subtotalMinor"]).toBe(10000);
    expect((q["lines"] as Line[])[0]!.unitAmountMinor).toBe(10000);
  });

  it("merges duplicate variants and caps the merged quantity", async () => {
    const h = makeHarness();
    const q = await body(await quote(h, [{ variantId: "var_a1", quantity: 4 }, { variantId: "var_a1", quantity: 9 }]));
    expect(q["lines"] as Line[]).toHaveLength(1);
    expect((q["lines"] as Line[])[0]!.quantity).toBe(MAX_QUANTITY_PER_LINE);
    expect(q["subtotalMinor"]).toBe(MAX_QUANTITY_PER_LINE * 10000);
  });

  it("rejects malformed carts with 400", async () => {
    const h = makeHarness();
    const bad: unknown[] = [
      [],
      [{ variantId: "var_a1", quantity: 0 }],
      [{ variantId: "var_a1", quantity: -1 }],
      [{ variantId: "var_a1", quantity: 1.5 }],
      [{ variantId: "var_a1", quantity: "2" }],
      [{ variantId: "var_a1", quantity: MAX_QUANTITY_PER_LINE + 1 }],
      [{ variantId: "bad id!", quantity: 1 }],
      [{ variantId: "a:b", quantity: 1 }],
      [{ variantId: 5, quantity: 1 }],
      [{ quantity: 1 }],
      Array.from({ length: 21 }, (_v, i) => ({ variantId: `var_${i}`, quantity: 1 })),
      "not an array",
      null,
    ];
    for (const items of bad) expect((await quote(h, items))!.status, JSON.stringify(items).slice(0, 60)).toBe(400);
    for (const currency of ["usd", "US", "USDX", "", "1SD"]) expect((await quote(h, [{ variantId: "var_a1", quantity: 1 }], currency))!.status, currency).toBe(400);
    expect((await h.json("/api/cart/quote", { items: [{ variantId: "var_a1", quantity: 1 }] }))!.status).toBe(400); // no currency
  });

  it("allows exactly 20 lines", async () => {
    const h = makeHarness();
    const items = Array.from({ length: 20 }, (_v, i) => ({ variantId: `var_${i}`, quantity: 1 }));
    expect((await quote(h, items))!.status).toBe(200);
  });

  it("refuses a disabled or unknown currency", async () => {
    const h = makeHarness();
    for (const currency of ["NZD", "GBP", "EUR"]) {
      const res = await quote(h, [{ variantId: "var_a1", quantity: 1 }], currency);
      expect([res!.status, (await body(res))["error"]], currency).toEqual([400, "currency_not_available"]);
    }
  });

  it("refuses bad bodies and the wrong method", async () => {
    const h = makeHarness();
    const post = (init: RequestInit) => h.api("/api/cart/quote", { method: "POST", ...init });
    expect((await post({ body: "{nope", headers: { "content-type": "application/json" } }))!.status).toBe(400);
    expect((await post({ body: "[]", headers: { "content-type": "application/json" } }))!.status).toBe(400);
    expect((await post({ body: "x", headers: { "content-type": "text/plain" } }))!.status).toBe(415);
    expect((await post({ body: "x".repeat(20_000), headers: { "content-type": "application/json" } }))!.status).toBe(413);
    const get = await h.api("/api/cart/quote");
    expect([get!.status, get!.headers.get("allow")]).toEqual([405, "POST"]);
  });

  it("uses MEDIA_BASE_URL for image URLs when it is set", async () => {
    const h = makeHarness();
    (h.env as { MEDIA_BASE_URL?: string }).MEDIA_BASE_URL = "https://cdn.example/";
    const q = await body(await quote(h, [{ variantId: "var_a1", quantity: 1 }]));
    expect(((q["lines"] as Line[])[0]!.image)!.url).toBe("https://cdn.example/media/2026/12/a-1.webp");
  });
});

describe("GET /api/order-status", () => {
  it("is limited to state, reference and token, and never returns personal data", async () => {
    const h = makeHarness();
    const { addOrder } = await import("./storefront-harness.ts");
    const o = addOrder(h.db, { number: 1001, session: "cs_test_paid12345" });
    const paid = await h.api("/api/order-status?session_id=cs_test_paid12345");
    expect(paid!.headers.get("cache-control")).toBe("no-store");
    const data = await body(paid);
    expect(data).toEqual({ state: "paid", reference: "RM-1001", token: o.token });
    expect(JSON.stringify(data)).not.toMatch(/alex|example\.com|Secret|Sydney|2000/);
    expect(await body(await h.api("/api/order-status?session_id=cs_test_notyet12345"))).toEqual({ state: "pending" });
    for (const q of ["", "?session_id=", "?session_id=nope", "?session_id=cs_x", "?session_id=cs_test_a'b", `?session_id=cs_${"a".repeat(300)}`]) {
      expect(await body(await h.api(`/api/order-status${q}`)), q).toEqual({ state: "not_found" });
    }
    expect((await h.api("/api/order-status", { method: "POST" }))!.status).toBe(405);
  });
});

describe("POST /api/contact", () => {
  const valid = { name: "Alex Sample", email: "Alex@Example.com", topic: "order", orderNumber: "#1001", message: "Where is my order please?", website: "" };

  it("stores a valid message for the admin inbox", async () => {
    const h = makeHarness();
    const res = await h.json("/api/contact", valid, { country: "au" });
    expect([res!.status, await body(res)]).toEqual([200, { ok: true }]);
    const row = h.db.raw.prepare("SELECT * FROM contact_messages").get() as Record<string, unknown>;
    expect(row).toMatchObject({ brand_id: 1, name: "Alex Sample", email: "alex@example.com", topic: "order", order_ref: "#1001", message: "Where is my order please?", status: "new", country: "AU" });
    expect(String(row["id"])).toMatch(/^msg_/);
  });

  it("accepts the other field spellings the no-JS form and older clients use", async () => {
    const h = makeHarness();
    expect((await h.json("/api/contact", { ...valid, orderNumber: undefined, order: "1002" }))!.status).toBe(200);
    expect((h.db.raw.prepare("SELECT order_ref FROM contact_messages").get() as { order_ref: string }).order_ref).toBe("1002");
  });

  it("rejects invalid input with 400 and the list of bad fields, storing nothing", async () => {
    const h = makeHarness();
    const cases: [Record<string, unknown>, string][] = [
      [{ ...valid, email: "not-an-email" }, "email"],
      [{ ...valid, email: "a@b" }, "email"],
      [{ ...valid, email: "a b@c.co" }, "email"],
      [{ ...valid, name: "   " }, "name"],
      [{ ...valid, name: "x".repeat(121) }, "name"],
      [{ ...valid, topic: "refund-me" }, "topic"],
      [{ ...valid, message: "short" }, "message"],
      [{ ...valid, message: "x".repeat(5001) }, "message"],
      [{ ...valid, orderNumber: "x".repeat(41) }, "orderRef"],
      [{}, "name"],
    ];
    for (const [input, field] of cases) {
      const res = await h.json("/api/contact", input, { ip: `198.51.100.${Math.floor(Math.random() * 200)}` });
      expect(res!.status, field).toBe(400);
      expect(((await body(res))["fields"] as string[]), field).toContain(field);
    }
    expect(h.db.count("contact_messages")).toBe(0);
  });

  it("a filled honeypot looks like success but stores nothing", async () => {
    const h = makeHarness();
    const res = await h.json("/api/contact", { ...valid, website: "http://spam.example" });
    expect([res!.status, await body(res)]).toEqual([200, { ok: true }]);
    expect(h.db.count("contact_messages")).toBe(0);
  });

  it("strips control characters and stores markup as inert text", async () => {
    const h = makeHarness();
    await h.json("/api/contact", { ...valid, name: "Al\u0000ex\u0007", message: "Line one\nLine <b>two</b>\u0000 is long enough" });
    const row = h.db.raw.prepare("SELECT name, message FROM contact_messages").get() as { name: string; message: string };
    expect(row.name).toBe("Alex");
    expect(row.message).toBe("Line one\nLine <b>two</b> is long enough");
  });

  it("rate limits per IP hash: 5 per window, then 429 with Retry-After; other IPs are unaffected", async () => {
    const h = makeHarness();
    for (let i = 0; i < 5; i++) expect((await h.json("/api/contact", valid, { ip: "198.51.100.1" }))!.status).toBe(200);
    const blocked = await h.json("/api/contact", valid, { ip: "198.51.100.1" });
    expect(blocked!.status).toBe(429);
    expect(Number(blocked!.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await body(blocked)).toEqual({ error: "rate_limited" });
    expect(h.db.count("contact_messages")).toBe(5);
    expect((await h.json("/api/contact", valid, { ip: "198.51.100.2" }))!.status).toBe(200);
  });

  it("stores only a hash of the IP, never the address", async () => {
    const h = makeHarness();
    await h.json("/api/contact", valid, { ip: "198.51.100.77" });
    const rows = h.db.raw.prepare("SELECT key, window_start, count FROM rate_limits").all() as { key: string; count: number }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.key).toMatch(/^contact:[0-9a-f]{32}$/);
    expect(JSON.stringify(rows)).not.toContain("198.51.100.77");
    expect(rows[0]!.count).toBe(1);
    const every = JSON.stringify(h.db.raw.prepare("SELECT * FROM contact_messages").all());
    expect(every).not.toContain("198.51.100.77");
  });

  it("invalid attempts count towards the limit too (spray protection)", async () => {
    const h = makeHarness();
    for (let i = 0; i < 5; i++) await h.json("/api/contact", { nope: true }, { ip: "198.51.100.9" });
    expect((await h.json("/api/contact", valid, { ip: "198.51.100.9" }))!.status).toBe(429);
  });

  it("old rate-limit rows are pruned when a new window starts", async () => {
    const h = makeHarness();
    h.db.raw.exec("INSERT INTO rate_limits (key, window_start, count) VALUES ('contact:old', 1000, 3)");
    await h.json("/api/contact", valid);
    expect(h.db.raw.prepare("SELECT COUNT(*) AS n FROM rate_limits WHERE key = 'contact:old'").get()).toEqual({ n: 0 });
  });

  it("refuses non-JSON and oversized bodies, and the wrong method", async () => {
    const h = makeHarness();
    expect((await h.api("/api/contact", { method: "POST", body: "x", headers: { "content-type": "text/plain" } }))!.status).toBe(400);
    expect((await h.api("/api/contact", { method: "POST", body: "x".repeat(40_000), headers: { "content-type": "application/json" } }))!.status).toBe(413);
    expect((await h.api("/api/contact"))!.status).toBe(405);
  });
});

describe("POST /api/signup", () => {
  it("stores an email once, answers the same for a repeat, and lowercases", async () => {
    const h = makeHarness();
    const first = await h.json("/api/signup", { email: "Fan@Example.com", source: "home", website: "" });
    const again = await h.json("/api/signup", { email: "fan@example.com" });
    expect([first!.status, await body(first)]).toEqual([200, { ok: true }]);
    expect([again!.status, await body(again)]).toEqual([200, { ok: true }]);
    expect(h.db.raw.prepare("SELECT email, source, brand_id FROM email_signups").all()).toEqual([{ email: "fan@example.com", source: "home", brand_id: 1 }]);
  });

  it("validates, honours the honeypot and rate limits", async () => {
    const h = makeHarness();
    expect((await h.json("/api/signup", { email: "nope" }, { ip: "198.51.100.3" }))!.status).toBe(400);
    expect((await h.json("/api/signup", { email: "a@b.co", source: "<script>" }, { ip: "198.51.100.3" }))!.status).toBe(400);
    expect((await h.json("/api/signup", { email: "bot@example.com", website: "x" }, { ip: "198.51.100.3" }))!.status).toBe(200);
    expect(h.db.count("email_signups")).toBe(0);
    for (let i = 0; i < 2; i++) await h.json("/api/signup", { email: `ok${i}@example.com` }, { ip: "198.51.100.3" });
    expect((await h.json("/api/signup", { email: "z@example.com" }, { ip: "198.51.100.3" }))!.status).toBe(429);
  });

  it("a plain HTML form post is answered by the page router with a page, not JSON", async () => {
    const h = makeHarness();
    const form = { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.4" } };
    expect(await h.api("/api/signup", { ...form, body: "email=a%40b.co" })).toBeNull(); // JSON layer steps aside
    const res = await h.site("/api/signup", { ...form, body: "email=Page%40Example.com&website=&source=home" });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(h.db.raw.prepare("SELECT email FROM email_signups").all()).toEqual([{ email: "page@example.com" }]);
    const bad = await h.site("/api/signup", { ...form, body: "email=nope" });
    expect(bad.status).toBe(400);
    expect(h.db.count("email_signups")).toBe(1);
  });
});

describe("GET /api/collections", () => {
  it("lists collections that have priced products, with counts, in the chosen currency", async () => {
    const h = makeHarness();
    const usd = await body(await h.api("/api/collections"));
    expect(usd["currency"]).toBe("USD");
    expect((usd["collections"] as { slug: string; productCount: number }[]).map((c) => [c.slug, c.productCount])).toEqual([["handhelds", 2], ["loot", 1]]);
    h.db.raw.exec("DELETE FROM variant_prices WHERE currency = 'AUD' AND variant_id IN ('var_c1','var_c2')");
    const aud = await body(await h.api("/api/collections?currency=AUD"));
    expect((aud["collections"] as { slug: string }[]).map((c) => c.slug)).toEqual(["handhelds"]);
    expect((await h.api("/api/collections", { method: "POST" }))!.status).toBe(405);
  });
});

describe("GET /media/*", () => {
  function fakeBucket(objects: Record<string, { body: string; type: string }>): R2Bucket {
    return {
      async get(key: string, opts?: { range?: Headers; onlyIf?: Headers }) {
        const o = objects[key];
        if (!o) return null;
        const size = o.body.length;
        const range = opts?.range?.get("range");
        const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
        let slice = o.body;
        let r: unknown;
        if (m) {
          const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
          const end = m[1] && m[2] ? Number(m[2]) : size - 1;
          slice = o.body.slice(start, end + 1);
          // Real R2 (and miniflare) can return every key, with the unused ones undefined: `"suffix" in r` is then true.
          r = m[1] ? { offset: start, length: end - start + 1, suffix: undefined } : { suffix: Number(m[2]), offset: undefined, length: undefined };
        }
        if (opts?.onlyIf?.get("if-none-match") === '"etag1"') return { size, httpEtag: '"etag1"', writeHttpMetadata: (h: Headers) => h.set("content-type", o.type) };
        return { body: new Response(slice).body, size, httpEtag: '"etag1"', range: r, writeHttpMetadata: (h: Headers) => h.set("content-type", o.type) };
      },
    } as unknown as R2Bucket;
  }

  it("answers 503 when the bucket is not bound", async () => {
    const h = makeHarness();
    const res = await h.api("/media/media/2026/12/a-1.webp");
    expect([res!.status, await body(res)]).toEqual([503, { error: "media_not_configured" }]);
  });

  it("passes an object through with immutable year-long caching", async () => {
    const h = makeHarness({ media: fakeBucket({ "media/2026/12/a-1.webp": { body: "IMAGEBYTES", type: "image/webp" } }) });
    const res = await h.api("/media/media/2026/12/a-1.webp");
    expect(res!.status).toBe(200);
    expect(res!.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res!.headers.get("content-type")).toBe("image/webp");
    expect(res!.headers.get("etag")).toBe('"etag1"');
    expect(res!.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await res!.text()).toBe("IMAGEBYTES");
    const head = await h.api("/media/media/2026/12/a-1.webp", { method: "HEAD" });
    expect([head!.status, await head!.text()]).toEqual([200, ""]);
  });

  it("supports byte ranges for video and conditional requests", async () => {
    const h = makeHarness({ media: fakeBucket({ "media/2026/12/v.mp4": { body: "0123456789", type: "video/mp4" } }) });
    const part = await h.api("/media/media/2026/12/v.mp4", { headers: { range: "bytes=2-5" } });
    expect(part!.status).toBe(206);
    expect(part!.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await part!.text()).toBe("2345");
    const open = await h.api("/media/media/2026/12/v.mp4", { headers: { range: "bytes=0-" } });
    expect([open!.status, open!.headers.get("content-range"), open!.headers.get("content-length")]).toEqual([206, "bytes 0-9/10", "10"]);
    const tail = await h.api("/media/media/2026/12/v.mp4", { headers: { range: "bytes=-3" } });
    expect(tail!.headers.get("content-range")).toBe("bytes 7-9/10");
    const cond = await h.api("/media/media/2026/12/v.mp4", { headers: { "if-none-match": '"etag1"' } });
    expect(cond!.status).toBe(304);
  });

  it("404s on a missing object and on anything that is not a generated key", async () => {
    const h = makeHarness({ media: fakeBucket({ "media/2026/12/a.webp": { body: "x", type: "image/webp" }, "secret/file.txt": { body: "s", type: "text/plain" } }) });
    for (const path of ["/media/media/2026/12/missing.webp", "/media/secret/file.txt", "/media/media/../secret/file.txt", "/media/media/%2e%2e/secret/file.txt", "/media/media//2026/a.webp", "/media/media/2026/a%00.webp", "/media/", "/media/media/%E0%A4%A", `/media/media/${"a".repeat(400)}`]) {
      expect((await h.api(path))!.status, path).toBe(404);
    }
    expect((await h.api("/media/media/2026/12/a.webp", { method: "POST" }))!.status).toBe(405);
  });
});

describe("routing", () => {
  it("returns null for paths that are not ours", async () => {
    const h = makeHarness();
    for (const path of ["/", "/api/products", "/api/checkout", "/api/other", "/medias/x"]) expect(await h.api(path), path).toBeNull();
  });
});
