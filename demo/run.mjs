// Starts the demo store locally. Everything stays on this computer: no Cloudflare account, no login, no network calls.
//   pnpm demo          start (the first run builds the files and creates a sample store; later runs keep your changes)
//   pnpm demo:reset    throw the sample store away and start fresh
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
process.chdir(here);
const state = join(here, ".state");
const wrangler = (...args) => execFileSync("npx", ["wrangler", ...args], { stdio: "inherit", cwd: here });

// The demo needs the workspace packages linked. After a `git pull` that adds a package, `pnpm install` must be run again.
for (const pkg of ["api", "shared", "themes"]) {
  if (!existsSync(join(here, "node_modules", "@shopiflare", pkg))) {
    console.error(`\nThe demo is missing its link to @shopiflare/${pkg}. From the top folder of the repo, run:\n\n  pnpm install\n\nthen run pnpm demo again.\n`);
    process.exit(1);
  }
}

if (process.argv.includes("--reset")) {
  rmSync(state, { recursive: true, force: true });
  console.log("Demo store reset.");
}

// Local-only settings that stand in for Cloudflare Access. Created once; yours to edit.
if (!existsSync(join(here, ".dev.vars"))) {
  writeFileSync(join(here, ".dev.vars"), "ENVIRONMENT=development\nDEV_ADMIN_EMAIL=owner@demo.local\n");
}

// 1. The static files: the admin app, the bundled themes (packages/themes: Clean and the scripts it shares) and the reference themes' stylesheets.
execFileSync("node", ["../packages/api/scripts/build-assets.mjs"], { stdio: "inherit", cwd: here, env: { ...process.env, ENGINE_DIR: "../packages/api", SITE_DIR: "site" } });

// 2. The database: run the engine's migrations, then add the sample store the first time only. Every seed/*.sql file runs once, in name
// order, and is remembered in .state/seeded-<file>. (A store made before this had a single .state/seeded: that counts as 0001 done.)
mkdirSync(state, { recursive: true });
wrangler("d1", "migrations", "apply", "DB", "--local", "--persist-to", ".state");
for (const file of readdirSync(join(here, "seed")).filter((n) => n.endsWith(".sql")).sort()) {
  const marker = join(state, `seeded-${file}`);
  if (existsSync(marker) || (file === "0001_demo_store.sql" && existsSync(join(state, "seeded")))) continue;
  wrangler("d1", "execute", "DB", "--local", "--persist-to", ".state", "--file", `seed/${file}`);
  writeFileSync(marker, new Date().toISOString());
}

// 3. The sample pictures (made-up SVGs in seed/media) go into the local R2 bucket, once. The storefront serves them from /media/.
const mediaMarker = join(state, "seeded-media");
if (!existsSync(mediaMarker) && existsSync(join(here, "seed/media"))) {
  for (const file of readdirSync(join(here, "seed/media")).filter((n) => n.endsWith(".svg"))) {
    wrangler("r2", "object", "put", `shopiflare-demo/media/demo/${file}`, "--file", `seed/media/${file}`, "--content-type", "image/svg+xml", "--local", "--persist-to", ".state");
  }
  writeFileSync(mediaMarker, new Date().toISOString());
}

console.log("\n  Storefront:  http://localhost:8787");
console.log("  Admin:       http://127.0.0.1:8787   (you are signed in as owner@demo.local)");
console.log("  Try:         Admin > Online store > Themes");
console.log("  Accounts:    http://localhost:8787/account  (sign in as shopper@demo.local; the code appears in this window)\n");
const child = spawn("npx", ["wrangler", "dev", "--local", "--port", "8787", "--persist-to", ".state"], { stdio: "inherit", cwd: here });
child.on("exit", (code) => process.exit(code ?? 0));
