import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { changelogNews, compare, enginesIn, inRange, nextPackageJson, showNews } from "../packages/api/scripts/engine-files.mjs";
import { cleanAnswers, storeFiles } from "./new-store-files.mjs";

const vendor = ["shopiflare-api-0.1.0.tgz", "shopiflare-shared-0.1.0.tgz", "shopiflare-themes-0.1.0.tgz"];
const store = (more = {}) => JSON.parse(storeFiles(cleanAnswers({ name: "Shop", email: "a@b.co" }), { vendor, wrangler: "^4.168.0", ...more })["package.json"]);
const files = { api: "shopiflare-api-0.2.0.tgz", shared: "shopiflare-shared-0.2.0.tgz", themes: "shopiflare-themes-0.2.0.tgz" };

describe("a store's package.json for a newer engine", () => {
  it("names the new files everywhere, and leaves add-ons and the owner's own things alone", () => {
    const old = store();
    old.dependencies["@shopiflare/addon-x"] = "file:vendor/shopiflare-addon-x-1.0.0.tgz";
    old.dependencies.mine = "^1.0.0";
    old.shopiflare = { domain: "shop.com", alsoAt: ["www.shop.com"], addons: { x: { version: "1.0.0" } } };
    old.scripts.mine = "echo hi";
    const before = structuredClone(old);
    const p = nextPackageJson(old, { files, packageManager: "pnpm@10.28.0", engine: { version: "0.2.0", commit: "abc" }, tools: { wrangler: "^4.200.0", typescript: "^6.0.0" } });
    expect(old).toEqual(before);
    expect(enginesIn(p)).toEqual(files);
    expect(p.pnpm.overrides["@shopiflare/shared"]).toBe("file:vendor/shopiflare-shared-0.2.0.tgz");
    expect(p.dependencies).toMatchObject({ "@shopiflare/addon-x": "file:vendor/shopiflare-addon-x-1.0.0.tgz", mine: "^1.0.0" });
    expect(p.shopiflare).toEqual({ ...before.shopiflare, engine: { version: "0.2.0", commit: "abc" } });
    expect(p.devDependencies).toMatchObject({ wrangler: "^4.200.0", typescript: before.devDependencies.typescript }); // up, never down
    expect(p.scripts.mine).toBe("echo hi");
  });
  it("adds the command and the pnpm version to an older store, and keeps a version that is there", () => {
    const old = store();
    delete old.scripts["update-store"];
    expect(old.packageManager).toBeUndefined();
    const p = nextPackageJson(old, { files, packageManager: "pnpm@10.28.0", engine: { version: "0.2.0" } });
    expect(p.scripts["update-store"]).toBe(store().scripts["update-store"]);
    expect(p.packageManager).toBe("pnpm@10.28.0");
    expect(nextPackageJson({ ...old, packageManager: "pnpm@10.30.0" }, { files, packageManager: "pnpm@10.28.0", engine: {} }).packageManager).toBe("pnpm@10.30.0");
  });
  it("does not give a store with one theme of its own the themes package", () => {
    const old = store();
    delete old.dependencies["@shopiflare/themes"];
    expect(enginesIn(nextPackageJson(old, { files, engine: {} }))).not.toHaveProperty("themes");
  });
});

describe("versions", () => {
  it("orders them", () => expect(["v0.10.0", "0.9.9", "v0.2.0"].sort(compare)).toEqual(["v0.2.0", "0.9.9", "v0.10.0"]));
  it.each([
    ["*", "0.1.0", true], ["^0.1.0", "0.1.4", true], ["^0.1.0", "0.2.0", false], ["^1.2.0", "1.9.0", true], ["^1.2.0", "2.0.0", false], [">=0.1.0", "0.9.0", true], [">=0.2.0", "0.1.0", false],
    [">= 0.1.0 <1", "0.5.0", true], [">=0.1.0 <0.3.0", "0.3.0", false], ["~0.1.2", "0.1.9", true], ["~0.1.2", "0.2.0", false], ["0.1.0", "0.1.0", true], ["0.1", "0.1.7", true], ["^0.1.0 || ^0.2.0", "0.2.3", true],
    ["workspace:*", "0.1.0", null], ["^0.0.3", "0.0.4", false],
  ])("%s takes %s: %s", (range, version, ok) => expect(inRange(range, version)).toBe(ok));
});

describe("what is new in the changelog", () => {
  const old = "# Changelog\n\nIntro.\n\n## 0.1.0 (unreleased)\nFirst.\n\n### Themes\n- One\n  more of one.\n- Two\n";
  it("shows only what the store has not seen, whole and under its heading", () => {
    const next = "# Changelog\n\nA changed intro.\n\n## 0.2.0\n- Run X.\n  Then Y.\n\n## 0.1.0 (unreleased)\nFirst.\n\n### Themes\n- One\n  more of one.\n- New three\n- Two\n";
    expect(changelogNews(old, next)).toEqual([{ version: "0.2.0", part: "", text: "- Run X.\n  Then Y." }, { version: "0.1.0 (unreleased)", part: "Themes", text: "- New three" }]);
    expect(showNews(changelogNews(old, next))).toContain("  0.1.0 (unreleased): Themes\n    - New three");
  });
  it("has nothing to say about the same text, also with Windows line ends", () => expect(changelogNews(old.replace(/\n/g, "\r\n"), old)).toEqual([]));
});

describe("the scripts a store runs", () => {
  const dir = fileURLToPath(new URL("../packages/api/scripts/", import.meta.url));
  it.each(readdirSync(dir).filter((f) => f.endsWith(".mjs")))("%s can be read by Node", (f) => {
    const r = spawnSync(process.execPath, ["--check", `${dir}${f}`], { encoding: "utf8" });
    expect(r.stderr).not.toMatch(/SyntaxError/);
    expect(r.status).toBe(0);
  });
});
