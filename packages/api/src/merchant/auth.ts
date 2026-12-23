import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";

// Google service-account authentication for the Merchant API, with no SDK: sign a JWT (RS256) with Web Crypto and exchange it for
// a one-hour access token. Flow, claim names and the token URL: developers.google.com/identity/protocols/oauth2/service-account
// (read 2026-12-15). Scope: the single Merchant API scope `https://www.googleapis.com/auth/content` (discovery documents, read 2026-12-15).

export const MERCHANT_SCOPE = "https://www.googleapis.com/auth/content";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";
const GRANT_TYPE = "urn:ietf:params:oauth:grant-type:jwt-bearer";
/** Ask for the shortest useful lifetime we may cache: Google allows at most 1 hour. */
const JWT_LIFETIME_SECONDS = 3600;
/** Renew this long before the token actually expires. */
const EXPIRY_MARGIN_MS = 120_000;

export interface ServiceAccountKey {
  clientEmail: string;
  privateKey: string;
}

export interface ServiceAccountStatus {
  configured: boolean;
  /** The service account's email, so the owner can add it as a user in Merchant Center. Never the key. */
  email: string | null;
  problem: string | null;
}

/** Reads the key file (`client_email` and `private_key` are the documented fields of a Google service account JSON key). */
export function parseServiceAccount(raw: string | undefined): { key: ServiceAccountKey | null; problem: string | null } {
  if (!raw || !raw.trim()) return { key: null, problem: "GOOGLE_SERVICE_ACCOUNT_JSON is not set" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { key: null, problem: "GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON: paste the whole key file" };
  }
  const o = (parsed ?? {}) as Record<string, unknown>;
  const clientEmail = typeof o["client_email"] === "string" ? o["client_email"] : "";
  const privateKey = typeof o["private_key"] === "string" ? o["private_key"] : "";
  if (!clientEmail.includes("@")) return { key: null, problem: "the key file has no client_email" };
  if (!privateKey.includes("BEGIN PRIVATE KEY")) return { key: null, problem: "the key file has no PKCS#8 private_key" };
  return { key: { clientEmail, privateKey }, problem: null };
}

export function serviceAccountStatus(env: Pick<Env, "GOOGLE_SERVICE_ACCOUNT_JSON">): ServiceAccountStatus {
  const { key, problem } = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  return { configured: Boolean(key), email: key?.clientEmail ?? null, problem };
}

const encoder = new TextEncoder();

function base64url(input: ArrayBuffer | Uint8Array | string): string {
  const bytes = typeof input === "string" ? encoder.encode(input) : input instanceof Uint8Array ? input : new Uint8Array(input);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----/, "").replace(/-----END PRIVATE KEY-----/, "").replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The signed assertion for one token request. Exported for tests. */
export async function signJwt(key: ServiceAccountKey, cryptoKey: CryptoKey, nowSeconds: number): Promise<string> {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(JSON.stringify({ iss: key.clientEmail, scope: MERCHANT_SCOPE, aud: TOKEN_URL, iat: nowSeconds, exp: nowSeconds + JWT_LIFETIME_SECONDS }));
  const signingInput = `${header}.${claims}`;
  const signature = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, cryptoKey, encoder.encode(signingInput));
  return `${signingInput}.${base64url(signature)}`;
}

let cache: { email: string; cryptoKey: CryptoKey | null; token: string | null; expiresAtMs: number } | null = null;

/** Forgets the cached token (after a 401, and between tests). */
export function resetTokenCache(): void {
  cache = null;
}

/**
 * A valid access token. Cached per isolate for the token's life, so most requests make no token call and no signature
 * (Workers Free allows 10 ms CPU per request; one RSA signature is the dearest step, so it is done at most once an hour per isolate: VERIFY the CPU
 * figure in Workers observability after the first real run).
 */
export async function accessToken(env: Pick<Env, "GOOGLE_SERVICE_ACCOUNT_JSON">, fetchImpl: typeof fetch = fetch, nowMs: number = Date.now()): Promise<string> {
  const { key, problem } = parseServiceAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON);
  if (!key) throw new ServiceError("merchant_key_missing", problem ?? "the Google service account key is not set", 503);
  if (cache && cache.email === key.clientEmail && cache.token && cache.expiresAtMs - EXPIRY_MARGIN_MS > nowMs) return cache.token;

  let cryptoKey = cache && cache.email === key.clientEmail ? cache.cryptoKey : null;
  if (!cryptoKey) {
    try {
      cryptoKey = await crypto.subtle.importKey("pkcs8", pemToDer(key.privateKey), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    } catch {
      throw new ServiceError("merchant_key_invalid", "the private key in GOOGLE_SERVICE_ACCOUNT_JSON could not be read", 503);
    }
  }
  const assertion = await signJwt(key, cryptoKey, Math.floor(nowMs / 1000));
  const res = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: GRANT_TYPE, assertion }).toString(),
  });
  const text = await res.text();
  let data: { access_token?: unknown; expires_in?: unknown; error?: unknown; error_description?: unknown } = {};
  try {
    data = JSON.parse(text) as typeof data;
  } catch {
    /* handled below */
  }
  if (!res.ok || typeof data.access_token !== "string") {
    const why = typeof data.error_description === "string" ? data.error_description : typeof data.error === "string" ? data.error : `HTTP ${res.status}`;
    throw new ServiceError("merchant_auth_failed", `Google refused the service account key: ${why.slice(0, 200)}`, 502);
  }
  const lifetimeMs = (typeof data.expires_in === "number" ? data.expires_in : 3600) * 1000;
  cache = { email: key.clientEmail, cryptoKey, token: data.access_token, expiresAtMs: nowMs + lifetimeMs };
  return data.access_token;
}
