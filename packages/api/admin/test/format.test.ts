import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import { minorToInput, money, parseMoney } from "../public/js/lib/format.js";

describe("money formatting", () => {
  it("formats positive and negative minor units without floats", () => {
    expect(money(2599, "A$")).toBe("A$25.99");
    expect(money(-150, "$")).toBe("-$1.50");
    expect(money(5)).toBe("$0.05");
    expect(money(123456789)).toBe("$1,234,567.89");
    expect(money(null)).toBe("–");
  });
  it("round-trips input text", () => {
    expect(parseMoney("25.99")).toBe(2599);
    expect(parseMoney("25.9")).toBe(2590);
    expect(parseMoney("25")).toBe(2500);
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("1.234")).toBeNull();
    expect(minorToInput(2599)).toBe("25.99");
    expect(minorToInput(5)).toBe("0.05");
    expect(minorToInput(-150)).toBe("-1.50");
    expect(minorToInput(null)).toBe("");
  });
});

describe("logo URLs", () => {
  it("serves an R2 key at /media/ + key (keys start with media/)", async () => {
    // @ts-expect-error plain browser JS module
    const { logoUrl } = await import("../public/js/lib/branding.js");
    expect(logoUrl("media/2026/12/logo.webp")).toBe("/media/media/2026/12/logo.webp");
    expect(logoUrl(null)).toBe("");
    expect(logoUrl("")).toBe("");
  });
});
