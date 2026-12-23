import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";

// The setup guide as a new owner meets it: the real admin on a new store (the demo seed, whose brand row comes after the migrations).
let a: Admin;
beforeAll(async () => { a = await bootAdmin({ fresh: true, setup: (db) => db.raw.exec("PRAGMA foreign_keys = OFF; DELETE FROM product_variants; DELETE FROM products; DELETE FROM content_blocks WHERE key = 'policy_copy'; PRAGMA foreign_keys = ON; UPDATE brands SET legal_name = NULL") }); }, 30_000);
afterAll(() => a.dom.window.close());
const dlg = () => a.$(".setup-dlg");
const btn = (label: string, root: any = dlg()) => [...root.querySelectorAll("button")].find((b: any) => b.textContent.trim() === label) as any;
const click = async (el: any) => { el.click(); await sleep(20); await a.settle(); };
const heading = () => dlg()?.querySelector(".ob-t").textContent;
const hash = () => a.dom.window.location.hash;
const inDialog = (label: string) => { const l = [...dlg().querySelectorAll(".lb")].find((x: any) => x.textContent.startsWith(label)) as any; return l.closest(".fld").querySelector("input,textarea,select"); };
const type = (el: any, v: string) => { el.value = v; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
const esc = () => a.dom.window.document.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

describe("the setup guide", () => {
  it("welcomes a new owner by itself, over Home, in two sentences and two choices", () => {
    expect(heading()).toBe("Welcome to your store");
    expect(a.$(".ph-title").textContent).toBe("Home");
    expect(a.$("#app").inert).toBe(true);
    expect([...dlg().querySelectorAll(".ob-foot button")].map((b: any) => b.textContent)).toEqual(["Look around first", "Start setup"]);
    expect(a.dom.window.document.activeElement!.textContent).toBe("Welcome to your store");
  });
  it("lets them look around first, and stays one press away in the top bar and on Home", async () => {
    await click(btn("Look around first"));
    expect(dlg()).toBeNull();
    expect(a.$(".setup-chip").hidden).toBe(false);
    expect(a.$(".setup-chip").textContent).toMatch(/Setup \d of 6/);
    expect(a.$(".ob-card").textContent).toContain("Finish setting up your store");
    await click(btn("Continue setup", a.$(".ob-card")));
    expect(heading()).toBe("Store basics");
  });
  it("shows problems instead of moving on, then saves and goes to the next step", async () => {
    type(inDialog("Store name"), "");
    await click(btn("Save and continue"));
    expect(heading()).toBe("Store basics");
    expect(dlg().querySelector(".pr-box.error").hidden).toBe(false);
    type(inDialog("Store name"), "Northwind"); type(inDialog("Support email"), "help@northwind.co"); type(inDialog("Legal name"), "Northwind Ltd");
    await click(btn("Save and continue"));
    expect(heading()).toBe("Look");
    expect(dlg().querySelector(".ob-form").textContent).not.toMatch(/^(false|null|undefined)/);
    expect(a.db.raw.prepare("SELECT name, legal_name FROM brands").get()).toEqual({ name: "Northwind", legal_name: "Northwind Ltd" });
  });
  it("counts keeping the theme as a choice", async () => {
    await click(btn("Save and continue"));
    expect(heading()).toBe("First product");
    expect((a.db.raw.prepare("SELECT theme_id AS t FROM brands").get() as any).t).toBe("clean");
  });
  it("asks before Esc drops what was typed", async () => {
    type(inDialog("Title"), "Tea tin");
    esc(); await sleep(20);
    expect(a.$$(".modal").length).toBe(2);
    await click(btn("Cancel", a.$$(".modal")[1]));
    expect(inDialog("Title").value).toBe("Tea tin");
  });
  it("makes the first product, offers the full editor, and comes back to the same step", async () => {
    type(inDialog("Price"), "12.50");
    await click(btn("Save and continue"));
    expect(heading()).toBe("First product");
    expect(dlg().textContent).toContain("“Tea tin” is a draft.");
    await click([...dlg().querySelectorAll("a")].find((x: any) => x.textContent === "Open the full editor"));
    expect(dlg()).toBeNull();
    expect(hash()).toMatch(/^#\/products\/.+/);
    await click(a.$(".setup-chip"));
    expect(heading()).toBe("First product");
    expect(hash()).toMatch(/^#\/products\/.+/); // the page under it did not change
  });
  it("goes on, back and past steps, and remembers what was skipped", async () => {
    await click(btn("Continue")); expect(heading()).toBe("Policies");
    expect([...dlg().querySelectorAll("textarea")].map((t: any) => t.value).join("")).toBe("");
    await click(btn("Back")); expect(heading()).toBe("First product");
    await click(btn("Continue")); await click(btn("Skip")); expect(heading()).toBe("Payments");
    expect(dlg().querySelectorAll("input,textarea").length).toBe(0); // no place to type a key
    expect([...dlg().querySelectorAll("nav .ob-step small")].map((x: any) => x.textContent)).toContain("Skipped");
    await click(btn("Finish later"));
    expect(dlg()).toBeNull();
  });
  it("has an address: old links open the step over Home, and closing cleans it", async () => {
    await a.go("#/setup?step=payments");
    expect(hash()).toBe("#/?setup=payments");
    expect(heading()).toBe("Payments");
    esc(); await sleep(20); await a.settle();
    expect(dlg()).toBeNull();
    expect(hash()).toBe("#/");
    await a.go("#/?setup=policies"); expect(heading()).toBe("Policies");
    await a.go("#/orders"); expect(dlg()).toBeNull();
  });
  it("keeps unsaved edits on the page under it when a step links to that same page", async () => {
    await a.go("#/settings/markets");
    const country = a.$$("main .cl-list input")[0];
    country.click();
    await click(a.$(".setup-chip")); await click([...dlg().querySelectorAll("nav .ob-step")][0]);
    await click([...dlg().querySelectorAll("a")].find((x: any) => x.textContent === "Open Markets and currencies"));
    expect(dlg()).toBeNull();
    expect(country.isConnected).toBe(true);
    country.click();
  });
  it("cannot be typed in or closed while it saves, and jumps nowhere it was not asked to", async () => {
    await a.go("#/?setup=basics");
    type(inDialog("Store name"), "Northwind 2");
    btn("Save and continue").click();
    expect(dlg().querySelector(".ob-body").inert).toBe(true);
    esc(); await sleep(20); await a.settle();
    expect(heading()).toBe("Look");
  });
  it("asks once when the address moves to another step", async () => {
    await a.go("#/?setup=policies");
    type(dlg().querySelector("textarea"), "Two days");
    await a.go("#/?setup=payments");
    await click(btn("Discard and leave", a.$$(".modal")[1]));
    expect(a.$$(".modal")).toHaveLength(1);
    expect(heading()).toBe("Payments");
    esc(); await sleep(20);
  });
  it("finishes for good after saying what is left, and opens again from the account menu", async () => {
    await a.go("#/?setup=launch");
    await click(btn("Finish setup"));
    await click(btn("Finish setup", a.$$(".modal")[1]));
    expect(dlg()).toBeNull();
    expect(a.$(".setup-chip").hidden).toBe(true);
    expect(a.$(".ob-card")).toBeNull();
    await click(btn("Setup guide", a.$(".acct")));
    expect(dlg().textContent).toContain("Setup is marked as finished");
    esc(); await sleep(20);
    expect(a.errors).toEqual([]);
  });
});
