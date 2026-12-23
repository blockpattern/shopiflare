import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env.ts";
import { CheckoutError, STRIPE_API_VERSION, createCheckoutSession } from "../src/services/checkout.ts";
import { decodeCartMetadata, encodeCartMetadata } from "../src/stripe/cart-metadata.ts";
import { ShimD1 } from "./d1-shim.ts";

const NOW = 1_800_000_000;

describe("cart metadata", () => {
  it("round-trips", () => {
    const meta = encodeCartMetadata(1, [
      { variantId: "var_a", quantity: 2, unitMinor: 1299 },
      { variantId: "var_b", quantity: 1, unitMinor: 50 },
    ]);
    expect(meta).toEqual({ brand_id: "1", cart_v: "1", l1: "var_a:2:1299", l2: "var_b:1:50" });
    expect(decodeCartMetadata(meta)).toEqual({
      brandId: 1,
      lines: [
        { variantId: "var_a", quantity: 2, unitMinor: 1299 },
        { variantId: "var_b", quantity: 1, unitMinor: 50 },
      ],
    });
  });

  it("stays inside Stripe's metadata limits at the maximum cart", () => {
    const lines = Array.from({ length: 20 }, (_, i) => ({ variantId: `v${"x".repeat(60)}${i}`.slice(0, 64), quantity: 10, unitMinor: 9_999_999 }));
    const meta = encodeCartMetadata(1, lines);
    expect(Object.keys(meta).length).toBeLessThanOrEqual(50);
    for (const [k, v] of Object.entries(meta)) {
      expect(k.length).toBeLessThanOrEqual(40);
      expect(v.length).toBeLessThanOrEqual(500);
      expect(k).not.toMatch(/[[\]]/);
    }
  });

  it("returns null for anything that is not ours or is malformed", () => {
    expect(decodeCartMetadata(null)).toBeNull();
    expect(decodeCartMetadata({})).toBeNull();
    expect(decodeCartMetadata({ cart_v: "2", brand_id: "1", l1: "a:1:1" })).toBeNull();
    expect(decodeCartMetadata({ cart_v: "1", brand_id: "0", l1: "a:1:1" })).toBeNull();
    expect(decodeCartMetadata({ cart_v: "1", brand_id: "1" })).toBeNull();
    expect(decodeCartMetadata({ cart_v: "1", brand_id: "1", l1: "a:0:1" })).toBeNull();
    expect(decodeCartMetadata({ cart_v: "1", brand_id: "1", l1: "a:1" })).toBeNull();
    expect(decodeCartMetadata({ cart_v: "1", brand_id: "1", l1: "a b:1:1" })).toBeNull();
  });

  it("refuses to encode bad input", () => {
    expect(() => encodeCartMetadata(1, [])).toThrow();
    expect(() => encodeCartMetadata(1, [{ variantId: "a:b", quantity: 1, unitMinor: 1 }])).toThrow();
    expect(() => encodeCartMetadata(1, [{ variantId: "a", quantity: 1.5, unitMinor: 1 }])).toThrow();
  });
});

describe("createCheckoutSession", () => {
  let db: ShimD1;
  let env: Env;
  let fetchMock: ReturnType<typeof vi.fn>;

  const ok = () => new Response(JSON.stringify({ id: "cs_test_123", client_secret: "cs_test_123_secret_abc" }), { status: 200 });
  const sent = (): URLSearchParams => {
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    return new URLSearchParams(init.body as URLSearchParams);
  };
  const run = (input: unknown) => createCheckoutSession(env, input, { fetchImpl: fetchMock as unknown as typeof fetch, nowSeconds: NOW });

  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database, STRIPE_SECRET_KEY: "sk_test_fake" };
    fetchMock = vi.fn(async () => ok());
    // Seed products are drafts; make them sellable for these tests.
    db.raw.exec("UPDATE products SET status = 'active'");
  });

  it("builds a Stripe session from our own prices, never the client's", async () => {
    const result = await run({ items: [{ variantId: "var_go_max", quantity: 2 }], currency: "AUD", price: 1 });
    expect(result).toEqual({ clientSecret: "cs_test_123_secret_abc", sessionId: "cs_test_123" });

    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe("https://api.stripe.com/v1/checkout/sessions");
    const headers = init.headers as Record<string, string>;
    expect(headers["authorization"]).toBe(`Basic ${btoa("sk_test_fake:")}`);
    expect(headers["stripe-version"]).toBe(STRIPE_API_VERSION);
    expect(headers["content-type"]).toBe("application/x-www-form-urlencoded");

    const b = sent();
    expect(b.get("mode")).toBe("payment");
    expect(b.get("line_items[0][price_data][currency]")).toBe("aud");
    expect(b.get("line_items[0][price_data][unit_amount]")).toBe("19999"); // the manual AUD price from the seed
    expect(b.get("line_items[0][price_data][product_data][name]")).toBe("Sample GO MAX");
    expect(b.get("line_items[0][quantity]")).toBe("2");
    expect(b.get("adaptive_pricing[enabled]")).toBe("false");
    expect(b.get("expires_at")).toBe(String(NOW + 3600));
    expect(b.get("allowed_payment_method_types[0]")).toBe("card");
    expect(b.get("allowed_payment_method_types[1]")).toBeNull();
    expect(b.get("phone_number_collection[enabled]")).toBe("true");
    expect(b.get("customer_creation")).toBe("always");
    expect(b.get("ui_mode")).toBe("form"); // Stripe's embedded form, shown on our own /checkout page
    expect(b.get("return_url")).toBe("https://shop.example/checkout/success?session_id={CHECKOUT_SESSION_ID}");
    expect(b.get("success_url")).toBeNull(); // not valid together with an embedded ui_mode
    expect(b.get("cancel_url")).toBeNull();
    expect([0, 1, 2, 3].map((i) => b.get(`shipping_address_collection[allowed_countries][${i}]`))).toEqual(["US", "AU", "NZ", "GB"]);
    expect(b.get("metadata[brand_id]")).toBe("1");
    expect(b.get("metadata[l1]")).toBe("var_go_max:2:19999");
    expect(b.get("client_reference_id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("uses the USD base price for USD", async () => {
    await run({ items: [{ variantId: "var_go_max_case", quantity: 1 }], currency: "USD" });
    expect(sent().get("line_items[0][price_data][unit_amount]")).toBe("1799");
  });

  it("merges duplicate lines", async () => {
    await run({ items: [{ variantId: "var_go_max", quantity: 1 }, { variantId: "var_go_max", quantity: 2 }], currency: "USD" });
    const b = sent();
    expect(b.get("line_items[0][quantity]")).toBe("3");
    expect(b.get("line_items[1][quantity]")).toBeNull();
  });

  it("rejects merged quantity above the per-line cap", async () => {
    await expect(run({ items: [{ variantId: "var_go_max", quantity: 6 }, { variantId: "var_go_max", quantity: 6 }], currency: "USD" })).rejects.toMatchObject({ code: "invalid_cart" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["empty cart", { items: [], currency: "USD" }],
    ["zero quantity", { items: [{ variantId: "var_go_max", quantity: 0 }], currency: "USD" }],
    ["fractional quantity", { items: [{ variantId: "var_go_max", quantity: 1.5 }], currency: "USD" }],
    ["lowercase currency", { items: [{ variantId: "var_go_max", quantity: 1 }], currency: "usd" }],
    ["bad variant id", { items: [{ variantId: "x y", quantity: 1 }], currency: "USD" }],
    ["not an object", "nope"],
  ])("rejects %s", async (_name, input) => {
    await expect(run(input)).rejects.toMatchObject({ code: "invalid_cart", status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a currency the brand has not enabled", async () => {
    await expect(run({ items: [{ variantId: "var_go_max", quantity: 1 }], currency: "GBP" })).rejects.toMatchObject({ code: "currency_not_available" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects draft products, unknown variants and out-of-stock variants", async () => {
    db.raw.exec("UPDATE products SET status = 'draft' WHERE id = 'prd_go_max'");
    await expect(run({ items: [{ variantId: "var_go_max", quantity: 1 }], currency: "USD" })).rejects.toMatchObject({ code: "unavailable_item", status: 409 });
    await expect(run({ items: [{ variantId: "var_nope", quantity: 1 }], currency: "USD" })).rejects.toMatchObject({ code: "unavailable_item" });
    db.raw.exec("UPDATE product_variants SET in_stock = 0 WHERE id = 'var_go_ultra'");
    await expect(run({ items: [{ variantId: "var_go_ultra", quantity: 1 }], currency: "USD" })).rejects.toMatchObject({ code: "unavailable_item" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects when the price row for the currency is missing", async () => {
    db.raw.exec("DELETE FROM variant_prices WHERE variant_id = 'var_go_max' AND currency = 'AUD'");
    await expect(run({ items: [{ variantId: "var_go_max", quantity: 1 }], currency: "AUD" })).rejects.toMatchObject({ code: "price_missing" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed without a secret key", async () => {
    env = { DB: db as unknown as D1Database };
    await expect(run({ items: [{ variantId: "var_go_max", quantity: 1 }], currency: "USD" })).rejects.toMatchObject({ code: "checkout_not_configured" });
  });

  it("hides Stripe's error text from the shopper", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "secret detail" } }), { status: 400 }));
    const err = await run({ items: [{ variantId: "var_go_max", quantity: 1 }], currency: "USD" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CheckoutError);
    expect((err as CheckoutError).code).toBe("stripe_error");
    expect((err as CheckoutError).message).not.toContain("secret detail");
    spy.mockRestore();
  });

  it("maps a network failure to stripe_error", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(new Error("boom"));
    await expect(run({ items: [{ variantId: "var_go_max", quantity: 1 }], currency: "USD" })).rejects.toMatchObject({ code: "stripe_error", status: 502 });
    spy.mockRestore();
  });
});
