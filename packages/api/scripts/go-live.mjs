// Puts a store online, step by step, or updates it. Run in the store's folder: pnpm go-live
// Safe to stop and run again: it looks at what is already there and carries on. It never deletes anything and never asks for a secret key:
// those are typed into Wrangler, which sends them straight to Cloudflare.
//   --local   only the database on this computer (used when the store is made)
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { pnpm } from "./engine-files.mjs";
import { AUD_TAG, HOST, SENDER, TEAM, addConfig, readConfig, setConfig, twin } from "./store-config.mjs";

const FILE = "wrangler.jsonc";
const NONE = "00000000-0000-0000-0000-000000000000";
const cli = join("node_modules", "wrangler", "bin", "wrangler.js");
const local = process.argv.includes("--local");
const say = (t = "") => console.log(t);
const stop = (t) => { say(`\n  ${t}\n`); process.exit(1); };
if (!existsSync(FILE) || !existsSync(cli)) stop("Run this in your store's folder, after `pnpm install`.");

function run(args, { quiet = false, may = false } = {}) {
  const r = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit" }); // quiet: Wrangler asks nothing, this script already did
  if (r.status !== 0 && !may) { if (quiet) say(`${r.stdout}\n${r.stderr}`); stop(`That did not work: wrangler ${args.join(" ")}\n  Nothing was undone. Fix the problem above and run this again: it carries on from here.`); }
  return r;
}
/** Tables that are not the owner's work, or that Cloudflare fills in itself. Add-ons make their own tables online when they are first used there. */
const LEAVE = new Set(["d1_migrations", "audit_log", "contact_messages", "customer_accounts", "customer_codes", "customer_former_emails", "customer_sessions", "daily_stats", "discount_uses", "email_outbox", "email_signups", "export_batches", "gift_card_entries", "gift_card_holds", "gift_cards", "merchant_center", "merchant_offers", "order_events", "order_files", "order_items", "orders", "price_history", "rate_limits", "refunds", "store_events", "email_optouts", "webhook_events"]);
const mine = (t) => !LEAVE.has(t) && !/^(sqlite_|_cf_|an_|addon_)/.test(t);
const json = (r) => { const i = String(r.stdout).search(/[[{]\s*["{\]]/); try { return JSON.parse(r.stdout.slice(i)); } catch { return null; } };
const where = local ? "--local" : "--remote";
const query = (sql) => json(run(["d1", "execute", "DB", where, "--yes", "--json", "--command", sql], { quiet: true }))?.[0]?.results;
const config = () => ({ ...readConfig(readFileSync(FILE, "utf8")), domain: pkg().shopiflare?.domain ?? "" });
/** The web address lives in package.json: with it in wrangler.jsonc, `wrangler dev` would answer as the live store instead of localhost. */
const pkg = () => JSON.parse(readFileSync("package.json", "utf8"));
const savePkg = (more) => { const p = pkg(); p.shopiflare = { ...p.shopiflare, ...more }; writeFileSync("package.json", `${JSON.stringify(p, null, 2)}\n`); };
const save = (key, value) => writeFileSync(FILE, setConfig(readFileSync(FILE, "utf8"), key, value));

const localQuery = (sql) => json(run(["d1", "execute", "DB", "--local", "--json", "--command", sql], { quiet: true, may: true }))?.[0]?.results;
/** Everything the owner set up while the store ran on this computer. Orders, visits and logs stay behind: they were only tries. */
async function bringLocal() {
  const made = localQuery("SELECT (SELECT COUNT(*) FROM products) AS products, (SELECT COUNT(*) FROM pages) AS pages, (SELECT COUNT(*) FROM media_assets) AS pictures")?.[0];
  if (!made) return false;
  if (!(await yes(`Take what you made on this computer with you (${made.products} products, ${made.pages} pages, ${made.pictures} picture files, and your settings)?`))) return false;
  const tables = (localQuery("SELECT name FROM sqlite_master WHERE type = 'table'") ?? []).map((t) => t.name).filter(mine);
  // Pictures, and the files for sale: those stay private, so no browser or cache may keep them.
  const keys = (localQuery("SELECT r2_key AS k, content_type AS t, 1 AS seen FROM media_assets UNION ALL SELECT r2_key, 'application/octet-stream', 0 FROM product_files WHERE state = 'ready'") ?? []);
  const c = config();
  const tmp = join(".wrangler", "bring.bin");
  // Files first, rows last: the rows are the sign that all of it arrived. A run that stops halfway starts this part again.
  const lost = [];
  for (const [i, { k, t: type, seen }] of keys.entries()) {
    if (i % 10 === 0) say(`  Pictures and files: ${i} of ${keys.length}`);
    if (run(["r2", "object", "get", `${c.bucket_name}/${k}`, "--local", "--file", tmp], { quiet: true, may: true }).status !== 0) { if (!seen) stop(`A file you sell is missing on this computer (${k}). Add it to its product again, then run this again.`); lost.push(k); continue; }
    run(["r2", "object", "put", `${c.bucket_name}/${k}`, "--remote", "--file", tmp, "--content-type", type || "application/octet-stream", "--cache-control", seen ? "public, max-age=31536000, immutable" : "private, no-store"], { quiet: true });
  }
  const file = join(".wrangler", "bring.sql");
  run(["d1", "export", "DB", "--local", "--no-schema", ...tables.flatMap((t) => ["--table", t]), "--output", file, "--skip-confirmation"], { quiet: true });
  run(["d1", "execute", "DB", "--remote", "--yes", "--file", file], { quiet: true });
  run(["d1", "execute", "DB", "--remote", "--yes", "--command", "UPDATE discount_codes SET uses = 0"], { quiet: true }); // test orders stay behind, so their uses do too
  if (lost.length) say(`  Not found on this computer, so not online either: ${lost.join(", ")}`);
  return true;
}

/** The tables, then the store's content, once. Answers what it did ("" when it was already there). */
async function database() {
  run(["d1", "migrations", "apply", "DB", where], { quiet: true });
  const n = query("SELECT COUNT(*) AS n FROM brands")?.[0]?.n;
  if (n === undefined) stop("The database did not answer. Try again in a minute.");
  if (n > 0) return "";
  if (!local && existsSync(join(".wrangler", "state")) && (await bringLocal())) return "Tables made, and everything you made on this computer is in.";
  for (const folder of ["site/seed", "site/content"]) if (existsSync(folder)) for (const f of readdirSync(folder).filter((x) => x.endsWith(".sql")).sort()) run(["d1", "execute", "DB", where, "--yes", "--file", `${folder}/${f}`], { quiet: true });
  if (!query("SELECT COUNT(*) AS n FROM brands")?.[0]?.n) stop("The online store is still empty, and this folder has nothing to fill it with. Run this again and take what is on this computer with you.");
  return "Tables made and your store added.";
}
if (local) { await database(); process.exit(0); }

if (!process.stdin.isTTY) stop("This asks a few questions, so run it in a terminal.");
const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q, ok, hint) => { for (;;) { const v = (await rl.question(`  ${q}: `)).trim(); if (ok(v)) return v; say(`  ${hint}`); } };
const yes = async (q) => /^y(es)?$/i.test((await rl.question(`  ${q} (y/n): `)).trim());

say(`\n  Putting your store online\n  You need a free Cloudflare account, and a domain name whose DNS is on Cloudflare. Stop with Ctrl+C at any time.
  Cloudflare asks for a card or PayPal before it opens two of its free services, R2 and Zero Trust. It charges nothing while you stay within the free amounts.\n`);

// First, so that a design that cannot be built stops here, before anything online has changed. A store's own build command wins: it may have settings of its own.
{
  const r = pkg().scripts?.["build:assets"] ? pnpm(["build:assets"], ".") : spawnSync(process.execPath, [fileURLToPath(new URL("build-assets.mjs", import.meta.url))], { encoding: "utf8" });
  if (r.status !== 0) { say(`${r.stdout}\n${r.stderr}`); rl.close(); stop("Your store's files could not be built. Nothing online was changed. Fix the problem above and run this again."); }
}

say("  1 of 6  Your Cloudflare account");
const who = () => json(run(["whoami", "--json"], { quiet: true, may: true }));
let me = who();
if (!me?.loggedIn) { say("  A browser window opens so you can sign in."); run(["login"]); me = who(); }
if (!config().account_id && !process.env.CLOUDFLARE_ACCOUNT_ID && me?.accounts?.length > 1) {
  say("  Your sign-in can open more than one account:");
  me.accounts.forEach((a, i) => say(`    ${i + 1}. ${a.name}`));
  const n = await ask("Which one is this store's? Type its number", (v) => /^\d+$/.test(v) && Boolean(me.accounts[Number(v) - 1]), `Type a number from 1 to ${me.accounts.length}.`);
  writeFileSync(FILE, addConfig(readFileSync(FILE, "utf8"), "account_id", me.accounts[Number(n) - 1].id, "name"));
}

say("\n  2 of 6  Your web address");
let c = config();
if (!c.ADMIN_HOSTNAME || !c.domain) {
  const domain = c.domain || (await ask("Your store's address, for example myshop.com or shop.myshop.com", (v) => HOST.test(v.toLowerCase()), "Type only the name, without https:// or a slash.")).toLowerCase();
  const admin = `admin.${domain.replace(/^www\./, "")}`;
  say(`  Your store will be at https://${domain} and your admin at https://${admin}`);
  if (!(await yes("Is that right, and is the domain on your Cloudflare account?"))) { rl.close(); stop("Nothing online was changed. Add the domain to Cloudflare first (Domains, Onboard a domain), then run this again."); }
  save("ADMIN_HOSTNAME", admin);
  const also = twin(domain);
  const more = also && !pkg().shopiflare?.alsoAt && (await yes(`Should ${also} open your store as well?`)) ? { alsoAt: [also] } : {};
  savePkg({ domain, ...more });
}
c = config();

say("\n  3 of 6  Database and picture storage");
if (c.database_id === NONE) {
  const find = () => (json(run(["d1", "list", "--json"], { quiet: true })) ?? []).find((d) => d.name === c.database_name)?.uuid;
  let id = find();
  if (id && !(await yes(`There is already a database called "${c.database_name}" in your account. Use it for this store?`))) { rl.close(); stop("Change database_name in wrangler.jsonc to a new name, then run this again."); }
  if (!id) { run(["d1", "create", c.database_name], { quiet: true }); id = find(); }
  if (!id) stop("The new database could not be found. Run this again in a minute.");
  save("database_id", id);
}
if (run(["r2", "bucket", "info", c.bucket_name], { quiet: true, may: true }).status !== 0) {
  if (run(["r2", "bucket", "create", c.bucket_name], { may: true }).status !== 0) { rl.close(); stop("Cloudflare asks you to turn on R2 once before the first bucket: Storage & databases, R2, Overview in the dashboard. It asks for a card or PayPal, and the first 10 GB are free. Then run this again."); }
}
say(`  ${(await database()) || "Up to date."}`);
run(["d1", "execute", "DB", where, "--yes", "--command", `UPDATE brands SET domain = '${c.domain}' WHERE id = 1 AND domain = 'localhost'`], { quiet: true });

say("\n  4 of 6  A lock on your admin");
if (!c.CF_ACCESS_AUD || !c.CF_ACCESS_TEAM_DOMAIN) {
  const owner = query("SELECT email FROM staff WHERE brand_id = 1 AND role = 'owner' ORDER BY rowid LIMIT 1")?.[0]?.email ?? "the email address you gave this store";
  say(`  Until this is done the admin lets nobody in, not even you. In the Cloudflare dashboard:
    1. Open Zero Trust. The first time it asks for a team name, a plan and a way to pay. Choose the free plan: it is not charged.
    2. Go to Access controls, Applications, Create new application, then Self-hosted and private.
    3. Choose Add public hostname and enter ${c.ADMIN_HOSTNAME}
    4. Add a policy that allows ${owner}, and create the application.
    5. Edit the application and copy its "Application Audience (AUD) Tag" from Additional settings.
  Do not lock yourself out: a new team lets in only the email address of your Cloudflare account. If that is not ${owner}, or other people
  need to get in, add One-time PIN under Integrations, Identity providers. It emails a code to anybody your policy allows.
  Menu names can change. Cloudflare's guide: https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/\n`);
  if (await yes("Do you have the AUD tag now?")) {
    save("CF_ACCESS_AUD", (await ask("Paste the AUD tag", (v) => AUD_TAG.test(v), "It is 64 letters and digits.")).toLowerCase());
    const team = (await ask("Your team name (the part before .cloudflareaccess.com)", (v) => TEAM.test(v), "Letters, digits and hyphens only.")).toLowerCase().replace(/^https:\/\//, "").replace(/\.cloudflareaccess\.com\/?$/, "");
    save("CF_ACCESS_TEAM_DOMAIN", `https://${team}.cloudflareaccess.com`);
  } else say("  That is fine. Your store goes online with its admin closed. Run this again when you have it.");
} else say("  Set.");

say("\n  5 of 6  Going online");
const names = JSON.stringify(json(run(["secret", "list", "--format", "json"], { quiet: true, may: true })) ?? []);
if (names.includes("RESEND_API_KEY") && !c.EMAIL_FROM) {
  const v = await ask("Your store has a Resend key. Which address do its emails come from? For example My Shop <orders@mail.myshop.com>. Press Enter to skip", (t) => !t || SENDER.test(t), "Type a name and an address like the example, or only an address. Its domain must be verified in Resend.");
  if (v) writeFileSync(FILE, addConfig(readFileSync(FILE, "utf8"), "EMAIL_FROM", v, "BRAND_ID"));
}

// "shopiflare": { "alsoAt": [...] } in package.json: more hostnames this Worker answers on.
const alsoAt = (pkg().shopiflare?.alsoAt ?? []).filter((d) => HOST.test(d));
run(["deploy", ...[c.domain, c.ADMIN_HOSTNAME, ...alsoAt].flatMap((d) => ["--domain", d])]);

say("\n  6 of 6  Taking payments");
if (names.includes("STRIPE_SECRET_KEY") && names.includes("STRIPE_WEBHOOK_SECRET")) say("  Your Stripe keys are set.");
else say("  Your admin's setup guide takes you through Stripe. Until then customers can look around but not pay.");
rl.close();
c = config();
const emails = names.includes("RESEND_API_KEY") && c.EMAIL_FROM;
say(`
  Your store is online.
    Store   https://${c.domain}
    Admin   https://${c.ADMIN_HOSTNAME}${c.CF_ACCESS_AUD ? "    the setup guide opens by itself" : "    closed until step 4 is done"}
${alsoAt.length ? `    Also    ${alsoAt.map((d) => `https://${d}`).join(", ")}\n` : ""}  A new address can take a few minutes to work the first time.
${emails ? "" : "  Your store sends no emails yet. When you have a Resend account: npx wrangler secret put RESEND_API_KEY, then run this again.\n"}`);
