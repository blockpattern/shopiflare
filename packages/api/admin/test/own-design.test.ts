// A store whose theme is code of its own, without a manifest, keeps every option of the first design in its admin. See first-store.test.ts for the rest.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanTheme } from "../../../themes/themes/clean/index.ts";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";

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

describe("a store with a design of its own", () => {
  let a: Admin;
  const { manifest: _none, ...own } = cleanTheme;
  beforeAll(async () => { a = await bootAdmin({ themes: [{ ...own, id: "house" }], setup: (db) => db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_d', 1, 'A supplier', 'dsers')") }); }, 30_000);
  afterAll(() => a.dom.window.close());
  it("keeps every option it had", async () => {
    const hero = await formOf(a, "Hero");
    for (const w of ["Kicker", "Sticker text", "Score bar, left", "Hero background", "Animated overlays"]) expect(hero, w).toContain(w);
    expect(a.$(".hero-own")).toBeNull();
    const feature = await formOf(a, "Feature block");
    for (const w of ["Kicker", "Background dots", "Black borders", "Media frame", "Space above", "Picture focus"]) expect(feature, w).toContain(w);
    expect(await formOf(a, "Delivery steps")).toContain("Progress bar label");
    await a.go("#/store/design?page=everywhere"); await a.settle();
    expect(words(a)).toContain("Marquee strip"); expect(words(a)).toContain("Speed (seconds");
    await a.go("#/products"); await a.settle();
    expect(words(a)).toContain("Supplier and DSers");
  });
});
