import { describe, expect, it } from "vitest";
import { verifyStripeSignature } from "../src/stripe/signature.ts";

const SECRET = "whsec_test_secret_for_unit_tests";
const NOW = 1_800_000_000;

async function hmacHex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function header(body: string, t = NOW, secret = SECRET): Promise<string> {
  return `t=${t},v1=${await hmacHex(secret, `${t}.${body}`)}`;
}

// These tests prove the code matches the scheme as written in signature.ts. They cannot prove that scheme
// matches Stripe's; that needs the docs check and a real Stripe CLI event (see the VERIFY note in signature.ts).
describe("verifyStripeSignature", () => {
  const body = '{"id":"evt_1","type":"checkout.session.completed","data":{"object":{}}}';

  it("accepts a valid signature", async () => {
    expect(await verifyStripeSignature(body, await header(body), SECRET, NOW)).toEqual({ ok: true, timestamp: NOW });
  });

  it("rejects a body changed by one character", async () => {
    const h = await header(body);
    const r = await verifyStripeSignature(body + " ", h, SECRET, NOW);
    expect(r).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a re-serialised body (whitespace differs from what was signed)", async () => {
    const h = await header(body);
    const spaced = JSON.stringify(JSON.parse(body), null, 2); // same JSON, different text
    expect(await verifyStripeSignature(spaced, h, SECRET, NOW)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects the wrong secret", async () => {
    const h = await header(body, NOW, "whsec_other");
    expect(await verifyStripeSignature(body, h, SECRET, NOW)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("rejects a timestamp that was altered after signing", async () => {
    const h = (await header(body)).replace(`t=${NOW}`, `t=${NOW + 1}`);
    expect(await verifyStripeSignature(body, h, SECRET, NOW)).toEqual({ ok: false, reason: "signature_mismatch" });
  });

  it("enforces the tolerance in both directions, inclusive at the boundary", async () => {
    const old = await header(body, NOW - 301);
    expect(await verifyStripeSignature(body, old, SECRET, NOW)).toEqual({
      ok: false,
      reason: "timestamp_out_of_tolerance",
    });
    const future = await header(body, NOW + 301);
    expect(await verifyStripeSignature(body, future, SECRET, NOW)).toEqual({
      ok: false,
      reason: "timestamp_out_of_tolerance",
    });
    const edge = await header(body, NOW - 300);
    expect((await verifyStripeSignature(body, edge, SECRET, NOW)).ok).toBe(true);
  });

  it("accepts when any one of several v1 signatures matches (secret rotation)", async () => {
    const good = await hmacHex(SECRET, `${NOW}.${body}`);
    const bad = "0".repeat(64);
    expect((await verifyStripeSignature(body, `t=${NOW},v1=${bad},v1=${good}`, SECRET, NOW)).ok).toBe(true);
    expect((await verifyStripeSignature(body, `t=${NOW},v1=${good},v1=${bad}`, SECRET, NOW)).ok).toBe(true);
  });

  it("ignores other schemes such as v0", async () => {
    const good = await hmacHex(SECRET, `${NOW}.${body}`);
    expect((await verifyStripeSignature(body, `t=${NOW},v0=${"a".repeat(64)},v1=${good}`, SECRET, NOW)).ok).toBe(true);
    expect(await verifyStripeSignature(body, `t=${NOW},v0=${good}`, SECRET, NOW)).toEqual({
      ok: false,
      reason: "no_v1_signature",
    });
  });

  it("rejects missing and malformed headers without throwing", async () => {
    expect(await verifyStripeSignature(body, null, SECRET, NOW)).toEqual({ ok: false, reason: "missing_header" });
    expect(await verifyStripeSignature(body, "", SECRET, NOW)).toEqual({ ok: false, reason: "missing_header" });
    for (const h of ["garbage", "t=abc,v1=00", "v1=" + "a".repeat(64), `t=1,t=2,v1=${"a".repeat(64)}`, "t=,v1=aa"]) {
      expect(await verifyStripeSignature(body, h, SECRET, NOW), h).toEqual({ ok: false, reason: "malformed_header" });
    }
  });

  it("treats non-hex and odd-length signatures as a mismatch, not an error", async () => {
    for (const sig of ["zz", "abc", "", "g".repeat(64)]) {
      expect((await verifyStripeSignature(body, `t=${NOW},v1=${sig}`, SECRET, NOW)).ok, sig).toBe(false);
    }
  });

  it("throws if the configured secret is empty (a deployment bug, not a bad request)", async () => {
    await expect(verifyStripeSignature(body, await header(body), "", NOW)).rejects.toThrow();
  });
});
