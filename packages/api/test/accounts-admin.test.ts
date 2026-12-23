import { describe, expect, it } from "vitest";
import { harness, HOST } from "./ops-harness.ts";

// Customer accounts in the admin: the switch and what it needs, the lists, signing out and deleting, and who may.
const EMAIL = { RESEND_API_KEY: "re_x", EMAIL_FROM: "Shop <a@mail.shop.test>" };
const account = (h: ReturnType<typeof harness>, id: string, email: string) => {
  h.db.raw.prepare("INSERT INTO customer_accounts (id, brand_id, email, name, last_sign_in_at) VALUES (?, 1, ?, 'Bea', datetime('now'))").run(id, email);
  h.db.raw.prepare("INSERT INTO customer_sessions (token_hash, brand_id, customer_id, created_at, expires_at) VALUES (?, 1, ?, unixepoch(), unixepoch() + 1000)").run(`hash_${id}`, id);
};

describe("the switch", () => {
  it("is off in every store until the owner turns it on, and needs email first", async () => {
    const h = harness();
    // Not the development sign-in: this is about a store that is online.
    const { accountSettings, updateAccountSettings } = await import("../src/services/accounts-admin.ts");
    const env = { ...h.env, ENVIRONMENT: undefined, RESEND_API_KEY: "re_x" } as unknown as typeof h.env;
    expect((await accountSettings(env)).accounts).toMatchObject({ enabled: false, dailyEmails: 20, missing: ["EMAIL_FROM"], terminal: false, count: 0 });
    await expect(updateAccountSettings(env, { actor: "o", enabled: true })).rejects.toMatchObject({ code: "email_not_configured", status: 409, extra: { missing: ["EMAIL_FROM"] } });
    const before = h.rows("SELECT content_version AS v FROM brands")[0].v;
    expect((await updateAccountSettings({ ...env, ...EMAIL }, { actor: "o", enabled: true })).accounts.enabled).toBe(true);
    expect(h.rows("SELECT content_version AS v FROM brands")[0].v).toBe(before + 1);
    expect(h.rows("SELECT action FROM audit_log WHERE entity_id = 'accounts'")).toHaveLength(1);
    // It can always be turned off, also when email is gone.
    expect((await updateAccountSettings(env, { actor: "o", enabled: false })).accounts.enabled).toBe(false);
  });
  it("is the owner's, and takes nothing odd", async () => {
    const h = harness();
    expect((await h.json("PUT", "/api/admin/settings/accounts", { as: "staff@example.com", body: { enabled: true } })).status).toBe(403);
    expect((await h.json("GET", "/api/admin/settings/accounts", { as: "staff@example.com" })).status).toBe(200);
    for (const body of [{ enabled: "yes" }, { enabled: true, dailyEmails: 0 }, { enabled: true, dailyEmails: 2001 }, { enabled: true, x: 1 }]) expect((await h.json("PUT", "/api/admin/settings/accounts", { body })).status).toBe(400);
  });
});

describe("customers", () => {
  it("say who has an account; one without an order has a page too", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "Bea@e.com" });
    await h.makeOrder("cs_2", { email: "guest@e.com" });
    account(h, "cus_1", "bea@e.com");
    account(h, "cus_2", "new@e.com");
    const list = (await h.json("GET", "/api/admin/customers")).body.customers;
    expect(list.map((c: any) => [c.email, c.account?.id ?? null, c.account?.sessions])).toEqual([["guest@e.com", null, undefined], ["bea@e.com", "cus_1", 1]]);
    expect((await h.json("GET", "/api/admin/customer-accounts?limit=1")).body).toMatchObject({ accounts: [{ id: "cus_2", orderCount: 0 }], nextCursor: expect.any(Number) });
    expect((await h.json("GET", "/api/admin/customer-accounts?q=BEA@")).body.accounts).toMatchObject([{ id: "cus_1", orderCount: 1, formerEmails: [] }]);
    expect((await h.json("GET", "/api/admin/customer?email=new@e.com")).body).toMatchObject({ customer: { orderCount: 0, account: { id: "cus_2" } }, orders: [], nextCursor: null });
    expect((await h.json("GET", "/api/admin/customer?email=nobody@e.com")).status).toBe(404);
  });
  it("can be signed out or deleted by the owner only; orders stay, and the log has no address", async () => {
    const h = harness();
    await h.makeOrder("cs_1", { email: "bea@e.com" });
    account(h, "cus_1", "bea@e.com");
    account(h, "cus_2", "other@e.com");
    for (const [m, p] of [["POST", "/sign-out"], ["DELETE", ""]] as const) expect((await h.json(m, `/api/admin/customer-accounts/cus_1${p}`, { as: "staff@example.com" })).status).toBe(403);
    expect((await h.json("POST", "/api/admin/customer-accounts/cus_1/sign-out")).body).toEqual({ ok: true });
    expect(h.rows("SELECT customer_id FROM customer_sessions")).toEqual([{ customer_id: "cus_2" }]);
    expect((await h.json("DELETE", "/api/admin/customer-accounts/cus_1")).body).toEqual({ ok: true });
    expect(h.rows("SELECT id FROM customer_accounts")).toEqual([{ id: "cus_2" }]);
    expect(h.rows("SELECT customer_email FROM orders")).toHaveLength(1);
    expect((await h.json("DELETE", "/api/admin/customer-accounts/cus_1")).status).toBe(404);
    const log = h.rows("SELECT * FROM audit_log WHERE entity = 'customer_accounts'");
    expect(log.map((r) => r.action).sort()).toEqual(["customer.delete_account", "customer.sign_out"]);
    expect(JSON.stringify(log)).not.toContain("bea@e.com");
  });
  it("needs the admin's own request, on the admin's address", async () => {
    const h = harness();
    account(h, "cus_1", "a@e.com");
    const { handleAdmin } = await import("../src/admin/routes.ts");
    const plain = await handleAdmin(new Request(`https://${HOST}/api/admin/customer-accounts/cus_1/sign-out`, { method: "POST" }), h.env, {});
    expect(plain.status).toBe(400);
    expect(h.rows("SELECT 1 FROM customer_sessions")).toHaveLength(1);
  });
});
