// Concatenates site/seed/*.sql (sorted) into dist/seed.sql with comment lines removed, for pasting into the D1
// console in the Cloudflare dashboard (or `wrangler d1 execute DB --remote --file dist/seed.sql`).
// Every seed statement is idempotent (ON CONFLICT DO NOTHING / plain UPDATE), so running it twice is safe.
// Only whole-line `--` comments are stripped; seed files must not contain `--` inside data (checked below).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// SITE_DIR (default "site") is the store folder; the engine reads only its seed/ from it.
// The install repo root = where the command is run (the scripts will live inside the installed engine package, not in the install repo).
const root = process.cwd();
const dir = join(resolve(root, process.env.SITE_DIR ?? "site"), "seed");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const parts = [];
for (const f of files) {
  const kept = [];
  for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
    if (line.trim().startsWith("--")) continue;
    if (line.includes("--")) throw new Error(`${f}: "--" inside a statement line; the bundler only strips whole-line comments: ${line}`);
    if (line.trim() === "") continue;
    kept.push(line);
  }
  parts.push(kept.join("\n"));
}
const outDir = join(root, "dist"); // in the install repo (the current directory), never inside node_modules
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "seed.sql"), parts.join("\n") + "\n");
console.log(`Wrote dist/seed.sql from ${files.length} files: ${files.join(", ")}`);
