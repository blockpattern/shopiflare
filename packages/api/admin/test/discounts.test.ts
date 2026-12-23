import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, bootAdmin } from "./dom-harness.ts";
// @ts-expect-error plain JS module
import * as M from "../public/js/screens/discounts-model.js";

describe("what the owner typed", () => {
  const draft = (over: object) => ({ ...M.emptyDraft(["USD", "AUD"]), code: "summer 5", ...over });
  it("becomes whole numbers, by currency", () => {
    expect(M.readDraft(draft({ percent: "12.5" }))).toMatchObject({ problems: [], body: { code: "SUMMER5", kind: "percent", percentBp: 1250, amounts: {}, maxUses: null } });
    expect(M.readDraft(draft({ kind: "amount", amounts: { USD: "5", AUD: "7,50" }, minimums: { USD: "50.00", AUD: "" }, limited: true, maxUses: "3" })).body).toMatchObject({ percentBp: null, amounts: { USD: 500, AUD: 750 }, minimums: { USD: 5000 }, maxUses: 3 });
  });
  it("is refused with a reason", () => {
    for (const over of [{ code: "x" }, { percent: "0" }, { percent: "101" }, { kind: "amount" }, { kind: "amount", amounts: { USD: "five" } }, { scope: "chosen" }, { startsOn: "2026-02-02", endsOn: "2026-02-01" }, { limited: true, maxUses: "1.5" }]) expect(M.readDraft(draft(over)).problems.length).toBeGreaterThan(0);
  });
  it("reads well in a list", () => {
    const symbol = (c: string) => ({ USD: "$", AUD: "A$" })[c];
    expect(M.offText({ kind: "amount", amounts: { USD: 500, AUD: 800 } }, symbol)).toBe("$5.00 or A$8.00 off");
    expect(M.usesText({ uses: 3, maxUses: 100 })).toBe("3 of 100");
    expect(M.datesText({ startsOn: null, endsOn: "2026-12-31" }, (d: string) => d)).toBe("Until 2026-12-31");
  });
});

describe("the pages", () => {
  let a: Admin;
  beforeAll(async () => { a = await bootAdmin(); }, 30_000);
  afterAll(() => a.dom.window.close());
  const press = async (label: string) => { a.$$("button").find((b) => b.textContent.trim() === label).click(); await a.settle(); };
  const type = (el: any, value: string) => { el.value = value; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
  it("make a code, change it, switch it off and delete it", async () => {
    await a.go("#/marketing/discounts/new");
    type(a.$(".pn input.in"), "spring");
    await press("Amount");
    await press("Create discount");
    expect(a.$(".pr-box").textContent).toContain("type an amount for at least one currency");
    type(a.$("[aria-label^='Amount off, ']"), "5");
    await press("Create discount");
    const row = () => a.db.raw.prepare("SELECT * FROM discount_codes WHERE code = 'SPRING'").get() as any;
    expect(row()).toMatchObject({ kind: "amount", active: 1 });
    expect(a.dom.window.location.hash).toBe(`#/marketing/discounts/${row().id}`);
    a.$("[role=switch]").click();
    await press("Save");
    expect(row().active).toBe(0);
    await press("Delete discount");
    a.$$(".modal button").find((b) => b.textContent.includes("Delete discount")).click();
    await a.settle();
    expect(row()).toBeUndefined();
    expect(a.dom.window.location.hash).toBe("#/marketing/discounts");
  });
});
