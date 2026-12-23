// The text side of addon.mjs, kept apart so it can be tested.

/** The package.json inside an unzipped .tgz made by `pnpm pack` (a tar: 512-byte headers, name at 0, size in octal at 124). */
export function readPackageJson(tar) {
  for (let at = 0; at + 512 <= tar.length; ) {
    const name = tar.subarray(at, at + 100).toString("utf8").replace(/\0.*$/s, "");
    if (!name) break;
    const size = parseInt(tar.subarray(at + 124, at + 136).toString("ascii").replace(/\0.*$/s, "").trim(), 8) || 0;
    if (name === "package/package.json") return JSON.parse(tar.subarray(at + 512, at + 512 + size).toString("utf8"));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("no package.json");
}

export function addonsFile(addons) {
  const list = Object.entries(addons).sort(([a], [b]) => (a < b ? -1 : 1));
  const name = (id) => id.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
  return `// The add-ons in this store. \`pnpm addon add <file>\` and \`pnpm addon remove <name>\` write this file.
import type { Addon } from "@shopiflare/api/addon";
${list.map(([id, a]) => `import { addon as ${name(id)} } from "${a.package}";\n`).join("")}
export const addons: Addon[] = [${list.map(([id]) => name(id)).join(", ")}];
`;
}

/**
 * wrangler.jsonc with a second run each hour for the add-ons, or the text as it was. The engine gives a run at 17 past to Google Shopping and one
 * at 47 past to the add-ons. A schedule somebody wrote themselves is left alone: the add-ons then share its runs.
 */
export function wireSchedule(text) {
  if (/"crons"\s*:/.test(text)) return text.replace(/("crons"\s*:\s*\[\s*)"17 \* \* \* \*"(\s*\])/, '$1"17,47 * * * *"$2');
  return text.replace(/\n(\s*)"observability"\s*:/, (m, pad) => `\n${pad}"triggers": { "crons": ["17,47 * * * *"] },${m}`);
}

/** worker/index.ts with the add-ons passed to the engine, or null when it does not look as expected. */
export function wireWorker(text) {
  if (/["']\.\/addons\.ts["']/.test(text)) return text;
  if ((text.match(/createWorker\(\{/g) ?? []).length !== 1) return null;
  const imports = [...text.matchAll(/^import .*;$/gm)];
  const last = imports.at(-1);
  if (!last) return null;
  const at = last.index + last[0].length;
  return `${text.slice(0, at)}\nimport { addons } from "./addons.ts";${text.slice(at)}`.replace("createWorker({", "createWorker({ addons,").replace("addons,  ", "addons, ");
}
