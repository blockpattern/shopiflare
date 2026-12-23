import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { forgetAnalyticsConfig, loadAnalyticsConfig, visitorHash } from "../src/analytics/salt.ts";
import { analyticsTimezone, canonicalTimeZone, isValidTimeZone, localDayHour, utcDay } from "../src/analytics/time.ts";
import { ShimD1 } from "./d1-shim.ts";

describe("isValidTimeZone", () => {
  it("accepts IANA names", () => {
    for (const z of ["UTC", "Australia/Sydney", "America/New_York", "America/Argentina/Buenos_Aires", "Europe/London", "Etc/GMT+10", "Pacific/Auckland"]) expect(isValidTimeZone(z)).toBe(true);
  });
  it("refuses everything else, without throwing", () => {
    for (const z of ["", "Mars/Olympus", "+10:00", "Australia/Sydney; DROP", "x".repeat(100), "Not a zone", null, undefined, 5, {}]) expect(isValidTimeZone(z)).toBe(false);
  });
  it("canonicalises the spelling", () => {
    expect(canonicalTimeZone("australia/sydney")).toBe("Australia/Sydney");
    expect(canonicalTimeZone("nope")).toBeNull();
  });
});

describe("localDayHour", () => {
  // 2026-12-08T13:30:00Z is 00:30 on the 9th in Sydney (AEDT, UTC+11) and 08:30 on the 8th in New York (EST, UTC-5).
  const at = Date.UTC(2026, 11, 8, 13, 30);
  it("converts to the store's day and hour", () => {
    expect(localDayHour(at, "UTC")).toEqual({ day: "2026-12-08", hour: 13 });
    expect(localDayHour(at, "Australia/Sydney")).toEqual({ day: "2026-12-09", hour: 0 });
    expect(localDayHour(at, "America/New_York")).toEqual({ day: "2026-12-08", hour: 8 });
  });
  it("never returns hour 24 at local midnight", () => {
    expect(localDayHour(Date.UTC(2026, 11, 8, 13, 0), "Australia/Sydney")).toEqual({ day: "2026-12-09", hour: 0 });
    expect(localDayHour(Date.UTC(2026, 11, 8, 0, 0), "UTC")).toEqual({ day: "2026-12-08", hour: 0 });
  });
  it("follows daylight saving (Sydney is UTC+10 in July, UTC+11 in December)", () => {
    expect(localDayHour(Date.UTC(2026, 6, 1, 14, 0), "Australia/Sydney")).toEqual({ day: "2026-07-02", hour: 0 });
    expect(localDayHour(Date.UTC(2026, 6, 1, 13, 59), "Australia/Sydney")).toEqual({ day: "2026-07-01", hour: 23 });
  });
  it("falls back to UTC for an invalid zone", () => {
    expect(localDayHour(at, "Nowhere/Land")).toEqual({ day: "2026-12-08", hour: 13 });
  });
  it("utcDay is the UTC calendar day", () => {
    expect(utcDay(at)).toBe("2026-12-08");
  });
});

describe("salt and visitor hash", () => {
  let db: ShimD1;
  let env: Env;
  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database };
  });
  const salt = () => (db.raw.prepare("SELECT analytics_salt AS s FROM brands WHERE id = 1").get() as { s: string | null }).s;

  it("creates the salt lazily, once, as 32 random bytes in hex", async () => {
    expect(salt()).toBeNull();
    const a = await loadAnalyticsConfig(env);
    expect(a.salt).toMatch(/^[0-9a-f]{64}$/);
    expect(salt()).toBe(a.salt);
    forgetAnalyticsConfig(env);
    expect((await loadAnalyticsConfig(env)).salt).toBe(a.salt);
  });

  it("agrees across concurrent first requests (the first writer wins)", async () => {
    const results = await Promise.all([1, 2, 3, 4, 5].map(async () => (forgetAnalyticsConfig(env), (await loadAnalyticsConfig(env)).salt)));
    expect(new Set(results).size).toBe(1);
    expect(results[0]).toBe(salt());
  });

  it("does not overwrite a salt that already exists", async () => {
    db.raw.exec("UPDATE brands SET analytics_salt = 'preset'");
    expect((await loadAnalyticsConfig(env)).salt).toBe("preset");
    expect(salt()).toBe("preset");
  });

  it("caches in memory: no brands read after the first", async () => {
    await loadAnalyticsConfig(env, 1000);
    db.raw.exec("UPDATE brands SET timezone = 'Australia/Sydney'");
    expect((await loadAnalyticsConfig(env, 2000)).timezone).toBe("UTC"); // still cached
    expect((await loadAnalyticsConfig(env, 1000 + 61_000)).timezone).toBe("Australia/Sydney"); // time zone TTL expired
  });

  it("reads the time zone, falling back to UTC when the stored value is bad", async () => {
    db.raw.exec("UPDATE brands SET timezone = 'Australia/Sydney'");
    expect(await analyticsTimezone(env)).toBe("Australia/Sydney");
    db.raw.exec("UPDATE brands SET timezone = 'garbage'");
    expect(await analyticsTimezone(env)).toBe("UTC");
    forgetAnalyticsConfig(env);
    expect((await loadAnalyticsConfig(env)).timezone).toBe("UTC");
  });

  it("hashes to 16 bytes of hex and depends on every input", async () => {
    const base = { ip: "203.0.113.7", ua: "UA", day: "2026-12-08" };
    const h = await visitorHash(env, base);
    expect(h).toMatch(/^[0-9a-f]{32}$/);
    expect(await visitorHash(env, base)).toBe(h);
    expect(await visitorHash(env, { ...base, ip: "203.0.113.8" })).not.toBe(h);
    expect(await visitorHash(env, { ...base, ua: "UB" })).not.toBe(h);
    expect(await visitorHash(env, { ...base, day: "2026-12-09" })).not.toBe(h); // rotates daily
    // a different install secret gives a different hash for the same visitor
    const other = new ShimD1();
    expect(await visitorHash({ DB: other as unknown as D1Database }, base)).not.toBe(h);
  });

  it("includes the brand in the hash", async () => {
    const h1 = await visitorHash(env, { ip: "1", ua: "u", day: "d" });
    db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email, analytics_salt) SELECT 2, 'B', 'b.example', 'BB', default_currency, allowed_countries, support_email, analytics_salt FROM brands WHERE id = 1");
    const h2 = await visitorHash({ ...env, BRAND_ID: "2" }, { ip: "1", ua: "u", day: "d" });
    expect(h2).not.toBe(h1);
  });
});
