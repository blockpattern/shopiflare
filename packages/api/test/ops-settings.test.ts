import { describe, expect, it } from "vitest";
import { MAX_QUANTITY_PER_LINE, createCheckoutSession } from "../src/services/checkout.ts";
import { getDashboard } from "../src/services/dashboard.ts";
import { CHECKOUT_QTY_CEILING, taxPreview } from "../src/services/settings.ts";
import { fakeStripe, harness } from "./ops-harness.ts";

const version = (h: ReturnType<typeof harness>) => h.rows("SELECT content_version AS v FROM brands WHERE id = 1")[0].v as number;

describe("settings", () => {
  it("reads everything the screen needs and never leaks secrets", async () => {
    const h = harness();
    h.env.STRIPE_SECRET_KEY = "sk_test_abc";
    h.env.STRIPE_WEBHOOK_SECRET = "whsec_abc";
    const s = (await h.json("GET", "/api/admin/settings")).body;
    expect(s.brand).toMatchObject({ name: "Example Shop", orderPrefix: "RM-" });
    expect(s.markets.allowedCountries).toEqual(["US", "AU", "NZ", "GB"]);
    expect(s.markets.currencies.find((c: any) => c.currency === "NZD").enabled).toBe(false);
    expect(s.tax).toEqual({ mode: "none", rateBp: 0 });
    expect(s.checkout).toEqual({ maxQtyPerLine: 10, hardMaxQtyPerLine: 10 });
    expect(s.emails.sendingConfigured).toBe(false);
    expect(Object.keys(s.emails.templates)).toContain("order_confirmation");
    expect(s.staffCount).toBe(2);
    expect(JSON.stringify(s)).not.toContain("sk_test_abc");
    expect(JSON.stringify(s)).not.toContain("whsec_abc");
    const st = (await h.json("GET", "/api/admin/settings/status")).body;
    expect(st.stripe).toMatchObject({ secretKey: "set", mode: "test", webhookSecret: "set", webhookUrl: "https://shop.example/api/stripe/webhook" });
    expect(st.stripe.events).toContain("charge.refunded");
  });

  it("keeps an optional admin logo: falls back to the store logo, never flushes the storefront cache, and is shown in the admin's /me", async () => {
    const h = harness();
    const me = async () => (await h.json("GET", "/api/admin/me")).body;
    expect((await me()).branding).toEqual({ name: "Example Shop", logoR2Key: null, storeUrl: "https://shop.example" });
    await h.json("PUT", "/api/admin/settings/brand", { body: { logoR2Key: "media/store.webp" } });
    expect((await me()).branding.logoR2Key).toBe("media/store.webp");
    const v0 = version(h);
    const r = (await h.json("PUT", "/api/admin/settings/brand", { body: { adminLogoR2Key: "media/admin.webp" } })).body;
    expect(r.brand.adminLogoR2Key).toBe("media/admin.webp");
    expect(version(h)).toBe(v0); // admin-only change: the public cache is left alone
    expect((await me()).branding.logoR2Key).toBe("media/admin.webp");
    await h.json("PUT", "/api/admin/settings/brand", { body: { adminLogoR2Key: null } });
    expect((await me()).branding.logoR2Key).toBe("media/store.webp");
    expect(JSON.parse(h.rows("SELECT diff_json FROM audit_log WHERE action = 'settings.brand' ORDER BY rowid DESC LIMIT 1")[0].diff_json).adminLogoR2Key).toEqual({ from: "media/admin.webp", to: null });
  });

  it("updates brand fields (validated, audited, version bump); null clears optional ones", async () => {
    const h = harness();
    const v0 = version(h);
    const r = (await h.json("PUT", "/api/admin/settings/brand", { as: "staff@example.com", body: { name: "New Name", legalName: null, abn: " 12 345 ", supportEmail: "help@example.com" } })).body;
    expect(r.brand).toMatchObject({ name: "New Name", legalName: null, abn: "12 345", supportEmail: "help@example.com" });
    expect(version(h)).toBe(v0 + 1);
    expect(JSON.parse(h.rows("SELECT diff_json FROM audit_log WHERE action = 'settings.brand'")[0].diff_json).name).toEqual({ from: "Example Shop", to: "New Name" });
    expect((await h.json("PUT", "/api/admin/settings/brand", { body: { name: "" } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/brand", { body: { supportEmail: "nope" } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/brand", { body: { orderPrefix: "ZZ-" } })).status).toBe(400); // not editable
    expect((await h.json("PUT", "/api/admin/settings/brand", { body: { name: "[CONFIRM name]" } })).status).toBe(422);
    const c = (await h.json("PUT", "/api/admin/settings/brand", { body: { businessAddress: " 1 Test St, Sydney NSW 2000 ", phone: "+61 2 1234 5678" } })).body;
    expect(c.brand).toMatchObject({ businessAddress: "1 Test St, Sydney NSW 2000", phone: "+61 2 1234 5678" });
    expect(version(h)).toBe(v0 + 2);
    const cleared = (await h.json("PUT", "/api/admin/settings/brand", { body: { businessAddress: "", phone: null } })).body;
    expect(cleared.brand).toMatchObject({ businessAddress: null, phone: null });
    const same = (await h.json("PUT", "/api/admin/settings/brand", { body: { name: "New Name" } })).body;
    expect(same.contentVersion).toBe(v0 + 3); // no change: no bump
  });

  it("markets and tax are owner only; markets validate countries and the default currency", async () => {
    const h = harness();
    expect((await h.json("PUT", "/api/admin/settings/markets", { as: "staff@example.com", body: { allowedCountries: ["US"], defaultCurrency: "USD" } })).status).toBe(403);
    expect((await h.json("PUT", "/api/admin/settings/tax", { as: "staff@example.com", body: { mode: "none", rateBp: 0 } })).status).toBe(403);
    const v0 = version(h);
    const m = await h.json("PUT", "/api/admin/settings/markets", { body: { allowedCountries: ["us", "gb", "US"], defaultCurrency: "usd" } });
    expect(m.body.markets).toMatchObject({ allowedCountries: ["US", "GB"], defaultCurrency: "USD" });
    expect(version(h)).toBe(v0 + 1);
    expect(JSON.parse(h.rows("SELECT allowed_countries FROM brands")[0].allowed_countries)).toEqual(["US", "GB"]);
    expect((await h.json("PUT", "/api/admin/settings/markets", { body: { allowedCountries: ["US"], defaultCurrency: "NZD" } })).body.error).toBe("currency_not_enabled"); // NZD disabled in the seed
    expect((await h.json("PUT", "/api/admin/settings/markets", { body: { allowedCountries: [], defaultCurrency: "USD" } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/markets", { body: { allowedCountries: ["USA"], defaultCurrency: "USD" } })).status).toBe(400);
    const t = await h.json("PUT", "/api/admin/settings/tax", { body: { mode: "gst_inclusive", rateBp: 1000 } });
    expect(t.body.tax).toEqual({ mode: "gst_inclusive", rateBp: 1000 });
    expect((await h.json("PUT", "/api/admin/settings/tax", { body: { mode: "gst_inclusive", rateBp: 0 } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/tax", { body: { mode: "none", rateBp: 9000 } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/tax", { body: { mode: "none", rateBp: 500 } })).body.tax).toEqual({ mode: "none", rateBp: 0 });
    expect(h.rows("SELECT * FROM audit_log WHERE action IN ('settings.markets','settings.tax')")).toHaveLength(3);
  });

  it("tax preview uses integer maths (tax-inclusive)", async () => {
    expect(taxPreview({ mode: "gst_inclusive", rateBp: 1000, priceMinor: 14999 })).toEqual({ priceMinor: 14999, taxMinor: 1364, netMinor: 13635 });
    expect(taxPreview({ mode: "gst_inclusive", rateBp: 1000, priceMinor: 11000 })).toEqual({ priceMinor: 11000, taxMinor: 1000, netMinor: 10000 });
    expect(taxPreview({ mode: "none", rateBp: 1000, priceMinor: 11000 }).taxMinor).toBe(0);
    const h = harness();
    expect((await h.json("GET", "/api/admin/settings/tax-preview?mode=gst_inclusive&rateBp=1000&priceMinor=11000")).body.taxMinor).toBe(1000);
    expect((await h.json("GET", "/api/admin/settings/tax-preview?rateBp=1000")).status).toBe(400);
  });

  it("checkout max quantity is stored and enforced by the checkout service", async () => {
    expect(CHECKOUT_QTY_CEILING).toBe(MAX_QUANTITY_PER_LINE);
    const h = harness();
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    expect((await h.json("PUT", "/api/admin/settings/checkout", { body: { maxQtyPerLine: 11 } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/checkout", { body: { maxQtyPerLine: 0 } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/checkout", { body: { maxQtyPerLine: 2 } })).body.checkout.maxQtyPerLine).toBe(2);
    expect((await h.json("GET", "/api/admin/settings")).body.checkout.maxQtyPerLine).toBe(2);
    const stripe = fakeStripe(() => ({ body: { id: "cs_x", url: "https://checkout.stripe.test/x" } }));
    await expect(createCheckoutSession(h.env, { items: [{ variantId: "var_go_max", quantity: 3 }], currency: "USD" }, { fetchImpl: stripe.impl })).rejects.toMatchObject({ code: "invalid_cart" });
    expect(stripe.calls).toHaveLength(0);
  });

  it("stores email templates and blocks unconfirmed text", async () => {
    const h = harness();
    const r = (await h.json("PUT", "/api/admin/settings/emails", { body: { templates: { shipping_notice: { subject: "On its way", body: "Hi {{customer_name}}" } } } })).body;
    expect(r.emails.sendingConfigured).toBe(false);
    expect(r.note).toContain("not set up");
    expect(r.emails.templates.shipping_notice.subject).toBe("On its way");
    expect(r.emails.templates.order_confirmation.subject).toContain("{{order_reference}}"); // others keep their defaults
    expect((await h.json("GET", "/api/admin/settings")).body.emails.templates.shipping_notice.subject).toBe("On its way");
    expect((await h.json("PUT", "/api/admin/settings/emails", { body: { templates: { bogus: { subject: "a", body: "b" } } } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/emails", { body: { templates: { shipping_notice: { subject: "", body: "b" } } } })).status).toBe(400);
    expect((await h.json("PUT", "/api/admin/settings/emails", { body: { templates: { refund_notice: { subject: "a", body: "[CONFIRM refund days]" } } } })).status).toBe(422);
  });
});

describe("staff", () => {
  it("anyone on staff can list; only owners change; emails are lowercased", async () => {
    const h = harness();
    const list = (await h.json("GET", "/api/admin/staff", { as: "staff@example.com" })).body;
    expect(list.staff).toHaveLength(2);
    expect(list.me).toEqual({ email: "staff@example.com", role: "staff" });
    expect((await h.json("POST", "/api/admin/staff", { as: "staff@example.com", body: { email: "x@example.com", role: "staff" } })).status).toBe(403);
    expect((await h.json("PATCH", "/api/admin/staff", { as: "staff@example.com", body: { email: "staff@example.com", role: "owner" } })).status).toBe(403);
    expect((await h.json("DELETE", "/api/admin/staff?email=owner@example.com", { as: "staff@example.com" })).status).toBe(403);
    expect((await h.json("POST", "/api/admin/staff", { body: { email: "New.Person@Example.com", role: "staff" } })).body.staff).toEqual({ email: "new.person@example.com", role: "staff" });
    expect((await h.json("POST", "/api/admin/staff", { body: { email: "new.person@example.com", role: "owner" } })).body.error).toBe("already_exists");
    expect((await h.json("POST", "/api/admin/staff", { body: { email: "not-an-email", role: "staff" } })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/staff", { body: { email: "a@example.com", role: "admin" } })).status).toBe(400);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'staff.add'")).toHaveLength(1);
  });

  it("never removes or demotes the last owner (also with mixed-case emails)", async () => {
    const h = harness();
    expect((await h.json("DELETE", "/api/admin/staff?email=owner@example.com")).body.error).toBe("last_owner");
    expect((await h.json("PATCH", "/api/admin/staff", { body: { email: "OWNER@example.com", role: "staff" } })).body.error).toBe("last_owner");
    expect(h.rows("SELECT role FROM staff WHERE email = 'owner@example.com'")).toEqual([{ role: "owner" }]);
    // promote staff -> two owners -> the first can leave
    expect((await h.json("PATCH", "/api/admin/staff", { body: { email: "staff@example.com", role: "owner" } })).body.staff.role).toBe("owner");
    expect((await h.json("DELETE", "/api/admin/staff?email=owner@example.com")).body.ok).toBe(true);
    // the remaining owner is now the last one
    expect((await h.json("DELETE", "/api/admin/staff?email=staff@example.com", { as: "staff@example.com" })).body.error).toBe("last_owner");
    expect((await h.json("DELETE", "/api/admin/staff?email=ghost@example.com", { as: "staff@example.com" })).status).toBe(404);
    expect((await h.json("DELETE", "/api/admin/staff", { as: "staff@example.com" })).status).toBe(400);
    expect(h.rows("SELECT * FROM audit_log WHERE action IN ('staff.role','staff.remove')")).toHaveLength(2);
  });
});

describe("inbox", () => {
  function seed(h: ReturnType<typeof harness>) {
    h.db.raw.exec(
      "INSERT INTO contact_messages (id, brand_id, name, email, topic, order_ref, message, status, country, created_at) VALUES " +
        "('m1', 1, 'A', 'a@e.com', 'order', 'RM-1001', 'Where is it?', 'new', 'AU', '2026-12-01 10:00:00')," +
        "('m2', 1, 'B', 'b@e.com', 'other', NULL, 'Hello', 'new', 'US', '2026-12-01 11:00:00')," +
        "('m3', 1, 'C', 'c@e.com', 'other', NULL, 'Old', 'archived', NULL, '2026-11-01 11:00:00')",
    );
    h.db.raw.exec(
      "INSERT INTO email_signups (id, brand_id, email, source, created_at) VALUES ('s1', 1, 'x@e.com', 'home', '2026-12-01 09:00:00'), ('s2', 1, 'y@e.com', 'home', '2026-12-01 09:30:00'), ('s3', 1, '=cmd@e.com', NULL, '2026-12-01 09:45:00')",
    );
  }

  it("lists with counts, pages by keyset, reads, changes status, deletes (owner)", async () => {
    const h = harness();
    seed(h);
    const open = (await h.json("GET", "/api/admin/inbox/messages?limit=1")).body;
    expect(open.messages.map((m: any) => m.id)).toEqual(["m2"]);
    expect(open.counts).toEqual({ new: 2, read: 0, replied: 0, archived: 1 });
    const next = (await h.json("GET", `/api/admin/inbox/messages?limit=1&cursor=${encodeURIComponent(open.nextCursor)}`)).body;
    expect(next.messages.map((m: any) => m.id)).toEqual(["m1"]);
    expect(next.nextCursor).toBeNull();
    expect((await h.json("GET", "/api/admin/inbox/messages?status=archived")).body.messages.map((m: any) => m.id)).toEqual(["m3"]);
    expect((await h.json("GET", "/api/admin/inbox/messages?status=all")).body.messages).toHaveLength(3);
    expect((await h.json("GET", "/api/admin/inbox/messages?status=bogus")).status).toBe(400);
    expect((await h.json("GET", "/api/admin/inbox/messages/m1")).body.message).toMatchObject({ orderRef: "RM-1001", status: "new" }); // reading does not change status
    expect((await h.json("GET", "/api/admin/badges")).body.inboxCount).toBe(2);
    expect((await h.json("POST", "/api/admin/inbox/messages/m1/status", { as: "staff@example.com", body: { status: "replied" } })).body.message.status).toBe("replied");
    expect((await h.json("POST", "/api/admin/inbox/messages/m1/status", { body: { status: "weird" } })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/inbox/messages/nope/status", { body: { status: "read" } })).status).toBe(404);
    expect((await h.json("GET", "/api/admin/badges")).body.inboxCount).toBe(1);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'inbox.status'")).toHaveLength(1);
    expect((await h.json("DELETE", "/api/admin/inbox/messages/m2", { as: "staff@example.com" })).status).toBe(403);
    expect((await h.json("DELETE", "/api/admin/inbox/messages/m2")).body.ok).toBe(true);
    expect(JSON.stringify(h.rows("SELECT diff_json FROM audit_log WHERE action = 'inbox.delete'"))).not.toContain("Hello"); // the audit row does not keep the message
  });

  it("lists signups and exports them as formula-safe CSV", async () => {
    const h = harness();
    seed(h);
    const l = (await h.json("GET", "/api/admin/inbox/signups?limit=2")).body;
    expect(l.signups.map((s: any) => s.id)).toEqual(["s3", "s2"]);
    expect(l.nextCursor).toBeTruthy();
    expect((await h.json("GET", "/api/admin/inbox/signups?q=x@")).body.signups).toHaveLength(1);
    const res = await h.call("GET", "/api/admin/inbox/signups/export");
    expect(res.headers.get("content-type")).toContain("text/csv");
    const lines = (await res.text()).trim().split("\r\n");
    expect(lines[0]).toBe("Email,Source,Signed up");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain("'=cmd@e.com");
    expect((await h.json("DELETE", "/api/admin/inbox/signups/s1")).body.ok).toBe(true);
    expect((await h.json("DELETE", "/api/admin/inbox/signups/s1")).status).toBe(404);
  });
});

describe("audit log", () => {
  it("lists changes of the same second newest first, and pages through them without a gap", async () => {
    const h2 = harness();
    for (const id of ["m", "z", "a", "q", "b"]) h2.db.raw.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json, created_at) VALUES (?, 1, 'x', 'same.second', 'things', 't', '{}', '2026-01-01 00:00:00')").run(id);
    const seen: string[] = []; let cursor: string | null = null;
    do {
      const body: any = (await h2.json("GET", `/api/admin/audit?action=same.second&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`)).body;
      seen.push(...body.entries.map((e: any) => e.id)); cursor = body.nextCursor;
    } while (cursor);
    expect(seen).toEqual(["b", "q", "a", "z", "m"]);
  });
  it("filters by entity, actor, action, date; pages by keyset; truncates huge diffs in the list", async () => {
    const h = harness();
    await h.json("PUT", "/api/admin/content/announcement", { body: { value: { enabled: true, text: "Hi" } } });
    await h.json("POST", "/api/admin/pages", { as: "staff@example.com", body: { slug: "p", title: "P", bodyMd: "x".repeat(6000), published: false } });
    await h.json("PUT", "/api/admin/navigation", { body: { header: [{ label: "A", url: "/a" }] } });
    const all = (await h.json("GET", "/api/admin/audit")).body;
    expect(all.entries.length).toBe(3);
    expect((await h.json("GET", "/api/admin/audit?entity=pages")).body.entries.map((e: any) => e.action)).toEqual(["page.create"]);
    expect((await h.json("GET", "/api/admin/audit?actor=staff@example.com")).body.entries).toHaveLength(1);
    expect((await h.json("GET", "/api/admin/audit?action=navigation.save")).body.entries).toHaveLength(1);
    expect((await h.json("GET", "/api/admin/audit?entity=content_blocks&entityId=announcement")).body.entries).toHaveLength(1);
    expect((await h.json("GET", "/api/admin/audit?from=2999-01-01")).body.entries).toHaveLength(0);
    expect((await h.json("GET", "/api/admin/audit?to=2000-01-01")).body.entries).toHaveLength(0);
    expect((await h.json("GET", "/api/admin/audit?from=yesterday")).status).toBe(400);
    const big = (await h.json("GET", "/api/admin/audit?entity=pages")).body.entries[0];
    expect(big.diff).toBeNull();
    expect(big.diffBytes).toBeGreaterThan(4000);
    expect((await h.json("GET", `/api/admin/audit/${big.id}`)).body.entry.diff.snapshot.slug).toBe("p");
    expect((await h.json("GET", "/api/admin/audit/nope")).status).toBe(404);
    const p1 = (await h.json("GET", "/api/admin/audit?limit=2")).body;
    expect(p1.entries).toHaveLength(2);
    const p2 = (await h.json("GET", `/api/admin/audit?limit=2&cursor=${encodeURIComponent(p1.nextCursor)}`)).body;
    expect(p2.entries).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    const ids = [...p1.entries, ...p2.entries].map((e: any) => e.id);
    expect(new Set(ids).size).toBe(3);
    const f = (await h.json("GET", "/api/admin/audit/filters")).body;
    expect(f.entities).toContain("pages");
    expect(f.actors).toEqual(["owner@example.com", "staff@example.com"]);
  });
});

describe("backup", () => {
  it("is owner only, pages every table by rowid, audits, and writes to R2 when bound", async () => {
    const h = harness();
    await h.makeOrder("cs_1");
    await h.makeOrder("cs_2");
    expect((await h.json("GET", "/api/admin/backup", { as: "staff@example.com" })).status).toBe(403);
    expect((await h.json("GET", "/api/admin/backup/export?table=orders", { as: "staff@example.com" })).status).toBe(403);
    const o = (await h.json("GET", "/api/admin/backup")).body;
    expect(o.r2).toBe(false);
    expect(o.tables.find((t: any) => t.name === "orders").rows).toBe(2);
    expect(o.tables.map((t: any) => t.name)).not.toContain("webhook_events");
    const p1 = (await h.json("GET", "/api/admin/backup/export?table=orders&limit=1")).body;
    expect(p1.rows).toHaveLength(1);
    expect(p1.rows[0].customer_email).toBe("b@e.com");
    expect(p1.nextCursor).toBe(p1.rows[0]._rowid);
    const p2 = (await h.json("GET", `/api/admin/backup/export?table=orders&limit=1&cursor=${p1.nextCursor}`)).body;
    expect(p2.rows).toHaveLength(1);
    expect(p2.nextCursor).toBeNull();
    expect((await h.json("GET", "/api/admin/backup/export?table=brands")).body.rows).toHaveLength(1);
    expect((await h.json("GET", "/api/admin/backup/export?table=webhook_events")).status).toBe(400);
    expect((await h.json("GET", "/api/admin/backup/export?table=sqlite_master")).status).toBe(400);
    expect((await h.json("GET", "/api/admin/backup/export?table=orders&r2=1")).body.error).toBe("media_not_configured");
    const dl = await h.call("GET", "/api/admin/backup/export?table=orders&download=1");
    expect(dl.headers.get("content-disposition")).toContain("orders-0.json");
    const stored = new Map<string, string>();
    h.env.MEDIA = { put: async (k: string, v: string) => void stored.set(k, v) } as unknown as R2Bucket;
    expect((await h.json("GET", "/api/admin/backup")).body.r2).toBe(true);
    const w = (await h.json("GET", "/api/admin/backup/export?table=orders&r2=1&stamp=20261201T101500Z")).body;
    expect(w.r2Key).toBe("backups/20261201T101500Z/orders-0.json");
    expect(JSON.parse(stored.get(w.r2Key)!).rows).toHaveLength(2);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'backup.export'").length).toBeGreaterThanOrEqual(5);
  });

  it("every table in the list exists and can be read", async () => {
    const h = harness();
    const o = (await h.json("GET", "/api/admin/backup")).body;
    for (const t of o.tables) expect((await h.json("GET", `/api/admin/backup/export?table=${t.name}&limit=5`)).status, t.name).toBe(200);
  });
});

describe("dashboard, badges, search", () => {
  it("reports KPIs from daily_stats per currency for today / 7 / 30 days, plus counts, recent orders and webhook health", async () => {
    const h = harness();
    const day = (n: number) => (h.rows("SELECT date('now', ?) AS d", `${n} days`)[0].d as string);
    const ins = (d: string, c: string, orders: number, rev: number) => h.db.raw.prepare("INSERT INTO daily_stats (brand_id, day, currency, orders, revenue_minor) VALUES (1, ?, ?, ?, ?)").run(d, c, orders, rev);
    ins(day(0), "USD", 2, 20000);
    ins(day(-3), "USD", 1, 5000);
    ins(day(-3), "AUD", 4, 80000);
    ins(day(-10), "USD", 3, 30000);
    ins(day(-29), "USD", 1, 1000);
    ins(day(-30), "USD", 5, 99999); // previous period
    ins(day(-80), "USD", 9, 9); // outside every window
    await h.makeOrder("cs_1");
    await h.makeOrder("cs_2");
    h.db.raw.exec("UPDATE orders SET needs_review = 1 WHERE number = 1001");
    h.db.raw.exec("UPDATE orders SET fulfillment_status = 'shipped' WHERE number = 1002");
    h.db.raw.exec("INSERT INTO contact_messages (id, brand_id, name, email, topic, message) VALUES ('m1', 1, 'A', 'a@e.com', 'other', 'hi')");
    h.db.raw.exec("INSERT INTO webhook_events (event_id, provider, event_type) VALUES ('e1', 'stripe', 'checkout.session.completed'), ('e2', 'stripe', 'charge.refunded')");
    const d = (await h.json("GET", "/api/admin/dashboard", { as: "staff@example.com" })).body;
    const by = (rows: any[], c: string) => rows.find((r) => r.currency === c);
    // makeOrder also writes today's stats (AUD, 19999 each)
    expect(by(d.periods.today, "USD")).toEqual({ currency: "USD", orders: 2, revenueMinor: 20000, avgOrderMinor: 10000 });
    expect(by(d.periods.today, "AUD")).toMatchObject({ orders: 2, revenueMinor: 39998 });
    expect(by(d.periods.last7, "USD")).toMatchObject({ orders: 3, revenueMinor: 25000 });
    expect(by(d.periods.last7, "AUD")).toMatchObject({ orders: 6, revenueMinor: 119998 });
    expect(by(d.periods.last30, "USD")).toMatchObject({ orders: 7, revenueMinor: 56000 });
    expect(by(d.periods.previous30, "USD")).toMatchObject({ orders: 5, revenueMinor: 99999 });
    expect(d.series.every((s: any) => s.day >= day(-29))).toBe(true);
    expect(d.currencies).toEqual(["AUD", "USD"]);
    expect(d.needsReviewCount).toBe(1);
    expect(d.unfulfilledCount).toBe(1);
    expect(d.inboxNewCount).toBe(1);
    expect(d.recentOrders.map((o: any) => o.reference)).toEqual(["RM-1002", "RM-1001"]);
    expect(d.recentOrders[1].needsReview).toBe(true);
    expect(d.webhook.lastEvent).toMatchObject({ id: "e2", type: "charge.refunded" });
    expect(d.webhook.recent.byType).toEqual({ "checkout.session.completed": 1, "charge.refunded": 1 });
    expect(d.attention.map((a: any) => a.key)).toEqual(expect.arrayContaining(["orders_to_fulfil", "orders_need_review", "inbox_new"]));
    expect(d.attention.every((a: any) => a.count > 0)).toBe(true);
    expect((await h.json("GET", "/api/admin/badges")).body).toEqual({ reviewCount: 1, inboxCount: 1 });
  });

  it("an empty store has zero KPIs and does not crash", async () => {
    const h = harness();
    const d = (await h.json("GET", "/api/admin/dashboard")).body;
    expect(d.periods.today).toEqual([]);
    expect(d.recentOrders).toEqual([]);
    expect(d.webhook.lastEvent).toBeNull();
    expect(d.needsReviewCount).toBe(0);
  });

  it("setup checklist reflects keys, access, media, rates, policy copy and [CONFIRM markers", async () => {
    const h = harness();
    const item = async (key: string) => ((await h.json("GET", "/api/admin/dashboard")).body.setup.items as any[]).find((i) => i.key === key);
    expect((await item("stripe_keys")).status).toBe("todo");
    h.env.STRIPE_SECRET_KEY = "sk_test_x";
    expect((await item("stripe_keys")).status).toBe("todo"); // webhook secret still missing
    h.env.STRIPE_WEBHOOK_SECRET = "whsec_x";
    expect((await item("stripe_keys")).status).toBe("warn"); // test keys
    h.env.STRIPE_SECRET_KEY = "sk_live_x";
    expect((await item("stripe_keys")).status).toBe("ok");
    expect((await item("access")).status).toBe("todo"); // development bypass is on
    h.env.CF_ACCESS_TEAM_DOMAIN = "https://t.cloudflareaccess.com";
    h.env.CF_ACCESS_AUD = "aud";
    expect((await item("access")).status).toBe("todo"); // still the development bypass
    h.env.ENVIRONMENT = "production"; // a real request would now need an Access JWT, so call the service directly
    const prod = (await getDashboard(h.env)).setup.items.find((i) => i.key === "access");
    expect(prod?.status).toBe("ok");
    h.env.ENVIRONMENT = "development";
    expect((await item("owner")).status).toBe("ok");
    expect((await item("media")).status).toBe("todo");
    h.env.MEDIA = {} as R2Bucket;
    expect((await item("media")).status).toBe("ok");
    expect((await item("policy_copy")).status).toBe("todo");
    await h.json("PUT", "/api/admin/content/policy_copy", { body: { value: { dispatch: "d", deliveryFootnote: "f", warranty: "w", returns: "r", shipping: "s" } } });
    expect((await item("policy_copy")).status).toBe("ok");
    expect((await item("rates")).status).toBe("ok");
    h.db.raw.exec("UPDATE brand_currencies SET rate_updated_at = datetime('now', '-20 days') WHERE currency = 'AUD'");
    expect((await item("rates")).status).toBe("warn");
    expect((await h.json("GET", "/api/admin/dashboard")).body.attention.map((a: any) => a.key)).toContain("rates_stale");
    // the seed products still carry [CONFIRM markers by design: the checklist must say so, then go green once they are cleared
    expect(["todo", "warn"]).toContain((await item("unconfirmed_products")).status);
    for (const col of ["title", "subtitle", "description_html", "specs_json", "highlights_json", "delivery_note", "seo_title", "seo_description", "tags"]) {
      h.db.raw.exec(`UPDATE products SET ${col} = replace(replace(${col}, '[CONFIRM', '('), '[TODO', '(') WHERE ${col} IS NOT NULL`);
    }
    h.db.raw.exec("UPDATE product_content SET title = replace(replace(title, '[CONFIRM', '('), '[TODO', '('), body_html = replace(replace(body_html, '[CONFIRM', '('), '[TODO', '(')");
    expect((await item("unconfirmed_products")).status).toBe("ok");
    h.db.raw.exec("UPDATE products SET description_html = description_html || ' [CONFIRM battery]' WHERE id = (SELECT id FROM products LIMIT 1)");
    expect(["todo", "warn"]).toContain((await item("unconfirmed_products")).status);
    expect((await h.json("GET", "/api/admin/dashboard")).body.attention.map((a: any) => a.key)).toContain("unconfirmed_products");
  });

  it("global search finds orders, customers and pages", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "kari@example.com", name: "Kari Berg" });
    await h.json("POST", "/api/admin/pages", { body: { slug: "kari-story", title: "Kari story", bodyMd: "x", published: false } });
    const s = (await h.json("GET", "/api/admin/search?q=kari")).body;
    expect(s.customers).toHaveLength(1);
    expect(s.pages).toHaveLength(1);
    expect((await h.json("GET", "/api/admin/search?q=1001")).body.orders).toHaveLength(1);
    expect((await h.json("GET", "/api/admin/search?q=k")).status).toBe(400);
  });

  it("all operations routes require an authorised staff member", async () => {
    const h = harness();
    h.env.DEV_ADMIN_EMAIL = "stranger@example.com";
    for (const path of ["/api/admin/dashboard", "/api/admin/settings", "/api/admin/audit", "/api/admin/customers", "/api/admin/pages"]) {
      const res = await h.call("GET", path, { as: "stranger@example.com" });
      expect(res.status, path).toBe(403);
    }
  });
});
