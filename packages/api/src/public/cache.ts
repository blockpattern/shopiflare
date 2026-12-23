import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";

// Edge cache for public read routes, using versioned keys (spec v2 section 5, 1.0 doc rule on cache invalidation).
// The Workers Cache API is local to one data centre, so `cache.delete` cannot invalidate globally. Instead every key
// carries `brands.content_version`, which every public-data write bumps; a new version simply misses and is rebuilt,
// and old entries age out by TTL. The version is re-read from D1 at most every 30 seconds per isolate.
// VERIFY in Phase 1 (docs/verify.md): Cache API behaviour on our custom domain, and that a cache hit costs no D1 reads.

const VERSION_TTL_MS = 30_000;
export const PUBLIC_MAX_AGE_SECONDS = 60;

let versionCache: { value: number; at: number; brandId: number } | null = null;

/** Test hook. */
export function resetContentVersionCache(): void {
  versionCache = null;
}

export async function getContentVersion(env: Env, nowMs: number = Date.now()): Promise<number> {
  const brandId = getBrandId(env);
  if (versionCache && versionCache.brandId === brandId && nowMs - versionCache.at < VERSION_TTL_MS) return versionCache.value;
  const row = await env.DB.prepare("SELECT content_version FROM brands WHERE id = ?").bind(brandId).first<{ content_version: number }>();
  const value = row?.content_version ?? 0;
  versionCache = { value, at: nowMs, brandId };
  return value;
}

/** A stable cache key: sorted query parameters plus the content version (and an optional per-route discriminator). */
export function cacheKey(url: URL, version: number, extra?: string): Request {
  const params = [...url.searchParams.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const q = new URLSearchParams(params);
  q.set("_v", String(version));
  if (extra) q.set("_x", extra);
  return new Request(`${url.origin}${url.pathname}?${q.toString()}`);
}

export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export async function withEdgeCache(
  request: Request,
  env: Env,
  cache: CacheLike | undefined,
  waitUntil: (p: Promise<unknown>) => void,
  produce: () => Promise<Response>,
  extra?: string,
): Promise<Response> {
  if (!cache || request.method !== "GET") return produce();
  const key = cacheKey(new URL(request.url), await getContentVersion(env), extra);
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = await produce();
  if (response.status !== 200) return response;
  const headers = new Headers(response.headers);
  headers.set("cache-control", `public, max-age=${PUBLIC_MAX_AGE_SECONDS}`);
  const out = new Response(await response.text(), { status: 200, headers });
  waitUntil(cache.put(key, out.clone()));
  return out;
}
