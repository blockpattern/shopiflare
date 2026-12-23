import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { DEFAULT_TIME_ZONE, isValidTimeZone } from "./time.ts";

// The per-install secret that salts the daily visitor hash, plus the store's time zone, loaded together so the beacon path costs one
// `brands` read per isolate (and one write ever: the first request creates the salt). The salt never leaves D1 and is never logged.
//
// Cached per D1 binding in isolate memory. The salt never changes once set; the time zone can change in Settings, so it is re-read
// after TIMEZONE_TTL_MS (and at once when this isolate saves a change: see forgetAnalyticsConfig).

export interface AnalyticsConfig {
  salt: string;
  timezone: string;
}

interface Cached extends AnalyticsConfig {
  loadedAt: number;
}

const TIMEZONE_TTL_MS = 60_000;
// Keyed by the D1 binding object so two installs (or two test databases) in one isolate never share a salt.
const cache = new WeakMap<object, Cached>();

function randomSalt(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Drops the cached copy so the next request re-reads `brands` (called after the time zone is changed). */
export function forgetAnalyticsConfig(env: Env): void {
  cache.delete(env.DB);
}

export async function loadAnalyticsConfig(env: Env, nowMs: number = Date.now()): Promise<AnalyticsConfig> {
  const hit = cache.get(env.DB);
  if (hit && nowMs - hit.loadedAt < TIMEZONE_TTL_MS) return hit;

  const brandId = getBrandId(env);
  const read = () => env.DB.prepare("SELECT analytics_salt, timezone FROM brands WHERE id = ?").bind(brandId).first<{ analytics_salt: string | null; timezone: string | null }>();
  let row = await read();
  if (!row) throw new Error(`brand ${brandId} not found`);
  if (!row.analytics_salt) {
    // `WHERE analytics_salt IS NULL` makes the first writer win; every concurrent first request then reads the winner's value.
    await env.DB.prepare("UPDATE brands SET analytics_salt = ? WHERE id = ? AND analytics_salt IS NULL").bind(randomSalt(), brandId).run();
    row = await read();
    if (!row?.analytics_salt) throw new Error("analytics salt could not be created");
  }
  const loaded: Cached = { salt: row.analytics_salt, timezone: isValidTimeZone(row.timezone) ? row.timezone : DEFAULT_TIME_ZONE, loadedAt: nowMs };
  cache.set(env.DB, loaded);
  return loaded;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Anonymous visitor id: SHA-256(salt | brand | day | ip | user agent) truncated to 16 bytes (32 hex characters). The day is in the
 * input so the hash rotates at store-local midnight and cannot be linked across days; the secret salt stops anyone who has the
 * database from brute-forcing IP addresses out of it. Neither the IP nor the user agent is stored anywhere.
 */
export async function visitorHash(env: Env, parts: { ip: string; ua: string; day: string }, config?: AnalyticsConfig): Promise<string> {
  const { salt } = config ?? (await loadAnalyticsConfig(env));
  return (await sha256Hex(`${salt}|${getBrandId(env)}|${parts.day}|${parts.ip}|${parts.ua}`)).slice(0, 32);
}
