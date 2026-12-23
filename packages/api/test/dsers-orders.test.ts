import { beforeEach, describe, expect, it } from "vitest";
import { ORDER_COL, ORDER_HEADERS } from "../src/dsers/templates.ts";
import { checkOrders, exportOrders, getBatchFile, listBatches, markOrdered, orderSummary, releaseOrders } from "../src/dsers/orders.ts";
import { editOrderShipping } from "../src/services/orders-admin.ts";
import { addItem, counted, events, harness, type Harness, mk, ready, sent, status } from "./dsers-orders-helpers.ts";

let h: Harness;
beforeEach(() => {
  h = harness();
});
const check = async (id: string) => (await checkOrders(h.env, [id])).checks[0]!;
const codes = (c: { issues: { code: string }[] }) => c.issues.map((i) => i.code);
const issueOf = (c: { issues: { code: string; field?: string }[] }, code: string) => c.issues.find((i) => i.code === code);

describe("checkOrders: every issue code", () => {
  it("a complete order is ok and previews the exact first row", async () => {
    const id = await ready(h, "cs_ok", { customer_name: "Bea Buyer", ship_line1: "1 Test St", ship_postal_code: "2000", created_at: "2026-12-10 23:30:00" });
    const c = await check(id);
    expect(c.status).toBe("ok");
    expect(c.ref).toBe("RM-1001");
    expect(c.country).toBe("Australia");
    expect(c.itemCount).toBe(1);
    expect(c.issues.every((i) => i.severity === "info")).toBe(true);
    expect(c.preview).toHaveLength(ORDER_HEADERS.length);
    const p = c.preview!;
    expect(p[ORDER_COL.orderNumber]).toBe("RM-1001");
    expect(p[ORDER_COL.date]).toBe("2026-12-10");
    expect(p[ORDER_COL.country]).toBe("Australia");
    expect(p[ORDER_COL.productId]).toBe("go-max"); // slug: never sent with an id of its own
    expect(p[ORDER_COL.sku]).toBe("RM-GO-MAX");
    expect(p[ORDER_COL.count]).toBe("1");
    expect(p[ORDER_COL.memo]).toBe("");
    expect(p[ORDER_COL.contact]).toBe("Bea Buyer");
    expect(p[ORDER_COL.mobile]).toBe("+61400000000");
    expect(p[ORDER_COL.address]).toBe("1 Test St");
    expect(p[ORDER_COL.address2]).toBe("Unit 2");
    expect(p[ORDER_COL.province]).toBe("New South Wales");
    expect(p[ORDER_COL.city]).toBe("Sydney");
    expect(p[ORDER_COL.zip]).toBe("2000");
    expect(p.slice(ORDER_COL.zip + 1).every((x) => x === "")).toBe(true);
  });

  it("uses the frozen DSers product id instead of the slug", async () => {
    sent(h, "var_go_max", { productId: "go-max-v1" });
    const id = await mk(h, "cs_a", { ship_state: "NSW" });
    expect((await check(id)).preview![ORDER_COL.productId]).toBe("go-max-v1");
  });

  it("not_unfulfilled: block, for every other status and for refunded orders", async () => {
    const id = await ready(h, "cs_a");
    for (const s of ["exported", "ordered", "shipped", "delivered", "cancelled"]) {
      h.db.raw.prepare("UPDATE orders SET fulfillment_status = ? WHERE id = ?").run(s, id);
      const c = await check(id);
      expect(c.status).toBe("blocked");
      expect(issueOf(c, "not_unfulfilled")?.message).toContain(s);
    }
    h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'unfulfilled', payment_status = 'refunded' WHERE id = ?").run(id);
    expect(codes(await check(id))).toContain("not_unfulfilled");
  });

  it("an unknown id is blocked, not dropped", async () => {
    const c = await check("nope");
    expect(c).toMatchObject({ orderId: "nope", status: "blocked", preview: null });
    expect(issueOf(c, "not_unfulfilled")?.message).toBe("Order not found.");
  });

  it("needs_review: block", async () => {
    const id = await ready(h, "cs_a", { needs_review: 1 });
    const c = await check(id);
    expect(c.status).toBe("blocked");
    expect(issueOf(c, "needs_review")?.severity).toBe("block");
  });

  it("no_items: block", async () => {
    const id = await ready(h, "cs_a");
    h.db.raw.prepare("DELETE FROM order_items WHERE order_id = ?").run(id);
    const c = await check(id);
    expect(c).toMatchObject({ status: "blocked", itemCount: 0, preview: null });
    expect(issueOf(c, "no_items")?.severity).toBe("block");
  });

  it("no_phone: block when empty or without digits", async () => {
    for (const phone of [null, "", "  ", "n/a"]) {
      const id = await mk(h, `cs_${String(phone)}`, { customer_phone: phone, ship_state: "NSW" });
      const c = await check(id);
      expect(issueOf(c, "no_phone")).toMatchObject({ severity: "block", field: "phone" });
    }
  });

  it("phone_cleaned: info for separators (with willSend), warn when something was lost", async () => {
    const a = await check(await mk(h, "cs_a", { customer_phone: "+61 400 000-000", ship_state: "NSW" }));
    expect(issueOf(a, "phone_cleaned")).toMatchObject({ severity: "info", field: "phone", willSend: "+61400000000" });
    const b = await check(await mk(h, "cs_b", { customer_phone: "+61 400 000 000 ext 5", ship_state: "NSW" }));
    expect(issueOf(b, "phone_cleaned")).toMatchObject({ severity: "warn", willSend: "+61400000000" });
    expect(b.status).toBe("warning");
    const c = await check(await mk(h, "cs_c", { customer_phone: "0061 400 000 000", ship_state: "NSW" }));
    expect(issueOf(c, "phone_cleaned")?.willSend).toBe("+61400000000");
  });

  it("no_country and country_not_recognised: block", async () => {
    const a = await check(await mk(h, "cs_a", { ship_country: "", ship_state: "NSW" }));
    expect(issueOf(a, "no_country")).toMatchObject({ severity: "block", field: "country" });
    const b = await check(await mk(h, "cs_b", { ship_country: "XX", ship_state: "NSW" }));
    expect(issueOf(b, "country_not_recognised")).toMatchObject({ severity: "block", field: "country" });
    expect(b.country).toBe("XX");
    const c = await check(await mk(h, "cs_c", { ship_country: "Australia", ship_state: "NSW" }));
    expect(codes(c)).toContain("country_not_recognised");
  });

  it("no_province: block where we hold a table, warn elsewhere", async () => {
    for (const country of ["AU", "US", "CA"]) {
      const c = await check(await mk(h, `cs_${country}`, { ship_country: country, ship_state: null }));
      expect(issueOf(c, "no_province")).toMatchObject({ severity: "block", field: "state" });
    }
    const nz = await check(await mk(h, "cs_nz", { ship_country: "NZ", ship_state: null }));
    expect(issueOf(nz, "no_province")).toMatchObject({ severity: "warn", field: "state" });
    expect(nz.status).toBe("warning");
    expect(nz.preview![ORDER_COL.province]).toBe("");
  });

  it("province_expanded: info with the full name in willSend, per country", async () => {
    const cases: [string, string, string][] = [["AU", "nsw", "New South Wales"], ["US", "CA", "California"], ["CA", "ON", "Ontario"]];
    for (const [country, state, full] of cases) {
      const c = await check(await mk(h, `cs_${country}`, { ship_country: country, ship_state: state }));
      expect(issueOf(c, "province_expanded")).toMatchObject({ severity: "info", field: "state", willSend: full });
      expect(c.preview![ORDER_COL.province]).toBe(full);
    }
    const already = await check(await mk(h, "cs_full", { ship_state: "New South Wales" }));
    expect(codes(already)).not.toContain("province_expanded");
    const nz = await check(await mk(h, "cs_nz", { ship_country: "NZ", ship_state: "Auckland" }));
    expect(codes(nz)).not.toContain("province_expanded");
    expect(nz.country).toBe("New Zealand");
  });

  it("no_postcode: block when blank or unusable", async () => {
    for (const z of ["", "  ", "#!"]) {
      const c = await check(await mk(h, `cs_${z.length}${z}`, { ship_postal_code: z, ship_state: "NSW" }));
      expect(issueOf(c, "no_postcode")).toMatchObject({ severity: "block", field: "postalCode" });
    }
  });

  it("no_address: block for a blank street or city, and for text with nothing DSers can take", async () => {
    const a = await check(await mk(h, "cs_a", { ship_line1: "", ship_state: "NSW" }));
    expect(issueOf(a, "no_address")).toMatchObject({ severity: "block", field: "line1" });
    const b = await check(await mk(h, "cs_b", { ship_city: " ", ship_state: "NSW" }));
    expect(issueOf(b, "no_address")).toMatchObject({ severity: "block", field: "city" });
    const c = await check(await mk(h, "cs_c", { ship_line1: "東京都千代田区", ship_state: "NSW" }));
    expect(issueOf(c, "no_address")?.message).toContain("non-Latin");
  });

  it("address2_placeholder: info, sends the placeholder", async () => {
    const c = await check(await mk(h, "cs_a", { ship_line2: null, ship_state: "NSW" }));
    expect(issueOf(c, "address2_placeholder")).toMatchObject({ severity: "info", field: "line2", willSend: "-" });
    expect(c.preview![ORDER_COL.address2]).toBe("-");
  });

  it("text_cleaned: one issue per field, with the cleaned value", async () => {
    const id = await mk(h, "cs_a", {
      ship_line1: "5/12 O'Brien St #4", ship_line2: "Café & Bar", ship_city: "Zürich", ship_state: "NSW", ship_postal_code: "k1a 0b1", customer_name: "José Núñez",
    });
    const c = await check(id);
    const cleaned = c.issues.filter((i) => i.code === "text_cleaned");
    const by = Object.fromEntries(cleaned.map((i) => [i.field ?? "name", i]));
    expect(by["line1"]).toMatchObject({ severity: "warn", willSend: "5/12 OBrien St 4" });
    expect(by["line2"]).toMatchObject({ severity: "info", willSend: "Cafe and Bar" });
    expect(by["city"]).toMatchObject({ severity: "info", willSend: "Zurich" });
    expect(by["postalCode"]).toMatchObject({ severity: "info", willSend: "K1A 0B1" });
    expect(by["name"]).toMatchObject({ severity: "info", willSend: "Jose Nunez" });
    expect(c.status).toBe("warning");
    expect(c.preview![ORDER_COL.address]).toBe("5/12 OBrien St 4");
    expect(c.preview![ORDER_COL.contact]).toBe("Jose Nunez");
  });

  it("item_not_in_dsers: warn, both when the source was never sent and when there is no DSers source", async () => {
    const a = await check(await mk(h, "cs_a", { ship_state: "NSW" }));
    expect(issueOf(a, "item_not_in_dsers")).toMatchObject({ severity: "warn" });
    expect(a.status).toBe("warning");
    expect(a.preview).not.toBeNull(); // the row can still be exported
    h.db.raw.prepare("DELETE FROM variant_sources WHERE variant_id = 'var_go_max'").run();
    const b = await check(await mk(h, "cs_b", { ship_state: "NSW" }));
    expect(issueOf(b, "item_not_in_dsers")?.message).toContain("no DSers supplier source");
  });

  it("item_not_mapped: warn when sent but not mapped", async () => {
    sent(h, "var_go_max", { mapped: false });
    const c = await check(await mk(h, "cs_a", { ship_state: "NSW" }));
    expect(issueOf(c, "item_not_mapped")).toMatchObject({ severity: "warn" });
    expect(codes(c)).not.toContain("item_not_in_dsers");
  });

  it("item_sku_changed: warn, and the file carries the CURRENT sku", async () => {
    const id = await ready(h, "cs_a");
    h.db.raw.prepare("UPDATE order_items SET sku = 'OLD-SKU' WHERE order_id = ?").run(id);
    const c = await check(id);
    const i = issueOf(c, "item_sku_changed")!;
    expect(i.severity).toBe("warn");
    expect(i.message).toContain("OLD-SKU");
    expect(i.message).toContain("CURRENT SKU (RM-GO-MAX)");
    expect(c.preview![ORDER_COL.sku]).toBe("RM-GO-MAX");
  });

  it("item_no_supplier_sku: info only", async () => {
    sent(h, "var_go_max", { mapped: true, supplierSku: null });
    const c = await check(await mk(h, "cs_a", { ship_state: "NSW", ship_line2: "x" }));
    expect(issueOf(c, "item_no_supplier_sku")?.severity).toBe("info");
    expect(c.status).toBe("ok");
  });

  it("variant_missing: block", async () => {
    const id = await ready(h, "cs_a");
    h.db.raw.prepare("UPDATE order_items SET variant_id = 'var_deleted' WHERE order_id = ?").run(id);
    const c = await check(id);
    expect(c.status).toBe("blocked");
    expect(issueOf(c, "variant_missing")?.severity).toBe("block");
    expect(c.preview).toBeNull();
  });

  it("issues come blocks first, then warnings, then info", async () => {
    const c = await check(await mk(h, "cs_a", { customer_phone: null, ship_line2: null }));
    const order = c.issues.map((i) => i.severity);
    expect(order).toEqual([...order].sort((a, b) => ["block", "warn", "info"].indexOf(a) - ["block", "warn", "info"].indexOf(b)));
  });

  it("uses a fixed number of queries and accepts at most 90 ids", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) ids.push(await mk(h, `cs_${i}`, { ship_state: "NSW" }));
    const { value, queries } = await counted(h, () => checkOrders(h.env, ids));
    expect(value.checks).toHaveLength(30);
    expect(queries).toBe(2);
    await expect(checkOrders(h.env, Array.from({ length: 91 }, (_, i) => `x${i}`))).rejects.toThrow();
    await expect(checkOrders(h.env, [])).rejects.toThrow();
    expect((await checkOrders(h.env, Array.from({ length: 90 }, (_, i) => `x${i}`))).checks).toHaveLength(90);
  });

  it("a duplicate id is checked once", async () => {
    const id = await mk(h, "cs_a", { ship_state: "NSW" });
    expect((await checkOrders(h.env, [id, id])).checks).toHaveLength(1);
  });
});

describe("exportOrders", () => {
  it("builds rows in the real DSers header order and claims the orders", async () => {
    const fixture = await fixtureHeaders();
    const id = await ready(h, "cs_a");
    const file = await exportOrders(h.env, { orderIds: [id], actor: "owner@example.com" });
    expect(file.headers).toEqual(fixture);
    expect(file.kind).toBe("dsers_orders");
    expect(file.count).toBe(1);
    expect(file.fileBase).toMatch(/^dsers-orders-\d{4}-\d{2}-\d{2}-\d{4}$/);
    expect(file.rows).toHaveLength(1);
    expect(file.rows[0]).toHaveLength(fixture.length);
    expect(file.rows.every((r) => r.every((c) => typeof c === "string"))).toBe(true);
    expect(file.rows[0]![0]).toBe("RM-1001");
    expect(status(h, id)).toBe("exported");
    expect(h.rows("SELECT export_batch_id FROM orders WHERE id = ?", id)[0].export_batch_id).toBe(file.batchId);
  });

  it("claims once: a second call exports nothing", async () => {
    const id = await ready(h, "cs_a");
    await exportOrders(h.env, { orderIds: [id], actor: "o@x.y" });
    await expect(exportOrders(h.env, { orderIds: [id], actor: "o@x.y" })).rejects.toMatchObject({ code: "nothing_to_export", status: 400 });
    expect(h.rows("SELECT * FROM export_batches WHERE kind = 'dsers_orders'")).toHaveLength(1);
  });

  it("two simultaneous exports of the same order: exactly one wins", async () => {
    const id = await ready(h, "cs_a");
    const results = await Promise.allSettled([exportOrders(h.env, { orderIds: [id], actor: "a@x.y" }), exportOrders(h.env, { orderIds: [id], actor: "b@x.y" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(h.rows("SELECT * FROM export_batches")).toHaveLength(1);
    expect(events(h, id, "exported")).toHaveLength(1);
  });

  it("a two-item order is two rows with the same Order_number, the right SKUs and counts", async () => {
    sent(h, "var_go_max");
    sent(h, "var_go_ultra", { productId: "ultra-id" });
    const id = await mk(h, "cs_a", { ship_state: "NSW" });
    addItem(h, id, "var_go_ultra", 3);
    const file = await exportOrders(h.env, { orderIds: [id], actor: "o@x.y" });
    expect(file.count).toBe(1);
    expect(file.rows).toHaveLength(2);
    expect(file.rows.map((r) => r[ORDER_COL.orderNumber])).toEqual(["RM-1001", "RM-1001"]);
    const bySku = Object.fromEntries(file.rows.map((r) => [r[ORDER_COL.sku], r]));
    expect(bySku["RM-GO-MAX"]![ORDER_COL.count]).toBe("1");
    expect(bySku["RM-GO-ULTRA"]![ORDER_COL.count]).toBe("3");
    expect(bySku["RM-GO-ULTRA"]![ORDER_COL.productId]).toBe("ultra-id");
    expect(bySku["RM-GO-MAX"]![ORDER_COL.productId]).toBe("go-max");
    // the order-level cells repeat on each row
    expect(file.rows[0]!.slice(ORDER_COL.contact)).toEqual(file.rows[1]!.slice(ORDER_COL.contact));
  });

  it("blocked orders are reported in warnings and not exported; the rest still are", async () => {
    const good = await ready(h, "cs_good");
    const noPhone = await mk(h, "cs_nophone", { customer_phone: null, ship_state: "NSW" });
    const review = await mk(h, "cs_review", { needs_review: 1, ship_state: "NSW" });
    const file = await exportOrders(h.env, { orderIds: [good, noPhone, review, "ghost"], actor: "o@x.y" });
    expect(file.count).toBe(1);
    expect(file.rows).toHaveLength(1);
    expect(file.warnings.some((w) => w.startsWith("RM-1002: not exported") && w.includes("phone"))).toBe(true);
    expect(file.warnings.some((w) => w.startsWith("RM-1003: not exported"))).toBe(true);
    expect(file.warnings.some((w) => w.startsWith("ghost: not exported"))).toBe(true);
    expect(status(h, noPhone)).toBe("unfulfilled");
    expect(status(h, review)).toBe("unfulfilled");
    expect(h.rows("SELECT export_batch_id FROM orders WHERE id = ?", noPhone)[0].export_batch_id).toBeNull();
  });

  it("warnings carry the warn-level issues of exported orders (not in DSers yet)", async () => {
    const id = await mk(h, "cs_a", { ship_state: "NSW" });
    const file = await exportOrders(h.env, { orderIds: [id], actor: "o@x.y" });
    expect(file.rows).toHaveLength(1);
    expect(file.warnings.some((w) => w.startsWith("RM-1001:") && w.includes("not sent to DSers"))).toBe(true);
  });

  it("nothing exportable: 400 nothing_to_export with the reasons, and no batch", async () => {
    const a = await mk(h, "cs_a", { customer_phone: null });
    let err: any;
    try {
      await exportOrders(h.env, { orderIds: [a], actor: "o@x.y" });
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ code: "nothing_to_export", status: 400 });
    expect(err.extra.details[0]).toMatchObject({ orderId: a, ref: "RM-1001" });
    expect(err.extra.details[0].issues.join(" ")).toContain("phone");
    expect(h.rows("SELECT * FROM export_batches")).toHaveLength(0);
  });

  it("writes the batch row, one event per order and one audit row", async () => {
    const a = await ready(h, "cs_a");
    const b = await mk(h, "cs_b", { ship_state: "VIC" });
    const file = await exportOrders(h.env, { orderIds: [a, b], actor: "owner@example.com" });
    const batch = h.rows("SELECT * FROM export_batches WHERE id = ?", file.batchId)[0];
    expect(batch).toMatchObject({ kind: "dsers_orders", order_count: 2, created_by: "owner@example.com", file_name: file.fileBase, brand_id: 1, supplier_id: "sup_dsers" });
    for (const id of [a, b]) {
      const ev = events(h, id, "exported");
      expect(ev).toHaveLength(1);
      expect(ev[0].message).toContain(file.batchId);
      expect(ev[0].actor).toBe("owner@example.com");
    }
    const audit = h.rows("SELECT * FROM audit_log WHERE action = 'dsers.orders_export'");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity: "export_batches", entity_id: file.batchId, actor: "owner@example.com" });
    expect(JSON.parse(audit[0].diff_json)).toMatchObject({ exported: 2, requested: 2, blocked: 0 });
  });

  it("re-download rebuilds the same file when nothing changed, and does not touch statuses", async () => {
    const a = await ready(h, "cs_a");
    const b = await mk(h, "cs_b", { ship_state: "VIC" });
    addItem(h, b, "var_go_ultra", 2);
    const first = await exportOrders(h.env, { orderIds: [a, b], actor: "o@x.y" });
    const before = h.rows("SELECT id, fulfillment_status, updated_at FROM orders ORDER BY id");
    const again = await getBatchFile(h.env, first.batchId);
    expect(again.headers).toEqual(first.headers);
    expect(again.rows).toEqual(first.rows);
    expect(again.fileBase).toBe(first.fileBase);
    expect(again.count).toBe(first.count);
    expect(h.rows("SELECT id, fulfillment_status, updated_at FROM orders ORDER BY id")).toEqual(before);
    expect(h.rows("SELECT * FROM export_batches")).toHaveLength(1);
  });

  it("re-download shows a corrected address, even after the order moved on", async () => {
    const id = await ready(h, "cs_a");
    const first = await exportOrders(h.env, { orderIds: [id], actor: "o@x.y" });
    await editOrderShipping(h.env, { actor: "o@x.y", orderId: id, line1: "99 New Rd" });
    await markOrdered(h.env, { orderIds: [id], actor: "o@x.y" });
    const again = await getBatchFile(h.env, first.batchId);
    expect(again.rows[0]![ORDER_COL.address]).toBe("99 New Rd");
    expect(first.rows[0]![ORDER_COL.address]).toBe("1 St");
    expect(status(h, id)).toBe("ordered");
  });

  it("getBatchFile: unknown batch 404, products batch refused, other brand's batch is invisible", async () => {
    await expect(getBatchFile(h.env, "exb_nope")).rejects.toMatchObject({ code: "batch_not_found", status: 404 });
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by) VALUES ('exb_p', 1, 'dsers_products', 3, 'x')");
    await expect(getBatchFile(h.env, "exb_p")).rejects.toMatchObject({ code: "wrong_batch_kind" });
    const id = await ready(h, "cs_a");
    const file = await exportOrders(h.env, { orderIds: [id], actor: "o@x.y" });
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.example', 'OT-', 'USD', '[]', 'x@y.z')");
    h.db.raw.exec("UPDATE export_batches SET brand_id = 2");
    await expect(getBatchFile(h.env, file.batchId)).rejects.toMatchObject({ code: "batch_not_found" });
  });

  it("refunded or disputed orders are never claimed", async () => {
    const id = await ready(h, "cs_a", { payment_status: "refunded" });
    await expect(exportOrders(h.env, { orderIds: [id], actor: "o@x.y" })).rejects.toMatchObject({ code: "nothing_to_export" });
    expect(status(h, id)).toBe("unfulfilled");
  });

  it("an order moved back to unfulfilled by an owner (stale batch id) is exportable again", async () => {
    const id = await ready(h, "cs_a");
    await exportOrders(h.env, { orderIds: [id], actor: "o@x.y" });
    h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'unfulfilled' WHERE id = ?").run(id);
    const again = await exportOrders(h.env, { orderIds: [id], actor: "o@x.y" });
    expect(again.count).toBe(1);
    expect(h.rows("SELECT export_batch_id FROM orders WHERE id = ?", id)[0].export_batch_id).toBe(again.batchId);
  });

  it("uses a bounded number of queries for 90 orders, within the 50 query budget", async () => {
    const ids: string[] = [];
    sent(h, "var_go_max");
    for (let i = 0; i < 90; i++) ids.push(await mk(h, `cs_${i}`, { ship_state: "NSW" }));
    const { value, queries } = await counted(h, () => exportOrders(h.env, { orderIds: ids, actor: "o@x.y" }));
    expect(value.count).toBe(90);
    expect(value.rows).toHaveLength(90);
    expect(queries).toBeLessThan(50);
    expect(queries).toBeLessThanOrEqual(10);
  });

  it("brand scoping: another brand's order is not found and not claimed", async () => {
    const id = await ready(h, "cs_a");
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.example', 'OT-', 'USD', '[]', 'x@y.z')");
    h.db.raw.exec("UPDATE orders SET brand_id = 2");
    h.db.raw.exec("UPDATE order_items SET brand_id = 2");
    expect((await check(id)).issues[0]!.message).toBe("Order not found.");
    await expect(exportOrders(h.env, { orderIds: [id], actor: "o@x.y" })).rejects.toMatchObject({ code: "nothing_to_export" });
    expect(status(h, id)).toBe("unfulfilled");
  });

  it("validates input", async () => {
    await expect(exportOrders(h.env, { orderIds: [], actor: "a" })).rejects.toThrow();
    await expect(exportOrders(h.env, { orderIds: ["a"], actor: "" })).rejects.toThrow();
    await expect(exportOrders(h.env, { orderIds: ["a"], actor: "a", extra: 1 })).rejects.toThrow();
    await expect(exportOrders(h.env, { orderIds: Array.from({ length: 91 }, (_, i) => `i${i}`), actor: "a" })).rejects.toThrow();
  });
});

describe("releaseOrders", () => {
  it("sends exported orders back to unfulfilled and out of the batch, with event and audit", async () => {
    const a = await ready(h, "cs_a");
    const b = await mk(h, "cs_b", { ship_state: "VIC" });
    const file = await exportOrders(h.env, { orderIds: [a, b], actor: "o@x.y" });
    const r = await releaseOrders(h.env, { orderIds: [a], actor: "staff@example.com" });
    expect(r).toEqual({ changed: 1, skipped: [] });
    expect(status(h, a)).toBe("unfulfilled");
    expect(h.rows("SELECT export_batch_id FROM orders WHERE id = ?", a)[0].export_batch_id).toBeNull();
    expect(status(h, b)).toBe("exported");
    const ev = events(h, a, "unfulfilled");
    expect(ev).toHaveLength(1);
    expect(ev[0].message).toContain(file.batchId);
    expect(ev[0].actor).toBe("staff@example.com");
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'dsers.order_release' AND entity_id = ?", a)).toHaveLength(1);
    expect((await getBatchFile(h.env, file.batchId)).count).toBe(1);
    // and it can be sent again
    expect((await exportOrders(h.env, { orderIds: [a], actor: "o@x.y" })).count).toBe(1);
  });

  it("reports orders that are not exported instead of changing them", async () => {
    const a = await ready(h, "cs_a");
    const b = await mk(h, "cs_b", { ship_state: "VIC" });
    await exportOrders(h.env, { orderIds: [b], actor: "o@x.y" });
    await markOrdered(h.env, { orderIds: [b], actor: "o@x.y" });
    const r = await releaseOrders(h.env, { orderIds: [a, b, "ghost"], actor: "o@x.y" });
    expect(r.changed).toBe(0);
    expect(r.skipped.map((s) => s.ref)).toEqual(["RM-1001", "RM-1002", "ghost"]);
    expect(r.skipped[1]!.reason).toContain("ordered");
    expect(status(h, b)).toBe("ordered");
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'dsers.order_release'")).toHaveLength(0);
  });

  it("is one batch: a fixed number of queries", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push(await mk(h, `cs_${i}`, { ship_state: "NSW" }));
    await exportOrders(h.env, { orderIds: ids, actor: "o@x.y" });
    const { value, queries } = await counted(h, () => releaseOrders(h.env, { orderIds: ids, actor: "o@x.y" }));
    expect(value.changed).toBe(40);
    expect(queries).toBeLessThanOrEqual(6);
  });
});

describe("markOrdered", () => {
  it("moves 40 exported orders in one batch: events, audit and status, with a fixed query count", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push(await mk(h, `cs_${i}`, { ship_state: "NSW" }));
    await exportOrders(h.env, { orderIds: ids, actor: "o@x.y" });
    const { value, queries } = await counted(h, () => markOrdered(h.env, { orderIds: ids, actor: "owner@example.com" }));
    expect(value).toEqual({ changed: 40, skipped: [] });
    expect(queries).toBeLessThanOrEqual(6);
    expect(queries).toBeLessThan(50);
    expect(h.rows("SELECT COUNT(*) AS n FROM orders WHERE fulfillment_status = 'ordered'")[0].n).toBe(40);
    expect(h.rows("SELECT COUNT(*) AS n FROM order_events WHERE type = 'ordered'")[0].n).toBe(40);
    const audit = h.rows("SELECT * FROM audit_log WHERE action = 'order.transition'");
    expect(audit).toHaveLength(40);
    expect(JSON.parse(audit[0].diff_json)).toMatchObject({ from: "exported", to: "ordered" });
    expect(events(h, ids[0]!, "ordered")[0].message).toContain("exported → ordered");
  });

  it("refuses more than 40 and reports non-exported orders as skipped", async () => {
    await expect(markOrdered(h.env, { orderIds: Array.from({ length: 41 }, (_, i) => `i${i}`), actor: "a" })).rejects.toThrow();
    const a = await ready(h, "cs_a");
    const b = await mk(h, "cs_b", { ship_state: "VIC" });
    await exportOrders(h.env, { orderIds: [b], actor: "o@x.y" });
    const r = await markOrdered(h.env, { orderIds: [a, b, "ghost"], actor: "o@x.y" });
    expect(r.changed).toBe(1);
    expect(r.skipped.map((s) => s.orderId)).toEqual([a, "ghost"]);
    expect(status(h, a)).toBe("unfulfilled");
    expect(status(h, b)).toBe("ordered");
  });

  it("running it twice changes nothing the second time", async () => {
    const a = await ready(h, "cs_a");
    await exportOrders(h.env, { orderIds: [a], actor: "o@x.y" });
    await markOrdered(h.env, { orderIds: [a], actor: "o@x.y" });
    const again = await markOrdered(h.env, { orderIds: [a], actor: "o@x.y" });
    expect(again.changed).toBe(0);
    expect(events(h, a, "ordered")).toHaveLength(1);
  });

  it("does not touch another brand's orders", async () => {
    const a = await ready(h, "cs_a");
    await exportOrders(h.env, { orderIds: [a], actor: "o@x.y" });
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.example', 'OT-', 'USD', '[]', 'x@y.z')");
    h.db.raw.exec("UPDATE orders SET brand_id = 2");
    const r = await markOrdered(h.env, { orderIds: [a], actor: "o@x.y" });
    expect(r.changed).toBe(0);
    expect(status(h, a)).toBe("exported");
  });
});

describe("orderSummary", () => {
  it("counts to send, needing review, exported, ordered and shipped in 30 days", async () => {
    const a = await mk(h, "cs_a");
    await mk(h, "cs_b");
    await mk(h, "cs_review", { needs_review: 1 });
    const c = await mk(h, "cs_c");
    const d = await mk(h, "cs_d");
    const e = await mk(h, "cs_e");
    const f = await mk(h, "cs_f");
    h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'exported' WHERE id = ?").run(c);
    h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'ordered' WHERE id IN (?, ?)").run(d, a);
    h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'shipped', shipped_at = datetime('now', '-3 days') WHERE id = ?").run(e);
    h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'delivered', shipped_at = datetime('now', '-45 days') WHERE id = ?").run(f);
    const { value, queries } = await counted(h, () => orderSummary(h.env));
    expect(value).toEqual({ toSend: 1, needsReview: 1, exported: 1, ordered: 2, shippedLast30Days: 1 });
    expect(queries).toBe(3);
  });

  it("is all zero on an empty store", async () => {
    expect(await orderSummary(h.env)).toEqual({ toSend: 0, needsReview: 0, exported: 0, ordered: 0, shippedLast30Days: 0 });
  });
});

describe("listBatches", () => {
  it("lists newest first with stillExported for orders batches and none for products batches", async () => {
    const a = await ready(h, "cs_a");
    const b = await mk(h, "cs_b", { ship_state: "VIC" });
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by, file_name, created_at) VALUES ('exb_prod', 1, 'dsers_products', 5, 'p@x.y', 'dsers-products-x', '2020-01-01 00:00:00')");
    const first = await exportOrders(h.env, { orderIds: [a, b], actor: "o@x.y" });
    await markOrdered(h.env, { orderIds: [a], actor: "o@x.y" });
    const { value, queries } = await counted(h, () => listBatches(h.env, {}));
    expect(queries).toBeLessThanOrEqual(2);
    expect(value.items.map((i) => i.id)).toEqual([first.batchId, "exb_prod"]);
    expect(value.items[0]).toMatchObject({ kind: "dsers_orders", count: 2, createdBy: "o@x.y", fileName: first.fileBase, stillExported: 1 });
    expect(value.items[1]).toMatchObject({ kind: "dsers_products", count: 5, stillExported: null });
    expect(value.nextCursor).toBeNull();
  });

  it("filters by kind and pages with a cursor", async () => {
    for (let i = 0; i < 3; i++) h.db.raw.prepare("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by, created_at) VALUES (?, 1, 'dsers_orders', 1, 'x', ?)").run(`exb_${i}`, `2026-12-0${i + 1} 00:00:00`);
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by, created_at) VALUES ('exb_p', 1, 'dsers_products', 1, 'x', '2026-12-09 00:00:00')");
    const p1 = await listBatches(h.env, { kind: "dsers_orders", limit: 2 });
    expect(p1.items.map((i) => i.id)).toEqual(["exb_2", "exb_1"]);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await listBatches(h.env, { kind: "dsers_orders", limit: 2, cursor: p1.nextCursor! });
    expect(p2.items.map((i) => i.id)).toEqual(["exb_0"]);
    expect(p2.nextCursor).toBeNull();
    expect((await listBatches(h.env, { kind: "dsers_products" })).items.map((i) => i.id)).toEqual(["exb_p"]);
    await expect(listBatches(h.env, { limit: 51 })).rejects.toThrow();
    await expect(listBatches(h.env, { cursor: "garbage" })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("does not list another brand's batches", async () => {
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.example', 'OT-', 'USD', '[]', 'x@y.z')");
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by) VALUES ('exb_o', 2, 'dsers_orders', 1, 'x')");
    expect((await listBatches(h.env, {})).items).toEqual([]);
  });
});

describe("routes", () => {
  const STAFF = "staff@example.com";

  it("check, export, mark-ordered, release and batches work for staff, each within the 50 query budget", async () => {
    const a = await ready(h, "cs_a");
    const b = await mk(h, "cs_b", { ship_state: "VIC" });
    const c = await counted(h, () => h.json("POST", "/api/admin/dsers/orders/check", { as: STAFF, body: { orderIds: [a, b] } }));
    expect(c.value.status).toBe(200);
    expect(c.value.body.checks).toHaveLength(2);
    expect(c.queries).toBeLessThan(50);

    const e = await counted(h, () => h.json("POST", "/api/admin/dsers/orders/export", { as: STAFF, body: { orderIds: [a, b] } }));
    expect(e.value.status).toBe(200);
    expect(e.value.body).toMatchObject({ kind: "dsers_orders", count: 2 });
    expect(e.queries).toBeLessThan(50);
    expect(h.rows("SELECT actor FROM order_events WHERE type = 'exported'").every((r) => r.actor === STAFF)).toBe(true);

    const batchId = e.value.body.batchId as string;
    const l = await counted(h, () => h.json("GET", "/api/admin/dsers/batches", { as: STAFF }));
    expect(l.value.body.items[0]).toMatchObject({ id: batchId, stillExported: 2 });
    expect(l.queries).toBeLessThan(50);

    const f = await counted(h, () => h.json("GET", `/api/admin/dsers/batches/${batchId}/file`, { as: STAFF }));
    expect(f.value.status).toBe(200);
    expect(f.value.body.rows).toEqual(e.value.body.rows);
    expect(f.queries).toBeLessThan(50);

    const m = await counted(h, () => h.json("POST", "/api/admin/dsers/orders/mark-ordered", { as: STAFF, body: { orderIds: [a] } }));
    expect(m.value.body).toEqual({ changed: 1, skipped: [] });
    expect(m.queries).toBeLessThan(50);

    const r = await counted(h, () => h.json("POST", "/api/admin/dsers/orders/release", { as: STAFF, body: { orderIds: [b] } }));
    expect(r.value.body).toEqual({ changed: 1, skipped: [] });
    expect(r.queries).toBeLessThan(50);
  });

  it("export answers 400 nothing_to_export with details when everything is blocked", async () => {
    const a = await mk(h, "cs_a", { customer_phone: null });
    const res = await h.json("POST", "/api/admin/dsers/orders/export", { body: { orderIds: [a] } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("nothing_to_export");
    expect(res.body.details[0].ref).toBe("RM-1001");
  });

  it("rejects bad input with 400, a missing XHR guard with 400, and unknown batch with 404", async () => {
    expect((await h.json("POST", "/api/admin/dsers/orders/check", { body: { orderIds: [] } })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/dsers/orders/check", { body: {} })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/dsers/orders/mark-ordered", { body: { orderIds: Array.from({ length: 41 }, (_, i) => `i${i}`) } })).status).toBe(400);
    expect((await h.json("GET", "/api/admin/dsers/batches/exb_nope/file")).status).toBe(404);
    expect((await h.json("GET", "/api/admin/dsers/batches?limit=999")).status).toBe(400);
    const res = await h.env.DB && (await (await import("../src/admin/routes.ts")).handleAdmin(new Request(`https://admin.example.test/api/admin/dsers/orders/check`, { method: "POST" }), h.env));
    expect(res!.status).toBe(400);
  });

  it("a products batch file is served by the products module", async () => {
    h.db.raw.exec("INSERT INTO export_batches (id, brand_id, kind, order_count, created_by) VALUES ('exb_prod', 1, 'dsers_products', 1, 'x')");
    const res = await h.json("GET", "/api/admin/dsers/batches/exb_prod/file");
    expect([200, 404]).toContain(res.status); // 404 batch_data_missing: this batch has no audit row to rebuild from
    expect(res.status).not.toBe(501);
  });
});

async function fixtureHeaders(): Promise<string[]> {
  const spec = "../admin/public/js/lib/sheet.js";
  const { readSheet } = (await import(/* @vite-ignore */ spec)) as { readSheet: (b: Uint8Array, name: string) => Promise<{ headers: string[] }> };
  const { readFileSync } = await import("node:fs");
  return (await readSheet(new Uint8Array(readFileSync(new URL("./fixtures/dsers-import_orders.xlsx", import.meta.url))), "dsers-import_orders.xlsx")).headers;
}
