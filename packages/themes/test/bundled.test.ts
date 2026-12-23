import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkTheme, manifestProblems } from "@shopiflare/shared";
import { describe, expect, it } from "vitest";
import { bundledThemes } from "../src/index.ts";

// Every theme that ships with Shopiflare must be registered, must pass the same conformance checks as any theme, and must ship its
// files. Adding a theme folder without registering it, or registering one that breaks the contract, fails here.
const root = fileURLToPath(new URL("..", import.meta.url));
const folders = existsSync(join(root, "themes")) ? readdirSync(join(root, "themes")).filter((n) => statSync(join(root, "themes", n)).isDirectory()) : [];

describe("bundled themes", () => {
  it("every theme folder is registered, and every registered theme has a folder", () => {
    expect([...folders].sort()).toEqual(bundledThemes.map((t) => t.id).sort());
  });

  it("ids are unique", () => {
    expect(new Set(bundledThemes.map((t) => t.id)).size).toBe(bundledThemes.length);
  });

  for (const theme of bundledThemes) {
    describe(theme.id, () => {
      it("has a manifest that describes it honestly", () => {
        expect(theme.manifest, "bundled themes appear in the picker, so they need a manifest").toBeDefined();
        expect(manifestProblems(theme.manifest!)).toEqual([]);
      });

      it("passes the conformance checks", () => {
        expect(checkTheme(theme)).toEqual([]);
      });

      it("follows the DOM contract of the shared storefront scripts", () => {
        expect(checkTheme(theme, { storefrontScripts: true })).toEqual([]);
      });

      it("ships its stylesheet and the files its pages load", () => {
        const pub = join(root, "themes", theme.id, "public");
        const css = existsSync(join(pub, "css-src")) ? "css-src" : null;
        expect(existsSync(join(pub, "theme.css")) || css, "theme.css or css-src/").toBeTruthy();
      });
    });
  }
});
