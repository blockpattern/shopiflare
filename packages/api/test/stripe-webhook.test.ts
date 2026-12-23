import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { handleStripeWebhook, type WebhookHandlers } from "../src/stripe/webhook.ts";
import { ShimD1, type ShimStatement } from "./d1-shim.ts";

const SECRET = "whsec_test_secret_for_unit_tests";
const NOW = 1_800_000_000;

async function sign(body: string, t = NOW): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${body}`)));
  return `t=${t},v1=${[...sig].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function eventBody(id: string, type: string): string {
  return JSON.stringify({ id, type, livemode: false, created: NOW, data: { object: { id: "cs_test_1" } } });
}

async function post(env: Env, body: string, handlers: WebhookHandlers, headerValue?: string | null): Promise<Response> {
  const headers = new Headers();
  const h = headerValue === undefined ? await sign(body) : headerValue;
  if (h !== null) headers.set("Stripe-Signature", h);
  const request = new Request("https://admin.example/api/stripe/webhook", { method: "POST", body, headers });
  return handleStripeWebhook(request, env, handlers, NOW);
}

describe("handleStripeWebhook", () => {
  let db: ShimD1;
  let env: Env;
  let calls: number;
  let handlers: WebhookHandlers;

  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database, STRIPE_WEBHOOK_SECRET: SECRET };
    calls = 0;
    // Stand-in for the real order handler: inserts one row so we can see whether the effects ran and rolled back.
    const effect = (id: string): ShimStatement =>
      db.prepare("INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro) VALUES (1, ?, '$', 1)").bind(id);
    handlers = {
      "checkout.session.completed": async (event) => {
        calls++;
        return [effect(`T${calls}`) as unknown as D1PreparedStatement];
      },
    };
  });

  it("records the event and applies its effects on first delivery", async () => {
    const res = await post(env, eventBody("evt_1", "checkout.session.completed"), handlers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true });
    expect(calls).toBe(1);
    expect(db.count("webhook_events")).toBe(1);
  });

  it("replaying the same event id returns 200 and does nothing", async () => {
    const body = eventBody("evt_replay", "checkout.session.completed");
    expect((await post(env, body, handlers)).status).toBe(200);
    const again = await post(env, body, handlers);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ received: true, duplicate: true });
    expect(calls).toBe(1);
    expect(db.count("webhook_events")).toBe(1);
  });

  it("rejects a bad signature with 400 and writes nothing", async () => {
    const body = eventBody("evt_bad", "checkout.session.completed");
    const res = await post(env, body, handlers, `t=${NOW},v1=${"0".repeat(64)}`);
    expect(res.status).toBe(400);
    expect(calls).toBe(0);
    expect(db.count("webhook_events")).toBe(0);
  });

  it("rejects a missing signature header with 400", async () => {
    const res = await post(env, eventBody("evt_nosig", "checkout.session.completed"), handlers, null);
    expect(res.status).toBe(400);
    expect(calls).toBe(0);
  });

  it("rejects a validly signed body that is not an event with 400", async () => {
    const res = await post(env, '{"hello":"world"}', handlers);
    expect(res.status).toBe(400);
    const notJson = await post(env, "not json", handlers);
    expect(notJson.status).toBe(400);
  });

  it("acknowledges unrelated event types without writing anything", async () => {
    const res = await post(env, eventBody("evt_other", "customer.created"), handlers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, ignored: true });
    expect(db.count("webhook_events")).toBe(0);
  });

  it("answers 500 (so Stripe retries) when a required event type has no handler yet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post(env, eventBody("evt_unbuilt", "checkout.session.completed"), {});
    expect(res.status).toBe(500);
    expect(db.count("webhook_events")).toBe(0);
  });

  it("rolls back everything and answers 500 when a handler fails, so a retry can succeed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failing: WebhookHandlers = {
      "checkout.session.completed": async () => [
        db.prepare("INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro) VALUES (1, 'OK', '$', 1)") as unknown as D1PreparedStatement,
        db.prepare("INSERT INTO no_such_table VALUES (1)") as unknown as D1PreparedStatement,
      ],
    };
    const before = db.count("brand_currencies");
    const res = await post(env, eventBody("evt_fail", "checkout.session.completed"), failing);
    expect(res.status).toBe(500);
    expect(db.count("webhook_events")).toBe(0);
    expect(db.count("brand_currencies")).toBe(before); // first statement was rolled back

    const retry = await post(env, eventBody("evt_fail", "checkout.session.completed"), handlers);
    expect(retry.status).toBe(200);
    expect(db.count("webhook_events")).toBe(1);
  });

  it("treats a lost race (another delivery recorded the event first) as a duplicate, not an error", async () => {
    // Simulate: our existence check sees nothing, but by the time we write, the other delivery has committed.
    const body = eventBody("evt_race", "checkout.session.completed");
    db.raw.prepare("INSERT INTO webhook_events (event_id, provider, event_type) VALUES ('evt_race','stripe','checkout.session.completed')").run();
    let firstCheck = true;
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "prepare") {
          return (sql: string) => {
            const stmt = target.prepare(sql);
            if (firstCheck && sql.includes("FROM webhook_events")) {
              firstCheck = false;
              stmt.first = async () => null;
            }
            return stmt;
          };
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const res = await post({ ...env, DB: racing as unknown as D1Database }, body, handlers);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, duplicate: true });
    expect(db.count("webhook_events")).toBe(1);
    expect(db.count("brand_currencies")).toBe(4); // seed rows only; the loser's effects rolled back
  });

  it("answers 500 when the secret is not configured, and 405 for non-POST", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const noSecret = await post({ DB: env.DB }, eventBody("evt_x", "checkout.session.completed"), handlers);
    expect(noSecret.status).toBe(500);
    const get = await handleStripeWebhook(new Request("https://x/api/stripe/webhook"), env, handlers, NOW);
    expect(get.status).toBe(405);
  });
});
