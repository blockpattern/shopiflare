import { beforeEach, describe, expect, it } from "vitest";
import { applyTracking, normaliseCarrier, parseOrderRef, previewTracking, trackingProblem } from "../src/dsers/tracking.ts";
import { OrderError, editOrderShipping } from "../src/services/orders-admin.ts";
import { counted, events, harness, type Harness, mk, status } from "./dsers-orders-helpers.ts";

let h: Harness;
beforeEach(() => {
  h = harness();
});
const row = (index: number, orderRef: string, tracking: string, carrier = "") => ({ index, orderRef, tracking, carrier });
const setStatus = (id: string, s: string, extra = "") => h.db.raw.prepare(`UPDATE orders SET fulfillment_status = ? ${extra} WHERE id = ?`).run(s, id);
const order = (id: string) => h.rows("SELECT * FROM orders WHERE id = ?", id)[0];

describe("parsing", () => {
  it.each([
    ["RM-1042", 1042], ["rm-1042", 1042], [" RM - 1042 ", 1042], ["RM1042", 1042], ["#1042", 1042], ["# 1042", 1042], ["1042", 1042], ["  1042  ", 1042], ["#RM-1042", 1042],
    ["R M-1042", 1042], ["XX-1042", null], ["RM-", null], ["", null], ["abc", null], ["1042a", null], ["0", null], ["-5", null], ["1.5", null], ["12345678901", null],
  ])("order ref %j -> %j", (input, expected) => {
    expect(parseOrderRef(input, "RM-")).toBe(expected);
  });
  it("works with a prefix without a hyphen, and with none", () => {
    expect(parseOrderRef("SHOP1042", "SHOP")).toBe(1042);
    expect(parseOrderRef("#1042", "")).toBe(1042);
  });
  it.each([["", false], ["1Z999AA10123456784", true], ["  ", false], ["a b", false], ["a\tb", false], ["a\u0000b", false], ["x".repeat(100), true], ["x".repeat(101), false]])(
    "tracking %j valid: %s",
    (t, ok) => {
      expect(trackingProblem(t.trim()) === null).toBe(ok);
    },
  );
  it("carrier is trimmed, collapsed, limited and may be blank", () => {
    expect(normaliseCarrier("  Aus   Post ")).toBe("Aus Post");
    expect(normaliseCarrier("")).toBe("");
    expect(normaliseCarrier(null)).toBe("");
    expect(normaliseCarrier("a\u0000b")).toBe("a b");
    expect(normaliseCarrier("x".repeat(150))).toHaveLength(100);
  });
});

describe("previewTracking", () => {
  it("covers every action", async () => {
    const unf = await mk(h, "cs_1"); // 1001 unfulfilled
    const exp = await mk(h, "cs_2"); // 1002 exported
    const ord = await mk(h, "cs_3"); // 1003 ordered
    const same = await mk(h, "cs_4"); // 1004 shipped, same tracking
    const diff = await mk(h, "cs_5"); // 1005 shipped, other tracking
    const canc = await mk(h, "cs_6"); // 1006 cancelled
    const deliv = await mk(h, "cs_7"); // 1007 delivered
    const rev = await mk(h, "cs_8", { needs_review: 1 }); // 1008 review
    const refd = await mk(h, "cs_9", { payment_status: "refunded" }); // 1009
    setStatus(exp, "exported");
    setStatus(ord, "ordered");
    setStatus(same, "shipped", ", tracking_number = 'TRK-SAME', tracking_carrier = 'DHL'");
    setStatus(diff, "shipped", ", tracking_number = 'OLD'");
    setStatus(canc, "cancelled");
    setStatus(deliv, "delivered");
    const res = await previewTracking(h.env, [
      row(0, "RM-1001", "T1", "DHL"), row(1, "#1002", "T2"), row(2, "1003", "T3"), row(3, " rm-1004 ", "trk-same", "dhl"), row(4, "RM-1005", "NEW"),
      row(5, "RM-1006", "T6"), row(6, "RM-1007", "T7"), row(7, "RM-1008", "T8"), row(8, "RM-1009", "T9"), row(9, "RM-9999", "T10"), row(10, "junk", "T11"),
      row(11, "RM-1001", ""), row(12, "RM-1002", "has space"), row(13, "", "T13"),
    ]);
    const actions = res.rows.map((r) => r.action);
    expect(actions).toEqual(["ship", "ship", "ship", "skip_same", "update_tracking", "skip_status", "skip_status", "skip_status", "skip_status", "no_match", "no_match", "invalid", "invalid", "no_match"]);
    expect(res.counts).toEqual({ ship: 3, update_tracking: 1, skip_same: 1, skip_status: 4, no_match: 3, ambiguous: 0, invalid: 2 });
    expect(res.rows[0]).toMatchObject({ orderId: unf, ref: "RM-1001", currentStatus: "unfulfilled", currentTracking: null, index: 0 });
    expect(res.rows[0]!.customerName).toBe("Bea Buyer");
    expect(res.rows[0]!.note).toContain("straight to shipped");
    expect(res.rows[2]!.note).toBeNull();
    expect(res.rows[4]).toMatchObject({ orderId: diff, currentTracking: "OLD" });
    expect(res.rows[4]!.note).toContain("replaced");
    expect(res.rows[5]!.note).toContain("cancelled");
    expect(res.rows[9]).toMatchObject({ orderId: null, ref: null, currentStatus: null });
    expect(res.rows[11]!.note).toContain("blank");
    expect(res.rows[12]!.note).toContain("spaces");
    expect(rev && refd && deliv && canc).toBeTruthy();
  });

  it("a same tracking number with a different carrier updates the carrier", async () => {
    const id = await mk(h, "cs_1");
    setStatus(id, "shipped", ", tracking_number = 'T1', tracking_carrier = 'DHL'");
    const res = await previewTracking(h.env, [row(0, "1001", "T1", "FedEx"), row(1, "1001", "T1", "")]);
    expect(res.rows[0]!.action).toBe("update_tracking");
    expect(res.rows[0]!.note).toContain("FedEx");
    // the second row is a repeat of the same order and number
    expect(res.rows[1]!.action).toBe("skip_same");
  });

  it("an order in the file twice: the same tracking is a repeat, different tracking is ambiguous for both rows", async () => {
    await mk(h, "cs_1");
    await mk(h, "cs_2");
    const res = await previewTracking(h.env, [row(0, "1001", "A"), row(1, "RM-1001", "A"), row(2, "1002", "B"), row(3, "1002", "C")]);
    expect(res.rows.map((r) => r.action)).toEqual(["ship", "skip_same", "ambiguous", "ambiguous"]);
    expect(res.rows[1]!.note).toContain("earlier");
    expect(res.counts.ambiguous).toBe(2);
  });

  it("matches in a bounded number of queries even for 500 rows, and is read-only", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) ids.push(await mk(h, `cs_${i}`));
    const rows = Array.from({ length: 500 }, (_, i) => row(i, String(1001 + (i % 400)), `TRK${i}`));
    const before = h.rows("SELECT id, fulfillment_status, tracking_number FROM orders ORDER BY id");
    const { value, queries } = await counted(h, () => previewTracking(h.env, rows));
    expect(value.rows).toHaveLength(500);
    expect(queries).toBeLessThanOrEqual(1 + 5 + 1);
    expect(h.rows("SELECT id, fulfillment_status, tracking_number FROM orders ORDER BY id")).toEqual(before);
    expect(ids.length).toBe(20);
  });

  it("rejects more than 500 rows and bad shapes", async () => {
    await expect(previewTracking(h.env, Array.from({ length: 501 }, (_, i) => row(i, "1", "x")))).rejects.toThrow();
    await expect(previewTracking(h.env, [{ index: 0 }])).rejects.toThrow();
    expect((await previewTracking(h.env, [])).rows).toEqual([]);
  });

  it("only sees this brand's orders", async () => {
    await mk(h, "cs_1");
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'o.example', 'OT-', 'USD', '[]', 'x@y.z')");
    h.db.raw.exec("UPDATE orders SET brand_id = 2");
    expect((await previewTracking(h.env, [row(0, "1001", "T")])).rows[0]!.action).toBe("no_match");
  });
});

describe("applyTracking", () => {
  it("ships orders from any pre-shipped status in one batch, with events, audit and timestamps", async () => {
    const a = await mk(h, "cs_a");
    const b = await mk(h, "cs_b");
    const c = await mk(h, "cs_c");
    setStatus(b, "exported");
    setStatus(c, "ordered");
    const { value, queries } = await counted(h, () =>
      applyTracking(h.env, { actor: "owner@example.com", items: [{ orderId: a, tracking: "T-A", carrier: "DHL" }, { orderId: b, tracking: "T-B", carrier: "" }, { orderId: c, tracking: "T-C", carrier: " Aus  Post " }] }),
    );
    expect(value).toEqual({ shipped: 3, updated: 0, skipped: 0, errors: [] });
    expect(queries).toBeLessThanOrEqual(5);
    for (const [id, t, car] of [[a, "T-A", "DHL"], [b, "T-B", null], [c, "T-C", "Aus Post"]] as const) {
      expect(order(id)).toMatchObject({ fulfillment_status: "shipped", tracking_number: t, tracking_carrier: car });
      expect(order(id).shipped_at).toBeTruthy();
    }
    const ev = events(h, a, "shipped");
    expect(ev).toHaveLength(1);
    expect(ev[0].message).toBe("Tracking T-A (DHL) from DSers file; skipped exported and ordered");
    expect(ev[0].actor).toBe("owner@example.com");
    expect(events(h, b, "shipped")[0].message).toBe("Tracking T-B from DSers file; skipped ordered");
    expect(events(h, c, "shipped")[0].message).toBe("Tracking T-C (Aus Post) from DSers file");
    const audit = h.rows("SELECT * FROM audit_log WHERE action = 'order.tracking_import' ORDER BY entity_id");
    expect(audit).toHaveLength(3);
    expect(JSON.parse(audit.find((r) => r.entity_id === a)!.diff_json)).toMatchObject({ from: "unfulfilled", to: "shipped", tracking: "T-A", carrier: "DHL" });
  });

  it("is idempotent: the same apply twice ships once, then everything is skip_same", async () => {
    const a = await mk(h, "cs_a");
    const items = [{ orderId: a, tracking: "T-A", carrier: "DHL" }];
    expect(await applyTracking(h.env, { actor: "x@y.z", items })).toMatchObject({ shipped: 1, skipped: 0 });
    const shippedAt = order(a).shipped_at;
    expect(await applyTracking(h.env, { actor: "x@y.z", items })).toEqual({ shipped: 0, updated: 0, skipped: 1, errors: [] });
    expect(events(h, a, "shipped")).toHaveLength(1);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'order.tracking_import'")).toHaveLength(1);
    expect(order(a).shipped_at).toBe(shippedAt);
  });

  it("changes only tracking on an already shipped order and keeps shipped_at", async () => {
    const a = await mk(h, "cs_a");
    setStatus(a, "shipped", ", tracking_number = 'OLD', tracking_carrier = 'DHL', shipped_at = '2026-11-01 00:00:00'");
    const r = await applyTracking(h.env, { actor: "x@y.z", items: [{ orderId: a, tracking: "NEW", carrier: "" }] });
    expect(r).toEqual({ shipped: 0, updated: 1, skipped: 0, errors: [] });
    expect(order(a)).toMatchObject({ fulfillment_status: "shipped", tracking_number: "NEW", tracking_carrier: "DHL", shipped_at: "2026-11-01 00:00:00" });
    expect(events(h, a, "tracking_updated")[0].message).toBe("Tracking changed to NEW from DSers file (was OLD)");
  });

  it("leaves cancelled, delivered, refunded and review-flagged orders alone and reports them", async () => {
    const canc = await mk(h, "cs_1");
    const deliv = await mk(h, "cs_2");
    const refd = await mk(h, "cs_3", { payment_status: "refunded" });
    const rev = await mk(h, "cs_4", { needs_review: 1 });
    setStatus(canc, "cancelled");
    setStatus(deliv, "delivered");
    const items = [canc, deliv, refd, rev].map((orderId, i) => ({ orderId, tracking: `T${i}`, carrier: "" }));
    const r = await applyTracking(h.env, { actor: "x@y.z", items });
    expect(r.shipped + r.updated + r.skipped).toBe(0);
    expect(r.errors.map((e) => e.orderId)).toEqual([canc, deliv, refd, rev]);
    expect(r.errors[0]!.message).toContain("cancelled");
    expect(status(h, canc)).toBe("cancelled");
    expect(status(h, deliv)).toBe("delivered");
    expect(status(h, refd)).toBe("unfulfilled");
    expect(h.rows("SELECT * FROM order_events WHERE type IN ('shipped', 'tracking_updated')")).toHaveLength(0);
  });

  it("reports unknown orders, invalid tracking and duplicates per item while applying the valid ones", async () => {
    const a = await mk(h, "cs_a");
    const r = await applyTracking(h.env, {
      actor: "x@y.z",
      items: [{ orderId: a, tracking: "T-A", carrier: "" }, { orderId: "ghost", tracking: "T", carrier: "" }, { orderId: a, tracking: "T-OTHER", carrier: "" }, { orderId: "x", tracking: "a b", carrier: "" }],
    });
    expect(r.shipped).toBe(1);
    expect(r.errors).toHaveLength(3);
    expect(r.errors.find((e) => e.orderId === "ghost")!.message).toBe("Order not found.");
    expect(r.errors.find((e) => e.orderId === "x")!.message).toContain("spaces");
    expect(r.errors.find((e) => e.orderId === a)!.message).toContain("twice");
    expect(order(a).tracking_number).toBe("T-A");
  });

  it("a concurrent change between the read and the write makes that order a reported no-op, never a double apply", async () => {
    const a = await mk(h, "cs_a");
    const b = await mk(h, "cs_b");
    // Cancel `a` right after the pre-read: wrap prepare so the cancellation lands before the batch runs.
    const original = h.db.prepare.bind(h.db);
    let flipped = false;
    (h.db as unknown as { prepare: unknown }).prepare = (sql: string) => {
      if (!flipped && sql.startsWith("INSERT INTO order_events")) {
        flipped = true;
        h.db.raw.prepare("UPDATE orders SET fulfillment_status = 'cancelled' WHERE id = ?").run(a);
      }
      return original(sql);
    };
    try {
      const r = await applyTracking(h.env, { actor: "x@y.z", items: [{ orderId: a, tracking: "T-A", carrier: "" }, { orderId: b, tracking: "T-B", carrier: "" }] });
      expect(r.shipped).toBe(1);
      expect(r.errors).toEqual([{ orderId: a, message: expect.stringContaining("changed while this ran") }]);
    } finally {
      delete (h.db as unknown as { prepare?: unknown }).prepare;
    }
    expect(status(h, a)).toBe("cancelled");
    expect(order(a).tracking_number).toBeNull();
    expect(events(h, a, "shipped")).toHaveLength(0);
    expect(status(h, b)).toBe("shipped");
  });

  it("40 items stay inside the D1 limits (one JSON parameter, few statements)", async () => {
    const items: { orderId: string; tracking: string; carrier: string }[] = [];
    for (let i = 0; i < 40; i++) items.push({ orderId: await mk(h, `cs_${i}`), tracking: `TRK-${i}`, carrier: "Carrier" });
    const { value, queries } = await counted(h, () => applyTracking(h.env, { actor: "x@y.z", items }));
    expect(value).toMatchObject({ shipped: 40, errors: [] });
    expect(queries).toBeLessThanOrEqual(5);
    expect(h.rows("SELECT COUNT(*) AS n FROM order_events WHERE type = 'shipped'")[0].n).toBe(40);
    await expect(applyTracking(h.env, { actor: "x", items: [...items, items[0]!] })).rejects.toThrow();
    await expect(applyTracking(h.env, { actor: "x", items: [] })).rejects.toThrow();
  });

  it("only touches this brand's orders", async () => {
    const a = await mk(h, "cs_a");
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'o.example', 'OT-', 'USD', '[]', 'x@y.z')");
    h.db.raw.exec("UPDATE orders SET brand_id = 2");
    const r = await applyTracking(h.env, { actor: "x@y.z", items: [{ orderId: a, tracking: "T", carrier: "" }] });
    expect(r.errors).toEqual([{ orderId: a, message: "Order not found." }]);
    expect(status(h, a)).toBe("unfulfilled");
  });

  it("works through the routes for staff, within the 50 query budget", async () => {
    const a = await mk(h, "cs_a");
    const p = await counted(h, () => h.json("POST", "/api/admin/dsers/tracking/preview", { as: "staff@example.com", body: { rows: [row(0, "RM-1001", "T-1", "DHL")] } }));
    expect(p.value.status).toBe(200);
    expect(p.value.body.rows[0].action).toBe("ship");
    expect(p.value.body.counts.ship).toBe(1);
    expect(p.queries).toBeLessThan(50);
    const ap = await counted(h, () => h.json("POST", "/api/admin/dsers/tracking/apply", { as: "staff@example.com", body: { items: [{ orderId: a, tracking: "T-1", carrier: "DHL" }] } }));
    expect(ap.value.body).toEqual({ shipped: 1, updated: 0, skipped: 0, errors: [] });
    expect(ap.queries).toBeLessThan(50);
    expect(events(h, a, "shipped")[0].actor).toBe("staff@example.com");
    expect((await h.json("POST", "/api/admin/dsers/tracking/apply", { body: { items: [] } })).status).toBe(400);
    expect((await h.json("POST", "/api/admin/dsers/tracking/preview", { body: {} })).status).toBe(400);
  });
});

describe("editOrderShipping", () => {
  const edit = (id: string, body: Record<string, unknown>) => editOrderShipping(h.env, { actor: "owner@example.com", orderId: id, ...body });

  it("updates only the given fields and returns the shipping view", async () => {
    const id = await mk(h, "cs_a", { ship_state: "NSW" });
    const v = await edit(id, { phone: "+61 411 111 111", city: "Newcastle", line2: "Level 2" });
    expect(v).toMatchObject({ orderId: id, phone: "+61 411 111 111", line1: "1 St", line2: "Level 2", city: "Newcastle", state: "NSW", postalCode: "2000", country: "AU", fulfillmentStatus: "unfulfilled", warning: null });
    expect(v.changed.sort()).toEqual(["city", "line2", "phone"]);
    expect(order(id)).toMatchObject({ customer_phone: "+61 411 111 111", ship_city: "Newcastle", ship_line1: "1 St", ship_state: "NSW" });
  });

  it("empty phone, line2 and state clear the field; required fields cannot be cleared", async () => {
    const id = await mk(h, "cs_a", { ship_state: "NSW", ship_line2: "x" });
    const v = await edit(id, { phone: "", line2: null, state: "" });
    expect(v).toMatchObject({ phone: null, line2: null, state: null });
    for (const f of ["line1", "city", "postalCode"]) await expect(edit(id, { [f]: "  " })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("validates strictly: unknown fields, lower-case or long country, no fields, bad types", async () => {
    const id = await mk(h, "cs_a");
    await expect(edit(id, { nope: 1 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(edit(id, { country: "au" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(edit(id, { country: "AUS" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(edit(id, { country: "A" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(edit(id, {})).rejects.toMatchObject({ code: "invalid_input" });
    await expect(edit(id, { city: 5 })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(edit(id, { line1: "x".repeat(201) })).rejects.toMatchObject({ code: "invalid_input" });
    expect((await edit(id, { country: "NZ" })).country).toBe("NZ");
  });

  it.each(["shipped", "delivered", "cancelled"])("refuses a %s order", async (s) => {
    const id = await mk(h, "cs_a");
    setStatus(id, s);
    await expect(edit(id, { city: "X" })).rejects.toMatchObject({ code: "conflict" });
    expect(order(id).ship_city).toBe("Sydney");
  });

  it("allows unfulfilled, exported and ordered, warning for the last two", async () => {
    const id = await mk(h, "cs_a");
    expect((await edit(id, { city: "A" })).warning).toBeNull();
    setStatus(id, "exported");
    expect((await edit(id, { city: "B" })).warning).toContain("Download the file again");
    setStatus(id, "ordered");
    expect((await edit(id, { city: "C" })).warning).toContain("placed in DSers");
  });

  it("404s an unknown order and one from another brand", async () => {
    await expect(edit("nope", { city: "X" })).rejects.toBeInstanceOf(OrderError);
    await expect(edit("nope", { city: "X" })).rejects.toMatchObject({ code: "not_found" });
    const id = await mk(h, "cs_a");
    h.db.raw.exec("INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email) VALUES (2, 'Other', 'o.example', 'OT-', 'USD', '[]', 'x@y.z')");
    h.db.raw.exec("UPDATE orders SET brand_id = 2");
    await expect(edit(id, { city: "X" })).rejects.toMatchObject({ code: "not_found" });
  });

  it("writes an event and an audit row that name the fields but never the values", async () => {
    const id = await mk(h, "cs_a", { ship_state: "NSW", ship_line2: null });
    await edit(id, { line1: "77 Secret Lane", line2: "Flat 9", phone: "0499 888 777", state: null, postalCode: "3000" });
    const ev = events(h, id, "shipping_edited");
    expect(ev).toHaveLength(1);
    expect(ev[0].message).toBe("Shipping details edited (values not logged): phone changed, line1 changed, line2 added, state removed, postalCode changed");
    expect(ev[0].actor).toBe("owner@example.com");
    const audit = h.rows("SELECT * FROM audit_log WHERE action = 'order.shipping_edit'");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entity: "orders", entity_id: id, actor: "owner@example.com" });
    expect(JSON.parse(audit[0].diff_json)).toEqual({ fields: ["phone", "line1", "line2", "state", "postalCode"] });
    for (const secret of ["Secret", "Flat 9", "0499", "3000", "NSW"]) {
      expect(ev[0].message).not.toContain(secret);
      expect(audit[0].diff_json).not.toContain(secret);
    }
  });

  it("an edit that changes nothing writes nothing", async () => {
    const id = await mk(h, "cs_a");
    const v = await edit(id, { city: "Sydney", line1: "1 St" });
    expect(v.changed).toEqual([]);
    expect(events(h, id, "shipping_edited")).toHaveLength(0);
    expect(h.rows("SELECT * FROM audit_log WHERE action = 'order.shipping_edit'")).toHaveLength(0);
  });

  it("PATCH /api/admin/orders/:id/shipping works for staff and maps errors", async () => {
    const id = await mk(h, "cs_a");
    const ok = await counted(h, () => h.json("PATCH", `/api/admin/orders/${id}/shipping`, { as: "staff@example.com", body: { city: "Perth", country: "AU" } }));
    expect(ok.value.status).toBe(200);
    expect(ok.value.body).toMatchObject({ city: "Perth", changed: ["city"] });
    expect(ok.queries).toBeLessThan(50);
    expect(events(h, id, "shipping_edited")[0].actor).toBe("staff@example.com");
    expect((await h.json("PATCH", `/api/admin/orders/${id}/shipping`, { body: { country: "au" } })).status).toBe(400);
    // a client-supplied actor is ignored: the signed-in user is always the actor
    expect((await h.json("PATCH", `/api/admin/orders/${id}/shipping`, { as: "staff@example.com", body: { actor: "evil@x.y", city: "Hobart" } })).status).toBe(200);
    expect(events(h, id, "shipping_edited").map((e) => e.actor)).toEqual(["staff@example.com", "staff@example.com"]);
    expect((await h.json("PATCH", `/api/admin/orders/${id}/shipping`, { body: { bogus: 1 } })).status).toBe(400);
    expect((await h.json("PATCH", "/api/admin/orders/nope/shipping", { body: { city: "X" } })).status).toBe(404);
    setStatus(id, "shipped");
    expect((await h.json("PATCH", `/api/admin/orders/${id}/shipping`, { body: { city: "X" } })).status).toBe(409);
  });

  it("an edit is reflected in the next DSers check", async () => {
    const { checkOrders } = await import("../src/dsers/orders.ts");
    const id = await mk(h, "cs_a", { customer_phone: null });
    expect((await checkOrders(h.env, [id])).checks[0]!.status).toBe("blocked");
    await edit(id, { phone: "+61400111222", state: "VIC" });
    const c = (await checkOrders(h.env, [id])).checks[0]!;
    expect(c.issues.map((i) => i.code)).not.toContain("no_phone");
    expect(c.preview![12]).toBe("Victoria");
  });
});
