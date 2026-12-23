import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, addOrder, bootAdmin, sleep } from "./dom-harness.ts";

let a: Admin;
beforeAll(async () => { a = await bootAdmin({ setup: (db) => { addOrder(db); addOrder(db, "ord_2", 1002); db.raw.exec("UPDATE brands SET moved_note = 1"); } }); }, 30_000);
afterAll(() => a.dom.window.close());
const btn = (label: string, root: any = a.$("#app")) => [...root.querySelectorAll("button")].find((b: any) => b.textContent.trim() === label || b.getAttribute("aria-label") === label) as any;
const click = async (el: any) => { el.click(); await sleep(40); await a.settle(); };
const key = (el: any, k: string) => el.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

describe("what moved", () => {
  it("is told once to somebody who used the old menu, and never again", async () => {
    expect(a.$(".moved").textContent).toContain("The menu has been rearranged");
    await click(btn("Got it"));
    await a.go("#/orders"); await a.go("#/");
    expect(a.$(".moved")).toBeNull();
    expect((a.db.raw.prepare("SELECT moved_note AS n FROM brands").get() as any).n).toBe(0); // the owner closed it: gone for everyone
  });
});

describe("fulfilment, one page", () => {
  it("gives a store that orders by hand a next step for every order", async () => {
    await a.go("#/orders/fulfilment");
    expect(a.$("main").textContent).toContain("Place the order");
    await click(a.$$(".fq-actions button")[0]);
    expect((a.db.raw.prepare("SELECT COUNT(*) AS n FROM orders WHERE fulfillment_status = 'ordered'").get() as any).n).toBe(1);
  });
  it("has the check-and-send lists in its own tabs when the supplier takes files, and old links land there", async () => {
    a.db.raw.exec("INSERT INTO suppliers (id, brand_id, name, kind, active) VALUES ('sup_f', 1, 'File supplier', 'dsers', 1)");
    await a.go("#/dsers?tab=orders");
    expect(a.dom.window.location.hash).toBe("#/orders/fulfilment");
    for (let i = 0; i < 40 && !a.$(".do-row"); i++) await sleep(30);
    expect(a.$("main").textContent).toContain("Supplier: File supplier");
    expect(a.$$(".do-row")).toHaveLength(1);
    expect(a.$$('[role="tablist"]')).toHaveLength(1);
    a.db.raw.exec("UPDATE orders SET fulfillment_status = 'exported' WHERE fulfillment_status = 'unfulfilled'");
    await a.go("#/orders/fulfilment/send?view=exported");
    expect(a.dom.window.location.hash).toBe("#/orders/fulfilment?tab=exported");
    for (let i = 0; i < 40 && !a.$(".do-row"); i++) await sleep(30);
    expect(a.$(".do-row").textContent).toContain("Sent to supplier");
    a.db.raw.exec("UPDATE suppliers SET active = 0 WHERE id = 'sup_f'"); // switched off: what was sent can still be taken back
    await a.go("#/orders"); await a.go("#/orders/fulfilment?tab=exported");
    for (let i = 0; i < 40 && !a.$(".do-row"); i++) await sleep(30);
    a.$(".do-row input").click(); await sleep(20);
    expect(btn("Undo send")).toBeTruthy();
    a.db.raw.exec("UPDATE suppliers SET active = 1 WHERE id = 'sup_f'");
    expect(a.errors).toEqual([]);
  });
});

describe("fulfilment, when something goes wrong", () => {
  const status = (id: string) => (a.db.raw.prepare("SELECT fulfillment_status AS s FROM orders WHERE id = ?").get(id) as any).s;
  it("shows an error, not the by-hand list, when it cannot tell what kind of store this is", async () => {
    a.db.raw.exec("UPDATE orders SET fulfillment_status = 'unfulfilled'");
    const real = (globalThis as any).fetch;
    (globalThis as any).fetch = (p: string, i: any) => (p.includes("/dsers/summary") ? Promise.resolve(new Response("{}", { status: 500 })) : real(p, i));
    await a.go("#/orders"); await a.go("#/orders/fulfilment");
    expect(btn("Mark as ordered")).toBeFalsy();
    expect(a.$(".errbox")).toBeTruthy();
    (globalThis as any).fetch = real;
  });
  it("finishes a send and keeps its result when the tab is changed half-way", async () => {
    await a.go("#/orders"); await a.go("#/orders/fulfilment");
    for (let i = 0; i < 40 && !a.$(".do-row"); i++) await sleep(30);
    a.$(".do-ck-all input").click(); await sleep(20);
    const real = (globalThis as any).fetch;
    const payload = { batchId: "b1", count: 2, fileBase: "import_orders", sheetName: "Orders", headers: ["A"], columns: ["A"], rows: [["1"]], warnings: [], skipped: [] };
    (globalThis as any).fetch = async (p: string, i: any) => {
      if (p.includes("/orders/check")) return Response.json({ checks: JSON.parse(i.body).orderIds.map((id: string) => ({ orderId: id, ref: id, customerName: "", country: "", itemCount: 1, status: "ok", issues: [], preview: null })) });
      if (p.includes("/orders/export")) { await sleep(150); a.db.raw.exec("UPDATE orders SET fulfillment_status = 'exported'"); return Response.json(payload); }
      return real(p, i);
    };
    const check = a.$$(".do-bar-host button").find((b) => b.textContent.startsWith("Check")); check.click(); await sleep(100); await a.settle();
    const send = a.$$(".do-bar-host button").find((b) => /^Send/.test(b.textContent));
    if (send && !send.disabled) {
      send.click(); await sleep(20);
      a.$$(".modal button").find((b) => /and download/.test(b.textContent)).click(); await sleep(20);
      a.$$('[role="tab"]').find((t) => t.textContent.startsWith("Sent to supplier")).click();
      await sleep(400); await a.settle();
      expect(a.$(".do-result").textContent).toContain("2 orders sent");
    }
    (globalThis as any).fetch = real;
    expect(send && !send.disabled).toBe(true);
  });
  it("says so when a send fails while another tab is open, and does not claim more than it knows", async () => {
    a.db.raw.exec("UPDATE orders SET fulfillment_status = 'unfulfilled'");
    await a.go("#/orders"); await a.go("#/orders/fulfilment");
    for (let i = 0; i < 40 && !a.$(".do-row"); i++) await sleep(30);
    a.$(".do-ck-all input").click(); await sleep(20);
    const real = (globalThis as any).fetch;
    (globalThis as any).fetch = async (p: string, i: any) => {
      if (p.includes("/orders/check")) return Response.json({ checks: JSON.parse(i.body).orderIds.map((id: string) => ({ orderId: id, ref: id, customerName: "", country: "", itemCount: 1, status: "ok", issues: [], preview: null })) });
      if (p.includes("/orders/export")) { await sleep(100); return new Response("{}", { status: 500 }); }
      return real(p, i);
    };
    a.$$(".do-bar-host button").find((b) => b.textContent.startsWith("Check")).click(); await sleep(100); await a.settle();
    a.$$(".do-bar-host button").find((b) => /^Send/.test(b.textContent)).click(); await sleep(20);
    a.$$(".modal button").find((b) => /and download/.test(b.textContent)).click(); await sleep(20);
    a.$$('[role="tab"]').find((t) => t.textContent.startsWith("Shipped")).click();
    await sleep(300); await a.settle();
    (globalThis as any).fetch = real;
    expect(a.$$(".toast").map((t) => t.textContent).join()).toContain("We could not confirm the send");
  });
  it("does not let a refunded order be marked as ordered after it was sent", async () => {
    a.db.raw.exec("UPDATE orders SET fulfillment_status = 'exported'; UPDATE orders SET payment_status = 'refunded' WHERE id = 'ord_2'");
    await a.go("#/orders"); await a.go("#/orders/fulfilment?tab=exported");
    for (let i = 0; i < 40 && !a.$(".do-row"); i++) await sleep(30);
    expect(a.$('.do-row[data-id="ord_2"]').textContent).toContain("Refunded: do not order it");
    a.$(".do-ck-all input").click(); await sleep(20);
    btn("Mark 2 as ordered").click(); await sleep(20);
    expect(a.$(".modal").textContent).toContain("Left out: 1 order");
    a.$$(".modal button").find((b) => b.textContent === "Mark as ordered").click(); await sleep(50); await a.settle();
    expect([status("ord_1"), status("ord_2")]).toEqual(["ordered", "exported"]);
    a.db.raw.exec("UPDATE orders SET payment_status = 'paid'");
  });
  it("does not offer to order something that was refunded", async () => {
    a.db.raw.exec("UPDATE suppliers SET active = 0; UPDATE orders SET fulfillment_status = 'unfulfilled'; UPDATE orders SET payment_status = 'refunded' WHERE id = 'ord_2'");
    await a.go("#/orders"); await a.go("#/orders/fulfilment");
    expect(a.$$(".fq-actions button")).toHaveLength(1);
    expect(a.$("main").textContent).toContain("Refunded: do not order it");
    expect(a.$(".fq-other").textContent).toContain("Left out: 1 refunded or disputed"); // nor puts it in the CSV
    expect(status("ord_2")).toBe("unfulfilled");
    await a.go("#/orders/ord_2");
    expect(a.$("main").textContent).toContain("Do not order this");
    await a.go("#/orders/ord_1"); // this store orders by hand: its order page says the same as Fulfilment
    expect(a.$(".od-act .b.p").textContent).toBe("Mark as ordered");
    a.db.raw.exec("UPDATE orders SET needs_review = 1 WHERE id = 'ord_1'");
    await a.go("#/orders"); await a.go("#/orders/ord_1");
    expect(a.$("main").textContent).not.toContain("Do not order this"); // held for a check, not refunded
    a.db.raw.exec("UPDATE orders SET needs_review = 0 WHERE id = 'ord_1'");
    a.db.raw.exec("UPDATE suppliers SET active = 1 WHERE id = 'sup_f'");
    await a.go("#/orders"); await a.go("#/orders/ord_1");
    expect(a.$(".od-act .b.p").textContent).toBe("Check and send to DSers");
  });
});

describe("the country list", () => {
  it("is one Tab stop, and the arrow keys move inside it", async () => {
    await a.go("#/settings/markets");
    const boxes = a.$$(".cl-list input");
    expect(boxes.length).toBeGreaterThan(50);
    expect(boxes.filter((b) => b.tabIndex === 0)).toHaveLength(1);
    const key = (k: string) => a.dom.window.document.activeElement!.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    boxes[0].focus(); key("ArrowDown");
    expect(a.dom.window.document.activeElement).toBe(boxes[1]);
    key("End");
    expect(a.dom.window.document.activeElement).toBe(boxes.at(-1));
    expect(boxes.filter((b) => b.tabIndex === 0)).toEqual([boxes.at(-1)]);
  });
});

describe("publishing a product", () => {
  it("has a Publish button in the message that says it is ready", async () => {
    const p = a.db.raw.prepare("SELECT id FROM products WHERE status = 'active' LIMIT 1").get() as any;
    a.db.raw.prepare("UPDATE products SET status = 'draft' WHERE id = ?").run(p.id);
    await a.go(`#/products/${p.id}`);
    const b = a.$$(".callout.ok button").find((x) => x.textContent === "Publish");
    expect(b).toBeTruthy();
    b.click(); await sleep(50); await a.settle();
    expect((a.db.raw.prepare("SELECT status AS s FROM products WHERE id = ?").get(p.id) as any).s).toBe("active");
  });
});

describe("saving a product", () => {
  it("saves once when Save and publish is pressed twice", async () => {
    const p = a.db.raw.prepare("SELECT id FROM products WHERE status = 'active' LIMIT 1").get() as any;
    a.db.raw.prepare("UPDATE products SET status = 'draft' WHERE id = ?").run(p.id);
    await a.go("#/products"); await a.go(`#/products/${p.id}`);
    const t = a.$$("main input").find((i) => i.closest(".fld")?.textContent.startsWith("Title"));
    t.value = "Edited title"; t.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); await sleep(20);
    const sent: string[] = []; const real = (globalThis as any).fetch;
    (globalThis as any).fetch = (u: string, i: any) => { if (i?.method && i.method !== "GET") sent.push(i.method); return real(u, i); };
    const find = () => a.$$(".callout.ok button").find((x) => x.textContent === "Save and publish");
    find().click(); find()?.click(); await sleep(150); await a.settle();
    (globalThis as any).fetch = real;
    expect(sent).toEqual(["PATCH", "POST"]);
  });
});

describe("saved views", () => {
  it("keeps the filters under a name and brings them back", async () => {
    await a.go("#/orders?payment=paid&country=US");
    await click(btn("Save this view"));
    const dlg = a.$(".modal"); dlg.querySelector("input").value = "Paid in the US";
    await click(btn("Save view", dlg));
    await a.go("#/orders");
    const link = a.$$(".view a").find((x) => x.textContent === "Paid in the US");
    expect(link.getAttribute("aria-current")).toBeNull();
    await a.go(link.getAttribute("href"));
    expect(a.$('[aria-label="Filter by country"]').value).toBe("US");
    expect(a.$(".view a").getAttribute("aria-current")).toBe("true");
    await click(btn("Remove the view Paid in the US"));
    expect(a.$(".view")).toBeNull();
  });
});

describe("keyboard shortcuts", () => {
  it("lists them with ?, but not while typing", async () => {
    key(a.$('[type="search"]'), "?"); expect(a.$(".modal")).toBeNull();
    key(a.$("main"), "?"); expect(a.$(".modal").textContent).toContain("Keyboard shortcuts");
    key(a.dom.window.document, "Escape"); await sleep(20); expect(a.$(".modal")).toBeNull();
  });
});

describe("links inside the admin", () => {
  it("use the new addresses, so nothing is one redirect away", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL("../public/js/", import.meta.url);
    const old = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".js") && f !== "registry.js").flatMap((f) => (readFileSync(new URL(f, dir), "utf8").match(/["`]#?\/(dsers|fulfilment|pricing|content|inbox|audit|categories|media|setup)(\?|\/|"|`)[^"`]*/g) ?? []).filter((m) => !/^["`]\/media\//.test(m)).map((m) => `${f}: ${m}`));
    expect(old).toEqual([]);
  });
});
