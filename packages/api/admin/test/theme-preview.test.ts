import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";

let a: Admin;
beforeAll(async () => { a = await bootAdmin({}); }, 30_000);
afterAll(() => a.dom.window.close());
const btn = (label: string, root: any = a.$("main")) => [...root.querySelectorAll("button")].find((b: any) => b.textContent.trim() === label) as any;
const ready = async (root: any, want: string) => { for (let i = 0; i < 100; i++) { await sleep(60); const f = root.querySelector("iframe.pv-f.on"); if (f && f.srcdoc.includes(want)) return f; } throw new Error(`no preview with ${want}`); };
const live = () => a.$(".dw-r");
const card = (name: string) => a.$(`.th-card[aria-label="${name}"]`);
const active = () => (a.db.raw.prepare("SELECT theme_id AS t, theme_settings_json AS s FROM brands").get() as any);

describe("Themes", () => {
  it("shows every theme with the store's own pages in it, in frames that cannot run anything", async () => {
    await a.go("#/store/themes");
    const f = await ready(card("Bold"), "/s/themes/bold/");
    expect(f.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(card("Bold").querySelector(".pv").inert).toBe(true);
    expect(f.srcdoc).toContain("Demo Store");
    expect(active().t).toBeNull();
    await ready(card("Clean"), "/s/themes/clean/"); // also the first card, which is asked for before the page is attached
  });
  it("opens a large preview without changing the store, and asks before it does", async () => {
    btn("Preview", card("Bold")).click();
    const dlg = a.$(".pv-dlg");
    const f = await ready(dlg, "/s/themes/bold/");
    expect(f.title).toBe("Preview of your store in Bold");
    btn("Product", dlg).click();
    await sleep(300);
    expect(a.requests.filter((r) => r.includes("/preview")).length).toBeGreaterThan(3);
    btn("Use this theme", dlg).click(); await sleep(30);
    const ask = a.$$(".modal").at(-1);
    expect(ask.textContent).toContain("Use Bold?");
    btn("Cancel", ask).click(); await sleep(30);
    expect(active().t).toBeNull();
    btn("Close", dlg).click();
  });
  it("shows colour changes at once, warns beside the colour and refuses to save hard-to-read ones", async () => {
    await a.go("#/store/design?page=style");
    const f = await ready(live(), "/s/themes/clean/");
    const m = (await import("../../../themes/src/index.ts")).bundledThemes[0]!.manifest!;
    const { fg, bg } = m.contrast![0]!;
    const field = (key: string) => { const label = m.settings.find((s) => s.key === key)!.label; return a.$(`.th-fields input[aria-label="${label} (hex)"]`); };
    const type = (el: any, v: string) => { el.value = v; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
    type(field(bg), "#ffffff"); type(field(fg), "#fefefe");
    expect(f.contentDocument.documentElement.style.cssText).toContain("#fefefe");
    expect(field(fg).closest(".fld").querySelector(".fld-warn").textContent).toContain("hard to read");
    expect(btn("Publish", a.$(".ph-actions")).disabled).toBe(true);
    type(field(fg), "#112233");
    await ready(live(), "#112233");
    expect(btn("Publish", a.$(".ph-actions")).disabled).toBe(false);
    expect(active().s).toBeNull();
    btn("Publish", a.$(".ph-actions")).click(); await sleep(50); await a.settle();
    expect(active().s).toContain("#112233");
  });
  it("uses a theme only after the question", async () => {
    await a.go("#/store/themes");
    btn("Use this theme", card("Warm")).click(); await sleep(30);
    btn("Use Warm", a.$$(".modal").at(-1)).click(); await sleep(50); await a.settle();
    expect(active().t).toBe("warm");
    expect(card("Warm").classList.contains("on")).toBe(true);
    expect(a.errors).toEqual([]);
  });
  it("previews a draft product, and says what is missing when it cannot be sold yet", async () => {
    const p = a.db.raw.prepare("SELECT id, slug, title FROM products WHERE status = 'active' LIMIT 1").get() as any;
    a.db.raw.prepare("UPDATE products SET status = 'draft' WHERE id = ?").run(p.id);
    await a.go(`#/products/${p.id}`);
    btn("Preview", a.$(".ph-actions")).click();
    await ready(a.$(".pv-dlg"), p.title);
    btn("Close", a.$(".pv-dlg")).click();
    a.db.raw.exec("PRAGMA foreign_keys = OFF; DELETE FROM variant_prices");
    btn("Preview", a.$(".ph-actions")).click();
    for (let i = 0; i < 50 && a.$(".pv-note").hidden; i++) await sleep(60);
    expect(a.$(".pv-note").textContent).toContain("add a variant with a price");
    btn("Close", a.$(".pv-dlg")).click();
  });
});
