// Boundary rules (1.0 doc section 3.1). Pure functions so they can be unit tested; CLI is check-boundaries.mjs.

/** Generic patterns the engine's non-test source must never contain. */
export const CORE_BANNED = [
  { name: "hard-coded currency AUD", re: /\bAUD\b(?!\)? [Tt]ag\b)/ }, // "AUD tag" is the audience tag of Cloudflare Access, not money
  { name: "hard-coded country AU", re: /\bAU\b/ },
];

/**
 * Store-specific terms (a store name, an order prefix, a supplier) are not written in this repo, so the repo itself never names a store.
 * Supply them as BOUNDARY_TERMS: comma-separated regular expressions, matched case-insensitively (CI reads them from a repository secret).
 * A problem names the term by its number, because the log of a public repo can be read by anybody.
 */
export function termsFromEnv(env = process.env) {
  return (env.BOUNDARY_TERMS ?? "").split(",").map((t) => t.trim()).filter(Boolean).map((t, i) => ({ name: `store term ${i + 1} of BOUNDARY_TERMS`, re: new RegExp(t, "i") }));
}

/** The folders of the private repo, and what tells that repo apart. The public repo's name on GitHub is checked too, in case the private one is pushed to it. */
export const PAID_FOLDERS = ["addons", "shop", "private"];
export const PRIVATE_NAME = "shopiflare-shop";
export const PUBLIC_REPO = "blockpattern/shopiflare";

/** Problems with paid folders. `folders`: those of PAID_FOLDERS that hold files; `name`: the root package.json; `repository`: GITHUB_REPOSITORY, only set in CI. */
export function checkPaidFolders({ folders, name, repository = "" }) {
  if (name === PRIVATE_NAME && repository.toLowerCase() !== PUBLIC_REPO) return [];
  return folders.map((f) => `${f}/ must not be in this repo: it is public. Paid add-ons, the website and internal plans live in a private one. Keep an add-on of your own in a folder outside this repo (docs/addons.md).`);
}

/** Matches static and dynamic import specifiers and re-exports. */
const IMPORT_RE = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

export function findImports(source) {
  return [...source.matchAll(IMPORT_RE)].map((m) => m[1]);
}

/** Violations for one core/ source file. `relPath` is repo-relative, forward slashes. */
export function checkCoreFile(relPath, source, terms = termsFromEnv()) {
  const out = [];
  source.split("\n").forEach((line, i) => {
    for (const rule of [...CORE_BANNED, ...terms]) {
      if (rule.re.test(line)) out.push(`${relPath}:${i + 1} core must not contain ${rule.name}`);
    }
  });
  for (const spec of findImports(source)) {
    if (/(^|\/)site(\/|$)/.test(spec) && spec.startsWith(".")) out.push(`${relPath} core must not import from site/ (${spec})`);
    if (terms.some((t) => t.re.test(spec))) out.push(`${relPath} core must not import a site package (${spec})`);
  }
  return out;
}

/** Violations for one site/ source file: only @shopiflare/shared may be imported from the platform. */
export function checkSiteFile(relPath, source) {
  const out = [];
  for (const spec of findImports(source)) {
    if (spec.startsWith("@shopiflare/") && spec !== "@shopiflare/shared") {
      out.push(`${relPath} site may only import @shopiflare/shared, not ${spec}`);
    }
    if (spec.startsWith(".") && /(^|\/)core(\/|$)/.test(spec)) {
      out.push(`${relPath} site must not import core internals by path (${spec})`);
    }
  }
  return out;
}

/**
 * Violations for one bundled-theme source file (packages/themes, not tests): like an install's own theme, it may import only
 * @shopiflare/shared from the platform, and only relative paths that stay inside the themes package.
 */
export function checkThemeFile(relPath, source) {
  const out = [];
  for (const spec of findImports(source)) {
    if (spec.startsWith("@shopiflare/") && spec !== "@shopiflare/shared") out.push(`${relPath} a theme may only import @shopiflare/shared, not ${spec}`);
    if (spec.startsWith(".") && /(^|\/)(api|shared)(\/|$)/.test(spec) && /\.\.\/\.\.\/\.\.\//.test(spec)) out.push(`${relPath} a theme must not import platform code by path (${spec})`);
    if (/^(node:|fs$|path$)/.test(spec)) out.push(`${relPath} a theme runs in the Worker and must not import ${spec}`);
  }
  return out;
}
