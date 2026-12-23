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

describe("custom code, in a store with ready-made themes", () => {
  it("tells a store with ready-made themes that the new one goes beside them, and asks for a description when there is none", async () => {
    const { a, copied, btn } = await open({});
    expect(a.$("main").textContent).toContain("Use this theme");
    btn("Copy the prompt").click(); await sleep(20);
    expect(copied[0]).toContain('"clean" is in use');
    expect(copied[0]).toContain("Ask me before you design anything");
    await a.go("#/store/themes");
    expect(a.$('main a[href="#/store/code"]')).toBeTruthy();
  });
});
