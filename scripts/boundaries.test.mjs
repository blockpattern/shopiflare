import { describe, expect, it } from "vitest";
import { checkCoreFile, checkPaidFolders, checkSiteFile, checkThemeFile, findImports, termsFromEnv } from "./boundaries.mjs";

const TERMS = termsFromEnv({ BOUNDARY_TERMS: "acme,\\bAC-" });

describe("findImports", () => {
  it("finds static, dynamic and re-export specifiers", () => {
    const src = `import a from "x"; import "y"; export * from './z'; const m = await import("w");`;
    expect(findImports(src)).toEqual(["x", "y", "./z", "w"]);
  });
});

describe("checkCoreFile", () => {
  it("reads store terms from BOUNDARY_TERMS, and none when unset", () => {
    expect(termsFromEnv({}).length).toBe(0);
    expect(termsFromEnv({ BOUNDARY_TERMS: " a , ,b\\d " }).map((t) => t.re.source)).toEqual(["a", "b\\d"]);
  });
  it("accepts generic core code", () => {
    expect(checkCoreFile("core/api/src/a.ts", `const x = "USD"; // sells in any country`)).toEqual([]);
  });
  it.each([
    ["const n = 'Acme Shop';", "store term 1"],
    ["const p = 'AC-1001';", "store term 2"],
    ["const c = 'AUD';", "AUD"],
    ["if (country === 'AU') {}", "AU"],
  ])("rejects %s", (line, what) => {
    const out = checkCoreFile("core/api/src/a.ts", line, TERMS);
    expect(out.length).toBe(1);
    expect(out[0]).toContain(what);
  });
  it("does not flag words that merely contain AU", () => {
    expect(checkCoreFile("core/x.ts", "AUTOINCREMENT, DEFAULT, AUDIT")).toEqual([]);
  });
  it("rejects core importing site", () => {
    expect(checkCoreFile("core/x.ts", `import s from "../../site/theme/a.ts";`).length).toBe(1);
  });
});

it("knows the audience tag of Cloudflare Access from the currency", () => {
  expect(checkCoreFile("a.ts", "paste the AUD tag (AUD) Tag")).toEqual([]);
  expect(checkCoreFile("a.ts", `const c = "AUD";`).length).toBe(1);
});

it("does not print a store term, because a public log can be read by anybody", () => {
  expect(checkCoreFile("a.ts", "const n = 1; // for ACME", TERMS).join()).not.toMatch(/acme/i);
});

describe("checkPaidFolders", () => {
  it("stops the public repo and any copy of it, and lets the private one through", () => {
    expect(checkPaidFolders({ folders: ["addons", "shop"], name: "shopiflare" })).toHaveLength(2);
    expect(checkPaidFolders({ folders: [], name: "shopiflare" })).toEqual([]);
    expect(checkPaidFolders({ folders: ["addons", "shop"], name: "shopiflare-shop", repository: "blockpattern/shopiflare-shop" })).toEqual([]);
  });
  it("stops the private repo when it was pushed to the public one by mistake", () => {
    expect(checkPaidFolders({ folders: ["addons"], name: "shopiflare-shop", repository: "BlockPattern/Shopiflare" })).toHaveLength(1);
  });
});

describe("checkSiteFile", () => {
  it("allows @shopiflare/shared and relative site imports", () => {
    expect(checkSiteFile("site/a.ts", `import { localPriceMinor } from "@shopiflare/shared"; import b from "./b.ts";`)).toEqual([]);
  });
  it("rejects other @shopiflare packages", () => {
    expect(checkSiteFile("site/a.ts", `import x from "@shopiflare/api";`).length).toBe(1);
  });
  it("rejects relative imports into core", () => {
    expect(checkSiteFile("site/a.ts", `import x from "../core/api/src/index.ts";`).length).toBe(1);
  });
});

describe("checkThemeFile", () => {
  it("allows @shopiflare/shared and files inside the themes package", () => {
    expect(checkThemeFile("packages/themes/themes/a/index.ts", `import { esc } from "@shopiflare/shared"; import { x } from "./render.ts"; import y from "../../shared/tokens.ts";`)).toEqual([]);
  });
  it("rejects the engine, node modules and platform code by path", () => {
    const out = checkThemeFile("packages/themes/themes/a/index.ts", `import a from "@shopiflare/api"; import b from "node:fs"; import c from "../../../api/src/x.ts";`);
    expect(out).toHaveLength(3);
  });
});
