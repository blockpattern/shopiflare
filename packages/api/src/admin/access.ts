// Cloudflare Access JWT validation using only Web Crypto (no `jose`, to keep the Worker small and the CPU time low).
//
// Checked against Cloudflare's "Validate JWTs" page on 2026-11-30
// (developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/):
//   - read the `Cf-Access-Jwt-Assertion` HEADER (the `CF_Authorization` cookie is not guaranteed to be passed);
//   - keys come from `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, JSON with a `keys` array of JWKs
//     (kid, kty, alg, use, e, n); match the token's `kid`; do not hard-code keys;
//   - signature algorithm RS256;
//   - check `iss` equals `https://<team>.cloudflareaccess.com`, `aud` contains the application audience tag, `exp` is in
//     the future and `nbf` is not in the future;
//   - keys rotate about every 6 weeks and the previous key stays valid 7 days; no cache TTL is specified, so we cache
//     for 10 minutes and refetch (at most once a minute) when a token carries an unknown `kid`.
// VERIFY with a real token once Access is configured: that user logins carry an `email` claim (the docs example does
// not use it as a check), and that `aud` is an array (we accept a string too).

export interface AccessConfig {
  /** `https://<team>.cloudflareaccess.com`, no trailing slash. */
  teamDomain: string;
  /** The Access application's audience tag. */
  aud: string;
}

export type AccessFailure =
  | "missing_token"
  | "malformed_token"
  | "unsupported_algorithm"
  | "unknown_key"
  | "bad_signature"
  | "bad_issuer"
  | "bad_audience"
  | "expired"
  | "not_yet_valid"
  | "no_email"
  | "keys_unavailable";

export type AccessResult = { ok: true; email: string } | { ok: false; reason: AccessFailure };

const TEAM_DOMAIN_PATTERN = /^https:\/\/[a-z0-9][a-z0-9-]*\.cloudflareaccess\.com$/;
const CLOCK_SKEW_SECONDS = 30;
const KEY_CACHE_TTL_MS = 10 * 60 * 1000;
const KEY_REFETCH_MIN_INTERVAL_MS = 60 * 1000;

export function isValidTeamDomain(value: string): boolean {
  return TEAM_DOMAIN_PATTERN.test(value);
}

interface Jwk {
  kid?: string;
  kty?: string;
  alg?: string;
  n?: string;
  e?: string;
}

interface KeyCache {
  fetchedAt: number;
  keys: Map<string, CryptoKey>;
}

// One entry per team domain, kept in isolate memory.
const caches = new Map<string, KeyCache>();

/** Test hook: forget cached keys. */
export function resetAccessKeyCache(): void {
  caches.clear();
}

function b64urlToBytes(s: string): Uint8Array {
  const padded = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlToJson(s: string): unknown {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

async function loadKeys(teamDomain: string, fetchImpl: typeof fetch, nowMs: number): Promise<KeyCache | null> {
  let response: Response;
  try {
    response = await fetchImpl(`${teamDomain}/cdn-cgi/access/certs`);
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const body = (await response.json().catch(() => null)) as { keys?: Jwk[] } | null;
  if (!body || !Array.isArray(body.keys)) return null;
  const keys = new Map<string, CryptoKey>();
  for (const jwk of body.keys) {
    if (jwk.kty !== "RSA" || typeof jwk.kid !== "string" || typeof jwk.n !== "string" || typeof jwk.e !== "string") continue;
    try {
      const key = await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      keys.set(jwk.kid, key);
    } catch {
      // skip a key we cannot import
    }
  }
  if (keys.size === 0) return null;
  return { fetchedAt: nowMs, keys };
}

async function getKey(kid: string, teamDomain: string, fetchImpl: typeof fetch, nowMs: number): Promise<CryptoKey | "unavailable" | "unknown"> {
  let cache = caches.get(teamDomain);
  if (!cache || nowMs - cache.fetchedAt > KEY_CACHE_TTL_MS) {
    const fresh = await loadKeys(teamDomain, fetchImpl, nowMs);
    if (fresh) {
      cache = fresh;
      caches.set(teamDomain, fresh);
    } else if (!cache) {
      return "unavailable";
    }
  }
  let key = cache.keys.get(kid);
  if (!key && nowMs - cache.fetchedAt > KEY_REFETCH_MIN_INTERVAL_MS) {
    // Unknown kid on a cache older than a minute: the key may have rotated. Refetch once.
    const fresh = await loadKeys(teamDomain, fetchImpl, nowMs);
    if (fresh) {
      caches.set(teamDomain, fresh);
      key = fresh.keys.get(kid);
    }
  }
  return key ?? "unknown";
}

export async function verifyAccessJwt(
  token: string | null,
  config: AccessConfig,
  deps: { fetchImpl?: typeof fetch; nowSeconds?: number } = {},
): Promise<AccessResult> {
  if (!token) return { ok: false, reason: "missing_token" };
  if (!isValidTeamDomain(config.teamDomain) || config.aud.length === 0) throw new Error("Access is not configured correctly");

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) return { ok: false, reason: "malformed_token" };
  const [h, p, s] = parts as [string, string, string];

  let header: { alg?: unknown; kid?: unknown };
  let payload: { iss?: unknown; aud?: unknown; exp?: unknown; nbf?: unknown; email?: unknown };
  try {
    header = b64urlToJson(h) as typeof header;
    payload = b64urlToJson(p) as typeof payload;
  } catch {
    return { ok: false, reason: "malformed_token" };
  }
  if (typeof header !== "object" || header === null || typeof payload !== "object" || payload === null) return { ok: false, reason: "malformed_token" };
  // Only RS256 is accepted: never `none`, never a symmetric algorithm.
  if (header.alg !== "RS256") return { ok: false, reason: "unsupported_algorithm" };
  if (typeof header.kid !== "string") return { ok: false, reason: "malformed_token" };

  const nowSeconds = deps.nowSeconds ?? Math.floor(Date.now() / 1000);
  const key = await getKey(header.kid, config.teamDomain, deps.fetchImpl ?? fetch, nowSeconds * 1000);
  if (key === "unavailable") return { ok: false, reason: "keys_unavailable" };
  if (key === "unknown") return { ok: false, reason: "unknown_key" };

  let signature: Uint8Array;
  try {
    signature = b64urlToBytes(s);
  } catch {
    return { ok: false, reason: "malformed_token" };
  }
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, new TextEncoder().encode(`${h}.${p}`));
  if (!valid) return { ok: false, reason: "bad_signature" };

  // The signature is good; now check the token is meant for THIS application.
  if (payload.iss !== config.teamDomain) return { ok: false, reason: "bad_issuer" };
  const audiences = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === "string" ? [payload.aud] : [];
  if (!audiences.includes(config.aud)) return { ok: false, reason: "bad_audience" };
  if (typeof payload.exp !== "number" || payload.exp + CLOCK_SKEW_SECONDS <= nowSeconds) return { ok: false, reason: "expired" };
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf - CLOCK_SKEW_SECONDS > nowSeconds)) return { ok: false, reason: "not_yet_valid" };
  if (typeof payload.email !== "string" || !payload.email.includes("@")) return { ok: false, reason: "no_email" };
  return { ok: true, email: payload.email.toLowerCase() };
}
