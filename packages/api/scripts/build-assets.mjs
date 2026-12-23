// Assembles `public/` (the Worker's single assets directory) from the two source trees:
//   <SITE_DIR>/theme/public/**  -> public/s/**  storefront files (CSS, JS, fonts, images)
//   <ENGINE_DIR>/admin/public/** -> public/_admin/**  admin app (index.html, JS modules, CSS, fonts)
//   <THEMES_DIR>/themes/<id>/public/**  -> public/s/themes/<id>/**   bundled themes (only when the themes package is present; THEME_IDS=a,b limits which)
//   <THEMES_DIR>/shared/public/**       -> public/s/themes/_shared/**  storefront scripts every bundled theme uses
//   <SITE_DIR>/themes/<id>/public/**    -> public/s/themes/<id>/**   the install's own themes
// An install with a single theme in <SITE_DIR>/theme and no themes package produces exactly the files it always did.
// `public/` is generated and COMMITTED so Workers Builds needs no build command; CI fails if it is stale (`pnpm check:assets`).
// CSS: any `*.css` listed in an `order.txt` file next to them is concatenated, in that order, into `site.css` / `admin.css`.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// The install repo root = where the command is run (the scripts will live inside the installed engine package, not in the install repo).
const root = process.cwd();
const out = join(root, "public");
// SITE_DIR (default "site") is the store folder holding theme/public; ENGINE_DIR (default: the engine package this script ships in) holds admin/public.
// Both are resolved from the repo root and may be absolute (after the split, ENGINE_DIR points inside node_modules).
const siteDir = resolve(root, process.env.SITE_DIR ?? "site");
const engineDir = resolve(root, process.env.ENGINE_DIR ?? fileURLToPath(new URL("..", import.meta.url)));
const targets = [
  [join(siteDir, "theme/public"), "s", "site.css"],
  [join(engineDir, "admin/public"), "_admin", "admin.css"],
];

// Themes. The themes package sits next to the engine package (packages/themes in the monorepo). In an install it is in the store's own
// node_modules, which is a different place from the engine's real folder when pnpm made it. THEMES_DIR overrides both.
const beside = join(engineDir, "..", "themes");
const themesDir = resolve(root, process.env.THEMES_DIR ?? (existsSync(beside) ? beside : "node_modules/@shopiflare/themes"));
const only = process.env.THEME_IDS ? new Set(process.env.THEME_IDS.split(",").map((x) => x.trim()).filter(Boolean)) : null;
const subdirs = (dir) => (existsSync(dir) && statSync(dir).isDirectory() ? readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory()).sort() : []);
for (const id of subdirs(join(themesDir, "themes"))) if (!only || only.has(id)) targets.push([join(themesDir, "themes", id, "public"), `s/themes/${id}`, "theme.css"]);
if (subdirs(join(themesDir, "themes")).length) targets.push([join(themesDir, "shared/public"), "s/themes/_shared", "shared.css"]);
for (const id of subdirs(join(siteDir, "themes"))) targets.push([join(siteDir, "themes", id, "public"), `s/themes/${id}`, "theme.css"]);

// Installed add-ons ("shopiflare": { "addon": "<id>" } in their package.json):
//   <package>/admin/**  -> public/_admin/addons/<id>/**  their page in the admin
//   <package>/public/** -> public/s/addons/<id>/**       their styles and scripts for the store's public pages
const pkgFile = join(root, "package.json");
const deps = existsSync(pkgFile) ? Object.keys(JSON.parse(readFileSync(pkgFile, "utf8")).dependencies ?? {}).sort() : [];
for (const name of deps) {
  const at = join(root, "node_modules", name);
  if (!existsSync(join(at, "package.json"))) continue;
  const id = JSON.parse(readFileSync(join(at, "package.json"), "utf8")).shopiflare?.addon;
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{1,30}$/.test(id)) continue;
  if (existsSync(join(at, "admin"))) targets.push([join(at, "admin"), `_admin/addons/${id}`, "addon.css"]);
  if (existsSync(join(at, "public"))) targets.push([join(at, "public"), `s/addons/${id}`, `${id}.css`]);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

for (const [src, dest, bundleName] of targets) {
  const from = src;
  if (!existsSync(from)) continue;
  const to = join(out, dest);
  cpSync(from, to, { recursive: true, filter: (p) => !/(^|\/)(css-src|order\.txt)$/.test(p.replace(/\\/g, "/")) });
  const cssDir = join(from, "css-src");
  if (existsSync(cssDir) && statSync(cssDir).isDirectory()) {
    const orderFile = join(cssDir, "order.txt");
    const names = existsSync(orderFile)
      ? readFileSync(orderFile, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
      : readdirSync(cssDir).filter((n) => n.endsWith(".css")).sort();
    const css = names.map((n) => `/* ${n} */\n${readFileSync(join(cssDir, n), "utf8").trim()}\n`).join("\n");
    writeFileSync(join(to, bundleName), css);
  }
}
writeFileSync(join(out, ".assetsignore"), "# generated by scripts/build-assets.mjs\n*.map\n");
console.log("public/ rebuilt");
