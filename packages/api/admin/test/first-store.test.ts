// The admin once belonged to one store with a game-like design. What only that design can draw is offered only to a store whose theme is code of its
// own (own-design.test.ts); every other store gets forms without it. Suppliers' DSers tools show only with a DSers supplier.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";

const OLD = /arcade|1up|credit 0|coins|scanline|sticker|score|level (0|select)|\bquest\b|loot|power-?up|press f|handheld|go max|promise band|pixel dot|dot grid|progress bar|kicker|dsers|black borders/i;
const TYPES = ["Hero", "Trust strip", "Categories", "Featured products", "Delivery steps", "Header", "Feature block", "Email signup", "FAQ", "Text"];
/** Everything on the screen a person could read, in a value or a tooltip too. */
const words = (a: Admin, sel = "main"): string => [a.$(sel).textContent, ...a.$$(`${sel} input, ${sel} textarea, ${sel} [placeholder], ${sel} [title], ${sel} [aria-label]`).flatMap((e) => [e.value, e.getAttribute("placeholder"), e.getAttribute("title"), e.getAttribute("aria-label")])].filter(Boolean).join(" | ");
const press = async (a: Admin, text: string, sel = "button") => { const b = a.$$(sel).find((x) => x.textContent.trim().startsWith(text)); if (!b) throw new Error(`no ${text}: ${words(a, "body").slice(0, 400)}`); b.click(); await sleep(60); };

async function formOf(a: Admin, type: string): Promise<string> {
  await a.go("#/"); await a.go("#/store/design?page=home"); await sleep(60);
  await press(a, "Add section");
  await press(a, type, ".modal button"); await sleep(60);
  a.$$("main details").forEach((d) => { d.open = true; });
  return words(a);
}

describe("a store with a theme from the picker", () => {
  let a: Admin;
  beforeAll(async () => { a = await bootAdmin(); }, 30_000);
  afterAll(() => a.dom.window.close());
  it.each(TYPES)("%s has no leftovers", async (type) => { expect(OLD.exec(await formOf(a, type))?.[0]).toBeUndefined(); });
  it("neither do the four layouts of a feature block", async () => {
    await formOf(a, "Feature block");
    for (const l of ["Full-width band", "Media left", "Text only", "Cards"]) { await press(a, l, "[role=radio]"); a.$$("main details").forEach((d) => { d.open = true; }); expect(OLD.exec(words(a))?.[0], l).toBeUndefined(); }
  });
  it.each(["#/", "#/orders", "#/orders/fulfilment", "#/products", "#/products/prd_bottle", "#/products/new", "#/products/suppliers", "#/products/pricing", "#/store/design?page=everywhere", "#/store/design?page=product", "#/store/design?page=category", "#/store/design?page=style", "#/store/themes", "#/store/menus", "#/store/policies", "#/settings/checkout", "#/settings/emails"])("%s has none either", async (at) => {
    await a.go(at); await a.settle();
    a.$$("main details").forEach((d) => { d.open = true; });
    expect(OLD.exec(words(a))?.[0]).toBeUndefined();
  });
  it.each([["#/orders/fulfilment/tracking", "#/orders/fulfilment"], ["#/orders/fulfilment/files", "#/orders/fulfilment"], ["#/products/suppliers/links", "#/products/suppliers"], ["#/dsers", "#/products/suppliers"]])("%s opens the page above it", async (from, to) => {
    await a.go(from); await a.settle();
    expect(a.dom.window.location.hash).toBe(to);
    expect(OLD.exec(words(a))?.[0]).toBeUndefined();
  });
  it("shows the theme's picture in the hero form until there is another, and can leave it out", async () => {
    await formOf(a, "Hero");
    const pic = a.$(".hero-own img");
    expect(pic.getAttribute("src")).toBe("/s/themes/clean/hero.webp");
    a.$(".hero-own input").click(); await sleep(20);
    expect(a.$(".hero-own img").classList.contains("off")).toBe(true);
  });
});
