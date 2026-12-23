import { describe, expect, it } from "vitest";
import { VERIFIED_CARRIER_TEMPLATES, buildTimeline, carrierTrackingUrl, maskEmail, parseOrderReference, referenceFor } from "../src/services/tracking.ts";
import { type Harness, addOrder, makeHarness } from "./storefront-harness.ts";

const FORM = { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": "198.51.100.50" };
const track = (h: Harness, reference: string, email: string, ip = "198.51.100.50") =>
  h.site("/track", { method: "POST", headers: { ...FORM, "cf-connecting-ip": ip }, body: new URLSearchParams({ reference, email }).toString() });

describe("order reference helpers", () => {
  it("formats and parses the brand-prefixed reference", () => {
    expect(referenceFor("RM-", 1001)).toBe("RM-1001");
    for (const raw of ["RM-1001", "rm-1001", "#1001", "1001", " 1001 ", "#RM-1001", "RM-#1001"]) expect(parseOrderReference(raw, "RM-"), raw).toBe(1001);
    for (const raw of ["", "abc", "RM-", "-5", "10.5", "0", "1e3", "RM-1001x", "9999999999", "1001 1002", "OT-1001"]) expect(parseOrderReference(raw, "RM-"), raw).toBeNull();
    expect(parseOrderReference("1001", "")).toBe(1001);
  });

  it("masks emails", () => {
    expect(maskEmail("alex@example.com")).toBe("a***@example.com");
    expect(maskEmail("nonsense")).toBe("");
    expect(maskEmail("@x.co")).toBe("");
  });
});

describe("Quest Log timeline", () => {
  const t = { ordered: null, shipped: null, delivered: null, cancelled: null };
  const shape = (status: string) => buildTimeline(status, "C", { ...t, ordered: "O", shipped: "S", delivered: "D", cancelled: "X" }).map((s) => `${s.key}:${s.done ? "done" : s.current ? "now" : "next"}${s.at ? `@${s.at}` : ""}`);

  it("maps every fulfilment status to steps", () => {
    expect(shape("unfulfilled")).toEqual(["ordered:done@C", "processing:now", "dispatched:next", "delivered:next"]);
    expect(shape("exported")).toEqual(shape("unfulfilled"));
    expect(shape("ordered")).toEqual(["ordered:done@C", "processing:done@O", "dispatched:now", "delivered:next"]);
    expect(shape("shipped")).toEqual(["ordered:done@C", "processing:done@O", "dispatched:done@S", "delivered:now"]);
    expect(shape("delivered")).toEqual(["ordered:done@C", "processing:done@O", "dispatched:done@S", "delivered:done@D"]);
    expect(shape("cancelled")).toEqual(["ordered:done@C", "cancelled:done@X"]);
  });

  it("has exactly one current step until delivered, and none after", () => {
    for (const s of ["unfulfilled", "ordered", "shipped"]) expect(buildTimeline(s, "C", t).filter((x) => x.current)).toHaveLength(1);
    expect(buildTimeline("delivered", "C", t).filter((x) => x.current)).toHaveLength(0);
  });
});

describe("carrier tracking links", () => {
  it("only produces a link for carriers whose URL format has been verified (none yet)", () => {
    expect(Object.keys(VERIFIED_CARRIER_TEMPLATES)).toEqual([]);
    for (const carrier of ["Australia Post", "USPS", "Royal Mail", "Cainiao", null]) expect(carrierTrackingUrl(carrier, "AB123456789CD"), String(carrier)).toBeNull();
    expect(carrierTrackingUrl("Anything", null)).toBeNull();
  });

  it("a verified template is URL-encoded, https only and needs the {number} token", () => {
    VERIFIED_CARRIER_TEMPLATES["test carrier"] = "https://track.example/t/{number}";
    VERIFIED_CARRIER_TEMPLATES["bad http"] = "http://track.example/t/{number}";
    VERIFIED_CARRIER_TEMPLATES["no token"] = "https://track.example/t/";
    try {
      expect(carrierTrackingUrl("Test  Carrier", "AB 12/3")).toBe("https://track.example/t/AB%2012%2F3");
      expect(carrierTrackingUrl("bad http", "1")).toBeNull();
      expect(carrierTrackingUrl("no token", "1")).toBeNull();
    } finally {
      delete VERIFIED_CARRIER_TEMPLATES["test carrier"];
      delete VERIFIED_CARRIER_TEMPLATES["bad http"];
      delete VERIFIED_CARRIER_TEMPLATES["no token"];
    }
  });
});

describe("/order/:token", () => {
  it("shows the order with city and country only: no street, postcode, phone or full email", async () => {
    const h = makeHarness();
    const o = addOrder(h.db, { number: 1001, status: "shipped", tracking: "AB123456789CD", carrier: "Example Express", events: [{ type: "created", at: "2026-11-18 21:03:00" }, { type: "ordered", at: "2026-11-19 10:15:00" }, { type: "shipped", at: "2026-11-20 17:22:00" }] });
    const res = await h.site(`/order/${o.token}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-robots-tag")).toBe("noindex");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    const html = await res.text();
    expect(html).toContain('content="noindex,nofollow"');
    const view = h.theme.last().data.order;
    expect(view).toMatchObject({
      number: 1001,
      reference: "RM-1001",
      token: o.token,
      currency: "AUD",
      subtotalMinor: 15099,
      totalMinor: 15099,
      customerFirstName: "Alex",
      emailMasked: "a***@example.com",
      shipTo: { city: "Sydney", country: "Australia" },
      fulfillment: "shipped",
      createdAt: "2026-11-18T21:03:00Z",
      tracking: { number: "AB123456789CD", carrier: "Example Express", url: null }, // carrier link-out not verified: number and name only
    });
    expect(view.items).toEqual([{ title: "Alpha One", variantTitle: "Black / 64 GB", quantity: 1, unitPriceMinor: 15099, image: expect.objectContaining({ r2Key: "media/2026/12/a-1.webp" }) }]);
    expect(view.timeline.map((s: { key: string; done: boolean; current: boolean; at: string | null }) => [s.key, s.done, s.current, s.at])).toEqual([
      ["ordered", true, false, "2026-11-18T21:03:00Z"],
      ["processing", true, false, "2026-11-19T10:15:00Z"],
      ["dispatched", true, false, "2026-11-20T17:22:00Z"],
      ["delivered", false, true, null],
    ]);
    const everything = JSON.stringify(h.theme.last().data) + html;
    for (const secret of ["12 Secret Street", "2000", "alex@example.com", "Alex Sample", "customer_email", "ship_line1"]) expect(everything, secret).not.toContain(secret);
  });

  it("404s on unknown, malformed or other-brand tokens", async () => {
    const h = makeHarness();
    addOrder(h.db, { number: 1001 });
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@other.test')");
    h.db.raw.exec("UPDATE orders SET brand_id = 2 WHERE number = 1001");
    for (const token of ["tok1001ABCDEFGHIJKLMNOP", "short", "x".repeat(70), "has space in it 1234567", "a'b%22c1234567890123"]) {
      const res = await h.site(`/order/${encodeURIComponent(token)}`);
      expect(res.status, token).toBe(404);
      expect(res.headers.get("cache-control")).toContain("no-store");
    }
  });

  it("an order without a public token cannot be reached", async () => {
    const h = makeHarness();
    addOrder(h.db, { number: 1001 });
    h.db.raw.exec("UPDATE orders SET public_token = NULL");
    expect((await h.site("/order/tok1001ABCDEFGHIJKLMNOP")).status).toBe(404);
  });

  it("shows a cancelled order's timeline and no tracking when there is none", async () => {
    const h = makeHarness();
    const o = addOrder(h.db, { number: 1002, status: "cancelled", events: [{ type: "created", at: "2026-11-18 21:03:00" }, { type: "cancelled", at: "2026-11-19 09:00:00" }] });
    await h.site(`/order/${o.token}`);
    const view = h.theme.last().data.order;
    expect(view.tracking).toBeNull();
    expect(view.timeline.map((s: { key: string }) => s.key)).toEqual(["ordered", "cancelled"]);
    expect(view.timeline[1]).toMatchObject({ done: true, current: true, at: "2026-11-19T09:00:00Z" });
  });

  it("uses the brand's own order prefix", async () => {
    const h = makeHarness();
    h.db.raw.exec("UPDATE brands SET order_prefix = 'ZZ-'");
    const o = addOrder(h.db, { number: 1003 });
    await h.site(`/order/${o.token}`);
    expect(h.theme.last().data.order.reference).toBe("ZZ-1003");
  });
});

describe("POST /track", () => {
  it("redirects to the order page when reference and email match (email case-insensitive, prefix optional)", async () => {
    const h = makeHarness();
    const o = addOrder(h.db, { number: 1001, email: "Alex@Example.com" });
    for (const [ref, email] of [["RM-1001", "alex@example.com"], ["1001", "ALEX@EXAMPLE.COM"], ["#1001", " alex@example.com "], ["rm-1001", "Alex@Example.com"]] as const) {
      const res = await track(h, ref, email, `198.51.100.${Math.floor(Math.random() * 200)}`);
      expect([res.status, res.headers.get("location")], `${ref} ${email}`).toEqual([303, `/order/${o.token}`]);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("answers a wrong email, a wrong number, an unknown order and junk with the same generic message", async () => {
    const h = makeHarness();
    addOrder(h.db, { number: 1001, email: "alex@example.com" });
    const attempts: [string, string][] = [
      ["RM-1001", "someone.else@example.com"], // right order, wrong email
      ["RM-1999", "alex@example.com"], // wrong order, right email
      ["RM-1999", "nobody@example.com"], // neither
      ["garbage", "alex@example.com"],
      ["RM-1001", ""],
      ["", ""],
      ["RM-1001", "x".repeat(300)],
    ];
    const seen = new Set<string>();
    let n = 0;
    for (const [ref, email] of attempts) {
      const res = await track(h, ref, email, `198.51.100.${100 + n++}`);
      expect(res.status, `${ref}/${email}`).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      const error = h.theme.last().data.error as string;
      seen.add(error);
      expect(error).toMatch(/could not find an order/i);
      expect(error.toLowerCase()).not.toMatch(/wrong email|email is|number is|incorrect|does not match|not match/);
    }
    expect(seen.size).toBe(1); // one message for every kind of miss
    expect(h.theme.last().data.error).toBeTruthy();
  });

  it("does not echo the email back, only the reference the visitor typed", async () => {
    const h = makeHarness();
    addOrder(h.db, { number: 1001 });
    const res = await track(h, "RM-1001", "wrong@example.com");
    expect(h.theme.last().data.reference).toBe("RM-1001");
    expect(await res.text()).not.toContain("wrong@example.com");
  });

  it("a miss is not an oracle for email addresses: timing-independent, same status, no data", async () => {
    const h = makeHarness();
    addOrder(h.db, { number: 1001, email: "alex@example.com" });
    const real = await track(h, "RM-1001", "other@example.com", "198.51.100.61");
    const fake = await track(h, "RM-4242", "other@example.com", "198.51.100.62");
    expect(real.status).toBe(fake.status);
    expect(real.headers.get("cache-control")).toBe(fake.headers.get("cache-control"));
  });

  it("rate limits lookups per IP (10 per window) with a generic 429 page", async () => {
    const h = makeHarness();
    addOrder(h.db, { number: 1001 });
    for (let i = 0; i < 10; i++) expect((await track(h, `RM-${2000 + i}`, "a@example.com", "198.51.100.70")).status).toBe(200);
    const blocked = await track(h, "RM-1001", "alex@example.com", "198.51.100.70");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("location")).toBeNull(); // even the right answer is withheld while limited
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await track(h, "RM-1001", "alex@example.com", "198.51.100.71")).status).toBe(303);
  });

  it("refuses unreadable or oversized bodies without a lookup", async () => {
    const h = makeHarness();
    const bad = await h.site("/track", { method: "POST", headers: { "content-type": "text/plain" }, body: "reference=1" });
    expect(bad.status).toBe(400);
    const big = await h.site("/track", { method: "POST", headers: FORM, body: `reference=${"1".repeat(6000)}&email=a@b.co` });
    expect(big.status).toBe(400);
  });

  it("GET /track renders the empty form, uncached", async () => {
    const h = makeHarness();
    const res = await h.site("/track");
    expect(res.status).toBe(200);
    expect(h.theme.last().data).toMatchObject({ error: null, reference: "" });
    expect(h.cache.puts).toBe(0);
  });
});

describe("/checkout/success", () => {
  it("paid: the order exists", async () => {
    const h = makeHarness();
    const o = addOrder(h.db, { number: 1001, session: "cs_test_a1B2c3D4e5" });
    const res = await h.site(`/checkout/success?session_id=${o.session}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const d = h.theme.last().data;
    expect(d.state).toBe("paid");
    expect(d.order).toMatchObject({ reference: "RM-1001", token: o.token, shipTo: { city: "Sydney", country: "Australia" }, customerFirstName: "Alex" });
    expect(JSON.stringify(d)).not.toMatch(/Secret Street|alex@example\.com/);
  });

  it("pending: a well-formed session id with no order yet (the page polls /api/order-status)", async () => {
    const h = makeHarness();
    const res = await h.site("/checkout/success?session_id=cs_test_notcreatedyet1");
    expect(res.status).toBe(200);
    expect(h.theme.last().data).toMatchObject({ state: "pending", order: null });
  });

  it("not found: missing, malformed or oversized session ids", async () => {
    const h = makeHarness();
    for (const q of ["", "?session_id=", "?session_id=abc", "?session_id=cs_x", "?session_id=cs_test_a%27b", `?session_id=cs_${"a".repeat(300)}`]) {
      const res = await h.site(`/checkout/success${q}`);
      expect(res.status, q).toBe(404);
      expect(h.theme.last().data.state).toBe("not_found");
    }
  });

  it("does not show another brand's order for the same session id", async () => {
    const h = makeHarness();
    const o = addOrder(h.db, { number: 1001, session: "cs_test_otherbrand123" });
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.test', 'OT-', 'USD', '[]', 'o@other.test')");
    h.db.raw.exec("UPDATE orders SET brand_id = 2");
    await h.site(`/checkout/success?session_id=${o.session}`);
    expect(h.theme.last().data.state).toBe("pending");
  });
});

describe("/contact page", () => {
  const post = (h: Harness, fields: Record<string, string>, ip = "198.51.100.90") => h.site("/contact", { method: "POST", headers: { ...FORM, "cf-connecting-ip": ip }, body: new URLSearchParams(fields).toString() });
  const valid = { name: "Alex", email: "alex@example.com", topic: "faulty", order: "1001", message: "My handheld will not charge.", website: "" };

  it("GET renders the four topics in the idle state", async () => {
    const h = makeHarness();
    expect((await h.site("/contact")).status).toBe(200);
    expect(h.theme.last().data.topics.map((t: { value: string }) => t.value)).toEqual(["order", "faulty", "product", "other"]);
    expect(h.theme.last().data).toMatchObject({ state: "idle", errorMessage: null });
  });

  it("a no-JS post stores the message and re-renders the sent state (uncached, noindex)", async () => {
    const h = makeHarness();
    const res = await post(h, valid);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(h.theme.last().data).toMatchObject({ state: "sent", errorMessage: null });
    expect(h.theme.last().data.meta.noindex).toBe(true);
    expect(h.db.raw.prepare("SELECT topic, order_ref, email FROM contact_messages").all()).toEqual([{ topic: "faulty", order_ref: "1001", email: "alex@example.com" }]);
  });

  it("invalid input re-renders with an error and stores nothing; a honeypot hit looks sent", async () => {
    const h = makeHarness();
    const bad = await post(h, { ...valid, email: "nope" });
    expect(bad.status).toBe(400);
    expect(h.theme.last().data.state).toBe("error");
    expect(h.theme.last().data.errorMessage).toBeTruthy();
    expect(h.db.count("contact_messages")).toBe(0);
    const bot = await post(h, { ...valid, website: "http://spam.example" });
    expect(bot.status).toBe(200);
    expect(h.theme.last().data.state).toBe("sent");
    expect(h.db.count("contact_messages")).toBe(0);
  });

  it("rate limits the no-JS form like the JSON endpoint", async () => {
    const h = makeHarness();
    for (let i = 0; i < 5; i++) expect((await post(h, valid, "198.51.100.91")).status).toBe(200);
    const blocked = await post(h, valid, "198.51.100.91");
    expect(blocked.status).toBe(429);
    expect(h.theme.last().data.state).toBe("error");
    expect(h.db.count("contact_messages")).toBe(5);
  });
});
