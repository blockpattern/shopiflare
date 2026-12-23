// Adds or removes an add-on in this store. Run in the store's folder:
//   pnpm addon add ~/Downloads/shopiflare-addon-mcp-0.1.0.tgz
//   pnpm addon remove mcp
//   pnpm addon list
// The file is copied into vendor/, so the store's repo holds everything it needs. Nothing goes online until `pnpm go-live` (or your usual push).
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { addonsFile, readPackageJson, wireSchedule, wireWorker } from "./addon-files.mjs";

const win = process.platform === "win32";
const stop = (t) => { console.error(`\n  ${t}\n`); process.exit(1); };
const [cmd, arg] = process.argv.slice(2);
if (!existsSync("wrangler.jsonc") || !existsSync("package.json")) stop("Run this in your store's folder (the one with wrangler.jsonc).");
const read = (f) => readFileSync(f, "utf8");
const pkg = () => JSON.parse(read("package.json"));
const installed = () => pkg().shopiflare?.addons ?? {};
const pnpm = (list) => { const r = spawnSync("pnpm", list, { shell: win, stdio: "inherit" }); if (r.status !== 0) stop(`pnpm ${list.join(" ")} failed. Your live store has not changed.`); };

function save(addons, change) {
  const p = pkg();
  change(p);
  p.shopiflare = { ...p.shopiflare, addons };
  writeFileSync("package.json", `${JSON.stringify(p, null, 2)}\n`);
  writeFileSync("worker/addons.ts", addonsFile(addons));
}

if (cmd === "list" || !cmd) {
  const a = Object.entries(installed());
  console.log(a.length ? a.map(([id, x]) => `  ${id}  ${x.version}`).join("\n") : "  No add-ons yet. Add one with: pnpm addon add <the file you downloaded>");
} else if (cmd === "add") {
  if (!arg || !existsSync(arg)) stop("Say which file: pnpm addon add <the .tgz file you downloaded>");
  let info;
  try { info = readPackageJson(gunzipSync(readFileSync(arg))); } catch { stop("That file is not a Shopiflare add-on (or the download did not finish)."); }
  const id = info.shopiflare?.addon;
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{1,30}$/.test(id) || !/^@?[a-z0-9@/._-]+$/.test(info.name) || !/^\d+\.\d+\.\d+[\w.-]*$/.test(info.version)) stop("That file is not a Shopiflare add-on.");
  const worker = wireWorker(read("worker/index.ts"));
  if (!worker) stop("worker/index.ts is not in the usual shape. Add `import { addons } from \"./addons.ts\";` and pass `addons` to createWorker({ ... }), then run this again.");
  mkdirSync("vendor", { recursive: true });
  const to = join("vendor", basename(arg));
  if (resolve(arg) !== resolve(to)) copyFileSync(arg, to);
  const before = installed()[id];
  save({ ...installed(), [id]: { package: info.name, version: info.version, file: basename(arg) } }, (p) => { p.dependencies = { ...p.dependencies, [info.name]: `file:vendor/${basename(arg)}` }; });
  if (worker !== read("worker/index.ts")) writeFileSync("worker/index.ts", worker);
  const config = read("wrangler.jsonc");
  if (wireSchedule(config) !== config) writeFileSync("wrangler.jsonc", wireSchedule(config));
  if (before && before.file !== basename(arg)) rmSync(join("vendor", before.file), { force: true });
  pnpm(["install", "--no-frozen-lockfile"]);
  pnpm(["build:assets"]);
  console.log(`\n  ${id} ${info.version} is in. Look at it with \`pnpm dev\` (Settings > Add-ons), then put it online with \`pnpm go-live\`.\n`);
} else if (cmd === "remove") {
  const { [arg]: gone, ...rest } = installed();
  if (!gone) stop(`There is no add-on called "${arg ?? ""}". See them with: pnpm addon list`);
  save(rest, (p) => { delete p.dependencies[gone.package]; });
  rmSync(join("vendor", gone.file), { force: true });
  pnpm(["install", "--no-frozen-lockfile"]);
  pnpm(["build:assets"]);
  console.log(`\n  ${arg} is out. Your store's data was not touched.\n`);
} else stop("Use: pnpm addon add <file>, pnpm addon remove <name>, or pnpm addon list");
