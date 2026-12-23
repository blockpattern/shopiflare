import type { Env } from "../env.ts";
import { STRIPE_API_BASE, STRIPE_API_VERSION } from "./checkout.ts";

// Ending and reading Checkout Sessions, for the money that is held while one is open (services/checkout-codes.ts).
//
// Checked 2026-12-24:
//   POST /v1/checkout/sessions/:id/expire (docs.stripe.com/api/checkout/sessions/expire): only an `open` session can be expired; it "returns an error if the
//   Checkout Session has already expired or isn't in an expireable state", so after an error the session itself is read. An expired one cannot be paid.
//   GET /v1/checkout/sessions/:id returns the object with `status`: open | complete | expired.
//   `checkout.session.expired` is sent when one expires (docs.stripe.com/payments/checkout/managing-limited-inventory.md?ui=checkout-form).
// VERIFY with a test-mode session: that expiring one while a card payment is being confirmed is refused by Stripe until that payment has failed.

export type SessionEnd = "expired" | "complete" | "unknown";

export async function stripeCall(env: Env, method: "GET" | "POST" | "DELETE", path: string, body?: URLSearchParams, fetchImpl: typeof fetch = fetch): Promise<{ status: number; data: Record<string, unknown> | null }> {
  try {
    const res = await fetchImpl(`${STRIPE_API_BASE}${path}`, {
      method,
      headers: { authorization: `Basic ${btoa(`${env.STRIPE_SECRET_KEY}:`)}`, "stripe-version": STRIPE_API_VERSION, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
      ...(body ? { body } : {}),
    });
    return { status: res.status, data: (await res.json().catch(() => null)) as Record<string, unknown> | null };
  } catch (err) {
    console.error("stripe: could not reach", path.split("/").slice(0, 4).join("/"), err);
    return { status: 0, data: null };
  }
}

/** Closes a session so it can no longer be paid. "expired" only when Stripe says so; "unknown" when we could not find out. */
export async function endSession(env: Env, sessionId: string, fetchImpl?: typeof fetch): Promise<SessionEnd> {
  if (!env.STRIPE_SECRET_KEY) return "unknown";
  const path = `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`;
  const ended = await stripeCall(env, "POST", `${path}/expire`, new URLSearchParams(), fetchImpl);
  if (ended.status === 200 && ended.data?.["status"] === "expired") return "expired";
  if (ended.status === 0 || ended.status >= 500 || ended.status === 429) return "unknown";
  const now = await stripeCall(env, "GET", path, undefined, fetchImpl);
  if (now.status === 200 && (now.data?.["status"] === "expired" || now.data?.["status"] === "complete")) return now.data["status"];
  // Not in this Stripe account (the store went from test keys to live ones): nobody can pay it any more.
  if (now.status === 404) return "expired";
  return "unknown";
}
