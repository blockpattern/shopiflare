import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { referenceCss } from "../src/index.ts";

// The demo store ships the reference theme's stylesheet as plain files (the build copies files). They must match the source of truth.
describe("reference theme stylesheet", () => {
  for (const id of ["reference", "reference-dark"]) {
    it(`demo/site/themes/${id} matches referenceCss`, () => {
      const file = readFileSync(new URL(`../../../demo/site/themes/${id}/public/css-src/00-theme.css`, import.meta.url), "utf8");
      expect(file).toBe(referenceCss);
    });
  }
});
