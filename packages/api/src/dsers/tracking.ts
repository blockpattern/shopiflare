import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import type { TrackingAction, TrackingApplyResponse, TrackingPreviewRow, TrackingRowIn } from "./types.ts";

// DSers hand-off, tracking half. Tracking is NOT pushed to us: the owner exports it from DSers and imports the file here (docs/notes/dsers-plan.md
// section 1, step 6). `previewTracking` matches file rows to orders and says what would happen; `applyTracking` does it in one D1 batch.
// Budget: preview = 1 query for the order prefix plus ONE round trip of ceil(distinct numbers / 90) selects (<= 6 statements for 500 rows);
// apply = 1 read, one batch of 3 set-based statements (JSON in one bound parameter, so 40 items never meet the 100-parameter limit), 1 read.

export const MAX_PREVIEW_ROWS = 500;
export const MAX_APPLY_ITEMS = 40;
const NUMBER_CHUNK = 90;
const TRACKING_MAX = 100;
const CARRIER_MAX = 100;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** Carrier text: control characters removed, whitespace collapsed, trimmed, cut to 100. Blank is allowed. */
export function normaliseCarrier(value: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  return (value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, CARRIER_MAX);
}

/** Why a tracking number is not usable, or null when it is. The caller passes the TRIMMED value. */
export function trackingProblem(tracking: string): string | null {
  if (tracking === "") return "The tracking number is blank.";
  if (tracking.length > TRACKING_MAX) return `The tracking number is longer than ${TRACKING_MAX} characters.`;
  if (CONTROL.test(tracking) || /\s/.test(tracking)) return "The tracking number contains spaces or control characters. Remove them in the file and import again.";
  return null;
}

/**
 * Order number from a reference as typed in a DSers export: prefix-and-number style (the store order prefix, any case, hyphen optional), a bare number,
 * "#1042", with spaces anywhere. Returns null when no order number can be read.
 */
export function parseOrderRef(ref: string, prefix: string): number | null {
  let s = (ref ?? "").replace(/\s+/g, "").toUpperCase();
  if (s.startsWith("#")) s = s.slice(1);
  const p = prefix.replace(/\s+/g, "").toUpperCase();
  if (p !== "") {
    if (s.startsWith(p)) s = s.slice(p.length);
    else if (p.endsWith("-") && s.startsWith(p.slice(0, -1))) s = s.slice(p.length - 1);
  }
  if (s.startsWith("#")) s = s.slice(1);
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

interface FoundOrder {
  id: string;
  number: number;
  customer_name: string;
  fulfillment_status: string;
  payment_status: string;
  needs_review: number;
  tracking_number: string | null;
  tracking_carrier: string | null;
}

export type TrackingCounts = Record<TrackingAction, number>;
export interface TrackingPreviewResponse { rows: TrackingPreviewRow[]; counts: TrackingCounts }

const ShipFrom = new Set(["unfulfilled", "exported", "ordered"]);
const sameText = (a: string | null | undefined, b: string | null | undefined): boolean => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Decides what a file row would do to an order. Pure. */
function decide(order: FoundOrder, tracking: string, carrier: string): { action: TrackingAction; note: string | null } {
  if (order.needs_review === 1) return { action: "skip_status", note: "The order is flagged for review. Resolve the flag first." };
  if (order.payment_status === "refunded") return { action: "skip_status", note: "The order is refunded." };
  const st = order.fulfillment_status;
  if (ShipFrom.has(st)) {
    const skipped = st === "unfulfilled" ? "It was never sent to DSers in this system; it will go straight to shipped." : st === "exported" ? "It was not marked as ordered; it will go straight to shipped." : null;
    return { action: "ship", note: skipped };
  }
  if (st === "shipped") {
    if (sameText(order.tracking_number, tracking)) {
      if (carrier === "" || sameText(order.tracking_carrier, carrier)) return { action: "skip_same", note: "Same tracking number already saved." };
      return { action: "update_tracking", note: `Carrier changes from ${order.tracking_carrier ? `"${order.tracking_carrier}"` : "blank"} to "${carrier}".` };
    }
    return { action: "update_tracking", note: `Already shipped with tracking ${order.tracking_number ?? "(none)"}; it will be replaced.` };
  }
  return { action: "skip_status", note: `The order is ${st}; its status is not changed.` };
}

/** Matches file rows to orders and says what applying would do. Read-only. */
export async function previewTracking(env: Env, rawRows: unknown): Promise<TrackingPreviewResponse> {
  const rows = z
    .array(z.object({ index: z.number().int(), orderRef: z.string().max(200), tracking: z.string().max(1000), carrier: z.string().max(1000) }))
    .max(MAX_PREVIEW_ROWS)
    .parse(rawRows) as TrackingRowIn[];
  const brandId = getBrandId(env);
  const prefix = (await env.DB.prepare("SELECT order_prefix FROM brands WHERE id = ?").bind(brandId).first<{ order_prefix: string }>())?.order_prefix ?? "";

  const parsedNumber = rows.map((r) => parseOrderRef(r.orderRef, prefix));
  const numbers = [...new Set(parsedNumber.filter((n): n is number => n !== null))];
  const byNumber = new Map<number, FoundOrder[]>();
  if (numbers.length > 0) {
    const statements: D1PreparedStatement[] = [];
    for (let i = 0; i < numbers.length; i += NUMBER_CHUNK) {
      const chunk = numbers.slice(i, i + NUMBER_CHUNK);
      statements.push(
        env.DB.prepare(
          "SELECT id, number, customer_name, fulfillment_status, payment_status, needs_review, tracking_number, tracking_carrier " +
            `FROM orders WHERE brand_id = ? AND number IN (${chunk.map(() => "?").join(",")})`,
        ).bind(brandId, ...chunk),
      );
    }
    const results = (await env.DB.batch(statements)) as unknown as { results: FoundOrder[] }[];
    for (const res of results) for (const o of res.results) (byNumber.get(o.number) ?? byNumber.set(o.number, []).get(o.number)!).push(o);
  }

  // Rows that name the same order twice: same tracking is a harmless repeat (the first one decides), different tracking is ambiguous.
  const seen = new Map<number, { tracking: string; first: number }>();
  const conflicting = new Set<number>();
  rows.forEach((r, i) => {
    const n = parsedNumber[i];
    const t = r.tracking.trim();
    if (n === null || n === undefined || trackingProblem(t)) return;
    const prev = seen.get(n);
    if (!prev) seen.set(n, { tracking: t, first: i });
    else if (!sameText(prev.tracking, t)) conflicting.add(n);
  });

  const counts: TrackingCounts = { ship: 0, update_tracking: 0, skip_same: 0, skip_status: 0, no_match: 0, ambiguous: 0, invalid: 0 };
  const done = new Set<number>();
  const out: TrackingPreviewRow[] = rows.map((r, i) => {
    const tracking = r.tracking.trim();
    const carrier = normaliseCarrier(r.carrier);
    const base = { index: r.index, in: r, orderId: null, ref: null, customerName: null, currentStatus: null, currentTracking: null } as const;
    const finish = (action: TrackingAction, note: string | null, order?: FoundOrder): TrackingPreviewRow => {
      counts[action]++;
      return order
        ? { ...base, action, note, orderId: order.id, ref: `${prefix}${order.number}`, customerName: order.customer_name, currentStatus: order.fulfillment_status, currentTracking: order.tracking_number }
        : { ...base, action, note };
    };
    const problem = trackingProblem(tracking);
    if (problem) return finish("invalid", problem);
    const n = parsedNumber[i];
    if (n === null || n === undefined) return finish("no_match", r.orderRef.trim() === "" ? "No order number in this row." : `Could not read an order number from "${r.orderRef.trim()}".`);
    const matches = byNumber.get(n) ?? [];
    if (matches.length === 0) return finish("no_match", `No order ${prefix}${n} in this store.`);
    if (matches.length > 1) return finish("ambiguous", `More than one order has number ${n}.`);
    const order = matches[0]!;
    if (conflicting.has(n)) return finish("ambiguous", `${prefix}${n} appears in the file with different tracking numbers. Enter it by hand.`, order);
    if (done.has(n)) return finish("skip_same", "The same order and tracking number appear earlier in the file.", order);
    done.add(n);
    const d = decide(order, tracking, carrier);
    return finish(d.action, d.note, order);
  });
  return { rows: out, counts };
}

// ------------------------------------------------------------------------------------------------------------ apply

const ApplySchema = z
  .object({
    actor: z.string().min(1).max(100),
    items: z.array(z.object({ orderId: z.string().min(1).max(100), tracking: z.string().max(1000), carrier: z.string().max(1000) }).strict()).min(1).max(MAX_APPLY_ITEMS),
  })
  .strict();

/**
 * Applies tracking numbers. Each order is re-checked against its CURRENT status: unfulfilled/exported/ordered become shipped (the state machine
 * allows skipping forward, and the event says which steps were skipped), shipped orders only get new tracking, same tracking is a skip, and
 * cancelled, delivered, refunded or review-flagged orders are reported in `errors` and left alone. The write is ONE batch of three
 * statements (events, audit, update) fed from one JSON parameter, each guarded by the status read a moment ago, so a concurrent edit makes
 * that order a no-op instead of a double apply. A final read confirms what landed.
 */
export async function applyTracking(env: Env, rawInput: unknown): Promise<TrackingApplyResponse> {
  const input = ApplySchema.parse(rawInput);
  const brandId = getBrandId(env);
  const result: TrackingApplyResponse = { shipped: 0, updated: 0, skipped: 0, errors: [] };

  const seen = new Set<string>();
  const items: { orderId: string; tracking: string; carrier: string }[] = [];
  for (const it of input.items) {
    const tracking = it.tracking.trim();
    const problem = trackingProblem(tracking);
    if (problem) result.errors.push({ orderId: it.orderId, message: problem });
    else if (seen.has(it.orderId)) result.errors.push({ orderId: it.orderId, message: "This order is listed twice; only the first entry was used." });
    else {
      seen.add(it.orderId);
      items.push({ orderId: it.orderId, tracking, carrier: normaliseCarrier(it.carrier) });
    }
  }
  if (items.length === 0) return result;

  const found = (
    await env.DB.prepare(
      "SELECT id, number, customer_name, fulfillment_status, payment_status, needs_review, tracking_number, tracking_carrier " +
        `FROM orders WHERE brand_id = ? AND id IN (${items.map(() => "?").join(",")})`,
    )
      .bind(brandId, ...items.map((i) => i.orderId))
      .all<FoundOrder>()
  ).results;
  const byId = new Map(found.map((o) => [o.id, o]));

  interface Plan { id: string; t: string; c: string; f: string; ty: string; m: string; a: string }
  const plan: Plan[] = [];
  for (const it of items) {
    const o = byId.get(it.orderId);
    if (!o) {
      result.errors.push({ orderId: it.orderId, message: "Order not found." });
      continue;
    }
    const d = decide(o, it.tracking, it.carrier);
    if (d.action === "skip_same") {
      result.skipped++;
      continue;
    }
    if (d.action === "skip_status") {
      result.errors.push({ orderId: it.orderId, message: d.note ?? "The order cannot take tracking in its current status." });
      continue;
    }
    const label = `${it.tracking}${it.carrier ? ` (${it.carrier})` : ""}`;
    const skippedSteps = o.fulfillment_status === "unfulfilled" ? "; skipped exported and ordered" : o.fulfillment_status === "exported" ? "; skipped ordered" : "";
    const isShip = d.action === "ship";
    plan.push({
      id: o.id, t: it.tracking, c: it.carrier, f: o.fulfillment_status,
      ty: isShip ? "shipped" : "tracking_updated",
      m: isShip ? `Tracking ${label} from DSers file${skippedSteps}` : `Tracking changed to ${label} from DSers file (was ${o.tracking_number ?? "none"})`,
      a: JSON.stringify({ from: o.fulfillment_status, to: "shipped", tracking: it.tracking, carrier: it.carrier || null, via: "dsers_file" }),
    });
  }
  if (plan.length === 0) return result;

  const full = JSON.stringify(plan);
  const slim = JSON.stringify(plan.map((p) => ({ id: p.id, t: p.t, c: p.c, f: p.f })));
  // `t` is the plan table: one row per order with the status it was read in. A row only matches while the order is still in that status.
  const planTable = "(SELECT json_extract(j.value, '$.id') AS id, json_extract(j.value, '$.f') AS f, json_extract(j.value, '$.ty') AS ty, json_extract(j.value, '$.m') AS m, json_extract(j.value, '$.a') AS a FROM json_each(?) j) t";
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT 'oev_' || lower(hex(randomblob(16))), o.id, o.brand_id, t.ty, t.m, ? FROM ${planTable} JOIN orders o ON o.id = t.id AND o.brand_id = ? AND o.fulfillment_status = t.f`,
    ).bind(input.actor, full, brandId),
    env.DB.prepare(
      `INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) SELECT 'aud_' || lower(hex(randomblob(16))), o.brand_id, ?, 'order.tracking_import', 'orders', o.id, t.a FROM ${planTable} JOIN orders o ON o.id = t.id AND o.brand_id = ? AND o.fulfillment_status = t.f`,
    ).bind(input.actor, full, brandId),
    env.DB.prepare(
      "UPDATE orders SET " +
        "tracking_number = (SELECT json_extract(j.value, '$.t') FROM json_each(?) j WHERE json_extract(j.value, '$.id') = orders.id), " +
        "tracking_carrier = COALESCE((SELECT NULLIF(json_extract(j.value, '$.c'), '') FROM json_each(?) j WHERE json_extract(j.value, '$.id') = orders.id), tracking_carrier), " +
        "shipped_at = CASE WHEN fulfillment_status = 'shipped' THEN shipped_at ELSE datetime('now') END, " +
        "fulfillment_status = 'shipped', updated_at = datetime('now') " +
        "WHERE brand_id = ? AND fulfillment_status = (SELECT json_extract(j.value, '$.f') FROM json_each(?) j WHERE json_extract(j.value, '$.id') = orders.id)",
    ).bind(slim, slim, brandId, slim),
  ]);

  const after = (
    await env.DB.prepare(`SELECT id, fulfillment_status, tracking_number FROM orders WHERE brand_id = ? AND id IN (${plan.map(() => "?").join(",")})`)
      .bind(brandId, ...plan.map((p) => p.id))
      .all<{ id: string; fulfillment_status: string; tracking_number: string | null }>()
  ).results;
  const landed = new Map(after.map((o) => [o.id, o]));
  for (const p of plan) {
    const o = landed.get(p.id);
    if (o && o.fulfillment_status === "shipped" && o.tracking_number === p.t) {
      if (p.f === "shipped") result.updated++;
      else result.shipped++;
    } else result.errors.push({ orderId: p.id, message: "The order changed while this ran, so its tracking was not saved. Check it and try again." });
  }
  return result;
}
