import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import { themeValueProblems } from "../public/js/screens/theme-logic.js";

const manifest = {
  settings: [
    { key: "accent", label: "Accent colour", type: "color", default: "#112233" },
    { key: "font", label: "Heading font", type: "choice", default: "sans", options: [{ value: "sans", label: "Sans" }, { value: "serif", label: "Serif" }] },
  ],
};

describe("themeValueProblems", () => {
  it("accepts valid values", () => {
    expect(themeValueProblems(manifest, { accent: "#aabbcc", font: "serif" })).toEqual([]);
  });
  it("names each bad value in plain words", () => {
    expect(themeValueProblems(manifest, { accent: "blue", font: "comic" })).toEqual(["Accent colour: use a colour like #1a2b3c", "Heading font: pick one of the options"]);
  });
  it("rejects short or partial hex while typing", () => {
    expect(themeValueProblems(manifest, { accent: "#abc", font: "sans" })).toHaveLength(1);
    expect(themeValueProblems(manifest, { accent: "", font: "sans" })).toHaveLength(1);
  });
});

describe("the contrast check is the server's", () => {
  it("agrees with it for every bundled theme over many colour pairs", async () => {
    const { bundledThemes } = await import("../../../themes/src/index.ts");
    const { contrastProblems } = await import("../../../shared/src/index.ts");
    // @ts-expect-error plain JS module
    const { contrastIssues } = await import("../public/js/screens/theme-logic.js");
    let seed = 7;
    const hex = () => { seed = (seed * 48271) % 2147483647; return `#${(seed % 0xffffff).toString(16).padStart(6, "0")}`; };
    let found = 0;
    for (const t of bundledThemes) for (let i = 0; i < 200; i++) {
      const values = Object.fromEntries(t.manifest!.settings.map((s) => [s.key, s.type === "color" && i ? hex() : s.default]));
      const mine = contrastIssues(t.manifest, values).map((x: any) => x.text);
      expect(mine).toEqual(contrastProblems(t.manifest!, values));
      if (!i) expect(mine).toEqual([]);
      found += mine.length;
    }
    expect(found).toBeGreaterThan(100);
  });
  it("names the CSS variables the storefront uses", async () => {
    const { bundledThemes } = await import("../../../themes/src/index.ts");
    const { themeCssVars } = await import("../../../shared/src/index.ts");
    // @ts-expect-error plain JS module
    const { themeVars } = await import("../public/js/lib/preview.js");
    for (const t of bundledThemes) {
      const values = Object.fromEntries(t.manifest!.settings.map((s) => [s.key, s.default]));
      expect(`:root{${themeVars(t.manifest, values).map(([k, v]: string[]) => `${k}:${v}`).join(";")}}`).toBe(themeCssVars(t.manifest!, values));
    }
  });
});
