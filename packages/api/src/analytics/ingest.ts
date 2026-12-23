import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { classifyTraffic, cleanUtm } from "./channel.ts";
import { loadAnalyticsConfig, visitorHash } from "./salt.ts";
import { localDayHour, utcDay } from "./time.ts";
import { LIMITS } from "./types.ts";
import { isBot, parseUserAgent, screenBucket } from "./ua.ts";

// POST /api/t: the collection endpoint for first-party analytics (docs/notes/analytics-plan.md sections 1, 3 and 5).
//
// Rules this file keeps:
//  - It ALWAYS answers 204 with no body and no cookies, whatever happened, so nothing about the filters can be probed.
//  - Do Not Track and Global Privacy Control are honoured: nothing is recorded.
//  - No IP address and no raw User-Agent is written anywhere; both only feed the salted daily visitor hash (salt.ts).
//  - Writes are minimal. A page view of a known visit is one read plus one UPDATE. A new visit adds the budget upsert and the INSERT.
//
// The storefront script sends the body as text/plain (to avoid a CORS preflight), so the body is read as text and parsed here;
// the content type is never checked. `r` and `q` arrive on every beacon but only `pv` uses them: attribution belongs to the first
// page view of a visit.

export const MAX_BODY_BYTES = 2048;
/** One engagement ping reports at most this much visible time (a tab left open is not 3 hours of engagement). */
export const MAX_PING_MS = 30 * 60 * 1000;
/** Total engaged time one visit can accumulate. */
export const MAX_ENGAGED_MS = 4 * 60 * 60 * 1000;
/**
 * How far back `ping`, `cart` and checkout attribution look for the visit. A page can be read for longer than the idle window before
 * its single ping is sent (on hide), so these events may arrive up to one idle window plus one maximal ping after the last write.
 * A new `pv` uses the strict idle window instead: that is what defines a new visit.
 */
const ACTIVITY_LOOKBACK_MS = LIMITS.sessionIdleMs + MAX_PING_MS;

type Deps = { waitUntil: (p: Promise<unknown>) => void; visitorCountry: string | null; now?: number };

const Q = z.string().max(500).optional().catch(undefined);
const BeaconSchema = z.object({
  e: z.enum(["pv", "ping", "cart"]),
  p: z.string().max(2000),
  r: z.string().max(2048).optional().catch(undefined),
  q: z.object({ utm_source: Q, utm_medium: Q, utm_campaign: Q, gclid: z.unknown().optional(), fbclid: z.unknown().optional() }).optional().catch(undefined),
  w: z.number().optional().catch(undefined),
  l: z.string().max(64).optional().catch(undefined),
  d: z.number().optional().catch(undefined),
});

// Paths that are never storefront pages (API, admin, media, static assets, crawler files). Anything that looks like a file is dropped too.
const NON_STOREFRONT = /^\/(api|_admin|media|assets|\.well-known|cdn-cgi)(\/|$)|^\/s\/|^\/(favicon|robots|sitemap)/;

/**
 * Turns the page path the browser reports into what is stored: no query, no hash, lowercase, at most 200 characters, no trailing
 * slash, `/order/<token>` masked as `/order/*` and `/x/<add-on>/...` as `/x/<add-on>/*`. Returns null for anything that is not a storefront page (it is then not recorded).
 */
export function normalizePath(raw: string): string | null {
  let p = raw.trim();
  if (/^https?:\/\//i.test(p)) {
    try {
      p = new URL(p).pathname;
    } catch {
      return null;
    }
  }
  if (!p.startsWith("/") || p.startsWith("//")) return null;
  const cut = p.search(/[?#]/);
  if (cut !== -1) p = p.slice(0, cut);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s\\]/.test(p)) return null;
  p = p.toLowerCase();
  if (p.length > 1) p = p.replace(/\/+$/, "") || "/";
  // The order page address contains the shopper's private token; only the fact that the page was viewed is kept.
  if (p.startsWith("/order/")) p = "/order/*";
  // Addresses of add-ons hold private keys too (a saved cart, a review link).
  p = p.replace(/^(\/x\/[a-z0-9-]+)\/.*$/, "$1/*");
  if (NON_STOREFRONT.test(p)) return null;
  if (/\.[a-z0-9]{1,6}$/.test(p.slice(p.lastIndexOf("/") + 1))) return null;
  return p.slice(0, 200);
}

function primaryLanguage(raw: string | undefined): string | null {
  if (!raw) return null;
  const tag = (raw.split(/[-_]/)[0] ?? "").toLowerCase();
  return /^[a-z]{2,3}$/.test(tag) ? tag : null;
}

function cleanCountry(raw: string | null | undefined): string | null {
  const c = (raw ?? "").toUpperCase();
  // Cloudflare reports XX when it does not know the country; T1 is Tor. Neither is a country.
  return /^[A-Z]{2}$/.test(c) && c !== "XX" ? c : null;
}

function cleanRegion(request: Request): string | null {
  const region = (request as Request & { cf?: { region?: unknown } }).cf?.region;
  return typeof region === "string" ? cleanUtm(region, 60) : null;
}

function visitorKey(request: Request): { ip: string; ua: string } {
  return { ip: request.headers.get("cf-connecting-ip")?.trim() ?? "", ua: request.headers.get("user-agent") ?? "" };
}

const optedOut = (request: Request): boolean => request.headers.get("dnt") === "1" || request.headers.get("sec-gpc") === "1";

/** The visitor's most recent visit today that was active at or after `activeSince` (unix ms). One indexed read (brand_id, visitor_hash). */
async function findSession(env: Env, hash: string, day: string, activeSince: number): Promise<string | null> {
  const row = await env.DB.prepare("SELECT id FROM an_sessions WHERE brand_id = ? AND visitor_hash = ? AND day = ? AND last_seen_at >= ? ORDER BY last_seen_at DESC LIMIT 1")
    .bind(getBrandId(env), hash, day, activeSince)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** The handler for `POST /api/t`. Never throws, never reveals why an event was dropped. */
export async function handleBeacon(request: Request, env: Env, deps: Deps): Promise<Response> {
  try {
    await ingest(request, env, deps);
  } catch (err) {
    // Message only: the request itself (IP, user agent, path) is never logged.
    console.error("analytics: beacon failed", err instanceof Error ? err.message : "unknown error");
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

async function ingest(request: Request, env: Env, deps: Deps): Promise<void> {
  const headers = request.headers;
  if (optedOut(request)) return;
  // Prefetch and prerender requests are not a person looking at the page (a prerendered page sends its own beacon when it is shown).
  if (`${headers.get("purpose") ?? ""} ${headers.get("sec-purpose") ?? ""}`.toLowerCase().includes("prefetch")) return;
  const ua = headers.get("user-agent") ?? "";
  if (isBot(ua)) return;

  const declared = Number(headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return;
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return;
  }
  const parsed = BeaconSchema.safeParse(json);
  if (!parsed.success) return;
  const body = parsed.data;
  const path = normalizePath(body.p);
  if (path === null) return;

  const now = deps.now ?? Date.now();
  const config = await loadAnalyticsConfig(env, now);
  const { day, hour } = localDayHour(now, config.timezone);
  const hash = await visitorHash(env, { ...visitorKey(request), day }, config);
  const brandId = getBrandId(env);

  if (body.e === "pv") {
    const live = await findSession(env, hash, day, now - LIMITS.sessionIdleMs);
    if (live) await continueSession(env, brandId, live, body, path, now);
    else await startSession(env, brandId, request, deps, { body, path, now, day, hour, hash });
    return;
  }

  const sid = await findSession(env, hash, day, now - ACTIVITY_LOOKBACK_MS);
  if (!sid) return; // no recorded visit (sampled out, opted out, expired, or a different day): nothing to add to
  if (body.e === "cart") {
    await env.DB.prepare("UPDATE an_sessions SET cart_added = 1, interacted = 1, last_seen_at = MAX(last_seen_at, ?) WHERE brand_id = ? AND id = ?").bind(now, brandId, sid).run();
    return;
  }
  // ping: visible time reported when the page was hidden. Each ping and the visit total are capped, so a bad client cannot inflate time.
  const ms = Math.min(MAX_PING_MS, Math.floor(body.d ?? 0));
  if (!(ms > 0)) return;
  await env.DB.prepare("UPDATE an_sessions SET engaged_ms = MIN(engaged_ms + ?, ?), last_seen_at = MAX(last_seen_at, ?) WHERE brand_id = ? AND id = ?")
    .bind(ms, MAX_ENGAGED_MS, now, brandId, sid)
    .run();
}

type Beacon = z.infer<typeof BeaconSchema>;

/** Another page view inside a live visit: one UPDATE, written relative to the stored values so concurrent beacons do not overwrite each other. */
async function continueSession(env: Env, brandId: number, sid: string, body: Beacon, path: string, now: number): Promise<void> {
  const entry = JSON.stringify({ p: path, t: now });
  // `json_insert(.., '$[<length>]', ..)` appends; the CASE stops appending at the cap (the page view is still counted).
  // VERIFY on real D1 (docs/verify.md): json_array_length / json_insert / json are part of D1's SQLite JSON support.
  await env.DB.prepare(
    "UPDATE an_sessions SET pageviews = pageviews + 1, exit_path = ?, last_seen_at = MAX(last_seen_at, ?), interacted = 1, " +
      "product_viewed = MAX(product_viewed, ?), checkout_started = MAX(checkout_started, ?), " +
      "screen = COALESCE(screen, ?), language = COALESCE(language, ?), " +
      "pages_json = CASE WHEN json_array_length(pages_json) < ? THEN json_insert(pages_json, '$[' || json_array_length(pages_json) || ']', json(?)) ELSE pages_json END " +
      "WHERE brand_id = ? AND id = ?",
  )
    .bind(path, now, isProduct(path), isCheckout(path), screenBucket(body.w), primaryLanguage(body.l), LIMITS.maxPagesPerSession, entry, brandId, sid)
    .run();
}

const isProduct = (path: string): number => (path.startsWith("/products/") ? 1 : 0);
const isCheckout = (path: string): number => (path === "/checkout" ? 1 : 0);

async function startSession(
  env: Env,
  brandId: number,
  request: Request,
  deps: Deps,
  ctx: { body: Beacon; path: string; now: number; day: string; hour: number; hash: string },
): Promise<void> {
  const { body, path, now, day, hour, hash } = ctx;

  // Write budget (docs/notes/analytics-plan.md section 1, Sampling): count visits started today in UTC, because D1's free daily row limit
  // resets at UTC midnight. Over the cap only 1 visitor in N is stored, chosen by their hash so a visitor is all in or all out,
  // and each stored visit carries weight N so totals stay unbiased. The counter includes visits that are then dropped (it measures
  // demand, and sets N); a dropped visitor's later page views count again, which only makes sampling slightly more aggressive.
  const budget = await env.DB.prepare(
    "INSERT INTO an_budget (brand_id, utc_day, sessions) VALUES (?, ?, 1) ON CONFLICT (brand_id, utc_day) DO UPDATE SET sessions = sessions + 1 RETURNING sessions",
  )
    .bind(brandId, utcDay(now))
    .first<{ sessions: number }>();
  const started = budget?.sessions ?? 1;
  const cap = LIMITS.sessionsPerUtcDayBeforeSampling;
  const weight = started <= cap ? 1 : Math.ceil(started / cap);
  if (weight > 1 && Number.parseInt(hash.slice(0, 8), 16) % weight !== 0) return;

  const headers = request.headers;
  const width = body.w ?? null;
  const device = parseUserAgent(headers.get("user-agent"), { mobile: headers.get("sec-ch-ua-mobile"), platform: headers.get("sec-ch-ua-platform"), width });
  // Attribution comes from the first page view only. The request's own host counts as the store (not a new source).
  const ownHost = new URL(request.url).hostname;
  const traffic = classifyTraffic({
    referrer: body.r,
    utm_source: body.q?.utm_source,
    utm_medium: body.q?.utm_medium,
    utm_campaign: body.q?.utm_campaign,
    gclid: body.q?.gclid,
    fbclid: body.q?.fbclid,
    ownHosts: [ownHost],
  });

  await env.DB.prepare(
    "INSERT INTO an_sessions (id, brand_id, visitor_hash, day, hour, started_at, last_seen_at, pageviews, engaged_ms, interacted, entry_path, exit_path, pages_json, " +
      "referrer_host, channel, source, medium, campaign, country, region, device, browser, os, screen, language, weight, product_viewed, cart_added, checkout_started) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)",
  )
    .bind(
      crypto.randomUUID(),
      brandId,
      hash,
      day,
      hour,
      now,
      now,
      path,
      path,
      JSON.stringify([{ p: path, t: now }]),
      traffic.referrerHost,
      traffic.channel,
      traffic.source,
      traffic.medium,
      traffic.campaign,
      cleanCountry(deps.visitorCountry),
      cleanRegion(request),
      device.device,
      device.browser,
      device.os,
      screenBucket(width),
      primaryLanguage(body.l),
      weight,
      isProduct(path),
      isCheckout(path),
    )
    .run();
}

/**
 * The live visit of the person making this request, for checkout attribution: computes the same visitor hash as the beacon and
 * returns the session id, or null (opted out, no recorded visit, anything unexpected). Used by POST /api/checkout so the Stripe
 * Checkout Session can carry `an_sid`. Never throws: analytics must not be able to break a purchase.
 */
export async function sessionIdForCheckout(env: Env, request: Request, now: number = Date.now()): Promise<string | null> {
  try {
    if (optedOut(request)) return null;
    const config = await loadAnalyticsConfig(env, now);
    const { day } = localDayHour(now, config.timezone);
    const hash = await visitorHash(env, { ...visitorKey(request), day }, config);
    return await findSession(env, hash, day, now - ACTIVITY_LOOKBACK_MS);
  } catch (err) {
    console.error("analytics: checkout attribution lookup failed", err instanceof Error ? err.message : "unknown error");
    return null;
  }
}
