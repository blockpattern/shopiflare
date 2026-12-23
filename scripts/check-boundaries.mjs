// Fails (exit 1) if the engine names a store, a theme reaches past its contract, or paid code is in the public repo. Run: pnpm check:boundaries
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PAID_FOLDERS, checkCoreFile, checkPaidFolders, checkThemeFile } from "./boundaries.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const SOURCE_EXT = /\.(ts|tsx|js|mjs|cjs|sql|css|html|json|jsonc)$/;
const SKIP_DIRS = new Set(["node_modules", ".wrangler", "dist", "coverage", ".git"]);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const isTest = (rel) => /(^|\/)test\//.test(rel) || /\.test\.[cm]?[jt]sx?$/.test(rel);
const problems = [];
let checked = 0;

// The engine repo has no site/ (it lives in the install repo, which runs its own check). Test code may name any store.
for (const [dir, check, skipTests] of [["packages", checkCoreFile, true]]) {
  let base;
  try { base = join(root, dir); statSync(base); } catch { continue; }
  for (const file of walk(base)) {
    if (!SOURCE_EXT.test(file)) continue;
    const rel = relative(root, file).split(sep).join("/");
    if (skipTests && isTest(rel)) continue;
    const text = readFileSync(file, "utf8");
    problems.push(...check(rel, text));
    // Bundled themes are also held to the theme import rule (the same one an install's own theme follows).
    if (rel.startsWith("packages/themes/") && /\.(ts|js|mjs)$/.test(rel)) problems.push(...checkThemeFile(rel, text));
    checked++;
  }
}

// A folder with only node_modules left in it (after changing branches) does not count.
const holdsFiles = (dir) => existsSync(dir) && !walk(dir).next().done;
problems.push(...checkPaidFolders({
  folders: PAID_FOLDERS.filter((f) => holdsFiles(join(root, f))),
  name: JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name,
  repository: process.env.GITHUB_REPOSITORY,
}));

if (problems.length) {
  console.error(problems.join("\n"));
  console.error(`\nBoundary check FAILED (${problems.length} problem${problems.length === 1 ? "" : "s"}).`);
  process.exit(1);
}
console.log(`Boundary check passed (${checked} files).`);
