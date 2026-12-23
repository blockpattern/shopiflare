import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, addGiftCard, addOrder, bootAdmin } from "./dom-harness.ts";
import { CAPABILITIES } from "./fixtures/capabilities.ts";
// @ts-expect-error plain JS module
import { confirmDialog, h, modal } from "../public/js/lib/ui.js";

let a: Admin;
beforeAll(async () => { a = await bootAdmin({ setup: (db) => { addOrder(db); addOrder(db, "ord_2", 1002); addGiftCard(db); db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_d', 1, 'A supplier', 'dsers')"); db.raw.exec("UPDATE orders SET needs_review = 1 WHERE id = 'ord_2'"); } }); }, 30_000);
afterAll(() => a.dom.window.close());

describe("nothing the admin could do is out of reach", () => {
  it.each(CAPABILITIES)("%s", async (address, wanted) => {
    await a.go(address);
    await a.settle();
    const app = a.$("#app");
    const names = [app.textContent, ...a.$$("[aria-label],[placeholder],[title]").flatMap((e) => [e.getAttribute("aria-label"), e.getAttribute("placeholder"), e.getAttribute("title")])].filter(Boolean);
    expect(wanted.filter((w) => !names.some((n) => n.includes(w)))).toEqual([]);
  });
});

describe("links that leave the admin", () => {
  it("open the storefront, never the admin's own address", async () => {
    await a.go("#/products/prd_bottle");
    const link = a.$$(".ph-actions a").find((x) => x.textContent.includes("View on store"));
    expect(link.href).toBe("https://localhost/products/sample-bottle");
    expect(a.$(".top a[target=_blank]").href).toBe("https://localhost/");
  });
  it("offers no store link for a draft, which customers cannot open", async () => {
    a.db.raw.exec("UPDATE products SET status = 'draft' WHERE id = 'prd_bottle'");
    await a.go("#/products"); await a.go("#/products/prd_bottle");
    expect(a.$(".ph-actions").textContent).not.toContain("View on store");
  });
});

describe("dialogs", () => {
  const esc = () => a.dom.window.document.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  it("Esc closes only the top one; what is under it is inert and gets the focus back", async () => {
    await a.go("#/settings/store");
    const start = a.$("main input"); start.focus();
    const inner = h("button", null, "Open another");
    modal({ title: "Outer", body: inner }); inner.focus();
    const answer = confirmDialog({ title: "Inner", message: "Sure?" });
    expect(a.$$(".modal")).toHaveLength(2);
    expect([a.$("#app").inert, a.$$(".back")[0].inert, a.$$(".back")[1].inert]).toEqual([true, true, false]);
    esc();
    expect(await answer).toBe(false);
    expect(a.$$(".modal").map((m) => m.getAttribute("aria-label"))).toEqual(["Outer"]);
    expect(a.dom.window.document.activeElement).toBe(inner);
    esc();
    expect(a.$$(".modal")).toHaveLength(0);
    expect(a.$("#app").inert).toBe(false);
    expect(a.dom.window.document.activeElement).toBe(start);
  });
});

describe("phone menu", () => {
  it("takes the focus, makes the page behind inert, and closes with Esc", async () => {
    a.$(".menu").click();
    expect(a.$(".menu").getAttribute("aria-expanded")).toBe("true");
    expect(a.$(".side").contains(a.dom.window.document.activeElement)).toBe(true);
    expect(a.$(".col").inert).toBe(true);
    a.dom.window.document.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(a.$(".col").inert).toBe(false);
    expect(a.dom.window.document.activeElement).toBe(a.$(".menu"));
  });
});
