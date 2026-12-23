import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { addonsFile, readPackageJson, wireWorker } from "../packages/api/scripts/addon-files.mjs";
import { AUD_TAG, HOST, SENDER, TEAM, addConfig, readConfig, setConfig, twin } from "../packages/api/scripts/store-config.mjs";
import { EMAIL, cleanAnswers, storeFiles } from "./new-store-files.mjs";

const files = (a) => storeFiles(cleanAnswers(a), { vendor: ["shopiflare-api-0.1.0.tgz", "shopiflare-shared-0.1.0.tgz", "shopiflare-themes-0.1.0.tgz"], wrangler: "^4.168.0" });

describe("a new store's files", () => {
  it("makes safe names from any store name", () => {
    expect(cleanAnswers({ name: "Kari's Lamps & Co", email: "K@X.co" })).toMatchObject({ slug: "karis-lamps-co", prefix: "KL-", email: "k@x.co", support: "k@x.co", theme: "clean" });
    expect(cleanAnswers({ name: "日本", email: "a@b.co" })).toMatchObject({ slug: "my-store", prefix: "SO-" });
    expect(cleanAnswers({ name: "Q", email: "a@b.co", theme: "nope" })).toMatchObject({ slug: "q-store", prefix: "QS-", theme: "clean" });
  });
  it("cannot be broken out of by a name or an email", () => {
    const f = files({ name: `x'); DROP TABLE brands; --`, email: "a@b.co" });
    expect(f["site/seed/0001_store.sql"]).toContain(`'x''); DROP TABLE brands; --'`);
    for (const bad of ["a'b@c.co", 'a"@c.co', "a@c", "a b@c.co", "a@c.co\nX=1"]) expect(EMAIL.test(bad), bad).toBe(false);
    expect(files({ name: 'A "quoted" */ name', email: "a@b.co" })["wrangler.jsonc"]).toContain('"name": "a-quoted-name"');
  });
  it("keeps secrets and local settings out of git, and starts with the admin closed", () => {
    const f = files({ name: "Shop", email: "a@b.co" });
    expect(f[".gitignore"]).toContain(".dev.vars");
    expect(f["wrangler.jsonc"]).not.toMatch(/ENVIRONMENT|DEV_ADMIN_EMAIL"/);
    expect(readConfig(f["wrangler.jsonc"])).toMatchObject({ ADMIN_HOSTNAME: "", CF_ACCESS_AUD: "", database_name: "shop", bucket_name: "shop" });
  });
  it("pins the pnpm this repo is tested with, because newer ones ignore the store's pnpm settings", () => {
    const f = storeFiles(cleanAnswers({ name: "Shop", email: "a@b.co" }), { vendor: ["shopiflare-api-0.1.0.tgz", "shopiflare-shared-0.1.0.tgz", "shopiflare-themes-0.1.0.tgz"], wrangler: "^4.168.0", packageManager: "pnpm@10.28.0" });
    expect(JSON.parse(f["package.json"]).packageManager).toBe("pnpm@10.28.0");
  });
  it("changes one value of wrangler.jsonc and leaves the rest alone", () => {
    const text = files({ name: "Shop", email: "a@b.co" })["wrangler.jsonc"];
    const next = setConfig(setConfig(text, "database_id", "abc"), "ADMIN_HOSTNAME", "admin.x.com");
    expect(readConfig(next)).toMatchObject({ database_id: "abc", ADMIN_HOSTNAME: "admin.x.com" });
    expect(next).toContain('"preview_database_id": "local"');
    expect(next.split("\n").length).toBe(text.split("\n").length);
    expect(() => setConfig(text, "nope", "x")).toThrow();
  });
  it("adds a value that is not in the file yet, once, and keeps it readable", () => {
    const text = files({ name: "Shop", email: "a@b.co" })["wrangler.jsonc"];
    const mail = 'Shop & Co <orders@mail.shop.com>';
    let next = addConfig(addConfig(text, "account_id", "abc", "name"), "EMAIL_FROM", mail, "BRAND_ID");
    expect(readConfig(next)).toMatchObject({ account_id: "abc", EMAIL_FROM: mail, database_name: "shop" });
    next = addConfig(next, "EMAIL_FROM", "x@y.com", "BRAND_ID");
    expect(next.match(/EMAIL_FROM/g)).toHaveLength(1);
    const plain = JSON.parse(next.replace(/^\s*\/\/.*$/gm, ""));
    expect([plain.account_id, plain.vars.EMAIL_FROM, plain.vars.BRAND_ID]).toEqual(["abc", "x@y.com", "1"]);
    expect(JSON.parse(addConfig('{\n  "vars": {\n    "BRAND_ID": "1"\n  }\n}', "EMAIL_FROM", "a@b.co", "BRAND_ID")).vars).toEqual({ BRAND_ID: "1", EMAIL_FROM: "a@b.co" });
    expect(() => addConfig("{}", "EMAIL_FROM", "a@b.co", "BRAND_ID")).toThrow();
  });
  it("offers www only where people try it", () => {
    expect(["myshop.com", "myshop.com.au", "myshop.co.uk", "www.myshop.com"].map(twin)).toEqual(["www.myshop.com", "www.myshop.com.au", "www.myshop.co.uk", "myshop.com"]);
    expect(["shop.myshop.com", "a.b.myshop.com"].map(twin)).toEqual(["", ""]);
  });
  it("takes a sender as Resend wants it", () => {
    for (const ok of ["My Shop <orders@mail.shop.com>", "orders@shop.com"]) expect(SENDER.test(ok), ok).toBe(true);
    for (const bad of ["My Shop", "My Shop <orders>", 'a" <x@y.com>', "a\nb <x@y.com>", "x@y"]) expect(SENDER.test(bad), bad).toBe(false);
  });
  it("checks what is typed in go-live", () => {
    for (const ok of ["shop.com", "a.shop.co.uk"]) expect(HOST.test(ok)).toBe(true);
    for (const bad of ["https://shop.com", "shop", "shop.com/", "-a.com", "a b.com", "x';--.com"]) expect(HOST.test(bad), bad).toBe(false);
    expect(AUD_TAG.test("a".repeat(64))).toBe(true);
    expect(AUD_TAG.test("a".repeat(63))).toBe(false);
    expect(TEAM.test("https://kari.cloudflareaccess.com/")).toBe(true);
    expect(TEAM.test("evil.com/x")).toBe(false);
  });
});

describe("adding an add-on", () => {
  const worker = files({ name: "Shop", email: "a@b.co" })["worker/index.ts"];
  it("writes the list and wires an older worker file, once", () => {
    expect(addonsFile({ "two-words": { package: "@shopiflare/addon-two" }, mcp: { package: "@shopiflare/addon-mcp" } })).toContain("[mcp, twoWords]");
    expect(wireWorker(worker)).toBe(worker);
    const old = `import { createWorker } from "@shopiflare/api";\nimport { theme } from "../site/theme/index.ts";\n\nexport default createWorker({ theme });\n`;
    const next = wireWorker(old);
    expect(next).toContain('import { addons } from "./addons.ts";');
    expect(next).toContain("createWorker({ addons, theme })");
    expect(wireWorker(next)).toBe(next);
    expect(wireWorker("export default {}")).toBeNull();
  });
  it("reads the package file inside a tarball", () => {
    const body = Buffer.from('{"name":"x"}');
    const head = Buffer.alloc(512); head.write("package/package.json"); head.write(body.length.toString(8).padStart(11, "0"), 124);
    const tar = Buffer.concat([head, body, Buffer.alloc(512 - body.length), Buffer.alloc(1024)]);
    expect(gzipSync(tar).length).toBeGreaterThan(0);
    expect(readPackageJson(tar)).toEqual({ name: "x" });
    expect(() => readPackageJson(Buffer.alloc(1024))).toThrow();
  });
});
