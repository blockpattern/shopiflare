import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, addGiftCard, addOrder, bootAdmin } from "./dom-harness.ts";
import { OLD_ADDRESSES } from "./fixtures/old-addresses.ts";
// @ts-expect-error plain JS module
import * as R from "../public/js/registry.js";
// @ts-expect-error plain JS module
import { findAnchor } from "../public/js/lib/anchors.js";

const pathOf = (hash: string) => hash.replace(/^#/, "").split("?") as [string, string?];

describe("registry", () => {
  it("has at most eight areas, unique ids and addresses, a title for every page, and a real parent for every child", () => {
    expect(R.AREAS.length).toBeLessThanOrEqual(8);
    for (const key of ["id", "path"]) expect(new Set(R.PAGES.map((p: any) => p[key])).size).toBe(R.PAGES.length);
    for (const p of R.PAGES) {
      expect(p.label, p.id).toBeTruthy();
      expect(R.areaById(p.area), p.id).toBeTruthy();
      if (p.nav === false) expect(R.pageById(p.parent), p.id).toBeTruthy();
      else expect(p.path, p.id).not.toContain(":");
    }
  });
  it("gives every area at least one page in the menu, for owners and staff", () => {
    for (const role of ["owner", "staff"]) for (const a of R.AREAS) expect(R.menuPages(a.id, R.conditions({ role, selectableThemes: false })).length, a.id).toBeGreaterThan(0);
  });
  it("lets fixed addresses win over record ids", () => {
    expect(R.pageFor("/products/categories").id).toBe("products.categories");
    expect(R.pageFor("/products/suppliers/links").id).toBe("products.links");
    expect(R.pageFor("/products/prd_1").id).toBe("products.one");
    expect(R.pageFor("/customers/messages").id).toBe("customers.messages");
    expect(R.pageFor("/customers/a%40b.co").id).toBe("customers.one");
    expect(R.pageFor("/nope")).toBeNull();
  });
  it("has no two search entries with the same address and label", () => {
    const keys = R.ITEMS.map((i: any) => `${R.hrefOf(i)} ${i.label}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const i of R.ITEMS) expect(R.pageById(i.page), i.label).toBeTruthy();
  });
  it("shows Themes only when the store can choose one, and Backups only to the owner", () => {
    const ids = (c: object) => R.PAGES.filter((p: any) => R.visible(p, R.conditions(c))).map((p: any) => p.id);
    expect(ids({ role: "owner", selectableThemes: false })).not.toContain("store.themes");
    expect(ids({ role: "owner", selectableThemes: true })).toContain("store.themes");
    expect(ids({ role: "staff" })).not.toContain("settings.backups");
  });
});

describe("old addresses", () => {
  it.each(OLD_ADDRESSES)("%s reaches a real page without looping", (old, wanted) => {
    let [path, q] = pathOf(old);
    const first = R.redirectFor(path, new URLSearchParams(q ?? ""));
    if (first) {
      [path, q] = pathOf(first);
      expect(R.redirectFor(path, new URLSearchParams(q ?? ""))).toBeNull();
    }
    expect(`#${path}${q ? `?${q}` : ""}`).toBe(wanted);
    expect(R.pageFor(path)).toBeTruthy();
  });
});

describe("every page and search target, drawn for real", () => {
  let a: Admin;
  beforeAll(async () => { a = await bootAdmin({ setup: (db) => { addOrder(db); addGiftCard(db); } }); }, 30_000);
  afterAll(() => a.dom.window.close());

  const ids: Record<string, string> = { "/orders/:id": "/orders/ord_1", "/marketing/discounts/:id": "/marketing/discounts/dsc_demo", "/marketing/gift-cards/:id": "/marketing/gift-cards/gft_test", "/products/:id": "/products/prd_bottle", "/customers/:email": "/customers/kari%40example.net", "/products/categories/:id": "/products/categories/col_desk", "/analytics/:tab": "/analytics/live" };
  it.each(R.PAGES.map((p: any) => [p.id, p]))("%s opens without an error", async (_id, p: any) => {
    await a.go(`#${ids[p.path] ?? p.path}`);
    expect(a.$(".errbox")?.textContent ?? "").toBe("");
    expect(a.$(".ph-title").textContent).toBeTruthy();
    expect(a.$("main").textContent.trim().length).toBeGreaterThan(20);
    expect(a.$$("main *").some((el) => [...el.childNodes].some((n: any) => n.nodeType === 3 && /^(false|undefined|null|NaN|\[object Object\])$/.test(n.textContent.trim())))).toBe(false);
    expect(a.$$('[aria-current="page"]').length).toBe(p.nav === false && p.parent === undefined ? 0 : 1);
    expect(a.errors).toEqual([]);
  });

  it("finds the anchor of every search entry on its page", async () => {
    const missing: string[] = [];
    for (const i of R.ITEMS) {
      const at = R.anchorOf(i);
      const href = R.hrefOf(i);
      await a.go(href.replace(/[?&]at=[^&]*/, ""));
      if (a.$(".errbox")) missing.push(`${href}: error`);
      if (at && !findAnchor(a.$("#app"), at) && !(i.fallback && findAnchor(a.$("#app"), i.fallback))) missing.push(`${i.page}: ${i.label} (${at})`);
    }
    expect(missing).toEqual([]);
  }, 60_000);

  it("scrolls to the field, highlights it and moves the focus there", async () => {
    await a.go("#/settings/store?at=support-email");
    await new Promise((r) => setTimeout(r, 150));
    const field = a.$$(".lb").find((l) => l.textContent.startsWith("Support email")).closest(".fld");
    expect(a.dom.window.document.activeElement).toBe(field.querySelector("input"));
    expect(field.classList.contains("at-hit")).toBe(true);
  });
  it("lands again when the page redraws just after it appears, and lets go once the person types", async () => {
    await a.go("#/settings/store?at=business-address");
    await new Promise((r) => setTimeout(r, 120));
    const redraw = () => { const old = a.$$(".lb").find((l) => l.textContent === "Business address").closest(".fld"); const next = old.cloneNode(true); old.replaceWith(next); return next; };
    const next = redraw();
    expect(a.dom.window.document.activeElement).toBe(a.dom.window.document.body);
    await new Promise((r) => setTimeout(r, 250));
    expect(a.dom.window.document.activeElement).toBe(next.querySelector("input"));
    a.dom.window.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: "x" }));
    redraw();
    await new Promise((r) => setTimeout(r, 250));
    expect(a.dom.window.document.activeElement).toBe(a.dom.window.document.body);
  });
  it("lands on the section, and says why, when the field is not shown", async () => {
    await a.go("#/settings/tax?at=tax-rate");
    await new Promise((r) => setTimeout(r, 300));
    expect(a.$(".at-note").textContent).toContain("Shown when prices include GST");
  });
  it("replaces an old address in place", async () => {
    await a.go("#/content?tab=policy");
    expect(a.dom.window.location.hash).toBe("#/store/policies");
    expect(a.$(".crumbs").textContent).toBe("Online store");
  });
  it("asks for the badge numbers once on the first load", () => {
    expect(a.requests.slice(0, 8).filter((r) => r === "GET /api/admin/badges")).toHaveLength(1);
  });
});
