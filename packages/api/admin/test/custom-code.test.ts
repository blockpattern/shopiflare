import { afterEach, describe, expect, it } from "vitest";
import { bootAdmin, sleep } from "./dom-harness.ts";

// Online store > Custom code: the prompt an owner gives to a coding assistant. (The guide's own code is run in ../../test/custom-code-guide.test.ts.)
let real: any;
const open = async (o: any) => {
  const a = await bootAdmin(o);
  real = (globalThis as any).fetch;
  (globalThis as any).fetch = (p: string, i: any) => (String(p).endsWith("/guides/custom-code.md") ? Promise.resolve(new Response("THE GUIDE")) : real(p, i));
  const copied: string[] = [];
  Object.defineProperty((globalThis as any).navigator, "clipboard", { value: { writeText: async (t: string) => void copied.push(t) }, configurable: true });
  await a.go("#/store/code");
  return { a, copied, btn: (t: string) => a.$$("button").find((b: any) => b.textContent === t) as any };
};
afterEach(() => { (globalThis as any).fetch = real; });

describe("custom code", () => {
  it("is there for a store with its own theme, and copies the owner's words, the kind of store and the guide", async () => {
    const { a, copied, btn } = await open({ singleTheme: true });
    expect(a.$("nav").textContent).toContain("Custom code");
    expect(a.$("main").textContent).toContain("Custom coded");
    expect(a.$("main").textContent).toContain("changes the live store straight away");
    const box = a.$("#cc-wish");
    box.value = "Dark, with one warm orange"; box.dispatchEvent(new a.dom.window.Event("input", { bubbles: true }));
    btn("Copy the prompt").click(); await sleep(20);
    expect(copied[0]).toContain("Dark, with one warm orange");
    expect(copied[0]).toContain("one theme of its own");
    expect(copied[0]).toMatch(/THE GUIDE$/);
    await a.go("#/store/pages"); await a.go("#/store/code");
    expect(a.$("#cc-wish").value).toBe("Dark, with one warm orange"); // kept in this browser
    expect(a.errors).toEqual([]);
  });
});
