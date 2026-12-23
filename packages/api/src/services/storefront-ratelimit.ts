import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";

// Fixed-window counters in `rate_limits` (migration 0004) for the public form endpoints. The key is a SHA-256 of the
// client IP plus the bucket name and brand; the raw IP is never stored. One upsert per request (`RETURNING count`),
// primary-key lookup, no scan. Rows older than a day are pruned when a new window row is created.
//
// Only the endpoints that WRITE or reveal order data are limited (contact, signup, track). /api/cart/quote and
// /api/order-status are read-only, cheap and polled, so a counter write per call would burn the D1 write budget for nothing.
//
// This is abuse protection, not a security boundary: windows are per IP hash, and a shared NAT shares a budget.
// VERIFY (docs/verify.md): Cloudflare's own rate limiting rules on the Free plan as an extra layer.

export interface RateRule {
  /** Bucket name, for example "contact". */
  bucket: string;
  /** Requests allowed per window. */
  limit: number;
  windowSeconds: number;
}

export const RULES = {
  contact: { bucket: "contact", limit: 5, windowSeconds: 600 },
  signup: { bucket: "signup", limit: 5, windowSeconds: 600 },
  // Generous: a download manager asks for a file in many parts.
  download: { bucket: "download", limit: 120, windowSeconds: 600 },
  // Codes that do not work, at the cart and the checkout (`tryCodes`). Codes that do work are not counted, so loading the page again uses nothing up.
  codes: { bucket: "codes", limit: 40, windowSeconds: 600 },
  track: { bucket: "track", limit: 10, windowSeconds: 600 },
} as const satisfies Record<string, RateRule>;

const PRUNE_AFTER_SECONDS = 86_400;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Who is counted: the address as Cloudflare reports it, "unknown" (one shared bucket) when absent, as in local development. One home or office line has
 * a whole /64 of IPv6 addresses, so for IPv6 that is what is counted.
 */
export function clientAddress(request: Request): string {
  const ip = request.headers.get("cf-connecting-ip")?.trim().toLowerCase() || "unknown";
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const all = tail === undefined ? left : [...left, ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => "0"), ...right];
  return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

export async function rateKey(env: Env, rule: RateRule, address: string): Promise<string> {
  return `${rule.bucket}:${(await sha256Hex(`${getBrandId(env)}|${rule.bucket}|${address}`)).slice(0, 32)}`;
}

export interface RateResult {
  allowed: boolean;
  count: number;
  retryAfterSeconds: number;
}

/** Counts this request and says whether it is within the limit. Fails OPEN if D1 errors (a form must not break the site). */
export async function hitRateLimit(env: Env, rule: RateRule, address: string, nowMs: number = Date.now()): Promise<RateResult> {
  const nowSec = Math.floor(nowMs / 1000);
  const windowStart = nowSec - (nowSec % rule.windowSeconds);
  const retryAfterSeconds = Math.max(1, windowStart + rule.windowSeconds - nowSec);
  try {
    const key = await rateKey(env, rule, address);
    const row = await env.DB.prepare(
      "INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1) ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1 RETURNING count",
    )
      .bind(key, windowStart)
      .first<{ count: number }>();
    const count = row?.count ?? 1;
    if (count === 1) {
      await env.DB.prepare("DELETE FROM rate_limits WHERE window_start < ?").bind(nowSec - PRUNE_AFTER_SECONDS).run();
    }
    return { allowed: count <= rule.limit, count, retryAfterSeconds };
  } catch (err) {
    console.error("rate limit check failed (allowing the request)", err);
    return { allowed: true, count: 0, retryAfterSeconds };
  }
}

/**
 * A budget of wrong codes for one visitor. The tries are taken before anybody looks at the codes and given back for the ones that work, so many requests at
 * the same moment cannot get past it. Null: the budget is used up (nothing is written then). Fails open, like `hitRateLimit`.
 */
export async function tryCodes(env: Env, request: Request, codes: number, nowMs: number = Date.now()): Promise<{ giveBack(works: number): Promise<void> } | null> {
  const rule = RULES.codes;
  const windowStart = Math.floor(nowMs / 1000 / rule.windowSeconds) * rule.windowSeconds;
  const none = { giveBack: async (): Promise<void> => {} };
  try {
    const key = await rateKey(env, rule, clientAddress(request));
    const row = await env.DB.prepare(
      "INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, ?) ON CONFLICT (key, window_start) DO UPDATE SET count = count + excluded.count WHERE count + excluded.count <= ? RETURNING count",
    ).bind(key, windowStart, codes, rule.limit).first<{ count: number }>();
    if (!row) return null;
    return {
      async giveBack(works) {
        if (works < 1) return;
        try {
          await env.DB.prepare("UPDATE rate_limits SET count = MAX(0, count - ?) WHERE key = ? AND window_start = ?").bind(works, key, windowStart).run();
        } catch (err) {
          console.error("rate limit: tries could not be given back", err);
        }
      },
    };
  } catch (err) {
    console.error("rate limit check failed (allowing the request)", err);
    return none;
  }
}
