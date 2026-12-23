import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Theme } from "@shopiflare/shared";
import { bundledThemes } from "../../../themes/src/index.ts";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";

const clean = bundledThemes[0]!;
const own: Theme = {
  ...clean, id: "own",
  manifest: { ...clean.manifest!, id: "own", productColours: [{ value: "pink", label: "Pink" }], sections: [{
    id: "tiles", name: "Tiles", description: "Coloured tiles", fields: [
      { key: "title", label: "Title", type: "text", required: true },
      { key: "button", label: "Button", type: "link" },
      { key: "colour", label: "Colour", type: "choice", default: "sun", options: [{ value: "sun", label: "Yellow" }, { value: "pink", label: "Pink" }] },
      { key: "items", label: "Tiles", type: "list", noun: "tile", fields: [{ key: "name", label: "Name", type: "text", required: true }, { key: "a", label: "A", type: "text" }, { key: "b", label: "B", type: "text" }, { key: "on", label: "Large", type: "switch" }] },
    ],
  }] },
};
let a: Admin;
beforeAll(async () => { a = await bootAdmin({ hash: "#/store/design?page=home", themes: [own, clean] }); }, 30_000);
afterAll(() => a.dom.window.close());
const btn = (label: string, root: any = a.$("#app")) => [...root.querySelectorAll("button")].filter((b: any) => b.textContent.trim() === label || b.getAttribute("aria-label") === label).at(-1) as any;
const click = async (el: any) => { el.click(); await sleep(30); await a.settle(); };
const field = (label: string) => [...a.$$("main .fld")].filter((f: any) => f.textContent.startsWith(label)).at(-1)!.querySelector("input,textarea,select") as any;
const set = (el: any, v: string, e = "input") => { el.value = v; el.dispatchEvent(new a.dom.window.Event(e, { bubbles: true })); };
const stored = () => JSON.parse((a.db.raw.prepare("SELECT value_json AS v FROM content_blocks WHERE key = 'home_sections'").get() as any).v);

describe("sections a theme brings itself, in the admin", () => {
  it("offers them first, builds the form, says what is missing, and publishes", async () => {
    await click(btn("Add section"));
    const cards = [...a.$$(".modal").at(-1).querySelectorAll(".add-card b")].map((b: any) => b.textContent);
    expect(cards[0]).toBe("Tiles");
    expect(cards).toContain("Hero");
    await click(a.$$(".modal").at(-1).querySelector(".add-card"));
    expect(a.$("main .c-editor h2").textContent).toBe("Tiles");
    expect(a.$("main").textContent).toContain("Tiles: Title is empty.");
    set(field("Title"), "Our tiles");
    set(field("Colour"), "pink", "change");
    await click(btn("Add tile"));
    expect(a.$("main .ts-item").open).toBe(true);
    set(field("Name"), "First tile");
    expect(a.$("main .ts-item summary").textContent).toBe("First tile");
    await click(btn("Publish"));
    expect(stored().sections.at(-1)).toMatchObject({ type: "x_tiles", data: { title: "Our tiles", button: null, colour: "pink", items: [{ name: "First tile", a: "", b: "", on: false }] } });
    await click(btn("All sections"));
    expect([...a.$$(".sec-row")].at(-1).textContent).toContain("Our tiles");
  });
  it("keeps them, marked as not shown, while another theme is in use", async () => {
    a.db.raw.exec("UPDATE brands SET theme_id = 'clean'");
    await a.go("#/orders"); await a.go("#/store/design?page=home");
    const row = [...a.$$(".sec-row")].at(-1);
    expect(row.textContent).toContain("Section of another theme");
    const before = stored().sections.at(-1);
    await click([...a.$$('[role="switch"]')].at(0)); await click(btn("Publish"));
    expect(stored().sections.at(-1)).toEqual(before);
    a.db.raw.exec("UPDATE brands SET theme_id = 'own'");
  });
  it("lets the owner give a product one of the theme's colours", async () => {
    const id = (a.db.raw.prepare("SELECT id FROM products LIMIT 1").get() as any).id;
    await a.go(`#/products/${id}`); await sleep(100); await a.settle();
    set(field("Colour in this theme"), "pink", "change");
    await click(btn("Save changes") ?? btn("Save"));
    expect((a.db.raw.prepare("SELECT tags FROM products WHERE id = ?").get(id) as any).tags).toContain("colour:pink");
  });
});
