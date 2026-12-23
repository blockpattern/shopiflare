import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { updateBrandSettings, getSettings } from "../src/services/settings.ts";
import { analyticsTimezone } from "../src/analytics/time.ts";
import { harness } from "./ops-harness.ts";

describe("brand time zone (Settings > Brand)", () => {
  const owner = "owner@example.com";

  it("defaults to UTC and is part of the settings view", async () => {
    const h = harness();
    expect((await getSettings(h.env)).brand.timezone).toBe("UTC");
  });

  it("saves a valid IANA zone in its canonical spelling, audits it, and does not flush the storefront cache", async () => {
    const h = harness();
    const before = h.rows("SELECT content_version FROM brands WHERE id = 1")[0].content_version;
    const out = await updateBrandSettings(h.env, { actor: owner, timezone: "australia/sydney" });
    expect(out.brand.timezone).toBe("Australia/Sydney");
    expect(out.contentVersion).toBe(before);
    expect(await analyticsTimezone(h.env)).toBe("Australia/Sydney");
    const audit = h.rows("SELECT actor, action, diff_json FROM audit_log WHERE action = 'settings.brand'");
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0].diff_json)).toEqual({ timezone: { from: "UTC", to: "Australia/Sydney" } });
  });

  it("a public field changed in the same save still bumps the content version", async () => {
    const h = harness();
    const before = h.rows("SELECT content_version FROM brands WHERE id = 1")[0].content_version;
    const out = await updateBrandSettings(h.env, { actor: owner, timezone: "Pacific/Auckland", name: "Renamed Store" });
    expect(out.contentVersion).toBe(before + 1);
  });

  it("refuses anything that is not an IANA zone, and changes nothing", async () => {
    const h = harness();
    for (const bad of ["Mars/Olympus", "+10:00", "", "Sydney time", "UTC; DROP TABLE brands"]) {
      await expect(updateBrandSettings(h.env, { actor: owner, timezone: bad })).rejects.toBeInstanceOf(ZodError);
    }
    expect(h.rows("SELECT timezone FROM brands WHERE id = 1")[0].timezone).toBe("UTC");
    expect(h.rows("SELECT id FROM audit_log WHERE action = 'settings.brand'")).toHaveLength(0);
  });

  it("saving the same zone again is a no-op (no audit row)", async () => {
    const h = harness();
    await updateBrandSettings(h.env, { actor: owner, timezone: "Europe/London" });
    await updateBrandSettings(h.env, { actor: owner, timezone: "Europe/London" });
    expect(h.rows("SELECT id FROM audit_log WHERE action = 'settings.brand'")).toHaveLength(1);
  });
});
