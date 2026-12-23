import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, addOrder, bootAdmin, sleep } from "./dom-harness.ts";

// What drawing a page cannot show: that its buttons still work after the regrouping. Each test presses the real button and reads the database.
let a: Admin;
beforeAll(async () => { a = await bootAdmin({ setup: (db) => { addOrder(db); db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind) VALUES ('sup_d', 1, 'A supplier', 'dsers')"); } }); }, 30_000);
afterAll(() => a.dom.window.close());

const header = (label: string) => a.$$(".ph-actions button").find((b) => b.textContent.startsWith(label));
const type = (el: any, value: string) => { el.value = value; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
const brand = () => a.db.raw.prepare("SELECT * FROM brands WHERE id = 1").get() as any;
const save = async (label = "Save changes") => { const b = header(label); expect(b, label).toBeTruthy(); expect(b.disabled).toBe(false); b.click(); await sleep(20); await a.settle(); };
const inputFor = (label: string) => a.$$(".lb").find((l) => l.textContent.startsWith(label)).closest(".fld").querySelector("input,textarea,select");

describe("saving from the page header", () => {
  it("Store details", async () => {
    await a.go("#/settings/store");
    type(inputFor("Phone"), "+61 2 5550 0000");
    await save();
    expect(brand().phone).toBe("+61 2 5550 0000");
  });
  it("Markets, with the currencies panel on the same page", async () => {
    await a.go("#/settings/markets");
    expect(header("Save changes")).toBeTruthy();
    const nz = a.$$(".cl-list label").find((l) => l.textContent === "New Zealand").querySelector("input");
    nz.click();
    await save();
    expect(JSON.parse(brand().allowed_countries)).toContain("NZ");
  });
  it("Checkout, with the Stripe panel on the same page", async () => {
    await a.go("#/settings/checkout");
    const before = brand().content_version;
    const max = inputFor("Maximum quantity");
    type(max, String(Number(max.value) - 1));
    await save();
    expect(brand().content_version).toBeGreaterThan(before);
  });
  it("Footer, policies and menus publish", async () => {
    await a.go("#/store/menus?part=footer");
    type(inputFor("Tagline"), "Small things");
    await save("Publish");
    expect((a.db.raw.prepare("SELECT value_json AS v FROM content_blocks WHERE key = 'footer'").get() as any).v).toContain("Small things");
    await a.go("#/store/policies");
    type(a.$("main textarea"), "Leaves in 2 days.");
    await save("Publish");
    expect((a.db.raw.prepare("SELECT value_json AS v FROM content_blocks WHERE key = 'policy_copy'").get() as any).v).toContain("Leaves in 2 days.");
  });
});

describe("unsaved edits", () => {
  it("ask before a menu link, an old address or a tab drops them, and stay when the answer is no", async () => {
    for (const next of ["#/orders", "#/content?tab=policy"]) {
      await a.go("#/settings/store");
      type(inputFor("Phone"), `edit for ${next}`);
      await a.go(next);
      expect(a.$(".modal")?.getAttribute("aria-label")).toBe("Discard unsaved changes?");
      a.$$(".modal-f button")[0].click();
      await sleep(10);
      expect(a.dom.window.location.hash).toBe("#/settings/store");
      expect(inputFor("Phone").value).toBe(`edit for ${next}`);
      header("Discard").click();
      await sleep(10);
    }
  });
});

describe("getting around", () => {
  it("closes the phone menu however the page changes", async () => {
    a.$(".menu").click();
    expect(a.$(".col").inert).toBe(true);
    await a.go("#/analytics");
    expect(a.$(".col").inert).toBe(false);
    expect(a.dom.window.document.body.classList.contains("nav-open")).toBe(false);
  });
  it("leads from empty supplier files to the orders to send", async () => {
    await a.go("#/orders/fulfilment/files");
    a.$$("main button").find((b) => b.textContent === "Go to Orders").click();
    await sleep(20); await a.settle();
    expect(a.$(".ph-title").textContent).toBe("Fulfilment");
    expect(a.$("main").textContent).toContain("Kari Sample");
  });
  it("offers a currency as the default as soon as it is enabled on the same page", async () => {
    await a.go("#/settings/markets");
    a.dom.window.dispatchEvent(new a.dom.window.CustomEvent("admin:currencies", { detail: [{ currency: "USD", symbol: "$", enabled: true }, { currency: "NZD", symbol: "NZ$", enabled: true }] }));
    expect([...inputFor("Default currency").options].map((o: any) => o.value)).toContain("NZD");
  });
});
