// The ten jobs an owner does most, in a real Chrome against the demo store, at three widths in light and dark. Not part of `pnpm check`:
// it needs Chrome and two packages that are not dependencies of this repo.
//
//   pnpm demo                                   (in another terminal, on a store made with `pnpm demo:reset`)
//   npm i --no-save puppeteer-core axe-core     (in any folder; run the script from there)
//   node <repo>/scripts/browser/journeys.mjs    [ADMIN=http://127.0.0.1:8787 STORE=http://localhost:8787 CHROME=/usr/bin/google-chrome SHOTS=./shots]
//
// Jobs marked (keyboard) use no mouse at all. Every job ends with an axe check (WCAG 2.2 A and AA) and a sideways-scroll check.
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const need = createRequire(`${process.cwd()}/`);
const puppeteer = (await import(pathToFileURL(need.resolve("puppeteer-core")).href)).default;
const axe = readFileSync(need.resolve("axe-core/axe.min.js"), "utf8");
const { ADMIN = "http://127.0.0.1:8787", STORE = "http://localhost:8787", CHROME = "/usr/bin/google-chrome", SHOTS = "./shots" } = process.env;
mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = Date.now().toString(36);
let p, tag, failures = 0, n = 0;

const idle = async () => { await p.waitForNetworkIdle({ idleTime: 300, timeout: 2500 }).catch(() => {}); await p.waitForFunction(() => !document.querySelector(".spin"), { timeout: 10000 }).catch(() => {}); await sleep(120); };
const open = async (hash) => { await p.goto("about:blank"); await p.goto(`${ADMIN}/${hash}`); await idle(); };
const until = (what, fn, ...a) => p.waitForFunction(fn, { timeout: 12000 }, ...a).catch(() => { throw new Error(`waited for: ${what}`); });
const says = (text) => until(`"${text}"`, (t) => document.body.innerText.includes(t), text);
/** A visible control by its words or accessible name; the top dialog first. */
const find = (name, sel = "button,a,summary,[role=tab],[role=switch]") => p.evaluateHandle((name, sel) => {
  const dialogs = [...document.querySelectorAll(".modal")]; const root = dialogs.at(-1) || document;
  return [...root.querySelectorAll(sel)].find((e) => e.offsetParent && !e.disabled && [e.textContent.trim(), e.getAttribute("aria-label")].some((t) => t && (t === name || t.startsWith(name))));
}, name, sel).then((h) => h.asElement());
async function click(name, sel) { const el = await find(name, sel); if (!el) throw new Error(`no control "${name}"`); await el.evaluate((e) => e.scrollIntoView({ block: "center" })); await el.click(); await idle(); }
const box = (label) => p.evaluateHandle((label) => {
  const root = [...document.querySelectorAll(".modal")].at(-1) || document.querySelector("main");
  const named = [...root.querySelectorAll("input,textarea,select")].find((e) => e.offsetParent && (e.getAttribute("aria-label") || "").startsWith(label));
  const f = named || [...root.querySelectorAll(".lb,label")].filter((l) => l.offsetParent && l.textContent.trim().startsWith(label)).map((l) => l.closest(".fld")?.querySelector("input,textarea,select")).find(Boolean);
  return f;
}, label).then((h) => h.asElement());
async function fill(label, value) { const el = await box(label); if (!el) throw new Error(`no field "${label}"`); await el.evaluate((e) => { e.scrollIntoView({ block: "center" }); e.focus(); e.select && e.select(); }); await p.keyboard.type(value); await sleep(60); }
/** Tab until the control with these words has the focus. */
async function tabTo(name) { for (let i = 0; i < 160; i++) { if (await p.evaluate((name) => { const e = document.activeElement; return [e.textContent.trim(), e.getAttribute("aria-label"), e.closest(".fld")?.querySelector(".lb")?.textContent.trim()].some((t) => t && (t === name || t.startsWith(name))) && e.matches("a,button,input,textarea,select,summary"); }, name)) return; await p.keyboard.press("Tab"); } throw new Error(`the keyboard does not reach "${name}"`); }
const press = async (...keys) => { for (const k of keys) { await p.keyboard.press(k); await sleep(40); } await idle(); };
const store = async (path) => (await fetch(STORE + path)).text();
const live = async (path, text, want = true) => { for (let i = 0; i < 45; i++) { if ((await store(path)).includes(text) === want) return; await sleep(1000); } throw new Error(`the store ${want ? "never showed" : "still shows"} "${text}" on ${path}`); };
const inPreview = async (sel, text) => { for (let i = 0; i < 60; i++) { const f = await p.$(`${sel} iframe.on`); const fr = f && (await f.contentFrame()); if (fr && (await fr.evaluate((t) => document.body.textContent.includes(t), text).catch(() => false))) return; await sleep(200); } throw new Error(`not in the preview: ${text}`); };
const api = (method, path, body) => p.evaluate(async (m, u, b) => { const r = await fetch(u, { method: m, headers: { "content-type": "application/json", "x-shopiflare": "1" }, body: b && JSON.stringify(b) }); return r.json(); }, method, `/api/admin${path}`, body);

const JOBS = [
  ["1 set up a new store (keyboard)", async () => {
    await p.evaluate(() => localStorage.clear()); await open("");
    if (!(await p.$(".setup-dlg"))) { await tabTo("Account"); await press("Enter"); await tabTo("Setup guide"); await press("Enter"); }
    if (await find("Start setup")) { await tabTo("Start setup"); await press("Enter"); }
    await p.evaluate(() => [...document.querySelectorAll(".ob-step")].find((b) => b.offsetParent)?.focus()); await p.keyboard.press("Tab");
    await says("Step ");
    if (await find("All steps", "summary")) { await tabTo("All steps"); await press("Enter"); }
    await tabTo("1Store basics").catch(() => tabTo("Store basics")); await press("Enter"); await says("Your store name, support email");
    await tabTo("Legal name"); await p.keyboard.down("Control"); await p.keyboard.press("a"); await p.keyboard.up("Control"); await p.keyboard.type(`Demo Ltd ${tag}`);
    await tabTo("Save and continue"); await press("Enter"); await says("Pick a theme and its colours");
    await press("Escape"); if ((await api("GET", "/settings")).brand.legalName !== `Demo Ltd ${tag}`) throw new Error("the legal name was not saved");
  }],
  ["2 find a setting (keyboard)", async () => {
    await open("#/orders"); await p.keyboard.down("Control"); await p.keyboard.press("k"); await p.keyboard.up("Control"); await sleep(100);
    await p.keyboard.type("support email"); await sleep(400); await press("Enter");
    await until("the field", () => document.activeElement.closest(".fld")?.textContent.startsWith("Support email"));
    if (!(await p.evaluate(() => location.hash.startsWith("#/settings/store")))) throw new Error("wrong page");
  }],
  ["3 add, preview and publish a product", async () => {
    const title = `Test tin ${tag}`; await open("#/products/new"); await fill("Title", title); await p.focus("#pe-desc"); await p.keyboard.type("A plain tin with a lid.");
    await (await find("Create product")).click(); await until("the product's own page", () => /#\/products\/(?!new)/.test(location.hash)); await idle();
    const id = await p.evaluate(() => location.hash.split("/")[2].split("?")[0]);
    await api("POST", `/products/${id}/variants`, { sku: `T-${tag}`.replace(/\W/g, "-"), title: "Default", baseUsdMinor: 1250 });
    await p.reload(); await idle(); await click("Preview"); await inPreview(".pv-dlg", title); await click("Close");
await click("Publish"); await says("Published"); const { product } = await api("GET", `/products/${id}`);
    await live(`/products/${product.slug}`, title);
  }],
  ["4 send out an order", async () => {
    await open("#/orders/fulfilment"); const before = await p.$$eval(".fq-actions button", (b) => b.length); if (!before) throw new Error("no order to send: add demo orders first (see the top of the test report)");
    const ref = await p.$eval(".fq-tb tbody a", (a) => a.textContent); await click("Mark as ordered"); await says("marked as ordered");
    await click("Ordered", "[role=tab]"); await click(`Add tracking and ship for ${ref}`); await fill("Tracking number", "TRACK123"); await p.keyboard.press("Enter"); await sleep(200);
    const go = await find("Mark as shipped"); if (go) await go.click(); await says("marked as shipped");
  }],
  ["5 check a held order", async () => { await open("#/orders?tab=review"); await p.$eval("tbody a, .ord a.olink", (a) => a.click()); await idle(); await click("Approve and continue"); await sleep(300); await fill("What did you check?", "Total checked"); await (await find("Approve")).click(); await idle(); await until("the hold to go", () => !document.body.innerText.includes("Approve and continue")); }],
  ["6 preview and change the theme (keyboard)", async () => {
    await open("#/store/themes"); const now = (await api("GET", "/theme")).activeId; const [id, name] = now === "bold" ? ["warm", "Warm"] : ["bold", "Bold"];
    await tabTo(`Preview ${name}`); await press("Enter"); await until("the preview", () => document.querySelector(".pv-dlg iframe.on")); await tabTo("Use this theme"); await press("Enter");
    await tabTo(`Use ${name}`); await press("Enter"); await until("the dialog to close", () => !document.querySelector(".modal")); if ((await api("GET", "/theme")).activeId !== id) throw new Error("the theme did not change"); await live("/", `/s/themes/${id}/`);
  }],
  ["7 change the home page, publish, put it back", async () => {
    const text = `Fresh headline ${tag}`; await open("#/store/design?page=home"); 
    await (await p.$(".sec-main")).click(); await fill("Headline", text);
    if (await find("Preview", ".dw-turn button")) await click("Preview", ".dw-turn button"); await inPreview(".dw-r", text); await live("/", text, false);
    await click("Publish"); await says("published"); await live("/", text);
    await click("History"); await says("This is what visitors see now."); const r = await p.$$(".modal li button"); await r[r.length - 1].evaluate((b) => { b.scrollIntoView({ block: "center" }); b.click(); }); await idle(); await click("Publish"); await live("/", text, false);
    const f = await (await p.$(".dw-r iframe.on")).contentFrame(); if (await f.evaluate((t) => document.body.textContent.includes(t), text)) throw new Error("the preview still shows the old version");
  }],
  ["8 write the policy lines", async () => { const t = `Sent within 2 days ${tag}.`; await open("#/store/policies"); await fill("Dispatch and delivery", t); await click("Publish"); if (await p.$(".modal")) await click("Publish"); await says("published"); const { items } = await api("GET", "/products?status=active&limit=1"); await live(`/products/${items[0].slug}`, t); }],
  ["9 change where the store sells", async () => {
    await open("#/settings/markets"); const had = (await api("GET", "/settings")).markets.allowedCountries.includes("NZ");
    await p.evaluate(() => { const l = [...document.querySelectorAll("main .cl-list label, main label.ck")].find((x) => x.textContent.includes("New Zealand")); l.scrollIntoView({ block: "center" }); l.querySelector("input").click(); }); await click("Save changes"); await says("saved");
    if ((await api("GET", "/settings")).markets.allowedCountries.includes("NZ") === had) throw new Error("not saved");
  }],
  ["10 answer a customer", async () => { await open("#/customers/messages"); await p.evaluate(() => (document.querySelector("main .click, main .ib-row, main li button, main tbody tr") || {}).click?.()); await idle(); await says("Kari"); await says("Where is my parcel"); }],
];

const br = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ["--no-proxy-server"] });
for (const [w, hh] of [[390, 844], [768, 1024], [1440, 900]]) for (const mode of ["light", "dark"]) {
  if (process.env.ONLY && process.env.ONLY !== `${w}${mode[0]}`) continue;
  tag = `${w}${mode[0]}-${run}`; const c = await br.createBrowserContext(); p = await c.newPage(); await p.setViewport({ width: w, height: hh }); await p.emulateMediaFeatures([{ name: "prefers-color-scheme", value: mode }]);
  p.on("dialog", (d) => d.accept()); const errors = []; p.on("pageerror", (e) => errors.push(e.message)); await p.goto(ADMIN); await idle();
  for (const [name, job] of JOBS) {
    if (process.env.JOB && !name.startsWith(`${process.env.JOB} `)) continue;
    n++; const shot = `${SHOTS}/j${name.split(" ")[0]}-${w}-${mode}.png`; errors.length = 0; let why = "";
    try { if (!name.startsWith("1 ")) await p.evaluate(() => localStorage.setItem("shopiflare.onboarding.v1", JSON.stringify({ welcomeDone: true, autoOpened: true, skipped: [] }))); await job(); await p.addStyleTag({ content: ".toasts{display:none!important}" }); await p.evaluate(() => scrollTo(0, 0)); await p.evaluate(axe);
      const bad = await p.evaluate(async () => (await axe.run({ exclude: [["iframe"]] }, { iframes: false, runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] })).violations.map((v) => `${v.id} ${v.nodes[0].target} ${v.nodes[0].any.map((a) => `${a.message} ${a.relatedNodes.map((r) => r.target)}`)}`));
      if (bad.length) why = `axe: ${bad.join("; ")}`; if (await p.evaluate(() => document.documentElement.scrollWidth > innerWidth)) why += " scrolls sideways"; if (errors.length) why += ` page error: ${errors[0]}`;
    } catch (e) { why = e.message; }
    await p.screenshot({ path: shot }).catch(() => {}); if (why) failures++; console.log(why ? "FAIL" : "ok  ", String(w).padEnd(4), mode.padEnd(5), name, why);
    if (why) await p.goto("about:blank").then(() => p.goto(ADMIN)).then(idle);
  }
  await c.close();
}
await br.close(); console.log(`${n - failures} of ${n} passed`); process.exit(failures ? 1 : 0);
