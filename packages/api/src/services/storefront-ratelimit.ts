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
  // Asking for the price with a code, and starting a checkout with one. Room for somebody who reloads; far too few to guess a code.
  codes: { bucket: "codes", limit: 40, windowSeconds: 600 },
  track: { bucket: "track", limit: 10, windowSeconds: 600 },
} as const satisfies Record<string, RateRule>;

const PRUNE_AFTER_SECONDS = 86_400;

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The client address as Cloudflare reports it; "unknown" (one shared bucket) when absent, as in local development. */
export function clientAddress(request: Request): string {
  return request.headers.get("cf-connecting-ip")?.trim() || "unknown";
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
