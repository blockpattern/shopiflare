import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

// build-assets assembles public/ from the install's site theme, the engine's admin app and (new) bundled and custom themes.
const script = fileURLToPath(new URL("../scripts/build-assets.mjs", import.meta.url));
const dirs: string[] = [];
afterEach(() => void dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

function put(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}

function build(layout: Record<string, string>, env: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "assets-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(layout)) put(root, rel, text);
  execFileSync("node", [script], { cwd: root, env: { ...process.env, ENGINE_DIR: join(root, "engine"), ...env }, stdio: "pipe" });
  return root;
}

const BASE = { "site/theme/public/css-src/00.css": "body{}", "site/theme/public/app.js": "//app", "engine/admin/public/index.html": "<html>" };

describe("build-assets", () => {
  it("an install with one theme and no themes package gets exactly the files it always had", () => {
    const root = build(BASE);
    expect(readFileSync(join(root, "public/s/site.css"), "utf8")).toContain("body{}");
    expect(existsSync(join(root, "public/s/app.js"))).toBe(true);
    expect(existsSync(join(root, "public/_admin/index.html"))).toBe(true);
    expect(existsSync(join(root, "public/s/themes"))).toBe(false);
  });

  it("copies bundled themes to /s/themes/<id>, builds their css, and shares one scripts folder", () => {
    const root = build({
      ...BASE,
      "themes/themes/clean/public/css-src/10.css": ".a{}",
      "themes/themes/clean/public/logo.svg": "<svg/>",
      "themes/themes/bold/public/css-src/10.css": ".b{}",
      "themes/shared/public/cart.js": "//cart",
    }, { THEMES_DIR: "themes" });
    expect(readFileSync(join(root, "public/s/themes/clean/theme.css"), "utf8")).toContain(".a{}");
    expect(existsSync(join(root, "public/s/themes/clean/logo.svg"))).toBe(true);
    expect(readFileSync(join(root, "public/s/themes/bold/theme.css"), "utf8")).toContain(".b{}");
    expect(existsSync(join(root, "public/s/themes/_shared/cart.js"))).toBe(true);
    expect(existsSync(join(root, "public/s/themes/clean/css-src"))).toBe(false);
    // the install's own theme files are untouched
    expect(existsSync(join(root, "public/s/site.css"))).toBe(true);
  });

  it("THEME_IDS limits which bundled themes are copied", () => {
    const root = build({ ...BASE, "themes/themes/clean/public/a.css": "", "themes/themes/bold/public/b.css": "" }, { THEMES_DIR: "themes", THEME_IDS: "bold" });
    expect(existsSync(join(root, "public/s/themes/bold/b.css"))).toBe(true);
    expect(existsSync(join(root, "public/s/themes/clean"))).toBe(false);
  });

  it("copies the install's own themes from site/themes/<id>/public", () => {
    const root = build({ ...BASE, "site/themes/mine/public/css-src/00.css": ".mine{}", "site/themes/mine/public/hero.jpg": "x" });
    expect(readFileSync(join(root, "public/s/themes/mine/theme.css"), "utf8")).toContain(".mine{}");
    expect(existsSync(join(root, "public/s/themes/mine/hero.jpg"))).toBe(true);
  });
});
