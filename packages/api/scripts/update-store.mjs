// Brings a store to a newer Shopiflare. Run in the store's folder:
//   pnpm update-store                   the newest release (or `main` while there is none)
//   pnpm update-store ../shopiflare     the Shopiflare folder on this computer, as it is now
//   --main  the newest `main` instead of a release     --repo <address>  another Git repo, such as a fork     --no-check  keep the update when a check fails
// It changes package.json, pnpm-lock.yaml, vendor/ and public/, and the database on this computer. It never touches site/, worker/, wrangler.jsonc, .dev.vars or anything
// online. It starts only when Git has everything saved, so a step that fails is put back exactly as it was.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { readPackageJson } from "./addon-files.mjs";
import { PARTS, changelogNews, compare, enginesIn, inRange, nextPackageJson, output, packEngine, pnpm, showNews } from "./engine-files.mjs";

const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const repoAt = args.indexOf("--repo");
const url = repoAt >= 0 ? args[repoAt + 1] ?? "" : "https://github.com/blockpattern/shopiflare.git";
const from = args.find((a, i) => !a.startsWith("--") && (repoAt < 0 || i !== repoAt + 1));
const say = (t = "") => console.log(t);
const read = (f) => readFileSync(f, "utf8");
const git = (list, cwd) => spawnSync("git", list, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }); // a repo that needs a sign-in fails instead of waiting
const node = (list) => spawnSync(process.execPath, list, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const engine = "node_modules/@shopiflare/api";
const temp = mkdtempSync(join(tmpdir(), "shopiflare-"));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));
process.on("SIGINT", () => {}); // Ctrl+C ends the step that is running. That step then counts as failed and is put back.
const stop = (t) => { say(`\n  ${t}\n`); process.exit(1); };

// ---------------------------------------------------------------- is this a store, and is it saved?
if (!existsSync("wrangler.jsonc") || !existsSync("package.json")) stop("Run this in your store's folder (the one with wrangler.jsonc).");
const pkg = JSON.parse(read("package.json"));
const have = enginesIn(pkg);
if (!have.api || !have.shared) stop("This store does not keep its engine in vendor/, so this cannot update it.");
if (git(["--version"]).status !== 0) stop("This needs Git, so that an update can always be undone. Get it from https://git-scm.com");
const SAVE = 'git add -A\n    git commit -m "Before the update"';
const status = git(["status", "--porcelain", "--", "."]);
if (status.status !== 0) stop(`Your store is not in Git yet, so an update could not be undone. Save it first, then run this again:\n\n    git init\n    ${SAVE}`);
if (status.stdout.trim()) stop(`Some files are changed and not saved in Git:\n\n${status.stdout.trimEnd().split("\n").slice(0, 12).map((l) => `    ${l}`).join("\n")}\n\n  Save them first, then run this again:\n\n    ${SAVE}`);
const tracked = (f) => git(["ls-files", "--", f]).stdout.trim() !== "";
if (!tracked("vendor") || !tracked("package.json")) stop("vendor/ or package.json is not in Git (look in .gitignore), so an update could not be undone. Add it, commit, then run this again.");

// ---------------------------------------------------------------- the newer engine
let repo;
if (from) {
  repo = resolve(from);
  if (!existsSync(join(repo, "packages/api/migrations"))) stop(`${repo} is not a Shopiflare folder.`);
} else {
  if (!url || url.startsWith("-")) stop("Say which repo: --repo <address>");
  const tags = git(["ls-remote", "--tags", "--", url]);
  if (tags.status !== 0) stop(`Could not reach ${url}\n  ${output(tags)}\n\n  Check your internet, or give a Shopiflare folder on this computer: pnpm update-store ../shopiflare`);
  const newest = [...tags.stdout.matchAll(/refs\/tags\/(v?\d+\.\d+\.\d+)$/gm)].map((m) => m[1]).sort(compare).at(-1);
  const ref = newest && !flag("main") ? newest : "main";
  say(`\n  Getting Shopiflare ${ref}${newest || flag("main") ? "" : " (there is no release yet)"}`);
  repo = join(temp, "repo");
  const clone = git(["clone", "--quiet", "--filter=blob:none", "--branch", ref, "--", url, repo]);
  if (clone.status !== 0) stop(`That did not work. Nothing was changed.\n  ${output(clone)}`);
}
say("  Packing the engine and the themes");
const packed = join(temp, "vendor");
mkdirSync(packed);
let names;
try { names = packEngine(repo, packed, { small: !from }); } catch (e) { stop(`The new engine could not be packed. Nothing was changed.\n  ${e.message}`); }
const files = Object.fromEntries(PARTS.map((p) => [p, names.find((n) => n.startsWith(`shopiflare-${p}-`))]));
const version = JSON.parse(read(join(repo, "packages/api/package.json"))).version;
const commit = git(["rev-parse", "--short", "HEAD"], repo).stdout.trim();
const oldVersion = /-(\d.*)\.tgz$/.exec(have.api)[1];

const migrations = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql")).sort() : []);
if (!existsSync(join(engine, "migrations"))) { const r = pnpm(["install"], "."); if (r.status !== 0) stop(`Your store could not be installed as it is, so nothing was changed.\n  ${output(r)}`); }
const [before, after] = [migrations(join(engine, "migrations")), migrations(join(repo, "packages/api/migrations"))];
const LOG = "vendor/CHANGELOG.md";
const [oldLog, newLog] = [existsSync(LOG) ? read(LOG) : null, read(join(repo, "CHANGELOG.md"))];
const news = oldLog === null ? null : changelogNews(oldLog, newLog);
// Two states of the code can have one version number. So: does it lack a database change, does its history end before the store's, or does its changelog?
const oldCommit = pkg.shopiflare?.engine?.commit;
const knows = oldCommit && commit && git(["cat-file", "-e", `${oldCommit}^{commit}`], repo).status === 0;
const behind = knows ? git(["rev-parse", oldCommit], repo).stdout !== git(["rev-parse", commit], repo).stdout && git(["merge-base", "--is-ancestor", commit, oldCommit], repo).status === 0
  : news !== null && !news.length && changelogNews(newLog, oldLog).length > 0;
if (compare(version, oldVersion) < 0 || before.some((f) => !after.includes(f)) || behind) stop(`That Shopiflare (${[version, commit].filter(Boolean).join(", ")}) is older than the one in your store (${[oldVersion, oldCommit].filter(Boolean).join(", ")}). Nothing was changed.${from ? " Run `git pull` in its folder first." : ""}`);

const rootPkg = JSON.parse(read(join(repo, "package.json")));
const demoPkg = JSON.parse(read(join(repo, "demo/package.json")));
const next = nextPackageJson(pkg, {
  files, packageManager: rootPkg.packageManager, engine: { version, ...(commit && { commit }) },
  tools: { wrangler: demoPkg.devDependencies.wrangler, typescript: rootPkg.devDependencies.typescript, "@cloudflare/workers-types": rootPkg.devDependencies["@cloudflare/workers-types"] },
});
const same = (p) => have[p] === files[p] && existsSync(join("vendor", files[p])) && readFileSync(join("vendor", files[p])).equals(readFileSync(join(packed, files[p])));
const used = PARTS.filter((p) => have[p]);
const sameLog = oldLog !== null && oldLog.replace(/\r/g, "") === newLog.replace(/\r/g, "");
const newEngine = !used.every(same);
if (!newEngine) next.shopiflare = pkg.shopiflare?.engine ? pkg.shopiflare : next.shopiflare; // another commit with the same engine is not an update
const newPkg = `${JSON.stringify(next, null, 2)}\n`;
if (!newEngine && newPkg === read("package.json") && sameLog) { say("\n  Your store already has the newest Shopiflare. Nothing was changed.\n"); process.exit(0); }

// ---------------------------------------------------------------- the update, all of it or nothing
// An older store does not say which pnpm it needs, and pnpm 11 and newer cannot install it then.
const install = pkg.packageManager ? "pnpm install" : `npx ${rootPkg.packageManager} install`;
function reinstall() {
  const mine = read("package.json");
  if (!pkg.packageManager) writeFileSync("package.json", JSON.stringify({ ...JSON.parse(mine), packageManager: rootPkg.packageManager }, null, 2));
  const r = pnpm(["install", "--frozen-lockfile"], ".");
  writeFileSync("package.json", mine);
  return r;
}
const CHANGES = ["package.json", "pnpm-lock.yaml", "vendor", "public"];
function putBack(what, r) {
  say(`\n  This step failed: ${what}\n\n${output(r).split("\n").slice(-40).map((l) => `    ${l}`).join("\n")}\n\n  Putting your store back as it was`);
  const known = CHANGES.filter(tracked);
  const back = [git(["checkout", "--quiet", "HEAD", "--", ...known]), git(["clean", "-fdq", "--", ...known])].every((x) => x.status === 0) && reinstall().status === 0;
  stop(back ? "Your store is as it was before, and nothing online has changed." : `That did not finish. Run this to put your store back:\n\n    git checkout HEAD -- ${known.join(" ")}\n    git clean -fd -- ${known.join(" ")}\n    ${install}`);
}
const must = (what, r) => { if (r.status !== 0) putBack(what, r); };
for (const p of used) { if (have[p] !== files[p]) rmSync(join("vendor", have[p]), { force: true }); copyFileSync(join(packed, files[p]), join("vendor", files[p])); }
writeFileSync(LOG, newLog);
writeFileSync("package.json", newPkg);
say("  Installing");
must("pnpm install", pnpm(["install", "--no-frozen-lockfile"], "."));
say("  Building the files");
must("building the files", pkg.scripts?.["build:assets"] ? pnpm(["build:assets"], ".") : node([`${engine}/scripts/build-assets.mjs`]));
say("  Updating the database on this computer");
must("updating the database on this computer", node([`${engine}/scripts/go-live.mjs`, "--local"]));
say("  Checking your store with it");
const checks = [
  ...["typecheck"].filter((s) => pkg.scripts?.[s]).map((s) => [`pnpm ${s}`, () => pnpm([s], ".")]),
  ["putting it together (wrangler deploy --dry-run; nothing goes online)", () => node(["node_modules/wrangler/bin/wrangler.js", "deploy", "--dry-run", "--outdir", join(temp, "out")])],
];
const failed = [];
for (const [what, run] of checks) {
  const r = run();
  if (r.status === 0) continue;
  if (!flag("no-check")) { say("\n  To keep the update and repair this yourself, run it again with --no-check."); putBack(what, r); }
  failed.push(what);
}

// ---------------------------------------------------------------- what the owner needs to know
say(`\n  Your store now has Shopiflare ${version}${commit ? ` (${commit})` : ""} on this computer. Your online store has not changed.`);
if (failed.length) say(`\n  These checks failed and still need you: ${failed.join(", ")}`);
const added = after.filter((f) => !before.includes(f));
if (added.length) say(`\n  ${added.length} database change${added.length > 1 ? "s" : ""}: ${added.map((f) => f.slice(0, 4)).join(", ")}. \`pnpm go-live\` runs them online before the new code.`);
if (news === null) say(`\n  This store did not say yet which changes it already had, so read what it asks of you under ${oldVersion} and newer in ${LOG}.\n  From the next update on, you see only what is new.`);
else if (news.length) say(`\n  New since your last update. Do what it asks of a store:\n${showNews(news)}`);

const addons = Object.entries(pkg.shopiflare?.addons ?? {});
const warn = [];
for (const [id, a] of addons) {
  let range;
  try { range = readPackageJson(gunzipSync(readFileSync(join("vendor", a.file)))).peerDependencies?.["@shopiflare/api"]; } catch { /* said below */ }
  const ok = range === undefined ? null : inRange(range, version);
  if (ok === false) warn.push(`${id} ${a.version} was made for Shopiflare ${range}. Get its newer file and run: pnpm addon add <file>`);
  else if (ok === null) warn.push(`${id} ${a.version} does not say which Shopiflare it needs. Look at it before you go online.`);
}
if (addons.length) say(warn.length ? `\n  Your add-ons are still in place. Look at these before you go online:\n${warn.map((w) => `    ${w}`).join("\n")}` : `\n  Your add-ons are still in place: ${addons.map(([id]) => id).join(", ")}.`);
say(`
  Next
    1. Look at your store:       pnpm dev
    2. Keep the update:          git add -A
                                 git commit -m "Shopiflare ${version}"
    3. Make a backup in the admin (Settings > Backups), then put it online:
                                 pnpm go-live

  To go back before step 2:      git checkout HEAD -- .
                                 git clean -fd -- vendor public
                                 ${install}
  After step 2:                  git revert --no-edit HEAD
                                 ${install}, and pnpm go-live if it was online
  The older code works with the newer database.
`);
