import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const dir = new URL("../public/css-src/", import.meta.url);
const css = readdirSync(dir).filter((n) => n.endsWith(".css")).sort().map((n) => readFileSync(new URL(n, dir), "utf8")).join("\n");
const defs = (block: string) => new Set([...block.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]!));
const light = css.match(/:root\{color-scheme:light;([^}]*)\}/)?.[1] ?? "";
const dark = css.match(/:root\[data-theme="dark"\]\{color-scheme:dark;([^}]*)\}/)?.[1] ?? "";

const ALLOWED = ["#16a34a", "#b91c1c", "#b91c1c", "#fff"]; // ok/danger status dots, the red toast, white text on them

describe("admin colour themes", () => {
  it("defines both palettes", () => {
    expect(defs(light).size).toBeGreaterThan(20);
    expect(defs(dark).size).toBeGreaterThan(20);
  });

  it("every colour the light palette sets is either set again for dark or deliberately the same", () => {
    const same = new Set(["--card", "--line2", "--ink2"]);
    const missing = [...defs(light)].filter((v) => !defs(dark).has(v) && !same.has(v));
    expect(missing).toEqual([]);
  });

  it("dark does not invent colours light lacks", () => {
    expect([...defs(dark)].filter((v) => !defs(light).has(v))).toEqual([]);
  });

  it("every var() used in the admin CSS is defined", () => {
    const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]!));
    const all = defs(css);
    expect([...used].filter((v) => !all.has(v))).toEqual([]);
  });

  it("hard-coded colours stay only in the storefront previews and the print slip", () => {
    const stripped = css
      .split("\n")
      .filter((l) => !/^\s*(\.sf|\.hb-|\.mq-band|body:has\(\.slip\)|\.slip)/.test(l) && !l.includes("--bg:#") && !l.includes("data-theme"))
      .join("\n");
    const hex = (stripped.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).map((h) => h.toLowerCase()).sort();
    // Status dots and the print slip: fixed colours that read on both themes (or print on white paper).
    expect(hex).toEqual(ALLOWED);
  });
});
