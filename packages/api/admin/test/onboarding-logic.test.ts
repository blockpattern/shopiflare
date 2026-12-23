import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import * as L from "../public/js/screens/onboarding-logic.js";

const step = (id: string, done = false, status = done ? "done" : "todo") => ({ id, done, status });
const six = (doneIds: string[] = []) => L.STEP_ORDER.map((id: string) => step(id, doneIds.includes(id)));
const memory = (initial: string | null = null) => {
  let v = initial;
  return { getItem: () => v, setItem: (_: string, x: string) => { v = x; }, raw: () => v };
};

describe("this browser's memory of the guide", () => {
  it("starts empty and survives a round trip", () => {
    const s = memory();
    expect(L.loadUi(s)).toEqual({ welcomeDone: false, autoOpened: false, skipped: [], at: null });
    L.saveUi(s, { welcomeDone: true, autoOpened: true, skipped: ["look"], at: "payments" });
    expect(L.loadUi(s)).toEqual({ welcomeDone: true, autoOpened: true, skipped: ["look"], at: "payments" });
  });
  it("shrugs off garbage, unknown step ids and blocked storage", () => {
    expect(L.loadUi(memory("{not json"))).toEqual(L.emptyUi());
    expect(L.loadUi(memory('{"skipped":["look","nope",7]}')).skipped).toEqual(["look"]);
    expect(L.loadUi(null)).toEqual(L.emptyUi());
    expect(L.saveUi({ setItem() { throw new Error("blocked"); } }, L.emptyUi())).toBe(false);
  });
  it("skips and un-skips without duplicates", () => {
    let ui = L.emptyUi();
    ui = L.withSkipped(ui, "look", true);
    ui = L.withSkipped(ui, "look", true);
    expect(ui.skipped).toEqual(["look"]);
    expect(L.withSkipped(ui, "look", false).skipped).toEqual([]);
  });
});

describe("opening the guide by itself", () => {
  const open = { dismissed: false };
  const base = { state: open, isOwner: true, ui: L.emptyUi(), hash: "" };
  it("opens once, for the owner, on the home screen, while the guide is open", () => {
    expect(L.shouldAutoOpen(base)).toBe(true);
    expect(L.shouldAutoOpen({ ...base, hash: "#/" })).toBe(true);
  });
  it("never for an upgraded or closed install", () => expect(L.shouldAutoOpen({ ...base, state: { dismissed: true } })).toBe(false));
  it("never for staff", () => expect(L.shouldAutoOpen({ ...base, isOwner: false })).toBe(false));
  it("never when the owner went straight to another screen", () => expect(L.shouldAutoOpen({ ...base, hash: "#/orders" })).toBe(false));
  it("never again once it opened or the welcome was done in this browser", () => {
    expect(L.shouldAutoOpen({ ...base, ui: { ...L.emptyUi(), autoOpened: true } })).toBe(false);
    expect(L.shouldAutoOpen({ ...base, ui: { ...L.emptyUi(), welcomeDone: true } })).toBe(false);
  });
  it("never without a state (the request failed)", () => expect(L.shouldAutoOpen({ ...base, state: null })).toBe(false));
});

describe("which step is current and how it is shown", () => {
  it("opens the first step that is neither done nor skipped", () => {
    expect(L.currentStepId(six(["basics"]), L.emptyUi())).toBe("look");
    expect(L.currentStepId(six(["basics"]), { ...L.emptyUi(), skipped: ["look"] })).toBe("product");
  });
  it("lands on the last step when nothing is open", () => {
    expect(L.currentStepId(six(L.STEP_ORDER), L.emptyUi())).toBe("launch");
    expect(L.currentStepId([], L.emptyUi())).toBeNull();
  });
  it("a done step is never shown as skipped; a skipped one keeps its place", () => {
    const ui = { ...L.emptyUi(), skipped: ["look", "product"] };
    expect(L.displayStatus(step("look"), ui)).toBe("skipped");
    expect(L.displayStatus(step("product", true), ui)).toBe("done");
    expect(L.displayStatus(step("payments", false, "partial"), ui)).toBe("partial");
  });
  it("counts progress and the sidebar badge from the server's flags", () => {
    const steps = six(["basics", "product"]);
    expect(L.progressSummary(steps, { ...L.emptyUi(), skipped: ["look"] })).toEqual({ done: 2, total: 7, open: 4, text: "2 of 7 steps done" });
    expect(L.openStepCount({ dismissed: false, steps }, L.emptyUi())).toBe(5);
    expect(L.openStepCount({ dismissed: true, steps: null }, L.emptyUi())).toBe(0);
    expect(L.openStepCount(null, L.emptyUi())).toBe(0);
  });
});

describe("first product form", () => {
  it("asks for a title and a sensible price", () => {
    expect(L.productDraftProblems({ title: "", price: "" })).toEqual(["Add a product title.", "Enter a price like 25.99."]);
    expect(L.productDraftProblems({ title: "x", price: "0" })).toEqual(["The price must be above zero."]);
    expect(L.productDraftProblems({ title: "x", price: "abc" })).toEqual(["Enter a price like 25.99."]);
    expect(L.productDraftProblems({ title: "x", price: "100001" })).toEqual(["The price is above the largest the store accepts."]);
    expect(L.productDraftProblems({ title: "x".repeat(161), price: "5" })).toEqual(["The title is longer than 160 characters."]);
    expect(L.productDraftProblems({ title: "Thing", price: "25.99" })).toEqual([]);
  });
  it("sends integer minor units, never a float", () => {
    expect(L.productRequests({ title: " Thing ", price: "25.99", description: "" }, "ab12").variant).toEqual({ sku: "THING-AB12", title: "Default", baseUsdMinor: 2599 });
    expect(L.productRequests({ title: "T", price: "19.9", description: "" }, "x").variant.baseUsdMinor).toBe(1990);
    expect(Number.isInteger(L.productRequests({ title: "T", price: "0.29", description: "" }, "x").variant.baseUsdMinor)).toBe(true);
  });
  it("makes SKUs the variant service accepts (1-64 letters, digits, . _ -; starts alphanumeric)", () => {
    for (const t of ["Thing", "  ", "Ünï cödé & spaces!!", "x".repeat(200), "--odd--"]) expect(L.suggestSku(t, "q9z1")).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
    expect(L.suggestSku("", "ab")).toBe("ITEM-AB");
  });
  it("escapes the description and keeps paragraphs", () => {
    expect(L.descriptionToHtml("One <b>two</b>\nthree\n\nFour & five")).toBe("<p>One &lt;b&gt;two&lt;/b&gt;<br>three</p><p>Four &amp; five</p>");
    expect(L.descriptionToHtml("  ")).toBe("");
  });
});

describe("payments instructions", () => {
  const facts = { publishableKey: "missing", secretKey: "missing", webhookSecret: "missing", webhookUrl: "https://shop.test/api/stripe/webhook", events: ["checkout.session.completed"], apiVersion: "2026-11-18.endive", lastEvent: null };
  it("marks each instruction done from what the Worker reports", () => {
    const todo = L.paymentSteps(facts);
    expect(todo.map((s: any) => s.done)).toEqual([false, false, false, false, false, false]);
    const all = L.paymentSteps({ ...facts, publishableKey: "set", secretKey: "set", webhookSecret: "set", lastEvent: { type: "checkout.session.completed" } });
    expect(all.every((s: any) => s.done)).toBe(true);
  });
  it("puts secrets in with Wrangler, uses the store's own webhook URL, and cites vendor docs", () => {
    const steps = L.paymentSteps(facts);
    expect(steps.filter((s: any) => s.command).map((s: any) => s.command)).toEqual(["npx wrangler secret put STRIPE_SECRET_KEY", "npx wrangler secret put STRIPE_WEBHOOK_SECRET"]);
    expect(steps.find((s: any) => s.id === "webhook").text).toContain("https://shop.test/api/stripe/webhook");
    expect(steps.find((s: any) => s.id === "webhook").events).toEqual(["checkout.session.completed"]);
    for (const s of steps.filter((x: any) => x.doc)) expect(s.doc).toMatch(/^https:\/\/(docs\.stripe\.com|developers\.cloudflare\.com)\//);
  });
  it("flags what the vendor docs did not settle as VERIFY", () => {
    const steps = L.paymentSteps(facts);
    expect(steps.find((s: any) => s.id === "webhook").verify).toContain("2026-11-18.endive");
    expect(steps.find((s: any) => s.id === "publishable").verify).toBeTruthy();
  });
  it("explains an invalid publishable key", () => expect(L.paymentSteps({ ...facts, publishableKey: "invalid" }).find((s: any) => s.id === "publishable").text).toContain("does not look like a publishable key"));
});

describe("what the screens must never do", () => {
  const dir = new URL("../public/js/screens/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
  it("the guide never collects or sends a secret key", () => {
    const src = read("onboarding-steps.js") + read("onboarding.js");
    expect(src).not.toMatch(/type:\s*"password"/);
    expect(src).not.toMatch(/sk_(test|live)_[A-Za-z0-9]{6}/);
    expect(src).not.toMatch(/api\.(put|post)\([^)]*stripe/i);
  });
  it("the guide pre-fills no policy wording", () => {
    const src = read("onboarding-steps.js");
    expect(src).toMatch(/const stored = confirmed \? block\.value/);
    expect(src).not.toMatch(/placeholder:\s*"[^"]*(days|warranty|return)/i);
  });
  it("adds its CSS file after the base files", () => {
    expect(readFileSync(new URL("../public/css-src/42-onboarding.css", import.meta.url), "utf8")).toContain(".ob-layout");
  });
});
