// Builds the GitHub wiki from the README and docs/, so there is one text to keep right. Run: node scripts/wiki.mjs <folder>
// The words are edited in the README or docs/, never in the wiki: .github/workflows/wiki.yml writes the wiki again after every push to main.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const REPO = "https://github.com/blockpattern/shopiflare";
const RAW = "https://raw.githubusercontent.com/blockpattern/shopiflare/main";
const WIKI = `${REPO}/wiki`;

/** [page name, file, sections of that file (none: the whole file), what the page is for]. The order is the order of the menu. */
export const GROUPS = [
  ["Start here", [
    ["Is-it-for-you", "README.md", ["Is it for you?", "What it does not do"], "Who it suits, and what it does not do"],
    ["Try-it-on-your-computer", "README.md", ["Try it on your computer"], "A sample shop, or your own, in a few minutes"],
    ["Features", "README.md", ["What you get"], "Everything in the free version"],
    ["What-it-costs", "README.md", ["What it costs"], "What Cloudflare, Stripe and Resend charge"],
    ["Questions", "README.md", ["Questions"], "Short answers"],
  ]],
  ["Go online", [
    ["Put-your-store-online", "docs/getting-online.md", null, "Domain, Cloudflare, Stripe and emails, step by step"],
    ["Configuration", "docs/configuration.md", null, "Every setting, secret and binding"],
    ["Email", "docs/email.md", null, "Which emails are sent, and the daily limit"],
    ["Troubleshooting", "docs/troubleshooting.md", null, "What you see, why, and the fix"],
  ]],
  ["Run your store", [
    ["Use-your-store", "README.md", ["Use your store"], "Where each job is in the admin"],
    ["Discounts-and-gift-cards", "docs/discounts-and-gift-cards.md", null, "Codes, cards and how the sums work"],
    ["Customer-accounts", "docs/accounts.md", null, "Sign-in by emailed code"],
    ["Google-Shopping", "docs/merchant-center.md", null, "Send products to Google Merchant Center"],
    ["Backups", "docs/backups.md", null, "Make one, restore one"],
    ["Update-and-move", "docs/updating.md", null, "Newer versions, publishing from GitHub, moving"],
  ]],
  ["Make it yours", [
    ["Design-your-store", "README.md", ["Make it look like yours"], "Themes, an AI assistant, or your own code"],
    ["Custom-code-prompt", "packages/api/admin/public/guides/custom-code.md", null, "The prompt for an AI coding assistant"],
    ["Theme-reference", "docs/themes.md", null, "The full contract for a theme"],
    ["Add-ons", "docs/addons.md", null, "Install one, or write one"],
  ]],
  ["For developers", [
    ["How-it-works", "README.md", ["How it works"], "The Worker, the database, orders and security"],
    ["Work-on-Shopiflare", "README.md", ["Work on Shopiflare", "Licence"], "Tests, bug reports and the licence"],
    ["Admin-API-catalogue", "docs/api-admin-catalogue.md", null, "Products, prices, stock and media"],
    ["Admin-API-operations", "docs/api-admin-operations.md", null, "Orders, customers, content, settings and backups"],
    ["Admin-API-analytics", "docs/api-admin-analytics.md", null, "Reading the numbers"],
  ]],
];
/** README sections that have a fuller page. */
const INSTEAD = { "Put it online": "Put-your-store-online", "Look after your store": "Update-and-move", "Add-ons": "Add-ons", "When something goes wrong": "Troubleshooting" };

const PAGES = GROUPS.flatMap(([, pages]) => pages);
export const title = (page) => page.replaceAll("-", " ").replace("Add ons", "Add-ons").replace("Is it for you", "Is it for you?");

/** The anchor GitHub gives a heading. */
export const slug = (heading) => heading.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s/g, "-");

/** Runs `fn` on the lines outside code blocks. */
function prose(text, fn) {
  let fence = "";
  return text.split("\n").map((line) => {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && !fence) { fence = mark; return line; }
    if (mark && mark.startsWith(fence)) { fence = ""; return line; }
    return fence ? line : fn(line);
  }).join("\n");
}

export function headings(text) {
  const found = [];
  prose(text, (line) => { const m = /^(#{1,6}) (.+)$/.exec(line); if (m) found.push({ level: m[1].length, text: m[2] }); return line; });
  return found;
}

/** The text under one `## heading`, up to the next one. */
export function section(text, heading) {
  const out = [];
  let on = false;
  let fence = false;
  for (const line of text.split("\n")) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (!fence && line.startsWith("## ")) { on = line === `## ${heading}`; if (on) continue; }
    if (on) out.push(line);
  }
  if (!out.length) throw new Error(`The README has no section "${heading}". Change scripts/wiki.mjs with it.`);
  return out.join("\n").trim();
}

const read = (file) => readFileSync(join(root, file), "utf8");
const filePage = new Map(PAGES.filter(([, , sections]) => !sections).map(([page, file]) => [file, page]));

/** Every anchor of the README, with the wiki page that holds it. */
function readmeAnchors() {
  const where = new Map();
  const readme = read("README.md");
  for (const { level, text } of headings(readme)) {
    if (level !== 2) continue;
    const own = PAGES.find(([, file, sections]) => file === "README.md" && sections.includes(text));
    const page = own ? own[0] : INSTEAD[text];
    if (!page) { if (text !== "Contents") throw new Error(`No wiki page holds the README section "${text}". Add it to scripts/wiki.mjs.`); continue; }
    where.set(slug(text), own && own[2].length > 1 && own[2][0] !== text ? `${WIKI}/${page}#${slug(text)}` : `${WIKI}/${page}`);
    if (own) for (const h of headings(section(readme, text))) where.set(slug(h.text), `${WIKI}/${page}#${slug(h.text)}`);
  }
  return where;
}

/** Where a link in `file` goes when the text is read in the wiki. */
export function target(link, file, page, anchors) {
  if (/^[a-z]+:/i.test(link)) return link;
  const [path, hash = ""] = link.split("#");
  const to = path ? posix.normalize(posix.join(posix.dirname(file), path)) : file;
  if (to === "README.md") {
    if (!hash) return WIKI;
    if (!anchors.has(hash)) throw new Error(`${file}: the README has no heading for #${hash}`);
    return anchors.get(hash);
  }
  if (!path) return `#${hash}`;
  if (!existsSync(join(root, to))) throw new Error(`${file}: ${link} does not exist`);
  if (/\.(png|jpe?g|webp|svg)$/.test(to)) return `${RAW}/${to}`;
  if (filePage.has(to)) return `${WIKI}/${filePage.get(to)}${hash ? `#${hash}` : ""}`;
  return `${REPO}/${statSync(join(root, to)).isDirectory() ? "tree" : "blob"}/main/${to}${hash ? `#${hash}` : ""}`;
}

/** Links for the wiki. A link that shows a file name, such as docs/themes.md, shows the page's name instead. */
const relink = (text, file, page, anchors) => prose(text, (line) => line.replace(/\[([^\]]*)\]\(([^)\s]+)\)/g, (_, words, link) => {
  const to = target(link, file, page, anchors);
  const name = /\.md$/.test(words) && to.startsWith(`${WIKI}/`) ? title(to.slice(WIKI.length + 1).split("#")[0]) : words;
  return `[${name}](${to})`;
}));

function home() {
  const readme = read("README.md");
  const intro = readme.slice(readme.indexOf("\n") + 1, readme.indexOf("## Contents")).trim();
  const lists = GROUPS.map(([group, pages]) => `## ${group}\n\n| Page | What is in it |\n|---|---|\n${pages.map(([page, , , about]) => `| [${title(page)}](${WIKI}/${page}) | ${about} |`).join("\n")}`);
  return `${intro}\n\n${lists.join("\n\n")}`;
}

/** Every page, as file name to text. */
export function build() {
  const anchors = readmeAnchors();
  const out = new Map([["Home.md", `${relink(home(), "README.md", "Home", anchors)}\n`]]);
  for (const [page, file, sections] of PAGES) {
    const text = read(file);
    // GitHub prints the page's name as its title, so the file's own first heading goes.
    const body = sections
      ? sections.map((name, i) => (i ? `## ${name}\n\n` : "") + section(text, name)).join("\n\n")
      : text.replace(/^# .+\n+/, "").trim();
    out.set(`${page}.md`, `${relink(body, file, page, anchors)}\n`);
  }
  out.set("_Sidebar.md", `**[Home](${WIKI})**\n\n${GROUPS.map(([group, pages]) => `**${group}**\n\n${pages.map(([page]) => `- [${title(page)}](${WIKI}/${page})`).join("\n")}`).join("\n\n")}\n`);
  out.set("_Footer.md", `Made from the [README](${REPO}#readme) and [docs](${REPO}/tree/main/docs). Something wrong? [Open an issue](${REPO}/issues).\n`);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const folder = process.argv[2];
  if (!folder) { console.error("Usage: node scripts/wiki.mjs <folder>"); process.exit(1); }
  const pages = build(); // first, so that a problem leaves the folder as it was
  mkdirSync(folder, { recursive: true });
  for (const name of readdirSync(folder)) if (name.endsWith(".md")) rmSync(join(folder, name));
  for (const [name, text] of pages) writeFileSync(join(folder, name), text);
  console.log(`Wrote ${pages.size} files to ${folder}.`);
}
