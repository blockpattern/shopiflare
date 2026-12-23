import { describe, expect, it } from "vitest";
import { DEFAULT_ROUNDING, convertMinor, localPriceMinor } from "../src/index.ts";

describe("localPriceMinor: spec v2 section 4.1 test vectors", () => {
  it("USD 69.99 at 1.4878 AUD -> A$109.99 (raw 104.13)", () => {
    expect(convertMinor(6999, 1_487_800)).toBe(10413);
    expect(localPriceMinor(6999, 1_487_800)).toBe(10999);
  });
  it("149.99 at 1.0 stays 149.99 (already x9.99)", () => {
    expect(localPriceMinor(14999, 1_000_000)).toBe(14999);
  });
  it("100.00 at 1.0 moves up one step to 109.99 (exact boundary)", () => {
    expect(localPriceMinor(10000, 1_000_000)).toBe(10999);
  });
  it("0.50 at 1.0 -> 9.99", () => {
    expect(localPriceMinor(50, 1_000_000)).toBe(999);
  });
});

describe("localPriceMinor: rule handling", () => {
  it("honours a custom step and ending", () => {
    // step 5.00, ending 0.05 -> prices like 4.95, 9.95
    expect(localPriceMinor(1000, 1_000_000, { stepMinor: 500, endingMinor: 5 })).toBe(1495);
  });
  it("converts half up at exact .5 minor units", () => {
    expect(convertMinor(1, 500_000)).toBe(1);
    expect(convertMinor(1, 499_999)).toBe(0);
  });
  it("zero stays a valid price rather than going negative", () => {
    expect(localPriceMinor(0, 1_000_000)).toBe(999);
  });
});

describe("localPriceMinor: invalid input", () => {
  it.each([
    [-1, 1_000_000],
    [1.5, 1_000_000],
    [100, -5],
    [100, Number.NaN],
  ])("rejects base %s rate %s", (base, rate) => {
    expect(() => localPriceMinor(base, rate)).toThrow(RangeError);
  });
  it("rejects a bad rounding rule", () => {
    expect(() => localPriceMinor(100, 1_000_000, { stepMinor: 0, endingMinor: 0 })).toThrow(RangeError);
    expect(() => localPriceMinor(100, 1_000_000, { stepMinor: 100, endingMinor: 100 })).toThrow(RangeError);
  });
  it("rejects a conversion that would overflow a safe integer", () => {
    expect(() => convertMinor(Number.MAX_SAFE_INTEGER, 2)).toThrow(RangeError);
  });
});

describe("localPriceMinor: properties (10,000 deterministic random cases)", () => {
  // Small seeded PRNG (mulberry32) so failures are reproducible.
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const rand = rng(20261126);
  const { stepMinor, endingMinor } = DEFAULT_ROUNDING;

  it("result >= converted amount, lands on step-ending, and is monotonic in the base price", () => {
    for (let i = 0; i < 10_000; i++) {
      const rate = 300_000 + Math.floor(rand() * 3_000_000); // 0.3 to 3.3 per USD
      const base = Math.floor(rand() * 500_000); // up to $5,000.00
      const raw = convertMinor(base, rate);
      const price = localPriceMinor(base, rate);
      expect(price).toBeGreaterThanOrEqual(raw);
      expect((price + endingMinor) % stepMinor).toBe(0);
      expect(price - raw).toBeLessThanOrEqual(stepMinor); // never jumps more than one step beyond raw
      const higher = localPriceMinor(base + 1 + Math.floor(rand() * 5000), rate);
      expect(higher).toBeGreaterThanOrEqual(price);
    }
  });
});
