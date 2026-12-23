import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";
// @ts-expect-error plain JS module
import { NEVER, fileName, groupLines, notes, patient, writesWarning } from "../public/js/screens/backups-model.js";

const change = (table: string, over: object = {}) => ({ table, total: 9, added: 0, changed: 0, later: 0, names: [], ...over });
const preview = (over: object = {}) => ({ groups: [], settings: [], backOnSale: 0, cleaned: 0, dropped: 0, unknown: [], pictures: null, backInStock: 0, giftCards: [], differentOrders: { count: 0, numbers: [] }, stockSold: 0, ...over });
const group = (id: string, ...tables: any[]) => ({ id, tables, writes: 0, changes: tables.reduce((n, t) => n + t.added + t.changed + t.later, 0) });

describe("what a restore will do, in words", () => {
  it("names numbers, newer products and what happens to them", () => {
    expect(groupLines(group("products", change("products", { changed: 12, added: 1, later: 2, names: ["Lamp", "Mug"] }), change("variant_prices", { changed: 1 })), preview({ backOnSale: 1 }))).toEqual([
      "12 products change, 1 product comes back.", "2 products added since then will be archived (Lamp, Mug).", "1 price changes.", "1 product goes back on sale.",
    ]);
    expect(groupLines(group("orders", change("orders", { added: 3 })), preview())).toEqual(["3 orders that are missing now come back."]);
    expect(groupLines(group("settings", change("brands", { changed: 1 })), preview({ settings: [{ field: "support_email", from: "a@b.c", to: null }] }))).toEqual(["Support email: a@b.c becomes empty."]);
    expect(groupLines(group("design", change("pages")), preview())).toEqual([]);
    expect(groupLines(group("products", change("product_media", { later: 4 })), preview())).toEqual(["Small details change."]);
  });
  it("says that stock counts stay, also when nothing else differs", () => {
    expect(NEVER).toContain("the stock counts you have now");
  });
  it("warns about another store, missing pictures, the free plan's day", () => {
    const job = { backup: { otherStore: true, store: { name: "Other", domain: "other.test" } }, preview: preview({ pictures: { missing: 1, keys: ["media/2026/a.webp"] }, unknown: ["x"], dropped: 2 }) };
    expect(notes(job).map((n: any) => n[1]).join(" ")).toMatch(/another store: Other \(other\.test\).*1 picture .*2 records are left out.*does not know it: x/);
    expect(writesWarning(20_000)).toBeNull();
    expect(writesWarning(60_000)).toMatch(/up to about 60,000/);
    expect(writesWarning(200_000)).toMatch(/one group a day/);
    expect(fileName("Bea's Shop!", "2026-12-24T01:00:00Z")).toBe("bea-s-shop-backup-2026-12-24.jsonl");
  });
  it("tries again after a lost connection, and not after a no", async () => {
    let n = 0;
    expect(await patient(async () => { if (++n < 3) throw Object.assign(new Error("x"), { status: 0 }); return "ok"; }, { pause: async () => {} })).toBe("ok");
    n = 0;
    await expect(patient(async () => { n++; throw Object.assign(new Error("no"), { status: 409 }); }, { pause: async () => {} })).rejects.toThrow("no");
    expect(n).toBe(1);
  });
});

describe("the page", () => {
  let a: Admin;
  beforeAll(async () => { a = await bootAdmin({ hash: "#/settings/backups" }); }, 30_000);
  afterAll(() => a.dom.window.close());
  it("works without private storage: a backup is a file, and there is nothing to list", async () => {
    await a.settle();
    const text = a.$("main").textContent;
    expect(text).toContain("no private storage yet");
    expect(text).not.toContain("Every week");
    expect(text).not.toContain("null");
    const w = a.dom.window as any;
    let saved: Blob | null = null;
    const real = globalThis.URL.createObjectURL;
    globalThis.URL.createObjectURL = (b: any) => { saved = b; return "blob:x"; };
    w.URL.createObjectURL = globalThis.URL.createObjectURL;
    w.HTMLAnchorElement.prototype.click = () => {};
    try {
      a.$$("main button").find((b) => b.textContent.trim() === "Back up now")!.click();
      for (let i = 0; i < 100 && !saved; i++) await sleep(50);
      expect(saved, a.$("main").textContent.slice(0, 400)).toBeTruthy();
    } finally { globalThis.URL.createObjectURL = real; }
  });
});
