import { mediaUrl } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { CartQuoteError, quoteCart } from "../services/cart.ts";
import { failedCodes } from "../services/checkout-codes.ts";
import { FormError, type FormResult, submitContact, submitSignup } from "../services/contact.ts";
import { listCollectionSummaries } from "../services/storefront-catalog.ts";
import { loadStoreBase, resolveCurrency } from "../services/storefront-context.ts";
import { RULES, clientAddress, hitRateLimit, tryCodes } from "../services/storefront-ratelimit.ts";
import { getOrderStatus } from "../services/tracking.ts";
import { MAX_CODES } from "../stripe/cart-metadata.ts";
import { json, readBody } from "../storefront/http.ts";

// Public JSON endpoints beyond the catalogue (the catalogue itself is public/routes.ts):
//   POST /api/cart/quote        display prices for a cart (never trusts client prices; checkout re-reads them)
//   GET  /api/order-status      ?session_id=  -> { state: paid | pending | not_found }, no personal data
//   POST /api/contact           contact form (JSON), honeypot + rate limit
//   POST /api/signup            email signup (JSON), honeypot + rate limit. Plain form posts are handled by the page router.
//   GET  /api/collections       ?currency=    -> collections with product counts
//   GET  /media/*               R2 passthrough
// Returns null when the path is not one of ours.

const MEDIA_KEY = /^media\/[A-Za-z0-9._\/-]{1,280}$/;

type Deps = { waitUntil: (p: Promise<unknown>) => void; visitorCountry: string | null; /** Add-ons hear about a sign-up here and may answer with words of their own. */ signedUp?: (result: FormResult) => Promise<string | null> };

const methodNotAllowed = (allow: string): Response => json({ error: "method_not_allowed" }, 405, { allow });

export async function handlePublicApi(request: Request, env: Env, deps: Deps): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  try {
    if (path.startsWith("/media/")) return await serveMedia(request, env, path);
    switch (path) {
      case "/api/cart/quote":
        return request.method === "POST" ? await cartQuote(request, env) : methodNotAllowed("POST");
      case "/api/order-status":
        return request.method === "GET" ? await orderStatus(env, url) : methodNotAllowed("GET");
      case "/api/contact":
        return request.method === "POST" ? await contact(request, env, deps.visitorCountry, deps.waitUntil) : methodNotAllowed("POST");
      case "/api/signup":
        // A plain HTML form post (no JS) is answered with a page by the storefront router; only JSON is ours.
        if (request.method === "POST" && (request.headers.get("content-type") ?? "").toLowerCase().includes("application/x-www-form-urlencoded")) return null;
        return request.method === "POST" ? await signup(request, env, deps.signedUp) : methodNotAllowed("POST");
      case "/api/collections":
        return request.method === "GET" ? await collections(env, url, deps.visitorCountry) : methodNotAllowed("GET");
      default:
        return null;
    }
  } catch (err) {
    console.error("public api failed", path, err);
    return json({ error: "internal_error" }, 500);
  }
}

async function cartQuote(request: Request, env: Env): Promise<Response> {
  const body = await readBody(request, 16_384);
  if (!body.ok) return json({ error: "invalid_cart" }, body.status);
  // A price is cheap to ask for; whether a code works is not something to try in bulk.
  const codes = Array.isArray(body.value["codes"]) ? Math.min(body.value["codes"].length, MAX_CODES + 1) : 0;
  const tries = codes > 0 ? await tryCodes(env, request, codes) : null;
  if (codes > 0 && !tries) return json({ error: "rate_limited" }, 429, { "retry-after": String(RULES.codes.windowSeconds) });
  try {
    const quote = await quoteCart(env, body.value);
    await tries?.giveBack(codes - failedCodes(quote.codes?.problems ?? []));
    const mediaBase = (env.MEDIA_BASE_URL ?? "").replace(/\/+$/, "") || "/media";
    return json({
      ...quote,
      lines: quote.lines.map((l) => ({ ...l, image: l.image ? { ...l.image, url: mediaUrl({ mediaBase }, l.image) || null } : null })),
    });
  } catch (err) {
    if (err instanceof CartQuoteError) return json({ error: err.code }, 400);
    throw err;
  }
}

async function orderStatus(env: Env, url: URL): Promise<Response> {
  const base = await loadStoreBase(env);
  if (!base) return json({ error: "store_unavailable" }, 503);
  return json(await getOrderStatus(env, base, url.searchParams.get("session_id")));
}

async function contact(request: Request, env: Env, country: string | null, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
  const limit = await hitRateLimit(env, RULES.contact, clientAddress(request));
  if (!limit.allowed) return json({ error: "rate_limited" }, 429, { "retry-after": String(limit.retryAfterSeconds) });
  const body = await readBody(request, 32_768);
  if (!body.ok) return json({ error: "invalid_input" }, body.status === 413 ? 413 : 400);
  try {
    await submitContact(env, body.value, { country, waitUntil });
    return json({ ok: true });
  } catch (err) {
    if (err instanceof FormError) return json({ error: err.code, fields: err.fields }, 400);
    throw err;
  }
}

async function signup(request: Request, env: Env, signedUp: Deps["signedUp"]): Promise<Response> {
  const limit = await hitRateLimit(env, RULES.signup, clientAddress(request));
  if (!limit.allowed) return json({ error: "rate_limited" }, 429, { "retry-after": String(limit.retryAfterSeconds) });
  const body = await readBody(request, 4_096);
  if (!body.ok) return json({ error: "invalid_input" }, body.status === 413 ? 413 : 400);
  try {
    const result = await submitSignup(env, body.value);
    const message = await signedUp?.(result);
    return json({ ok: true, ...(message ? { message } : {}) });
  } catch (err) {
    if (err instanceof FormError) return json({ error: err.code, fields: err.fields }, 400);
    throw err;
  }
}

async function collections(env: Env, url: URL, country: string | null): Promise<Response> {
  const base = await loadStoreBase(env);
  if (!base) return json({ error: "store_unavailable" }, 503);
  const picked = resolveCurrency(base, { query: url.searchParams.get("currency"), country });
  const list = await listCollectionSummaries(env, base, picked.currency);
  return json({ currency: picked.currency, collections: list.map((c) => ({ slug: c.slug, title: c.title, productCount: c.productCount, image: c.image })) }, 200, { "cache-control": "public, max-age=60" });
}

// ---------------------------------------------------------------------------------------------------------------------
// /media/*: R2 passthrough. Keys are `media/<yyyy>/<mm>/<name>.<ext>` (written by the admin upload), so the public URL is
// `/media/` + key. Objects never change under a key (a new upload gets a new key), hence `immutable`.
// VERIFY (docs/verify.md): R2 `get` with `range: request.headers` and the shape of `object.range` on a partial read.

async function serveMedia(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
  if (!env.MEDIA) return json({ error: "media_not_configured" }, 503);
  let key: string;
  try {
    key = decodeURIComponent(path.slice("/media/".length));
  } catch {
    return json({ error: "not_found" }, 404);
  }
  // Keys are generated by the admin; anything with traversal, doubled slashes or odd characters is not a key.
  if (!MEDIA_KEY.test(key) || key.includes("..") || key.includes("//")) return json({ error: "not_found" }, 404);

  const object = await env.MEDIA.get(key, { range: request.headers, onlyIf: request.headers });
  if (!object) return json({ error: "not_found" }, 404);
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "public, max-age=31536000, immutable");
  headers.set("x-content-type-options", "nosniff");
  headers.set("accept-ranges", "bytes");
  if (!headers.has("content-type")) headers.set("content-type", "application/octet-stream");
  // Conditional request that matched: R2 returns the object metadata without a body.
  if (!("body" in object) || !object.body) return new Response(null, { status: 304, headers });
  let status = 200;
  const r = (object as R2ObjectBody & { range?: { offset?: number; length?: number; suffix?: number } }).range;
  if (r && request.headers.has("range")) {
    const size = object.size;
    let start = 0;
    let end = size - 1;
    // R2 may return all three keys with some undefined (seen in practice), so test the values, never `"suffix" in r`.
    if (typeof r.suffix === "number") start = Math.max(0, size - r.suffix);
    else {
      start = typeof r.offset === "number" ? r.offset : 0;
      end = typeof r.length === "number" ? Math.min(size - 1, start + r.length - 1) : size - 1;
    }
    headers.set("content-range", `bytes ${start}-${end}/${size}`);
    headers.set("content-length", String(end - start + 1));
    status = 206;
  } else {
    headers.set("content-length", String(object.size));
  }
  return new Response(request.method === "HEAD" ? null : object.body, { status, headers });
}
