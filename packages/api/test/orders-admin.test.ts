import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { escapeCsvCell, toCsv } from "../src/exports/csv.ts";
import { ExportError, exportOrders, getExportBatchCsv } from "../src/services/exports.ts";
import { handleCheckoutPaid } from "../src/services/orders.ts";
import { OrderError, getOrder, isAllowedTransition, listOrders, resolveReview, transitionOrder } from "../src/services/orders-admin.ts";
import type { StripeEvent } from "../src/stripe/webhook.ts";
import { ShimD1, type ShimStatement } from "./d1-shim.ts";

describe("csv", () => {
  it("quotes commas, quotes and newlines", () => {
    expect(escapeCsvCell('a,b')).toBe('"a,b"');
    expect(escapeCsvCell('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvCell("l1\nl2")).toBe('"l1\nl2"');
  });
  it("neutralises formula starters but leaves phone numbers and plain numbers alone", () => {
    expect(escapeCsvCell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    expect(escapeCsvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(escapeCsvCell("-2+3")).toBe("'-2+3");
    expect(escapeCsvCell("+cmd|' /C calc'!A0")).toBe(`'+cmd|' /C calc'!A0`);
    expect(escapeCsvCell("+61 400 000 000")).toBe("+61 400 000 000");
    expect(escapeCsvCell("-12.5")).toBe("-12.5");
  });
  it("uses CRLF and a trailing newline", () => {
    expect(toCsv(["a", "b"], [["1", "2"]])).toBe("a,b\r\n1,2\r\n");
  });
});

describe("state machine", () => {
  it("allows forward moves and cancel, blocks backward unless allowed", () => {
    expect(isAllowedTransition("unfulfilled", "exported", false)).toBe(true);
    expect(isAllowedTransition("unfulfilled", "ordered", false)).toBe(true); // skipping export is fine
    expect(isAllowedTransition("shipped", "ordered", false)).toBe(false);
    expect(isAllowedTransition("shipped", "ordered", true)).toBe(true);
    expect(isAllowedTransition("ordered", "cancelled", false)).toBe(true);
    expect(isAllowedTransition("delivered", "cancelled", false)).toBe(false);
    expect(isAllowedTransition("cancelled", "unfulfilled", false)).toBe(false);
    expect(isAllowedTransition("cancelled", "unfulfilled", true)).toBe(true);
    expect(isAllowedTransition("exported", "exported", true)).toBe(false);
  });
});

function session(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    payment_status: "paid",
    payment_intent: `pi_${id}`,
    currency: "aud",
    amount_subtotal: 19999,
    amount_total: 19999,
    metadata: { brand_id: "1", cart_v: "1", l1: "var_go_max:1:19999" },
    customer_details: { email: `${id}@example.com`, name: "Buyer", phone: "+61400000000" },
    collected_information: { shipping_details: { name: `Ship ${id}`, address: { line1: "1 Test St", city: "Sydney", state: "NSW", postal_code: "2000", country: "AU" } } },
    ...overrides,
  };
}

describe("admin orders and exports", () => {
  let db: ShimD1;
  let env: Env;

  async function makeOrder(id: string, overrides: Record<string, unknown> = {}): Promise<string> {
    const ev: StripeEvent = { id: `evt_${id}`, type: "checkout.session.completed", data: { object: session(id, overrides) } };
    await db.batch((await handleCheckoutPaid(ev, env)) as unknown as ShimStatement[]);
    return (db.raw.prepare("SELECT id FROM orders WHERE stripe_session_id = ?").get(id) as { id: string }).id;
  }
  const status = (orderId: string): string => (db.raw.prepare("SELECT fulfillment_status AS s FROM orders WHERE id = ?").get(orderId) as { s: string }).s;

  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database };
    db.raw.exec(
      `INSERT INTO export_profiles (id, brand_id, supplier_id, kind, columns_json) VALUES ('prof_1', 1, 'sup_dsers', 'dsers_orders', '${JSON.stringify([
        { header: "Order", field: "order.number" },
        { header: "Recipient Name", field: "order.customer_name" },
        { header: "Country", field: "order.ship_country_name" },
        { header: "Phone", field: "order.customer_phone" },
        { header: "SKU", field: "item.supplier_sku" },
        { header: "Qty", field: "item.quantity" },
        { header: "Shipping", field: "const:Standard" },
      ])}')`,
    );
  });

  describe("listOrders / getOrder", () => {
    it("lists newest first with keyset pagination and filters", async () => {
      for (const n of ["a", "b", "c"]) await makeOrder(`cs_${n}`);
      await makeOrder("cs_review", { metadata: {} });
      const page1 = await listOrders(env, { limit: 2 });
      expect(page1.orders.map((o) => o.number)).toEqual([1004, 1003]);
      expect(page1.nextCursor).toBe(1003);
      const page2 = await listOrders(env, { limit: 2, cursor: page1.nextCursor });
      expect(page2.orders.map((o) => o.number)).toEqual([1002, 1001]);
      expect(page2.nextCursor).toBeNull();
      expect((await listOrders(env, { needsReview: true })).orders.map((o) => o.number)).toEqual([1004]);
      expect((await listOrders(env, { status: "shipped" })).orders).toEqual([]);
    });

    it("rejects a limit above 100", async () => {
      await expect(listOrders(env, { limit: 101 })).rejects.toThrow();
    });

    it("returns the order with items and timeline, and 404s an unknown id", async () => {
      const id = await makeOrder("cs_a");
      const { order, items, events } = await getOrder(env, id);
      expect(order["number"]).toBe(1001);
      expect(items).toHaveLength(1);
      expect(events).toHaveLength(1);
      await expect(getOrder(env, "nope")).rejects.toMatchObject({ code: "not_found" });
    });

    it("never returns another brand's orders", async () => {
      const id = await makeOrder("cs_a");
      db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'other.example', 'OT-', 'USD', '[]', 'x@y.z')");
      db.raw.exec("UPDATE orders SET brand_id = 2");
      db.raw.exec("UPDATE order_items SET brand_id = 2");
      expect((await listOrders(env, {})).orders).toEqual([]);
      await expect(getOrder(env, id)).rejects.toMatchObject({ code: "not_found" });
    });
  });

  describe("transitionOrder", () => {
    it("moves forward, records tracking, an event and an audit row", async () => {
      const id = await makeOrder("cs_a");
      await transitionOrder(env, { actor: "staff@x", orderId: id, to: "ordered" });
      const r = await transitionOrder(env, { actor: "staff@x", orderId: id, to: "shipped", trackingNumber: "TRK123", trackingCarrier: "AusPost" });
      expect(r).toEqual({ from: "ordered", to: "shipped" });
      const o = db.raw.prepare("SELECT fulfillment_status, tracking_number, tracking_carrier, shipped_at FROM orders WHERE id = ?").get(id) as Record<string, unknown>;
      expect(o).toMatchObject({ fulfillment_status: "shipped", tracking_number: "TRK123", tracking_carrier: "AusPost" });
      expect(o["shipped_at"]).toBeTruthy();
      expect(db.count("order_events")).toBe(3);
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'order.transition'").get()).toEqual({ n: 2 });
    });

    it("requires a tracking number to ship", async () => {
      const id = await makeOrder("cs_a");
      await expect(transitionOrder(env, { actor: "s", orderId: id, to: "shipped" })).rejects.toMatchObject({ code: "tracking_required" });
      expect(status(id)).toBe("unfulfilled");
    });

    it("blocks backward moves for staff and allows them when the route grants it, logging the fact", async () => {
      const id = await makeOrder("cs_a");
      await transitionOrder(env, { actor: "s", orderId: id, to: "ordered" });
      await expect(transitionOrder(env, { actor: "s", orderId: id, to: "unfulfilled" })).rejects.toMatchObject({ code: "invalid_transition" });
      await transitionOrder(env, { actor: "owner@x", orderId: id, to: "unfulfilled", allowBackward: true });
      const last = db.raw.prepare("SELECT message FROM order_events WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(id) as { message: string };
      expect(last.message).toContain("backward move");
    });

    it("rejects bad input, unknown orders and unknown keys", async () => {
      const id = await makeOrder("cs_a");
      await expect(transitionOrder(env, { actor: "", orderId: id, to: "ordered" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(transitionOrder(env, { actor: "s", orderId: id, to: "flying" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(transitionOrder(env, { actor: "s", orderId: id, to: "ordered", brand_id: 2 })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(transitionOrder(env, { actor: "s", orderId: "nope", to: "ordered" })).rejects.toMatchObject({ code: "not_found" });
    });

    it("reports a conflict and writes no event when the order changed underneath", async () => {
      const id = await makeOrder("cs_a");
      // Simulate a concurrent edit landing between our read and our write by flipping the status inside the batch window.
      const realBatch = db.batch.bind(db);
      db.batch = async (stmts) => {
        db.raw.exec(`UPDATE orders SET fulfillment_status = 'cancelled' WHERE id = '${id}'`);
        return realBatch(stmts);
      };
      await expect(transitionOrder(env, { actor: "s", orderId: id, to: "ordered" })).rejects.toMatchObject({ code: "conflict" });
      expect(status(id)).toBe("cancelled");
      expect(db.count("order_events")).toBe(1); // only the creation event; the guarded insert did not fire
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
    });
  });

  describe("resolveReview", () => {
    it("clears the flag with a note and logs it", async () => {
      const id = await makeOrder("cs_r", { metadata: {} });
      await resolveReview(env, { actor: "s", orderId: id, note: "Added item by hand" });
      expect(db.raw.prepare("SELECT needs_review FROM orders WHERE id = ?").get(id)).toEqual({ needs_review: 0 });
      await expect(resolveReview(env, { actor: "s", orderId: id, note: "again" })).rejects.toBeInstanceOf(OrderError);
    });
  });

  describe("exportOrders", () => {
    it("exports eligible orders as one CSV row per item, moves them to exported and records the batch", async () => {
      const a = await makeOrder("cs_a");
      await makeOrder("cs_b");
      const res = await exportOrders(env, { actor: "staff@x", profileId: "prof_1" });
      expect(res.orderCount).toBe(2);
      expect(res.csv.split("\r\n")).toEqual([
        "Order,Recipient Name,Country,Phone,SKU,Qty,Shipping",
        "RM-1001,Ship cs_a,Australia,+61400000000,,1,Standard",
        "RM-1002,Ship cs_b,Australia,+61400000000,,1,Standard",
        "",
      ]);
      expect(status(a)).toBe("exported");
      expect(db.raw.prepare("SELECT order_count, kind, profile_id FROM export_batches WHERE id = ?").get(res.batchId)).toEqual({ order_count: 2, kind: "dsers_orders", profile_id: "prof_1" });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM order_events WHERE type = 'exported'").get()).toEqual({ n: 2 });
      expect(db.raw.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'orders.export'").get()).toEqual({ n: 1 });
    });

    it("warns about missing supplier SKUs and phones", async () => {
      await makeOrder("cs_a", { customer_details: { email: "a@b.c", name: "B", phone: null } });
      const res = await exportOrders(env, { actor: "s", profileId: "prof_1" });
      expect(res.warnings).toContain("RM-1001: no phone number");
    });

    it("never exports the same order twice", async () => {
      await makeOrder("cs_a");
      await exportOrders(env, { actor: "s", profileId: "prof_1" });
      await expect(exportOrders(env, { actor: "s", profileId: "prof_1" })).rejects.toMatchObject({ code: "nothing_to_export" });
      expect(db.count("export_batches")).toBe(1);
    });

    it("skips orders flagged for review", async () => {
      await makeOrder("cs_ok");
      const flagged = await makeOrder("cs_flag", { metadata: {} });
      const res = await exportOrders(env, { actor: "s", profileId: "prof_1" });
      expect(res.orderCount).toBe(1);
      expect(status(flagged)).toBe("unfulfilled");
    });

    it("exports only the ids asked for, and honours the limit", async () => {
      const a = await makeOrder("cs_a");
      await makeOrder("cs_b");
      await makeOrder("cs_c");
      const picked = await exportOrders(env, { actor: "s", profileId: "prof_1", orderIds: [a] });
      expect(picked.orderCount).toBe(1);
      const limited = await exportOrders(env, { actor: "s", profileId: "prof_1", limit: 1 });
      expect(limited.orderCount).toBe(1);
      expect((db.raw.prepare("SELECT COUNT(*) AS n FROM orders WHERE fulfillment_status = 'unfulfilled'").get() as { n: number }).n).toBe(1);
    });

    it("re-downloads a batch identically and changes nothing", async () => {
      await makeOrder("cs_a");
      const first = await exportOrders(env, { actor: "s", profileId: "prof_1" });
      const again = await getExportBatchCsv(env, first.batchId);
      expect(again.csv).toBe(first.csv);
      expect(db.count("export_batches")).toBe(1);
      await expect(getExportBatchCsv(env, "exb_nope")).rejects.toMatchObject({ code: "batch_not_found" });
    });

    it("rejects an unknown profile or one using unknown fields, without claiming any order", async () => {
      await makeOrder("cs_a");
      await expect(exportOrders(env, { actor: "s", profileId: "nope" })).rejects.toMatchObject({ code: "profile_not_found" });
      db.raw.exec(`UPDATE export_profiles SET columns_json = '[{"header":"X","field":"order.password"}]'`);
      await expect(exportOrders(env, { actor: "s", profileId: "prof_1" })).rejects.toMatchObject({ code: "invalid_profile" });
      db.raw.exec(`UPDATE export_profiles SET columns_json = 'not json'`);
      await expect(exportOrders(env, { actor: "s", profileId: "prof_1" })).rejects.toBeInstanceOf(ExportError);
      expect(status((db.raw.prepare("SELECT id FROM orders").get() as { id: string }).id)).toBe("unfulfilled");
      expect(db.count("export_batches")).toBe(0);
    });

    it("neutralises a formula in a customer-supplied name", async () => {
      await makeOrder("cs_a", {
        collected_information: { shipping_details: { name: "=cmd|' /C calc'!A0", address: { line1: "1 St", city: "Sydney", postal_code: "2000", country: "AU" } } },
      });
      const res = await exportOrders(env, { actor: "s", profileId: "prof_1" });
      expect(res.csv).toContain("RM-1001,'=cmd|' /C calc'!A0,");
    });
  });
});
