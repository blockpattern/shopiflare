import { describe, expect, it } from "vitest";
import { DEFAULT_BRAND_ID, getBrandId } from "../src/index.ts";

describe("getBrandId", () => {
  it("defaults to 1 when unset or empty", () => {
    expect(getBrandId({})).toBe(DEFAULT_BRAND_ID);
    expect(getBrandId({ BRAND_ID: undefined })).toBe(1);
    expect(getBrandId({ BRAND_ID: "" })).toBe(1);
  });
  it("parses a positive integer", () => {
    expect(getBrandId({ BRAND_ID: "7" })).toBe(7);
  });
  it.each(["0", "-1", "1.5", "abc", " 2", "01", "99999999999999999999"])("rejects %j", (bad) => {
    expect(() => getBrandId({ BRAND_ID: bad })).toThrow();
  });
});
