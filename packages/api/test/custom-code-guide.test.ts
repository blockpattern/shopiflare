import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PAGE_NAMES, STOREFRONT_HOOKS, checkTheme, renderFixture } from "@shopiflare/shared";
import type { Theme } from "@shopiflare/shared";
import { afterAll, describe, expect, it } from "vitest";
import { HomeSectionSchema } from "../src/content/schemas.ts";

// The guide an owner gives to a coding assistant (admin/public/guides/custom-code.md) holds a complete starter theme. This runs that very code,
// so the guide cannot go stale: a change to the theme contract that breaks it fails here.
const root = fileURLToPath(new URL("../../..", import.meta.url));
const guide = readFileSync(join(root, "packages/api/admin/public/guides/custom-code.md"), "utf8");
const block = (lang: string): string => new RegExp("```" + lang + "\\n([\\s\\S]*?)\\n```").exec(guide)?.[1] ?? "";
const code = block("ts");
const css = block("css");
const dir = join(root, "packages/api/test/.guide");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, "starter.ts"), code);
const { myShop } = (await import(/* @vite-ignore */ pathToFileURL(join(dir, "starter.ts")).href)) as { myShop: Theme };
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the custom design guide", () => {
  it("has a starter theme that passes every check, with the shared scripts", () => {
    expect(checkTheme(myShop, { storefrontScripts: true })).toEqual([]);
  });
  it("has a starter theme that type-checks", () => {
    writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: "../../../../tsconfig.base.json", compilerOptions: { types: ["@cloudflare/workers-types"] }, include: ["./starter.ts"] }));
    const tsc = join(dirname(createRequire(join(root, "package.json")).resolve("typescript/package.json")), "bin/tsc");
    let out = "";
    try { execFileSync(process.execPath, [tsc, "-p", dir], { encoding: "utf8" }); } catch (e) { out = (e as { stdout: string }).stdout; }
    expect(out).toBe("");
  }, 60_000);
  it("draws every kind of home section the admin offers", () => {
    const types = HomeSectionSchema.options.map((o) => o.shape.type.value);
    for (const t of types) expect(guide, `the guide names ${t}`).toContain(`\`${t}\``);
    expect(types.length).toBe(10);
  });
  it("styles only with settings the theme has, and names files that exist", () => {
    const vars = new Set([...renderFixture(myShop, "home").matchAll(/(--set-[a-z-]+):/g)].map((m) => m[1]));
    for (const m of css.matchAll(/var\((--set-[a-zA-Z-]+)\)/g)) expect(vars.has(m[1]!), m[1]).toBe(true);
    for (const m of guide.matchAll(/node_modules\/@shopiflare\/(api|shared)\/([\w./-]+\.(?:ts|mjs))/g)) expect(() => readFileSync(join(root, "packages", m[1]!, m[2]!)), m[0]).not.toThrow();
    expect(PAGE_NAMES.every((n) => guide.includes(`\`${n}\``))).toBe(true);
    expect(STOREFRONT_HOOKS.all.every((a) => code.includes(a))).toBe(true);
  });
});
