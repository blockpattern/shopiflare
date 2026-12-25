import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { build, headings, slug } from "./wiki.mjs";

// A private copy of this repo has a README of its own and no wiki.
const here = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).name === "shopiflare";
const pages = here ? build() : new Map();
const WIKI = "https://github.com/blockpattern/shopiflare/wiki";

describe.skipIf(!here)("the wiki", () => {
  it("has a home, a menu and a footer, and no empty page", () => {
    for (const name of ["Home.md", "_Sidebar.md", "_Footer.md"]) expect(pages.has(name)).toBe(true);
    for (const [name, text] of pages) expect(text.trim().length, name).toBeGreaterThan(100);
  });

  it("links only to pages and headings that exist", () => {
    let links = 0;
    for (const [name, text] of pages) {
      for (const [, link] of text.replace(/^(`{3,})[\s\S]*?^\1/gm, "").matchAll(/\]\(([^)\s]+)\)/g)) {
        const [page, hash] = link.startsWith("#") ? [name.slice(0, -3), link.slice(1)]
          : link.startsWith(WIKI) ? [link.slice(WIKI.length + 1).split("#")[0] || "Home", link.split("#")[1]] : [];
        if (!page) { expect(link, name).toMatch(/^https?:/); continue; }
        links++;
        expect(pages.has(`${page}.md`), `${name}: ${link}`).toBe(true);
        if (hash) expect(headings(pages.get(`${page}.md`)).map((h) => slug(h.text)), `${name}: ${link}`).toContain(hash);
      }
    }
    expect(links).toBeGreaterThan(60);
  });
});
