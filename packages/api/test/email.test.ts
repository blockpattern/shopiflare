import { referenceTheme } from "@shopiflare/shared";
import { describe, expect, it } from "vitest";
import { submitContact } from "../src/services/contact.ts";
import { DEFAULT_DAILY_LIMIT } from "../src/addons/emails.ts";
import { createWorker } from "../src/index.ts";
import { CONTACT_EMAIL_DAILY_CAP, FREE_PLAN_DAY, flushOutbox, formatMinor, fillTemplate, oneLine, textToHtml } from "../src/services/email.ts";
import { harness, type Harness } from "./ops-harness.ts";

interface Call { url: string; headers: Headers; body: any }
function fakeResend(reply: (n: number) => { status?: number; body?: unknown } | "network") {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body ?? "{}")) });
    const out = reply(calls.length - 1);
    if (out === "network") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(out.body ?? { id: `re_msg_${calls.length}` }), { status: out.status ?? 200 });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function configure(h: Harness): void {
  h.env.RESEND_API_KEY = "re_test_key";
  h.env.EMAIL_FROM = "Shop <orders@mail.example.test>";
}

describe("order confirmation email", () => {
  it("queues one email in the same batch as the order, and not twice for a replay", async () => {
    const h = harness();
    const id = await h.makeOrder("cs_1", { email: "Bea@Example.com" });
    const rows = h.rows("SELECT kind, ref, to_email, status, dedupe_key FROM email_outbox");
    expect(rows).toEqual([{ kind: "order_confirmation", ref: id, to_email: "Bea@Example.com", status: "queued", dedupe_key: `order_confirmation:${id}` }]);
    await h.makeOrder("cs_1"); // the same Stripe session again: the order guard returns no statements
    expect(h.rows("SELECT id FROM email_outbox")).toHaveLength(1);
  });

  it("is skipped, not sent, while Resend is not configured", async () => {
    const h = harness();
    await h.makeOrder("cs_1");
    const f = fakeResend(() => ({}));
    const out = await flushOutbox(h.env, { fetchImpl: f.impl });
    expect(out.map((o) => o.status)).toEqual(["skipped"]);
    expect(f.calls).toHaveLength(0);
    expect(h.rows("SELECT status, error FROM email_outbox")[0]).toMatchObject({ status: "skipped" });
  });

  it("sends through Resend with the outbox id as the idempotency key and records it on the order", async () => {
    const h = harness();
    configure(h);
    const id = await h.makeOrder("cs_1", { email: "bea@example.com", name: "Bea Buyer", total: 19999 });
    const f = fakeResend(() => ({ body: { id: "re_abc" } }));
    const out = await flushOutbox(h.env, { fetchImpl: f.impl });
    expect(out.map((o) => o.status)).toEqual(["sent"]);
    const [call] = f.calls;
    expect(call!.url).toBe("https://api.resend.com/emails");
    expect(call!.headers.get("authorization")).toBe("Bearer re_test_key");
    const row = h.rows("SELECT * FROM email_outbox")[0];
    expect(call!.headers.get("idempotency-key")).toBe(row.id);
    expect(call!.body).toMatchObject({ from: "Shop <orders@mail.example.test>", to: ["bea@example.com"] });
    expect(call!.body.subject).toMatch(/^Your order [A-Z]+-1001$/);
    expect(call!.body.text).toContain("Hi Bea Buyer,");
    expect(call!.body.text).toContain("AUD 199.99");
    const token = h.rows("SELECT public_token FROM orders WHERE id = ?", id)[0].public_token;
    expect(call!.body.text).toContain(`/order/${token}`);
    expect(call!.body.html).toContain("<a href=");
    expect(call!.body.reply_to).toBeTruthy();
    expect(row).toMatchObject({ status: "sent", attempts: 1, provider_id: "re_abc" });
    expect(h.rows("SELECT message FROM order_events WHERE order_id = ? AND type = 'email'", id)[0].message).toContain("bea@example.com");
    // nothing left to send
    expect(await flushOutbox(h.env, { fetchImpl: f.impl })).toEqual([]);
    expect(f.calls).toHaveLength(1);
  });

  it("retries transient failures, gives up on permanent ones", async () => {
    const h = harness();
    configure(h);
    await h.makeOrder("cs_1");
    const f = fakeResend((n) => (n === 0 ? { status: 500, body: { name: "application_error" } } : n === 1 ? "network" : { status: 403, body: { name: "validation_error", message: "domain is not verified" } }));
    expect((await flushOutbox(h.env, { fetchImpl: f.impl }))[0]!.status).toBe("queued");
    expect((await flushOutbox(h.env, { fetchImpl: f.impl }))[0]!.status).toBe("queued");
    expect((await flushOutbox(h.env, { fetchImpl: f.impl }))[0]!.status).toBe("failed");
    const row = h.rows("SELECT status, attempts, error FROM email_outbox")[0];
    expect(row).toMatchObject({ status: "failed", attempts: 3 });
    expect(row.error).toContain("403");
    expect(h.rows("SELECT message FROM order_events WHERE type = 'email'")[0].message).toContain("failed");
  });

  it("waits out a used-up day: a 429 is not a try, and the hourly cron sends it without a visitor", async () => {
    const h = harness();
    configure(h);
    await h.makeOrder("cs_1");
    await h.makeOrder("cs_2");
    const full = fakeResend(() => ({ status: 429, body: { name: "daily_quota_exceeded" } }));
    for (let i = 0; i < 9; i++) expect(await flushOutbox(h.env, { fetchImpl: full.impl })).toMatchObject([{ status: "queued" }]);
    expect(full.calls).toHaveLength(9); // the second order does not ask in vain
    expect(h.rows("SELECT DISTINCT status, attempts FROM email_outbox")).toEqual([{ status: "queued", attempts: 0 }]);
    expect(h.rows("SELECT id FROM order_events WHERE type = 'email'")).toEqual([]);

    const f = fakeResend(() => ({}));
    const real = globalThis.fetch;
    globalThis.fetch = f.impl;
    try {
      const at = (cron: string, minute: number) => { const later: Promise<unknown>[] = []; void createWorker({ theme: referenceTheme() }).scheduled!({ cron, scheduledTime: Date.UTC(2027, 0, 1, 0, minute), noRetry() {} } as never, h.env, { waitUntil: (p: Promise<unknown>) => void later.push(p), passThroughOnException() {} } as never); return Promise.all(later); };
      await at("17,47 * * * *", 47);
      expect(f.calls).toHaveLength(0); // that run belongs to the add-ons
      await at("17,47 * * * *", 17);
      expect(f.calls).toHaveLength(2);
      expect(h.rows("SELECT DISTINCT status FROM email_outbox")).toEqual([{ status: "sent" }]);
      await h.makeOrder("cs_3");
      await at("17 * * * *", 17);
      expect(f.calls).toHaveLength(3);
    } finally { globalThis.fetch = real; }
  });
  for (const code of [429, 409, 500, 422]) it(`two runs at the same moment, the second told ${code}: what was sent stays sent, with one line on the order`, async () => {
    const h = harness();
    configure(h);
    await h.makeOrder("cs_1");
    let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
    let begun!: () => void; const asked = new Promise<void>((r) => { begun = r; });
    const slow = flushOutbox(h.env, { fetchImpl: (async () => { begun(); await gate; return new Response("{}", { status: code }); }) as never });
    await asked;
    const f = fakeResend(() => ({}));
    await flushOutbox(h.env, { fetchImpl: f.impl });
    open(); await slow;
    expect(h.rows("SELECT status, attempts, error FROM email_outbox")).toEqual([{ status: "sent", attempts: 1, error: null }]);
    expect(await flushOutbox(h.env, { fetchImpl: f.impl })).toEqual([]);
    expect(f.calls).toHaveLength(1);
    expect(h.rows("SELECT message FROM order_events WHERE type = 'email'")).toHaveLength(1);
  });
  it("after an unclear answer it asks again only while the provider knows the key; a full day is a clear answer", async () => {
    for (const first of ["network", 503, 409, 429, "stopped"] as const) {
      const h = harness();
      configure(h);
      await h.makeOrder("cs_1");
      const old = () => h.db.raw.exec("UPDATE email_outbox SET claimed_at = datetime(claimed_at, '-25 hours')");
      if (first === "stopped") h.db.raw.exec("UPDATE email_outbox SET claimed_at = datetime('now')"); // the run ended before it could write anything down
      else await flushOutbox(h.env, { fetchImpl: fakeResend(() => (first === "network" ? "network" : { status: first })).impl });
      if (first === 503) await flushOutbox(h.env, { fetchImpl: fakeResend(() => ({ status: 429 })).impl }); // does not make the first answer any clearer
      old();
      const f = fakeResend(() => ({}));
      const [out] = await flushOutbox(h.env, { fetchImpl: f.impl });
      expect([out!.status, f.calls.length], String(first)).toEqual(first === 429 ? ["sent", 1] : ["failed", 0]);
      if (first !== 429) expect(h.rows("SELECT message FROM order_events WHERE type = 'email'")[0].message).toContain("may have arrived");
    }
  });
  it("the defaults leave room for orders on the free plan", () => {
    expect(FREE_PLAN_DAY - DEFAULT_DAILY_LIMIT - CONTACT_EMAIL_DAILY_CAP).toBeGreaterThanOrEqual(15);
  });

  it("uses the saved template and keeps header-breaking characters out of the subject", async () => {
    const h = harness();
    configure(h);
    await h.json("PUT", "/api/admin/settings/emails", { body: { templates: { order_confirmation: { subject: "Thanks {{customer_name}} {{order_reference}}", body: "Order {{order_reference}} total {{order_total}}" } } } });
    await h.makeOrder("cs_1", { name: "Bea\r\nBcc: x@evil.test" });
    const f = fakeResend(() => ({}));
    await flushOutbox(h.env, { fetchImpl: f.impl });
    expect(f.calls[0]!.body.subject).not.toMatch(/[\r\n]/);
    expect(f.calls[0]!.body.subject).toMatch(/^Thanks Bea Bcc: x@evil\.test [A-Z]+-1001$/);
    expect(f.calls[0]!.body.text).toMatch(/^Order [A-Z]+-1001 total AUD 199\.99$/);
  });
});

describe("admin resend", () => {
  it("answers 409 until email is configured, then sends and audits", async () => {
    const h = harness();
    const id = await h.makeOrder("cs_1");
    const no = await h.json("POST", `/api/admin/orders/${id}/resend-confirmation`, { body: {} });
    expect(no.status).toBe(409);
    expect(no.body.error).toBe("email_not_configured");
    configure(h);
    const f = fakeResend(() => ({}));
    const ok = await h.json("POST", `/api/admin/orders/${id}/resend-confirmation`, { body: {}, fetchImpl: f.impl });
    expect(ok.status).toBe(200);
    expect(ok.body.email.status).toBe("sent");
    expect(f.calls).toHaveLength(1);
    expect(h.rows("SELECT id FROM audit_log WHERE action = 'order.resend_confirmation'")).toHaveLength(1);
    expect((await h.json("POST", "/api/admin/orders/nope/resend-confirmation", { body: {}, fetchImpl: f.impl })).status).toBe(404);
  });
});

describe("contact notification", () => {
  it("queues one email to the support address with the customer as Reply-To, and none for a bot", async () => {
    const h = harness();
    configure(h);
    const support = h.rows("SELECT support_email FROM brands WHERE id = 1")[0].support_email;
    await submitContact(h.env, { name: "Kari Berg", email: "Kari@Example.com", topic: "order", message: "Where is my order please?", website: "" }, { country: "AU" });
    await submitContact(h.env, { name: "Bot", email: "bot@example.com", topic: "other", message: "buy my pills now", website: "http://spam" }, { country: null });
    const rows = h.rows("SELECT kind, to_email, reply_to FROM email_outbox");
    expect(rows).toEqual([{ kind: "contact_notification", to_email: support, reply_to: "kari@example.com" }]);
    const f = fakeResend(() => ({}));
    expect((await flushOutbox(h.env, { fetchImpl: f.impl }))[0]!.status).toBe("sent");
    expect(f.calls[0]!.body).toMatchObject({ to: [support], reply_to: "kari@example.com" });
    expect(f.calls[0]!.body.text).toContain("Where is my order please?");
  });
});

describe("contact flood protection", () => {
  it("stores every message but stops queueing notification emails past the daily cap, so order confirmations keep their quota", async () => {
    const h = harness();
    configure(h);
    for (let i = 0; i < CONTACT_EMAIL_DAILY_CAP + 5; i++) {
      await submitContact(h.env, { name: `Person ${i}`, email: `p${i}@example.com`, topic: "other", message: "Hello, this is a real question", website: "" }, { country: null });
    }
    expect(h.rows("SELECT COUNT(*) AS n FROM contact_messages")[0].n).toBe(CONTACT_EMAIL_DAILY_CAP + 5);
    expect(h.rows("SELECT COUNT(*) AS n FROM email_outbox WHERE kind = 'contact_notification'")[0].n).toBe(CONTACT_EMAIL_DAILY_CAP);
    // An order confirmation is always queued (it has no cap) and is sent before older contact notifications.
    const id = await h.makeOrder("cs_1");
    const f = fakeResend(() => ({}));
    const out = await flushOutbox(h.env, { fetchImpl: f.impl });
    expect(f.calls[0]!.body.subject).not.toContain("Contact form");
    expect(out.length).toBeGreaterThan(0);
    expect(id).toBeTruthy();
  });
});

describe("helpers", () => {
  it("formats minor units without floats and fills templates", () => {
    expect(formatMinor(19999, "AUD")).toBe("AUD 199.99");
    expect(formatMinor(5, "USD")).toBe("USD 0.05");
    expect(fillTemplate("Hi {{ name }} {{missing}}!", { name: "Bea" })).toBe("Hi Bea !");
    expect(oneLine("a\r\nb")).toBe("a b");
    expect(textToHtml("<b>x</b> https://shop.test/order/abc")).toContain("&lt;b&gt;x&lt;/b&gt; <a href=\"https://shop.test/order/abc\">");
  });
});
