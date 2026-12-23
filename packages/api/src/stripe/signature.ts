// Stripe webhook signature verification using only Web Crypto (no Stripe SDK).
//
// Checked against https://docs.stripe.com/webhooks on 2026-11-30: header `Stripe-Signature` made of `t=<unix>`, one or
// more `v1=<hex>` (plus an optional `v0` used only in sandbox, and unsigned debug entries, all of which we ignore);
// signed payload `${t}.${rawBody}`; HMAC-SHA256 keyed with the endpoint secret; constant-time comparison; default
// tolerance 5 minutes. Still VERIFY once against a real event from the Stripe CLI (`stripe listen` / `stripe trigger`).

export const STRIPE_SIGNATURE_HEADER = "Stripe-Signature";
export const DEFAULT_TOLERANCE_SECONDS = 300; // Stripe's documented default of 5 minutes

export type SignatureFailure =
  | "missing_header"
  | "malformed_header"
  | "no_v1_signature"
  | "timestamp_out_of_tolerance"
  | "signature_mismatch";

export type SignatureResult = { ok: true; timestamp: number } | { ok: false; reason: SignatureFailure };

interface ParsedHeader {
  timestamp: number;
  signatures: string[];
}

function parseHeader(header: string): ParsedHeader | "malformed" | "no_v1" {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) return "malformed";
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      if (!/^[0-9]{1,15}$/.test(value)) return "malformed";
      if (timestamp !== null) return "malformed"; // exactly one timestamp
      timestamp = Number(value);
    } else if (key === "v1") {
      signatures.push(value);
    }
    // Other schemes (for example v0, the test-mode scheme) are ignored on purpose.
  }
  if (timestamp === null) return "malformed";
  if (signatures.length === 0) return "no_v1";
  return { timestamp, signatures };
}

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Verifies a Stripe webhook signature against the RAW request body (the exact text Stripe sent; never a
 * re-serialised JSON object). `crypto.subtle.verify` does the comparison in constant time.
 *
 * @param nowSeconds current Unix time in seconds (injected so tests are deterministic).
 */
export async function verifyStripeSignature(
  rawBody: string,
  header: string | null,
  secret: string,
  nowSeconds: number,
  toleranceSeconds: number = DEFAULT_TOLERANCE_SECONDS,
): Promise<SignatureResult> {
  if (!header) return { ok: false, reason: "missing_header" };
  if (!secret) throw new Error("Stripe webhook secret is empty");

  const parsed = parseHeader(header);
  if (parsed === "malformed") return { ok: false, reason: "malformed_header" };
  if (parsed === "no_v1") return { ok: false, reason: "no_v1_signature" };

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "verify",
  ]);
  const signedPayload = encoder.encode(`${parsed.timestamp}.${rawBody}`);

  // Stripe may send several v1 signatures (for example while a secret is being rotated); any one may match.
  let matched = false;
  for (const candidate of parsed.signatures) {
    const bytes = hexToBytes(candidate);
    if (!bytes) continue;
    if (await crypto.subtle.verify("HMAC", key, bytes, signedPayload)) {
      matched = true;
      break;
    }
  }
  if (!matched) return { ok: false, reason: "signature_mismatch" };

  // Replay protection. Only checked after the signature is known good.
  if (Math.abs(nowSeconds - parsed.timestamp) > toleranceSeconds) {
    return { ok: false, reason: "timestamp_out_of_tolerance" };
  }
  return { ok: true, timestamp: parsed.timestamp };
}
