import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, addOrder, bootAdmin, sleep } from "./dom-harness.ts";
// @ts-expect-error plain JS module
import { distance, entries, nearEntries, searchEntries } from "../public/js/lib/search.js";
// @ts-expect-error plain JS module
import { conditions } from "../public/js/registry.js";

const owner = entries(conditions({ role: "owner", selectableThemes: true }));
const top = (q: string, list = owner) => searchEntries(list, q)[0]?.label;

describe("matching", () => {
  // What an owner types, and what must come first.
  it.each([
    ["tax", "Tax"], ["GST", "Tax"], ["gst rate", "Tax rate (%)"], ["shipping countries", "Countries you sell to"], ["logo", "Logo"], ["refund email", "Refund notice"],
    ["stripe", "Stripe"], ["webhook", "Stripe"], ["exchange rate", "Currencies and exchange rates"], ["invite", "Staff"], ["add product", "Add product"], ["export orders", "Export orders"],
    ["home page", "Design"], ["returns", "Policies"], ["accent colour", "Theme colours and options"], ["abn", "ABN"], ["timezone", "Time zone"], ["margin", "Margin report"],
    // the old names
    ["orders", "All orders"], ["products", "All products"], ["category", "Categories"], ["shipping", "Fulfilment"], ["settings", "Settings"], ["country", "Markets and currencies"], ["marketing", "Marketing"], ["coupon", "Discounts"], ["promo code", "Discounts"], ["gift card", "Gift cards"], ["store credit", "Gift cards"],
    ["online store", "Online store"], ["inventory", "Inventory"], ["stock", "Inventory"], ["low stock", "Low stock"], ["shipping rates", "Policies"], ["privacy", "Policies"], ["domain", "Store details"], ["help", "Setup guide"], ["customers", "All customers"],
    ["dsers tracking", "Import tracking"], ["inbox", "Messages"], ["media", "Images and videos"], ["audit log", "Activity log"], ["dashboard", "Home"], ["api and webhooks", "Checkout and payments"], ["newsletter", "Email sign-ups"],
  ])("%s finds %s first", (q, want) => expect(top(q)).toBe(want));
  it("puts an exact label first, then the start of a label, then synonyms", () => {
    const labels = searchEntries(owner, "footer").map((e: any) => e.label);
    expect(labels[0]).toBe("Footer");
    expect(labels.indexOf("Footer menu")).toBeLessThan(labels.indexOf("Menus and footer"));
  });
  it("matches several words across a result's name and place", () => expect(top("settings phone")).toBe("Phone"));
  it("ignores case, accents and punctuation, and finds nothing for nothing", () => {
    expect(top("  CATÉGORIES! ")).toBe("Categories");
    expect(searchEntries(owner, "")).toEqual([]);
    expect(searchEntries(owner, "???")).toEqual([]);
    expect(searchEntries(owner, "zzzz")).toEqual([]);
  });
  it("suggests close names for typing slips, and nothing for noise", () => {
    expect(nearEntries(owner, "currancies").map((e: any) => e.label)).toContain("Markets and currencies");
    expect(nearEntries(owner, "catgeories")[0].label).toBe("Categories");
    expect(nearEntries(owner, "qqqqqq")).toEqual([]);
    expect(distance("tax", "tax")).toBe(0);
  });
  it("leaves out what this person or this store cannot open", () => {
    const staff = entries(conditions({ role: "staff", selectableThemes: false })).map((e: any) => e.label);
    for (const hidden of ["Backups", "Export all data", "Add a person", "Themes", "Theme colours and options"]) expect(staff, hidden).not.toContain(hidden);
  });
});

describe("the search box", () => {
  let a: Admin;
  beforeAll(async () => { a = await bootAdmin({ setup: (db) => addOrder(db) }); }, 30_000);
  afterAll(() => a.dom.window.close());
  const doc = () => a.dom.window.document;
  const key = (el: any, k: string, o: object = {}) => el.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...o }));
  const box = () => a.$(".sb-in");
  const type = (v: string) => { box().value = v; box().dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
  const labels = () => a.$$('[role="option"] b').map((b) => b.textContent);
  const selected = () => a.$('[role="option"][aria-selected="true"] b')?.textContent;
  const finds = () => a.requests.filter((r) => r.includes("/admin/find"));

  it("opens with Ctrl+K, focused, offering quick actions, and closes with Esc back to where you were", async () => {
    await a.go("#/settings/store");
    const from = a.$("main input"); from.focus();
    key(from, "k", { ctrlKey: true });
    expect(doc().activeElement).toBe(box());
    expect(labels()).toContain("Add product");
    key(from, "k", { ctrlKey: true });
    expect(a.$$(".modal")).toHaveLength(1);
    key(box(), "Escape");
    expect(a.$(".modal")).toBeNull();
    expect(doc().activeElement).toBe(from);
  });
  it("opens with / except while typing", () => {
    key(a.$("main input"), "/");
    expect(box()).toBeNull();
    key(a.$(".srch"), "/");
    expect(box()).toBeTruthy();
    key(box(), "Escape");
  });
  it("stays put, edits and all, when the result is the page already open", async () => {
    await a.go("#/settings/store");
    const phone = [...a.$$("main .fld")].find((f) => f.textContent.startsWith("Phone"))!.querySelector("input");
    phone.value = "123"; phone.dispatchEvent(new a.dom.window.Event("input", { bubbles: true }));
    key(a.$(".srch"), "k", { ctrlKey: true });
    type("store details"); key(box(), "Enter");
    await sleep(50);
    expect(phone.isConnected).toBe(true);
    expect(phone.value).toBe("123");
    phone.value = ""; phone.dispatchEvent(new a.dom.window.Event("input", { bubbles: true }));
    await a.go("#/"); a.$$(".modal button").find((b: any) => /Discard/.test(b.textContent))?.click(); await sleep(50);
  });
  it("waits for the records when Enter comes before them", async () => {
    await a.go("#/");
    key(a.$(".srch"), "k", { ctrlKey: true });
    type("1001"); key(box(), "Enter");
    expect(a.$(".sb-e").textContent).toBe("Searching…");
    await sleep(400);
    expect(a.dom.window.location.hash).toMatch(/^#\/orders\/ord/);
  });
  it("lets the person turn the / key off, and keeps Ctrl+K", () => {
    const sw = a.$$(".acct-m label").find((l) => l.textContent.includes("Press / to search")).querySelector("input");
    sw.click();
    key(a.$(".srch"), "/");
    expect(box()).toBeNull();
    key(a.$(".srch"), "k", { ctrlKey: true });
    expect(box()).toBeTruthy();
    key(box(), "Escape");
    sw.click();
  });
  it("moves with the arrows, tells screen readers which option is active, and goes to the exact field", async () => {
    await a.go("#/");
    a.$(".srch").click();
    type("email");
    expect(box().getAttribute("aria-activedescendant")).toBe("sb-0");
    const second = labels()[1];
    key(box(), "ArrowDown");
    expect(selected()).toBe(second);
    key(box(), "ArrowUp"); key(box(), "ArrowUp");
    expect(selected()).toBe(labels().at(-1));
    type("support email");
    expect(selected()).toBe("Support email");
    key(box(), "Enter");
    await sleep(20); await a.settle(); await sleep(150);
    expect(a.dom.window.location.hash).toBe("#/settings/store?at=support-email");
    expect(doc().activeElement.closest(".fld").textContent).toContain("Support email");
  });
  it("goes to a field on the page you are on without dropping unsaved edits", async () => {
    await a.go("#/settings/store");
    const phone = a.$$(".lb").find((l) => l.textContent === "Phone").closest(".fld").querySelector("input");
    phone.value = "unsaved"; phone.dispatchEvent(new a.dom.window.Event("input", { bubbles: true }));
    a.$(".srch").click(); type("time zone"); key(box(), "Enter");
    await sleep(150);
    expect(a.$(".modal")).toBeNull();
    expect(phone.isConnected && phone.value).toBe("unsaved");
    expect(doc().activeElement.tagName).toBe("SELECT");
    a.$$(".ph-actions button").find((b) => b.textContent === "Discard").click();
  });
  it("asks the server once per pause, and only for two characters or more", async () => {
    const before = finds().length;
    a.$(".srch").click();
    for (const v of ["1", "10", "100", "1001"]) { type(v); await sleep(20); }
    await sleep(350);
    expect(finds().slice(before)).toEqual(["GET /api/admin/find?q=1001"]);
    expect(labels().some((l) => /^Order .*1001$/.test(l))).toBe(true);
    type("1"); await sleep(350);
    expect(finds().length).toBe(before + 1);
  });
  it("finds products and customers, and opens them", async () => {
    type("kari@"); await sleep(350);
    expect(labels()).toContain("Kari Sample");
    type("bottle"); await sleep(350);
    a.$$('[role="option"]').find((o) => o.textContent.includes("Sample bottle")).click();
    await sleep(20); await a.settle();
    expect(a.$(".ph-title").textContent).toBe("Sample bottle");
  });
  it("highlights the first record when it arrives, but never moves a choice the person made", async () => {
    a.$(".srch").click(); type("bottle"); await sleep(350);
    expect(selected()).toBe("Sample bottle");
    type("bottl"); key(box(), "ArrowDown"); const mine = selected(); await sleep(350);
    expect(selected()).toBe(mine);
    expect(labels()[0]).toBe("Sample bottle");
    key(box(), "Escape");
  });
  it("says so when nothing matches, and offers the lists to look further", async () => {
    a.$(".srch").click(); type("zebra"); await sleep(350);
    expect(a.$(".sb-e").textContent).toContain("Nothing called “zebra”");
    expect(a.$(".search-dlg [role=status]").textContent).toBe("No results");
    expect(labels()).toEqual(["Search customers for “zebra”", "Search orders for “zebra”", "Search products for “zebra”"]);
    key(box(), "Enter"); await sleep(20); await a.settle();
    expect(a.dom.window.location.hash).toBe("#/customers?q=zebra");
  });
  it("shows what was typed as text, never as markup", () => {
    a.$(".srch").click(); type("<img src=x onerror=alert(1)>");
    expect(a.$(".search-dlg img")).toBeNull();
    key(box(), "Escape");
  });
  it("stays closed while another dialog is open", async () => {
    // @ts-expect-error plain JS module
    const { modal } = await import("../public/js/lib/ui.js");
    const m = modal({ title: "Busy", body: "x" });
    key(doc().body, "k", { metaKey: true });
    expect(box()).toBeNull();
    m.close();
  });
});

describe("a store without a DSers supplier", () => {
  it("is not offered the DSers pages, and one with it is", () => {
    const paths = (dsers: boolean) => entries(conditions({ role: "owner", selectableThemes: true, dsers })).map((e: any) => e.label);
    for (const l of ["Import tracking", "Supplier files", "Supplier links"]) { expect(paths(false)).not.toContain(l); expect(paths(true)).toContain(l); }
  });
});
