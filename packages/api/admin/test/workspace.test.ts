import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, bootAdmin, sleep } from "./dom-harness.ts";

let a: Admin;
beforeAll(async () => { a = await bootAdmin({ hash: "#/store/design?page=everywhere" }); }, 30_000);
afterAll(() => a.dom.window.close());
const btn = (label: string, root: any = a.$("#app")) => [...root.querySelectorAll("button")].find((b: any) => b.textContent.trim() === label || b.getAttribute("aria-label") === label) as any;
const click = async (el: any) => { el.click(); await sleep(30); await a.settle(); };
const type = (el: any, v: string) => { el.value = v; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
const field = (label: string) => [...a.$$("main .fld")].find((f: any) => f.textContent.startsWith(label))!.querySelector("input,textarea,select") as any;
const stored = (key: string) => { const r = a.db.raw.prepare("SELECT value_json AS v FROM content_blocks WHERE key = ?").get(key) as any; return r ? JSON.parse(r.v) : null; };
const drafts = () => Object.keys(JSON.parse(a.dom.window.localStorage.getItem("shopiflare.design.v1") || "{}"));
const top = () => a.$$(".modal").at(-1);
const preview = async (want: string) => { for (let i = 0; i < 80; i++) { const f = a.$(".dw-r iframe.on"); if (f && f.srcdoc.includes(want)) return f; await sleep(50); } throw new Error(`not in the preview: ${want} | ${a.$(".pv-note").textContent}`); };

describe("the design workspace", () => {
  it("shows an edit in the preview and keeps it in this browser, without publishing it", async () => {
    const show = btn("Show the bar"); if (show.getAttribute("aria-checked") !== "true") show.click();
    type(field("Text"), "Open on Sunday");
    await preview("Open on Sunday");
    expect(stored("announcement")?.text).not.toBe("Open on Sunday");
    expect(drafts()).toEqual(["block:announcement"]);
    expect(a.$(".dw-st").textContent).toContain("Not published yet. Your changes are kept in this browser.");
  });
  it("brings it back after leaving, with no question asked", async () => {
    await a.go("#/orders");
    expect(a.$(".modal")).toBeNull();
    await a.go("#/store/design?page=everywhere");
    expect(field("Text").value).toBe("Open on Sunday");
  });
  it("undoes, redoes and discards, and an undo brings a discard back", async () => {
    await sleep(450); type(field("Text"), "Open on Monday"); await sleep(450);
    await click(btn("Undo")); expect(field("Text").value).toBe("Open on Sunday");
    await click(btn("Redo")); expect(field("Text").value).toBe("Open on Monday");
    await click(btn("Discard")); expect(field("Text").value).toBe(stored("announcement")?.text ?? "");
    expect(drafts()).toEqual([]);
    await click(btn("Undo")); expect(field("Text").value).toBe("Open on Monday");
  });
  it("publishes one change directly", async () => {
    await click(btn("Publish"));
    expect(stored("announcement").text).toBe("Open on Monday");
    expect(drafts()).toEqual([]);
    expect(btn("Publish").disabled).toBe(true);
  });
  it("edits a section in place of the list, with a way back, and keeps changes from several pages to publish together", async () => {
    type(field("Text"), "Open on Tuesday");
    await a.go("#/store/design?page=home");
    const row = a.$(".sec-main"); const name = row.querySelector("b").textContent;
    await click(row);
    expect(a.$(".sec-list").closest("section").hidden).toBe(true);
    expect(a.dom.window.document.activeElement!.textContent).toBe(name);
    type(field("Headline"), "A brand new headline");
    await preview("A brand new headline"); await preview("Open on Tuesday"); // the preview adds up everything unpublished
    await click(btn("All sections"));
    expect(a.$(".sec-list").closest("section").hidden).toBe(false);
    expect(a.dom.window.document.activeElement).toBe(a.$(".sec-main"));
    await click(btn("Publish 2 changes"));
    expect(top().textContent).toContain("Home page"); expect(top().textContent).toContain("Announcement bar");
  });
  it("reports what could not be published and publishes the rest", async () => {
    a.db.raw.exec(`CREATE TRIGGER no_home BEFORE UPDATE ON content_blocks WHEN NEW.key = 'home_sections' BEGIN SELECT RAISE(ABORT, 'no'); END; CREATE TRIGGER no_home2 BEFORE INSERT ON content_blocks WHEN NEW.key = 'home_sections' BEGIN SELECT RAISE(ABORT, 'no'); END`);
    await click(btn("Publish 2", top()));
    expect(stored("announcement").text).toBe("Open on Tuesday");
    const rows = [...top().querySelectorAll("li")].map((l: any) => l.textContent);
    expect(rows.find((r) => r.includes("Announcement bar"))).toContain("Published.");
    expect(rows.find((r) => r.includes("Home page"))).toContain("Not published:");
    expect(drafts()).toEqual(["block:home_sections"]);
    a.db.raw.exec("DROP TRIGGER no_home; DROP TRIGGER no_home2");
    await click(btn("Publish 1", top()));
    expect(a.$(".modal")).toBeNull();
    expect(JSON.stringify(stored("home_sections"))).toContain("A brand new headline");
  });
  it("lists earlier versions and puts one back as an unpublished change", async () => {
    await a.go("#/store/design?page=everywhere");
    await click(btn("History"));
    await click(btn("Announcement bar", top()));
    for (let i = 0; i < 40 && !top().querySelector("li"); i++) await sleep(30);
    expect(top().querySelectorAll("li")).toHaveLength(2);
    expect(top().querySelector("li").textContent).toContain("This is what visitors see now.");
    await click([...top().querySelectorAll("li")][1].querySelectorAll("button")[1]);
    expect(field("Text").value).toBe("Open on Monday");
    expect(stored("announcement").text).toBe("Open on Tuesday");
    await click(btn("Discard"));
  });
  it("never publishes over somebody else's version, or drops either one, without asking", async () => {
    type(field("Text"), "Mine");
    a.db.raw.exec(`UPDATE content_blocks SET value_json = '{"enabled":true,"text":"Theirs","url":null}' WHERE key = 'announcement'`);
    await click(btn("Publish"));
    expect(top().textContent).toContain("published by somebody else after you started");
    await click(btn("Cancel", top()));
    expect(stored("announcement").text).toBe("Theirs");
    await a.go("#/orders"); await a.go("#/store/design?page=everywhere");
    expect(a.$("main").textContent).toContain("Announcement bar was published again after your last edit here.");
    expect(field("Text").value).toBe("Theirs");
    expect(a.$(".dw-b").inert).toBe(true);
    await click(btn("Use my changes"));
    expect(field("Text").value).toBe("Mine");
    await click(btn("Publish"));
    expect(stored("announcement").text).toBe("Mine");
  });
  it("offers the version from before the first change it knows, and marks only the newest live one", async () => {
    a.db.raw.exec("DELETE FROM audit_log WHERE entity_id = 'home_sections'");
    await a.go("#/store/design?page=home");
    await click(a.$(".sec-main")); type(field("Headline"), "Second headline"); await click(btn("Publish"));
    await click(btn("History"));
    for (let i = 0; i < 40 && !top().querySelector("li"); i++) await sleep(30);
    const rows = [...top().querySelectorAll("li")] as any[];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("This is what visitors see now.");
    expect(rows[1].textContent).toContain("Before ");
    await click(btn("Restore", rows[1]) ?? rows[1].querySelectorAll("button")[1]);
    expect(JSON.stringify(JSON.parse(a.dom.window.localStorage.getItem("shopiflare.design.v1")!))).toContain("A brand new headline");
    await click(btn("Discard"));
  });
  it("keeps text typed while it publishes, on the page and after moving to another tab, with the cursor in place", async () => {
    await a.go("#/store/design?page=everywhere");
    const f = field("Text"); f.focus(); type(f, "v1");
    btn("Publish").click();
    type(field("Text"), "v2");
    a.$$('[role="tab"]')[0].click();
    await sleep(80); await a.settle();
    expect(stored("announcement").text).toBe("v1");
    await a.go("#/orders"); await a.go("#/store/design?page=everywhere");
    expect(field("Text").value).toBe("v2");
    field("Text").focus();
    await click(btn("Publish"));
    expect(stored("announcement").text).toBe("v2");
    expect(a.dom.window.document.activeElement).toBe(field("Text"));
  });
  it("never removes another tab's draft, and says when both edit the same thing", async () => {
    const w = a.dom.window; const base = JSON.stringify(stored("announcement"));
    const other = { "block:announcement": { key: "block:announcement", label: "Announcement bar", href: "#/x", value: { enabled: true, text: "From the other tab", url: null }, base, at: "2026-12-22T00:00:00Z", ok: true } };
    w.localStorage.setItem("shopiflare.design.v1", JSON.stringify(other));
    w.dispatchEvent(new w.StorageEvent("storage", { key: "shopiflare.design.v1" }));
    expect(a.$("main").textContent).toContain("is also being edited in another tab");
    await a.go("#/orders");
    expect(drafts()).toEqual(["block:announcement"]);
    await a.go("#/store/design?page=everywhere");
    expect(field("Text").value).toBe("From the other tab");
    await click(btn("Discard"));
  });
  it("survives drafts that make no sense any more", async () => {
    const w = a.dom.window;
    const put = (key: string, value: unknown, base: string) => w.localStorage.setItem("shopiflare.design.v1", JSON.stringify({ [key]: { key, label: "X", href: "#/", value, base, at: "x", ok: true } }));
    await a.go("#/orders");
    const base = JSON.stringify((await (globalThis as any).fetch("/api/admin/content/home_sections").then((r: Response) => r.json())).value);
    for (const bad of [{ sections: "x" }, { sections: [null] }, {}, []]) {
      put("block:home_sections", bad, base);
      await a.go("#/store/design?page=home");
      expect(a.$(".errbox")).toBeNull();
      expect(a.$("main").textContent).toContain("could not be read any more and was dropped");
      expect(a.$$(".sec-row").length).toBeGreaterThan(2);
      await a.go("#/orders");
    }
    put("block:from_the_future", { a: 1 }, "x");
    await a.go("#/store/design?page=home");
    await preview("Second headline").catch(() => preview("headline"));
    expect(btn("Publish").disabled).toBe(true);
    w.localStorage.removeItem("shopiflare.design.v1");
  });
  it("undoes a row that was added but not filled in", async () => {
    await a.go("#/store/design?page=everywhere"); await sleep(450);
    const n = a.$$('[aria-label="Badge text"]').length;
    await click(btn("Add badge")); expect(a.$$('[aria-label="Badge text"]')).toHaveLength(n + 1); await sleep(450);
    await click(btn("Undo")); expect(a.$$('[aria-label="Badge text"]')).toHaveLength(n);
  });
  it("asks before moving on when this browser cannot keep drafts", async () => {
    const proto = Object.getPrototypeOf(a.dom.window.localStorage); const real = proto.setItem;
    proto.setItem = () => { throw new Error("full"); };
    type(field("Text"), "Only here");
    expect(a.$(".dw-st").classList.contains("bad")).toBe(true);
    a.$$('[role="tab"]')[0].click(); await sleep(40);
    expect(top().textContent).toContain("Discard unsaved changes?");
    await click(btn("Cancel", top()));
    expect(field("Text").value).toBe("Only here");
    proto.setItem = real;
    await click(btn("Discard"));
  });
  it("takes a page back to the built-in layout only when that is published", async () => {
    const id = (a.db.raw.prepare("SELECT id FROM products WHERE status = 'active' ORDER BY rowid LIMIT 1").get() as any).id;
    await a.go(`#/store/design?page=product&item=${id}`);
    a.$(".swb").click(); await sleep(20); await click(btn("Publish"));
    const layout = () => (a.db.raw.prepare("SELECT COUNT(*) AS n FROM products WHERE page_layout_json IS NOT NULL").get() as any).n;
    expect(layout()).toBe(1);
    await click(btn("Back to the built-in layout"));
    expect(layout()).toBe(1);
    expect(btn("Back to the built-in layout")).toBeTruthy();
    await click(btn("Publish"));
    expect(layout()).toBe(0);
    expect(btn("Publish").disabled).toBe(true);
  });
  it("keeps drafts of product pages apart, and records whole layouts for the history", async () => {
    await a.go("#/store/design?page=product");
    await click(btn("Add section")); await click(top().querySelector(".add-card"));
    expect(drafts()).toHaveLength(1);
    const key = drafts()[0]!;
    const picker = a.$(".pl-pick select"); const other = picker.options[1].value;
    picker.value = other; picker.dispatchEvent(new a.dom.window.Event("change", { bubbles: true })); await sleep(50); await a.settle();
    expect(drafts()).toEqual([key]);
    a.dom.window.localStorage.removeItem("shopiflare.design.v1");
    const list = a.$$(".sec-row").length;
    a.$(".swb").click(); await sleep(20);
    await click(btn("Publish"));
    const log = a.db.raw.prepare("SELECT diff_json AS d FROM audit_log WHERE action = 'product.page_layout'").get() as any;
    expect(JSON.parse(log.d).layout.sections).toHaveLength(list);
    expect(a.errors).toEqual([]);
  });
  it("shows what was just published, also when it is published before the preview has caught up", async () => {
    await a.go("#/store/design?page=everywhere");
    type(field("Text"), "First wording"); await preview("First wording"); await click(btn("Publish")); await sleep(700); await preview("First wording");
    type(field("Text"), "Second wording"); await click(btn("Publish")); // within the half second the preview waits
    await preview("Second wording");
  });
});
