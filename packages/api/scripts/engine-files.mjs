// What new-store.mjs and update-store.mjs share: packing the engine, and the text side of an update (no network, no disk), kept apart so it can be tested.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

const win = process.platform === "win32";
/** pnpm is a script on Windows, so it needs the shell there, and a path with a space in it needs quotes. */
export const pnpm = (list, cwd, quiet = true) => spawnSync("pnpm", win ? list.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : list, { cwd, shell: win, encoding: "utf8", stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit" });
export const output = (r) => `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();

export const PARTS = ["shared", "api", "themes"];
/** Packs the engine in `repo` into the folder `to`. Answers the names of the files, or throws with what pnpm said. */
export function packEngine(repo, to, { small = false } = {}) {
  const need = (r) => { if (r.status !== 0) throw new Error(output(r) || "pnpm did not run"); };
  if (!existsSync(join(repo, "packages/api/node_modules/@shopiflare/shared"))) need(pnpm(small ? ["install", "--frozen-lockfile", "--prod", "--ignore-scripts"] : ["install"], repo));
  for (const p of PARTS) need(pnpm(["pack", "--pack-destination", to], join(repo, "packages", p)));
  return readdirSync(to);
}

const OURS = /^file:vendor\/shopiflare-(shared|api|themes)-\d[^/]*\.tgz$/;
/** Which of our packages this store uses, by the vendor file it names: { api: "shopiflare-api-0.1.0.tgz", ... }. */
export function enginesIn(pkg) {
  const out = {};
  for (const v of Object.values(pkg.dependencies ?? {})) { const m = OURS.exec(v); if (m) out[m[1]] = v.slice("file:vendor/".length); }
  return out;
}

const parts = (v) => (/^\D*(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v)) ?? []).slice(1, 4).map((n) => Number(n ?? 0));
export function compare(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}
/** Whether `version` is in `range`: true, false, or null for a range this does not read. Enough for what add-ons write: *, 1.2.3, ^, ~, >=, <, spaces and ||. */
export function inRange(range, version) {
  const one = (r) => {
    if (r === "" || r === "*") return true;
    const m = /^(\^|~|>=|<=|>|<|=)?v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(r);
    if (!m) return null;
    const c = compare(version, r);
    const [major, minor] = parts(r);
    const [vMajor, vMinor] = parts(version);
    switch (m[1]) {
      case ">=": return c >= 0;
      case "<=": return c <= 0;
      case ">": return c > 0;
      case "<": return c < 0;
      case "~": return c >= 0 && vMajor === major && (m[3] === undefined || vMinor === minor);
      case "^": return c >= 0 && vMajor === major && (major > 0 || m[3] === undefined || (vMinor === minor && (minor > 0 || m[4] === undefined || c === 0)));
      default: return m[3] === undefined ? vMajor === major : m[4] === undefined ? vMajor === major && vMinor === minor : c === 0;
    }
  };
  const any = String(range).split("||").map((alt) => { const all = alt.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1").split(/\s+/).map(one); return all.includes(null) ? null : all.every(Boolean); });
  return any.includes(true) ? true : any.includes(null) ? null : false;
}

/** The store's package.json for the new engine files. Changes nothing it does not name. */
export function nextPackageJson(pkg, { files, packageManager, tools = {}, engine }) {
  const p = structuredClone(pkg);
  const swap = (o) => { for (const [k, v] of Object.entries(o ?? {})) { const m = typeof v === "string" && OURS.exec(v); if (m) o[k] = `file:vendor/${files[m[1]]}`; } };
  swap(p.dependencies);
  swap(p.pnpm?.overrides);
  p.packageManager ??= packageManager;
  p.scripts = { ...p.scripts };
  p.scripts["update-store"] ??= "node node_modules/@shopiflare/api/scripts/update-store.mjs";
  for (const [name, range] of Object.entries(tools)) if (p.devDependencies?.[name] && compare(range, p.devDependencies[name]) > 0) p.devDependencies[name] = range;
  p.shopiflare = { ...p.shopiflare, engine };
  return p;
}

/** A changelog as pieces: every bullet or paragraph with the headings above it. */
function pieces(text) {
  const out = [];
  let version = "", part = "", now = null;
  for (const line of text.replace(/\r/g, "").split("\n")) {
    if (/^## /.test(line)) { version = line.slice(3); part = ""; now = null; }
    else if (/^### /.test(line)) { part = line.slice(4); now = null; }
    else if (!line.trim()) now = null;
    else if (now && !/^- /.test(line)) now.text += `\n${line}`;
    else out.push((now = { version, part, text: line }));
  }
  return out.filter((x) => x.version);
}
/** What `next` says that `before` did not. */
export function changelogNews(before, next) {
  const known = new Set(pieces(before).map((x) => x.text));
  return pieces(next).filter((x) => !known.has(x.text));
}
export const showNews = (list) => {
  let head = "";
  return list.map((x) => { const h = [x.version, x.part].filter(Boolean).join(": "); const t = `${h === head ? "" : `\n  ${h}\n`}${x.text.split("\n").map((l) => `    ${l}`).join("\n")}`; head = h; return t; }).join("\n");
};
