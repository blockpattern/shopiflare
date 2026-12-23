import { expect, it, vi } from "vitest";
import { backupHour, sha256 } from "../src/services/backup-store.ts";
// @ts-expect-error plain JS module
import { groupLines } from "../admin/public/js/screens/backups-model.js";
import { type Shop, dump, shop } from "./restore-harness.ts";

// Restoring next to money and stock: what must follow an order that comes back, and what must stay.

const one = (h: Shop, q: string): any => h.rows(q)[0];
const TABLES = ["orders", "order_items", "gift_cards", "gift_card_entries", "discount_codes", "discount_uses", "product_variants", "products"];
const group = (job: any, id: string): any => job.preview.groups.find((g: any) => g.id === id);
const undo = (h: Shop, id: string): Promise<any> => h.api("POST", `restores/${id}/undo`, {});
function base(): { h: Shop; x: (s: string) => void } {
  const h = shop();
  const x = (s: string): void => h.db.raw.exec(s);
  x(`INSERT INTO products (id,slug,title,description_html,status) VALUES ('p','p','Lamp','','active');
    INSERT INTO product_variants (id,product_id,sku,title,base_price_usd_minor,stock_count,in_stock) VALUES ('a','p','A','Red',1,5,1);
    INSERT INTO variant_prices (variant_id,currency,amount_minor) VALUES ('a','AUD',1000)`);
  return { h, x };
}

/** An order of 2 lamps, paid with 60 of a gift card and a code; backed up; then the database goes back to before it. */
async function timeTravel(balanceNow = 100): Promise<{ h: Shop; x: (s: string) => void; id: string; order: string }> {
  const { h, x } = base();
  const order = await h.makeOrder("cs_new");
  x(`INSERT INTO gift_cards (id,code,last4,currency,initial_minor,balance_minor,created_by) VALUES ('g1','C1','0001','AUD',100,40,'x');
    INSERT INTO gift_card_entries (id,card_id,kind,amount_minor,balance_minor,actor) VALUES ('e1','g1','issued',100,100,'x');
    INSERT INTO gift_card_entries (id,card_id,kind,amount_minor,balance_minor,actor,order_id) VALUES ('e2','g1','used',-60,40,'x','${order}');
    INSERT INTO discount_codes (id,code,kind,percent_bp,uses,created_by) VALUES ('d','TEN','percent',1000,1,'x');
    INSERT INTO discount_uses (id,code_id,code,checkout_id,state,currency,amount_minor,expires_at,order_id) VALUES ('u1','d','TEN','co','used','AUD',10,0,'${order}');
    UPDATE orders SET gift_card_minor=60; UPDATE product_variants SET stock_count=3 WHERE id='a'; UPDATE order_items SET variant_id='a', product_id='p', stock_taken=2`);
  const id = await h.backup();
  x(`DELETE FROM gift_card_entries WHERE id='e2'; UPDATE gift_cards SET balance_minor=${balanceNow}; DELETE FROM discount_uses; UPDATE discount_codes SET uses=0;
    UPDATE product_variants SET stock_count=5 WHERE id='a'; DELETE FROM order_events; DELETE FROM order_items; DELETE FROM orders; DELETE FROM daily_stats`);
  return { h, x, id, order };
}

it("an order that comes back takes its money from the gift card again, counts as a use of its code, and asks for a stock count", async () => {
  const { h, id, order } = await timeTravel();
  const before = dump(h.db, TABLES);
  const job = await h.open(id);
  const lines = groupLines(group(job, "orders"), job.preview).join(" ");
  expect(lines).toMatch(/1 order that is missing now comes back.*comes off that card again.*Count your stock again/);
  const done = await h.apply(job.id, ["orders"]);
  expect(one(h, "SELECT balance_minor AS b FROM gift_cards").b).toBe(40);
  expect(one(h, "SELECT amount_minor AS a, balance_minor AS b, order_id AS o FROM gift_card_entries WHERE id = 'e2'")).toEqual({ a: -60, b: 40, o: order });
  expect(one(h, "SELECT uses FROM discount_codes").uses).toBe(1);
  expect(one(h, "SELECT needs_review AS n FROM orders").n).toBe(0);
  expect(done.after.countAgain).toEqual([{ name: "Lamp (Red)", sold: 2 }]);
  // The count did not see the sale, so cancelling cannot put anything back on it.
  await h.json("POST", `/api/admin/orders/${order}/transition`, { body: { to: "cancelled", restock: true } });
  expect(one(h, "SELECT stock_count AS c FROM product_variants WHERE id = 'a'").c).toBe(5);
  h.db.raw.exec("UPDATE orders SET updated_at = '2020-01-01 00:00:00'; DELETE FROM order_events WHERE created_at > datetime('now', '-1 hour')");
  await undo(h, job.id);
  expect(dump(h.db, TABLES)).toEqual(before);
});

it("when less is left on the card it takes what there is, and holds the order for review; entries since stay right after undo", async () => {
  const { h, x, id } = await timeTravel(25);
  const before = dump(h.db, TABLES);
  const job = await h.open(id);
  await h.apply(job.id, ["orders"]);
  expect(one(h, "SELECT balance_minor AS b FROM gift_cards").b).toBe(0);
  expect(one(h, "SELECT amount_minor AS a, balance_minor AS b, reason FROM gift_card_entries WHERE id = 'e2'")).toEqual({ a: -25, b: 0, reason: expect.stringMatching(/Less was left/) });
  expect(one(h, "SELECT needs_review AS n, note FROM orders")).toEqual({ n: 1, note: expect.stringMatching(/less left than this order used/) });
  x("UPDATE gift_cards SET balance_minor=30; INSERT INTO gift_card_entries (id,card_id,kind,amount_minor,balance_minor,actor) VALUES ('e9','g1','adjust',30,30,'x')");
  await undo(h, job.id);
  expect(one(h, "SELECT balance_minor AS b FROM gift_cards").b).toBe(55);
  expect(one(h, "SELECT balance_minor AS b FROM gift_card_entries WHERE id='e9'").b).toBe(55);
  x("DELETE FROM gift_card_entries WHERE id='e9'; UPDATE gift_cards SET balance_minor=25");
  expect(dump(h.db, TABLES)).toEqual(before);
});

it("a refund onto the card and several orders come back in order; an order that was worked on keeps its entries when undone", async () => {
  const { h, x, id, order } = await timeTravel(100);
  void id;
  const second = await h.makeOrder("cs_two");
  x(`INSERT INTO gift_card_entries (id,card_id,kind,amount_minor,balance_minor,actor,order_id,created_at) VALUES ('f1','g1','used',-70,30,'x','${second}','2026-01-01 00:00:00'),('f2','g1','refund',20,50,'x','${second}','2026-01-02 00:00:00')`);
  const both = await h.backup();
  x("DELETE FROM gift_card_entries WHERE id IN ('f1','f2'); DELETE FROM order_events; DELETE FROM order_items; DELETE FROM orders; UPDATE gift_cards SET balance_minor=60");
  const job = await h.open(both);
  await h.apply(job.id, ["orders"]);
  expect(h.rows("SELECT id, amount_minor AS a, balance_minor AS b FROM gift_card_entries WHERE order_id IS NOT NULL ORDER BY rowid")).toEqual([{ id: "f2", a: 20, b: 80 }, { id: "f1", a: -70, b: 10 }]);
  // 70 is more than the 60 on the card, but 20 of it was given back: nothing is short.
  expect(one(h, "SELECT SUM(needs_review) AS n FROM orders").n).toBe(0);
  expect(one(h, "SELECT balance_minor AS b FROM gift_cards").b).toBe(10);
  x("UPDATE orders SET updated_at = datetime('now', '+1 minute')");
  await undo(h, job.id);
  expect(one(h, "SELECT balance_minor AS b FROM gift_cards").b).toBe(10);
  expect(h.db.count("gift_card_entries")).toBe(3);
  expect(order).not.toBe(second);
});

it("a use is counted once, also when the code came back in a restore of its own", async () => {
  const { h, x, id } = await timeTravel();
  x("DELETE FROM discount_codes");
  await h.apply((await h.open(id)).id, ["products"]);
  expect(one(h, "SELECT uses FROM discount_codes").uses).toBe(1);
  await h.apply((await h.open(id)).id, ["orders"]);
  expect(one(h, "SELECT uses FROM discount_codes").uses).toBe(1);
});

it("a code that is off stays off; undo switches on only what the restore switched off", async () => {
  const { h, x } = base();
  x("INSERT INTO discount_codes (id,code,kind,percent_bp,active,created_by) VALUES ('d','LEAK','percent',9000,1,'x'),('off','OFF','percent',100,0,'x')");
  const id = await h.backup();
  x("UPDATE discount_codes SET active=0, percent_bp=50 WHERE id='d'; UPDATE discount_codes SET active=1 WHERE id='off'; INSERT INTO discount_codes (id,code,kind,percent_bp,created_by,updated_at) VALUES ('n','NEW','percent',5,'x','2020-01-01 00:00:00'),('m','MINE','percent',5,'x','2020-01-01 00:00:00')");
  const job = await h.open(id);
  expect(groupLines(group(job, "products"), job.preview)).toEqual(["2 discount codes change.", "2 discount codes added since then will be switched off (MINE, NEW)."]);
  await h.apply(job.id, ["products"]);
  expect(h.rows("SELECT id, active, percent_bp AS p FROM discount_codes ORDER BY id")).toEqual([{ id: "d", active: 0, p: 9000 }, { id: "m", active: 0, p: 5 }, { id: "n", active: 0, p: 5 }, { id: "off", active: 0, p: 100 }]);
  x("UPDATE discount_codes SET updated_at = datetime('now', '+1 minute') WHERE id = 'm'"); // the owner switched it off as well
  await undo(h, job.id);
  expect(h.rows("SELECT id, active FROM discount_codes ORDER BY id")).toEqual([{ id: "d", active: 0 }, { id: "m", active: 0 }, { id: "n", active: 1 }, { id: "off", active: 1 }]);
});

it("counts stay, and what can be bought follows them", async () => {
  const { h, x } = base();
  x("INSERT INTO product_variants (id,product_id,sku,title,base_price_usd_minor,stock_count,in_stock) VALUES ('b','p','B','B',1,NULL,1),('c','p','C','C',1,0,0)");
  const id = await h.backup();
  x("UPDATE product_variants SET stock_count=0,in_stock=0 WHERE id='a'; UPDATE product_variants SET in_stock=0 WHERE id='b'; UPDATE product_variants SET stock_count=NULL,in_stock=1 WHERE id='c'");
  const job = await h.open(id);
  expect(groupLines(group(job, "products"), job.preview)).toEqual(["1 variant changes.", "1 variant goes from sold out to in stock."]);
  await h.apply(job.id, ["products"]);
  expect(h.rows("SELECT id, stock_count AS c, in_stock AS i FROM product_variants WHERE product_id='p' ORDER BY id")).toEqual([{ id: "a", c: 0, i: 0 }, { id: "b", c: null, i: 1 }, { id: "c", c: null, i: 1 }]);
});

it("a newer variant that was ordered is sold out, count and all; undo gives the count back with what came since", async () => {
  const { h, x } = base();
  const id = await h.backup();
  x("INSERT INTO product_variants (id,product_id,sku,title,base_price_usd_minor,stock_count,in_stock,stock_backorder) VALUES ('n','p','N','N',1,7,1,1),('m','p','M','M',1,NULL,1,0)");
  const [o, o2] = [await h.makeOrder("cs_1"), await h.makeOrder("cs_2")];
  x(`UPDATE order_items SET variant_id='n', product_id='p', stock_taken=1 WHERE order_id='${o}'; UPDATE order_items SET variant_id='m', product_id='p' WHERE order_id='${o2}'`);
  const was = dump(h.db, TABLES);
  const job = await h.open(id);
  await h.apply(job.id, ["products"]);
  const stock = () => h.rows("SELECT id, stock_count AS c, in_stock AS i, stock_backorder AS b FROM product_variants WHERE id IN ('m','n') ORDER BY id");
  expect(stock()).toEqual([{ id: "m", c: null, i: 0, b: 0 }, { id: "n", c: 0, i: 0, b: 0 }]);
  expect(one(h, "SELECT delta, count_after AS c FROM stock_changes WHERE variant_id='n' ORDER BY seq DESC LIMIT 1")).toEqual({ delta: -7, c: 0 });
  await undo(h, job.id);
  expect(dump(h.db, TABLES)).toEqual(was);
  const again = await h.open(id);
  await h.apply(again.id, ["products"]);
  await h.json("POST", `/api/admin/orders/${o}/transition`, { body: { to: "cancelled", restock: true } });
  await undo(h, again.id);
  expect(stock()[1]).toEqual({ id: "n", c: 8, i: 1, b: 1 });
  expect(one(h, "SELECT count_after AS c FROM stock_changes WHERE variant_id='n' ORDER BY seq DESC LIMIT 1").c).toBe(8);
});

it("a product that becomes a file is not counted and never sold out; undo counts it again", async () => {
  const { h, x } = base();
  x("UPDATE products SET requires_shipping=0 WHERE id='p'; UPDATE product_variants SET stock_count=NULL WHERE id='a'; INSERT INTO product_files (id,product_id,name,size_bytes,r2_key,state,created_by) VALUES ('f1','p','a.pdf',1,'files/x/y','ready','x')");
  const id = await h.backup();
  for (const n of [0, 4]) {
    x(`UPDATE products SET requires_shipping=1 WHERE id='p'; UPDATE product_variants SET stock_count=${n}, in_stock=${n ? 1 : 0} WHERE id='a'`);
    const was = dump(h.db, TABLES);
    const job = await h.open(id);
    await h.apply(job.id, ["products"]);
    expect(one(h, "SELECT p.status, v.stock_count AS c, v.in_stock AS i FROM products p JOIN product_variants v ON v.product_id=p.id WHERE p.id='p'")).toEqual({ status: "active", c: null, i: 1 });
    await undo(h, job.id);
    expect(dump(h.db, TABLES)).toEqual(was);
  }
});

it("stock by hand: a file's count can be cleared, going digital puts it in stock, and nothing goes below zero", async () => {
  const { h, x } = base();
  const stock = () => one(h, "SELECT stock_count AS c, in_stock AS i FROM product_variants WHERE id='a'");
  const save = (item: object) => h.json("POST", "/api/admin/inventory", { body: { items: [{ variantId: "a", ...item }] } });
  expect((await save({ add: -6 })).body.error).toBe("below_zero");
  expect((await save({ add: -5 })).status).toBe(200);
  expect(stock()).toEqual({ c: 0, i: 0 });
  expect((await h.json("PATCH", "/api/admin/products/p", { body: { requiresShipping: false } })).status).toBe(200);
  expect(stock()).toEqual({ c: null, i: 1 });
  for (const clear of [() => save({ stockCount: null }), () => h.json("PATCH", "/api/admin/variants/a", { body: { stockCount: null } })]) {
    x("UPDATE product_variants SET stock_count=0, in_stock=0 WHERE id='a'");
    expect((await clear()).status).toBe(200);
    expect(stock()).toEqual({ c: null, i: 1 });
  }
  expect((await save({ stockCount: 3 })).body.error).toBe("digital_not_counted");
});

it("the preview says which gift cards come back and which orders the backup knows more about", async () => {
  const { h, x } = base();
  const o = await h.makeOrder("cs_1");
  await h.makeOrder("cs_2");
  x(`INSERT INTO gift_cards (id,code,last4,currency,initial_minor,balance_minor,created_by) VALUES ('g1','C1','0001','AUD',10000,15000,'x'),('g2','C2','0002','AUD',100,50,'x'),('g3','C3','0003','JPY',700,700,'x');
    UPDATE orders SET refunded_minor=500, payment_status='partially_refunded' WHERE id='${o}'`);
  const id = await h.backup();
  x(`DELETE FROM gift_cards; UPDATE orders SET refunded_minor=0, payment_status='paid', fulfillment_status='shipped', updated_at=datetime('now','+1 minute') WHERE id='${o}'; UPDATE orders SET fulfillment_status='shipped', updated_at=datetime('now','+1 minute') WHERE id<>'${o}'`);
  const job = await h.open(id);
  const number = one(h, `SELECT number AS n FROM orders WHERE id='${o}'`).n;
  expect(groupLines(group(job, "orders"), job.preview)).toEqual([
    "2 gift cards missing now come back, with A$150.50 on them.", "1 gift card missing now comes back, with ¥700 on it.",
    `1 order is different in the backup (${number}). It is not changed. Check it before you send or refund.`,
  ]);
});

it("undo keeps a card that a checkout is using", async () => {
  const { h, x } = base();
  x("INSERT INTO gift_cards (id,code,last4,currency,initial_minor,balance_minor,created_by) VALUES ('g1','C1','0001','AUD',100,100,'x'),('g2','C2','0002','AUD',100,100,'x')");
  const id = await h.backup();
  x("DELETE FROM gift_cards");
  const job = await h.open(id);
  await h.apply(job.id, ["orders"]);
  x("INSERT INTO gift_card_holds (id,card_id,checkout_id,currency,amount_minor,expires_at) VALUES ('h','g1','co','AUD',100,99999999999)");
  await undo(h, job.id);
  expect(h.rows("SELECT id FROM gift_cards")).toEqual([{ id: "g1" }]);
});

it("a code of a kind that does not exist is left out of a file, and the rest works", async () => {
  const { h, x } = base();
  x("INSERT INTO discount_codes (id,code,kind,percent_bp,created_by) VALUES ('d','A','percent',9000,'x'),('d2','B','percent',9000,'x'),('d3','C','percent',9000,'x')");
  const lines = h.file(await h.backup());
  const m = JSON.parse(lines[0]!);
  const i = m.parts.findIndex((p: any) => p.table === "discount_codes");
  const part = JSON.parse(lines[i + 1]!);
  part.rows[0][part.columns.indexOf("kind")] = "nope";
  part.rows[1][part.columns.indexOf("scope")] = "nope";
  lines[i + 1] = JSON.stringify(part);
  m.parts[i].sha256 = await sha256(lines[i + 1]!);
  lines[0] = JSON.stringify(m);
  x("DELETE FROM discount_codes");
  const job = await h.openFile(lines);
  expect(job.preview.dropped).toBe(2);
  await h.apply(job.id, ["products"]);
  expect(h.rows("SELECT id FROM discount_codes")).toEqual([{ id: "d3" }]);
});

it("an unfinished weekly backup can be deleted or given up, and the next one starts from the beginning", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { h, x } = base();
  x("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<3500) INSERT INTO contact_messages (id,name,email,topic,message) SELECT 'm'||i,'n','e@x.co','other','hi' FROM n");
  await h.api("PUT", "settings", { weekly: true, keep: 2 });
  const hour = (d: number) => backupHour(h.env, async () => [], Date.parse("2026-12-01T03:17:00Z") + d * 3_600_000);
  const items = async (): Promise<any[]> => (await h.api("GET", "stored")).items;
  await hour(0);
  expect(await items()).toMatchObject([{ kind: "auto", complete: false, running: true }]);
  await h.api("DELETE", `stored/${(await items())[0].id}`);
  expect(await items()).toEqual([]);
  for (let d = 1; d < 5; d++) await hour(d);
  expect(await items()).toMatchObject([{ kind: "auto", complete: true }]);
  // Switched off halfway: nothing is left, and switching on again starts anew.
  await hour(24 * 7 + 5);
  expect(await items()).toHaveLength(2);
  await h.api("PUT", "settings", { weekly: false, keep: 2 });
  expect(await items()).toHaveLength(1);
  await h.api("PUT", "settings", { weekly: true, keep: 2 });
  await hour(24 * 7 + 6);
  const first = (await items()).find((b) => b.running).id;
  // The same step fails three times: the next hour begins again.
  const put = h.r2.put;
  h.r2.put = () => { throw new Error("no"); };
  for (let d = 7; d < 10; d++) await hour(24 * 7 + d);
  h.r2.put = put;
  await hour(24 * 7 + 10);
  expect((await items()).find((b) => b.running).id).not.toBe(first);
  // No cron for two days: likewise.
  const second = (await items()).find((b) => b.running).id;
  await hour(24 * 9 + 11);
  expect((await items()).find((b) => b.running).id).not.toBe(second);
  for (let d = 12; d < 16; d++) await hour(24 * 9 + d);
  expect((await items()).filter((b) => b.complete)).toHaveLength(2);
  expect((await items()).filter((b) => !b.complete)).toHaveLength(0);
});
