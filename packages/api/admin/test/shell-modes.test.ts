import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, bootAdmin } from "./dom-harness.ts";

// A staff member in a store with a design of its own: the other half of what registry.test.ts draws.
let a: Admin;
beforeAll(async () => { a = await bootAdmin({ role: "staff", singleTheme: true, hash: "#/store/design" }); }, 30_000);
afterAll(() => a.dom.window.close());
const menu = () => a.$$(".nv2").map((x) => x.textContent);

describe("staff, single-theme store", () => {
  it("opens on the address it was given and hides Themes", () => {
    expect(a.$(".ph-title").textContent).toBe("Design");
    expect(menu()).toEqual(["Design", "Custom code", "Pages", "Menus and footer", "Policies", "Images and videos"]);
  });
  it("still answers the old Theme address, with the reason there is nothing to choose", async () => {
    await a.go("#/settings?tab=theme");
    expect(a.$("main").textContent).toContain("a design of its own");
  });
  it("hides Backups, and shows owner-only settings as read only", async () => {
    await a.go("#/settings/markets");
    expect(menu()).not.toContain("Backups");
    expect(a.$("main").textContent).toContain("Only the store owner can change this");
    expect(a.$$(".cl-list input").every((i) => i.disabled)).toBe(true);
  });
  it("puts the setup guide out of the way once it is closed", () => expect(a.$(".setup-chip").hidden).toBe(true));
});
