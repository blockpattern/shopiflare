// Makes a store of your own: a folder with everything it needs, running on this computer, with the setup guide open in its admin.
//   pnpm new-store                                          asks a few questions
//   pnpm new-store --name "My Shop" --email me@shop.com     answers given (add --dir, --support, --theme, --yes, --no-start)
// Nothing is sent anywhere and no account is needed. Putting it online comes later, with `pnpm go-live` in the new folder.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { packEngine } from "../packages/api/scripts/engine-files.mjs";
import { EMAIL, THEMES, cleanAnswers, storeFiles } from "./new-store-files.mjs";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : ""; };
const win = process.platform === "win32";
const say = (t = "") => console.log(t);
const fail = (t) => { console.error(`\n${t}\n`); process.exit(1); };
/** pnpm is a script on Windows, so it needs the shell there. No argument here comes from what a person typed. */
function pnpm(list, cwd, quiet = true) {
  const r = spawnSync("pnpm", list, { cwd, shell: win, encoding: "utf8", stdio: quiet ? "pipe" : "inherit" });
  if (r.status !== 0) fail(`This step failed: pnpm ${list.join(" ")}\n${r.stdout ?? ""}${r.stderr ?? ""}`);
}

if (Number(process.versions.node.split(".")[0]) < 22) fail(`Shopiflare needs Node 22 or newer. You have ${process.versions.node}. Get it from https://nodejs.org`);
if (spawnSync("pnpm", ["--version"], { shell: win }).status !== 0) fail("Shopiflare needs pnpm. Install it with: npm install -g pnpm");

say("\n  Shopiflare: a store of your own\n  A few questions, then it opens on your computer. You can change every answer later.\n");
const a = { name: opt("name"), email: opt("email"), support: opt("support"), theme: opt("theme"), dir: opt("dir") };
if (!flag("yes") && process.stdin.isTTY) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q, fallback, ok = () => true, hint = "") => {
    for (;;) {
      const v = (await rl.question(`  ${q}${fallback ? ` (${fallback})` : ""}: `)).trim() || fallback || "";
      if (v && ok(v)) return v;
      say(`  ${hint || "Please type an answer."}`);
    }
  };
  a.name ||= await ask("What is your store called?", "");
  a.email ||= await ask("Your email (you sign in to the admin with it)", "", (v) => EMAIL.test(v), "That does not look like an email address.");
  a.support ||= await ask("Email for customers to write to", a.email, (v) => EMAIL.test(v), "That does not look like an email address.");
  a.theme ||= await ask(`Look to start with: ${THEMES.join(", ")}`, "clean", (v) => THEMES.includes(v.toLowerCase()), `Type one of: ${THEMES.join(", ")}.`);
  a.dir ||= await ask("Folder to make", join("..", cleanAnswers({ ...a, name: a.name }).slug));
  rl.close();
}
if (!a.name || !EMAIL.test(a.email)) fail('A name and an email are needed: pnpm new-store --name "My Shop" --email me@shop.com');
const answers = cleanAnswers(a);
const dir = isAbsolute(a.dir || "") ? a.dir : resolve(repo, a.dir || join("..", answers.slug));
if (existsSync(dir) && readdirSync(dir).length) fail(`${dir} already has files in it. Choose another folder with --dir.`);
if (dir === repo || dir.startsWith(join(repo, "packages"))) fail("Choose a folder outside the Shopiflare source.");

say(`\n  Making ${dir}`);
mkdirSync(join(dir, "vendor"), { recursive: true });
say("  1 of 4  Packing the engine and the themes");
try { packEngine(repo, join(dir, "vendor")); } catch (e) { fail(`This step failed: packing the engine\n${e.message}`); }
copyFileSync(join(repo, "CHANGELOG.md"), join(dir, "vendor/CHANGELOG.md")); // so an update can show only what is new
const { packageManager } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: repo, encoding: "utf8" }).stdout?.trim();
const engine = { version: JSON.parse(readFileSync(join(repo, "packages/api/package.json"), "utf8")).version, ...(commit && { commit }) };
const wrangler = JSON.parse(readFileSync(join(repo, "demo/package.json"), "utf8")).devDependencies.wrangler;
for (const [path, text] of Object.entries(storeFiles(answers, { vendor: readdirSync(join(dir, "vendor")), wrangler, packageManager, engine }))) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}
say("  2 of 4  Installing");
pnpm(["install"], dir);
say("  3 of 4  Building the files");
pnpm(["build:assets"], dir);
say("  4 of 4  Making the database on this computer");
pnpm(["db:local"], dir);
if (spawnSync("git", ["--version"]).status === 0 && !existsSync(join(dir, ".git"))) spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir });

say(`
  Your store is ready.

    Store   http://localhost:8787
    Admin   http://127.0.0.1:8787    the setup guide opens by itself

  Start it again any time:   pnpm dev       (in ${dir})
  Put it online:             pnpm go-live   (in the same folder)
  Get a newer Shopiflare:    pnpm update-store
`);
if (!flag("no-start")) {
  say("  Starting it now. Press Ctrl+C to stop.\n");
  spawn("pnpm", ["dev"], { cwd: dir, stdio: "inherit", shell: win }).on("exit", (c) => process.exit(c ?? 0));
}
