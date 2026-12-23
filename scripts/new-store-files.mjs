// The files of a new store (used by new-store.mjs, tested in new-store.test.mjs). No network, no disk: answers in, file texts out.
export const THEMES = ["clean", "bold", "warm", "studio"];
export const EMAIL = /^[^\s@'"\\;<>]+@[^\s@'"\\;<>]+\.[^\s@'"\\;<>]{2,}$/;

export function cleanAnswers(a) {
  const name = String(a.name || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 80);
  const slug = name.normalize("NFKD").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "my-store";
  const letters = name.normalize("NFKD").toUpperCase().replace(/[^A-Z ]/g, "").split(/\s+/).filter(Boolean);
  const prefix = ((letters.length > 1 ? letters.map((w) => w[0]).join("") : letters[0] || "") + "SO").slice(0, 2);
  const theme = String(a.theme || "clean").toLowerCase();
  return { name, slug: slug.length < 3 ? `${slug}-store` : slug, prefix: `${prefix}-`, email: String(a.email).trim().toLowerCase(), support: String(a.support || a.email).trim().toLowerCase(), theme: THEMES.includes(theme) ? theme : "clean" };
}

const sql = (v) => `'${String(v).replace(/'/g, "''")}'`;

export function storeFiles(a, { vendor, wrangler, packageManager, engine: made }) {
  const file = (p) => { const f = vendor.find((n) => n.startsWith(`shopiflare-${p}-`)); if (!f) throw new Error(`the ${p} package was not packed`); return `file:vendor/${f}`; };
  const engine = "node_modules/@shopiflare/api";
  return {
    "package.json": JSON.stringify({
      name: a.slug, version: "0.0.0", private: true, type: "module", description: `${a.name}, an online store on Shopiflare.`, engines: { node: ">=22" },
      packageManager, // the pnpm this repo is tested with. pnpm 11 and newer do not read the "pnpm" part below, and without it the install fails.
      scripts: {
        dev: "wrangler dev",
        "build:assets": `node ${engine}/scripts/build-assets.mjs`,
        "db:local": `node ${engine}/scripts/go-live.mjs --local`,
        "go-live": `node ${engine}/scripts/go-live.mjs`,
        "update-store": `node ${engine}/scripts/update-store.mjs`,
        addon: `node ${engine}/scripts/addon.mjs`,
        typecheck: "tsc -p .",
      },
      dependencies: { "@shopiflare/api": file("api"), "@shopiflare/shared": file("shared"), "@shopiflare/themes": file("themes") },
      devDependencies: { "@cloudflare/workers-types": "^5.20261125.1", typescript: "^7.0.2", wrangler },
      pnpm: { overrides: { "@shopiflare/shared": file("shared") }, onlyBuiltDependencies: ["esbuild", "workerd"] },
      ...(made && { shopiflare: { engine: made } }),
    }, null, 2) + "\n",
    "wrangler.jsonc": `{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": ${JSON.stringify(a.slug)},
  "main": "worker/index.ts",
  "compatibility_date": "2026-01-01",
  // The store answers only on its own web addresses. \`pnpm go-live\` connects them.
  "workers_dev": false,
  "preview_urls": false,
  "vars": {
    "BRAND_ID": "1",
    // Filled in by \`pnpm go-live\`. None of these are secrets.
    "ADMIN_HOSTNAME": "",
    "CF_ACCESS_TEAM_DOMAIN": "",
    "CF_ACCESS_AUD": "",
    // Your Stripe key that starts with pk_ (it is public). The sk_ key is a secret and never goes in a file.
    "STRIPE_PUBLISHABLE_KEY": ""
  },
  "observability": { "enabled": true },
  // Twice an hour: Google Shopping at 17 minutes past, your add-ons at 47 minutes past. Both do nothing until you use them.
  "triggers": { "crons": ["17,47 * * * *"] },
  "assets": {
    "directory": "./public",
    "binding": "ASSETS",
    "run_worker_first": ["/*", "!/s/*", "!/_admin/*", "!/favicon.ico", "!/favicon.svg", "!/apple-touch-icon.png"]
  },
  "r2_buckets": [{ "binding": "MEDIA", "bucket_name": ${JSON.stringify(a.slug)} }],
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": ${JSON.stringify(a.slug)},
      "database_id": "00000000-0000-0000-0000-000000000000",
      // The database on this computer. It keeps its own name, so it is still there after the store goes online.
      "preview_database_id": "local",
      "migrations_dir": "${engine}/migrations"
    }
  ]
}
`,
    ".dev.vars": `# Only for running the store on this computer. Git ignores this file.\nENVIRONMENT=development\nADMIN_HOSTNAME=127.0.0.1\nDEV_ADMIN_EMAIL=${a.email}\n`,
    ".gitignore": "node_modules/\n.wrangler/\n.dev.vars\n.dev.vars.*\n.env\n.env.*\n.DS_Store\n",
    "tsconfig.json": JSON.stringify({ compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", lib: ["ES2022"], strict: true, skipLibCheck: true, noEmit: true, allowImportingTsExtensions: true, noUncheckedIndexedAccess: true, exactOptionalPropertyTypes: true, verbatimModuleSyntax: true, types: ["@cloudflare/workers-types"] }, include: ["worker", "site"] }, null, 2) + "\n",
    "worker/index.ts": `// Your store: the Shopiflare engine, the themes to choose from and your add-ons.
import { createWorker } from "@shopiflare/api";
import { bundledThemes } from "@shopiflare/themes";
import { addons } from "./addons.ts";

export default createWorker({ themes: bundledThemes, defaultThemeId: ${JSON.stringify(a.theme)}, addons });
`,
    "worker/addons.ts": `// The add-ons in this store. \`pnpm addon add <file>\` and \`pnpm addon remove <name>\` write this file.
import type { Addon } from "@shopiflare/api/addon";

export const addons: Addon[] = [];
`,
    "site/seed/0001_store.sql": `-- The first row of your store. It runs once, on an empty database. After that, change things in the admin.
INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email, tax_mode, tax_rate_bp)
VALUES (1, ${sql(a.name)}, 'localhost', ${sql(a.prefix)}, 'USD', '["US"]', ${sql(a.support)}, 'none', 0);

INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro, round_step_minor, round_ending_minor, enabled)
VALUES (1, 'USD', '$', 1000000, 100, 1, 1);

INSERT INTO staff (brand_id, email, role) VALUES (1, ${sql(a.email)}, 'owner');
`,
    "README.md": `# ${a.name}

An online store on [Shopiflare](https://github.com/blockpattern/shopiflare).

| To | Run |
|---|---|
| See it on this computer | \`pnpm dev\`, then open http://localhost:8787 (store) and http://127.0.0.1:8787 (admin) |
| Put it online, or update it | \`pnpm go-live\` |
| Get a newer Shopiflare | \`pnpm update-store\`, look at it, then \`pnpm go-live\` |
| Add an add-on | \`pnpm addon add <the file you downloaded>\` |

Your products, pages and settings are in the database, not in these files: change them in the admin. The design is in the theme. To have one of your own
coded, open **Online store > Custom code** in the admin.

Keep this folder in a **private** repo. Never put a secret key in a file here: \`npx wrangler secret put STRIPE_SECRET_KEY\` stores it on Cloudflare.
`,
  };
}
