import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { type Actor, auditStatement, bumpVersion, decodeCursor, encodeCursor, notFound, requireOwner } from "./products-common.ts";

// Stock counts. Off until a variant has a count (`product_variants.stock_count`, NULL = not counted).
//
// Every change works the same way, inside one D1 batch (one transaction): first a row in `stock_changes` with the change and the count after
// it, worked out by the database from the count at that moment; then the count and `in_stock` are copied from that row. So two changes at the
// same time follow each other and neither is lost, and the history always adds up.
//
// `in_stock` is what the storefront, themes, add-ons and Google read. It is 1 while there are any left or the variant keeps selling (back
// orders). A count below zero means more were sold than there were: two people can pay for the last one, because nothing is held while
// somebody is at the checkout.

export const MAX_STOCK = 1_000_000;
/** History is kept for this long. */
const KEEP = "-400 days";
const SETTINGS_KEY = "settings.stock";
/** How the engine changes a count by itself. Anything else is a person setting it. */
const BY_ITSELF = "('sale', 'returned')";

// ---------------------------------------------------------------------------------------------------------------------
// Settings

export interface StockSettings {
  /** A counted variant is low from this number down, unless it has its own. */
  lowAt: number;
  /** "Only 3 left" on product pages, from `showLeftAt` down. */
  showLeft: boolean;
  showLeftAt: number;
}
const SettingsValue = z.object({ lowAt: z.number().int().min(0).max(1000), showLeft: z.boolean(), showLeftAt: z.number().int().min(1).max(20) });
export const DEFAULT_STOCK_SETTINGS: StockSettings = { lowAt: 3, showLeft: false, showLeftAt: 3 };

export function parseStockSettings(json: string | null | undefined): StockSettings {
  try {
    const parsed = SettingsValue.safeParse(JSON.parse(json ?? "null"));
    if (parsed.success) return parsed.data;
  } catch {
    /* the default */
  }
  return { ...DEFAULT_STOCK_SETTINGS };
}
export { SETTINGS_KEY as STOCK_SETTINGS_KEY };

export async function loadStockSettings(env: Env): Promise<StockSettings> {
  const row = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?").bind(getBrandId(env), SETTINGS_KEY).first<{ value_json: string }>();
  return parseStockSettings(row?.value_json);
}

export async function updateStockSettings(env: Env, actor: Actor, raw: unknown): Promise<{ settings: StockSettings }> {
  requireOwner(actor, "change the stock settings");
  const after = SettingsValue.strict().parse(raw);
  const before = await loadStockSettings(env);
  const brandId = getBrandId(env);
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO content_blocks (brand_id, key, value_json, updated_at, updated_by) VALUES (?, ?, ?, datetime('now'), ?) " +
        "ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    ).bind(brandId, SETTINGS_KEY, JSON.stringify(after), actor.email),
    auditStatement(env, brandId, actor.email, "settings.stock", "settings", "stock", { before, after }),
    bumpVersion(env, brandId),
  ]);
  return { settings: after };
}

// ---------------------------------------------------------------------------------------------------------------------
// What a shopper may be told

export interface StockRow {
  in_stock: number;
  stock_count: number | null;
  stock_backorder: number;
}
export const STOCK_COLUMNS = "v.in_stock, v.stock_count, v.stock_backorder";

/** How many can be bought: null = as many as you like, 0 = sold out. */
export function sellable(r: StockRow): number | null {
  if (r.in_stock !== 1) return 0;
  return r.stock_count === null || r.stock_backorder === 1 ? null : Math.max(0, r.stock_count);
}

/** For the product page. `cap`: the most of one item in an order, so a number at or above it is of no use to the page (and is not given away). */
export function shopperStock(r: StockRow, settings: StockSettings, cap: number): { inStock: boolean; maxQuantity?: number; onlyLeft?: number; backorder?: true } {
  const left = sellable(r);
  if (left === 0) return { inStock: false };
  if (left === null) return { inStock: true, ...(r.stock_count !== null && r.stock_count <= 0 ? { backorder: true as const } : {}) };
  return { inStock: true, ...(left < cap ? { maxQuantity: left } : {}), ...(settings.showLeft && left <= settings.showLeftAt ? { onlyLeft: left } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------------
// The shared steps of a change

/** Copies the count from this change's rows, and says whether the variant can be bought. */
const applyStatement = (env: Env, op: string): D1PreparedStatement =>
  env.DB.prepare(
    "UPDATE product_variants SET stock_count = c.count_after, " +
      "in_stock = CASE WHEN c.count_after IS NULL THEN in_stock WHEN c.count_after > 0 OR stock_backorder = 1 THEN 1 ELSE 0 END " +
      "FROM stock_changes c WHERE c.op = ? AND c.variant_id = product_variants.id AND product_variants.brand_id = ?",
  ).bind(op, getBrandId(env));

/**
 * Cached pages are dropped only when they would now say something wrong: a variant sold out or came back, or "Only 3 left" has another
 * number. An ordinary sale leaves the cache alone.
 */
const bumpIfShown = (env: Env, op: string, settings: StockSettings): D1PreparedStatement =>
  env.DB.prepare(
    "UPDATE brands SET content_version = content_version + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM stock_changes c WHERE c.op = ? AND " +
      "((c.count_after > 0) <> (c.count_after - c.delta > 0) OR (MIN(c.count_after, c.count_after - c.delta) <= ? AND MAX(c.count_after, c.count_after - c.delta) > 0)))",
  ).bind(getBrandId(env), op, settings.showLeft ? settings.showLeftAt : -MAX_STOCK * 2);

const NAME = "i.product_title || CASE WHEN i.variant_title IN ('', 'Default') THEN '' ELSE ' (' || i.variant_title || ')' END";

// ---------------------------------------------------------------------------------------------------------------------
// A sale

/** Event type on the order when more was sold than there was. */
export const OVERSOLD = "oversold";

/**
 * Takes an order's items off the count. Goes in the batch that makes the order, after its items: the order exists once, so this happens once.
 * When there was not enough, the order is held for review, says so in its timeline, and the owner gets an email.
 */
export async function saleStatements(env: Env, orderId: string, anyCounted: boolean): Promise<D1PreparedStatement[]> {
  if (!anyCounted) return [];
  const brandId = getBrandId(env);
  const settings = await loadStockSettings(env);
  const op = `sale:${orderId}`;
  const oversold = `FROM order_events e WHERE e.brand_id = ? AND e.order_id = ? AND e.type = '${OVERSOLD}'`;
  return [
    env.DB.prepare(
      "UPDATE order_items SET stock_taken = quantity WHERE brand_id = ? AND order_id = ? AND requires_shipping = 1 AND variant_id IN (SELECT id FROM product_variants WHERE brand_id = ? AND stock_count IS NOT NULL)",
    ).bind(brandId, orderId, brandId),
    env.DB.prepare(
      "INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, order_id, actor) " +
        "SELECT v.brand_id, v.id, ?, -SUM(i.stock_taken), v.stock_count - SUM(i.stock_taken), 'sale', i.order_id, 'stripe' " +
        "FROM order_items i JOIN product_variants v ON v.id = i.variant_id AND v.brand_id = i.brand_id WHERE i.brand_id = ? AND i.order_id = ? AND i.stock_taken > 0 GROUP BY v.id",
    ).bind(op, brandId, orderId),
    env.DB.prepare(
      `INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT ?, ?, ?, '${OVERSOLD}', ` +
        "'more sold than you had in stock: ' || group_concat(x.name || ', ' || x.short || ' too many', '; ') || '. Get more, or refund what you cannot send', 'stripe' " +
        `FROM (SELECT ${NAME} AS name, MIN(-c.delta, -c.count_after) AS short FROM stock_changes c JOIN product_variants v ON v.id = c.variant_id AND v.brand_id = c.brand_id ` +
        "JOIN order_items i ON i.order_id = c.order_id AND i.brand_id = c.brand_id AND i.variant_id = c.variant_id " +
        "WHERE c.op = ? AND c.count_after < 0 AND v.stock_backorder = 0 GROUP BY c.variant_id) x HAVING COUNT(*) > 0",
    ).bind(`oev_${crypto.randomUUID()}`, orderId, brandId, op),
    env.DB.prepare(
      `UPDATE orders SET needs_review = 1, note = CASE WHEN note IS NULL OR note = '' THEN 'Needs review: ' ELSE note || '; ' END || (SELECT e.message ${oversold}) ` +
        `WHERE brand_id = ? AND id = ? AND EXISTS (SELECT 1 ${oversold})`,
    ).bind(brandId, orderId, brandId, orderId, brandId, orderId),
    env.DB.prepare(
      "INSERT INTO email_outbox (id, brand_id, kind, ref, dedupe_key, to_email) SELECT ?, b.id, 'oversold', ?, ?, b.support_email FROM brands b " +
        `WHERE b.id = ? AND b.support_email <> '' AND EXISTS (SELECT 1 ${oversold}) ON CONFLICT (dedupe_key) DO NOTHING`,
    ).bind(`eml_${crypto.randomUUID()}`, orderId, `oversold:${orderId}`, brandId, brandId, orderId),
    applyStatement(env, op),
    bumpIfShown(env, op, settings),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// Items that come back

const ReturnLines = z
  .array(z.strictObject({ itemId: z.string().min(1).max(120), quantity: z.number().int().min(1).max(10_000) }))
  .min(1)
  .max(50)
  .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, "the same item is listed twice");
export type ReturnLines = z.infer<typeof ReturnLines>;

/** SQL true while the order still has the status it was read with. */
const inStatus = "EXISTS (SELECT 1 FROM orders o WHERE o.brand_id = i.brand_id AND o.id = i.order_id AND (? IS NULL OR o.fulfillment_status = ?))";

/**
 * Puts items of an order back on the count: all that were taken and have not come back, or the given numbers. An item can never come back
 * more often than it was taken. `status`: only while the order is in it (for a change of status in the same batch, before that change).
 */
export async function returnStatements(env: Env, input: { orderId: string; actor: string; op: string; lines?: ReturnLines | null; status?: string | null }): Promise<D1PreparedStatement[]> {
  const brandId = getBrandId(env);
  const lines = input.lines ? JSON.stringify(input.lines) : null;
  const status = input.status ?? null;
  const q = "CASE WHEN ?1 IS NULL THEN i.stock_taken - i.stock_returned ELSE COALESCE((SELECT json_extract(j.value, '$.quantity') FROM json_each(?1) j WHERE json_extract(j.value, '$.itemId') = i.id), 0) END";
  const settings = await loadStockSettings(env);
  return [
    env.DB.prepare(
      "INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, order_id, actor) " +
        "SELECT v.brand_id, v.id, ?2, SUM(x.q), v.stock_count + SUM(x.q), 'returned', ?3, ?4 FROM " +
        `(SELECT i.variant_id, ${q} AS q, i.stock_taken - i.stock_returned AS open FROM order_items i WHERE i.brand_id = ?5 AND i.order_id = ?3 AND ` +
        "EXISTS (SELECT 1 FROM orders o WHERE o.brand_id = i.brand_id AND o.id = i.order_id AND (?6 IS NULL OR o.fulfillment_status = ?6))) x " +
        "JOIN product_variants v ON v.id = x.variant_id AND v.brand_id = ?5 WHERE x.q > 0 AND x.q <= x.open AND v.stock_count IS NOT NULL GROUP BY v.id",
    ).bind(lines, input.op, input.orderId, input.actor, brandId, status),
    env.DB.prepare(
      `INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT ?2, ?3, ?4, 'restocked', 'Back in stock: ' || group_concat(${q} || ' x ' || ${NAME}, ', '), ?5 ` +
        `FROM order_items i WHERE i.brand_id = ?4 AND i.order_id = ?3 AND ${q} > 0 AND ${q} <= i.stock_taken - i.stock_returned AND i.variant_id IN (SELECT variant_id FROM stock_changes WHERE op = ?6) HAVING COUNT(*) > 0`,
    ).bind(lines, `oev_${crypto.randomUUID()}`, input.orderId, brandId, input.actor, input.op),
    env.DB.prepare(
      `UPDATE order_items AS i SET stock_returned = i.stock_returned + ${q} WHERE i.brand_id = ?2 AND i.order_id = ?3 AND ${q} > 0 AND ${q} <= i.stock_taken - i.stock_returned ` +
        "AND i.variant_id IN (SELECT variant_id FROM stock_changes WHERE op = ?4)",
    ).bind(lines, brandId, input.orderId, input.op),
    env.DB.prepare(
      "INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) SELECT ?, ?, ?, 'stock.returned', 'orders', ?, json_group_array(json_object('variantId', variant_id, 'added', delta)) FROM stock_changes WHERE op = ? HAVING COUNT(*) > 0",
    ).bind(`aud_${crypto.randomUUID()}`, brandId, input.actor, input.orderId, input.op),
    applyStatement(env, input.op),
    bumpIfShown(env, input.op, settings),
  ];
}

/** A cancelled order is opened again: what went back in stock comes off again. Runs before the change of status, while it is still cancelled. */
export async function retakeStatements(env: Env, input: { orderId: string; actor: string; op: string }): Promise<D1PreparedStatement[]> {
  const brandId = getBrandId(env);
  return [
    env.DB.prepare(
      "INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, order_id, actor) " +
        "SELECT v.brand_id, v.id, ?, -SUM(i.stock_returned), v.stock_count - SUM(i.stock_returned), 'sale', i.order_id, ? " +
        `FROM order_items i JOIN product_variants v ON v.id = i.variant_id AND v.brand_id = i.brand_id WHERE i.brand_id = ? AND i.order_id = ? AND i.stock_returned > 0 AND v.stock_count IS NOT NULL AND ${inStatus} GROUP BY v.id`,
    ).bind(input.op, input.actor, brandId, input.orderId, "cancelled", "cancelled"),
    env.DB.prepare("UPDATE order_items SET stock_returned = 0 WHERE brand_id = ? AND order_id = ? AND variant_id IN (SELECT variant_id FROM stock_changes WHERE op = ?)").bind(brandId, input.orderId, input.op),
    applyStatement(env, input.op),
    bumpIfShown(env, input.op, await loadStockSettings(env)),
  ];
}

const ReturnInput = z.strictObject({ orderId: z.string().min(1).max(120), items: ReturnLines.optional() });

/** Puts items of an order back in stock (after a refund, or when a parcel comes back). Safe to repeat: nothing goes back twice. */
export async function returnToStock(env: Env, actor: Actor, raw: unknown): Promise<{ returned: { variantId: string; quantity: number; stockCount: number }[] }> {
  const input = ReturnInput.parse(raw);
  const brandId = getBrandId(env);
  const items = (
    await env.DB.prepare(
      "SELECT i.id, i.stock_taken - i.stock_returned AS open, v.stock_count FROM order_items i LEFT JOIN product_variants v ON v.id = i.variant_id AND v.brand_id = i.brand_id WHERE i.brand_id = ? AND i.order_id = ? LIMIT 100",
    )
      .bind(brandId, input.orderId)
      .all<{ id: string; open: number; stock_count: number | null }>()
  ).results;
  if (items.length === 0) throw notFound("order");
  const back = items.filter((i) => i.open > 0 && i.stock_count !== null);
  if (back.length === 0) throw new ServiceError("nothing_to_return", "nothing on this order can go back: it was not counted, or it is back already", 409);
  for (const l of input.items ?? []) {
    const it = back.find((b) => b.id === l.itemId);
    if (!it || l.quantity > it.open) throw new ServiceError("too_many", "that is more than this order took off the count", 409);
  }
  const op = `back:${crypto.randomUUID()}`;
  await env.DB.batch(await returnStatements(env, { orderId: input.orderId, actor: actor.email, op, lines: input.items ?? null }));
  const rows = (await env.DB.prepare("SELECT variant_id, delta, count_after FROM stock_changes WHERE op = ?").bind(op).all<{ variant_id: string; delta: number; count_after: number }>()).results;
  if (rows.length === 0) throw new ServiceError("nothing_to_return", "somebody else just put these back", 409);
  return { returned: rows.map((r) => ({ variantId: r.variant_id, quantity: r.delta, stockCount: r.count_after })) };
}

// ---------------------------------------------------------------------------------------------------------------------
// A person sets the count

const Count = z.number().int().min(0).max(MAX_STOCK);
/** The stock fields of a variant, for `createVariant`, `updateVariant` and `saveStock`. */
export const stockShape = {
  /** null = stop counting. */
  stockCount: Count.nullable().optional(),
  /**
   * `stockSeq` of the variant when the person saw it. Then what sold since is taken into account: seen 10, one sold, set to 12 gives 11. When
   * another person set the count since, the change is refused (`stock_changed`). Without it the count becomes exactly what is given.
   */
  stockSeq: z.number().int().min(0).optional(),
  /** Keep selling when it runs out. */
  stockBackorder: z.boolean().optional(),
  /** Its own "running low" number, null = the store's. */
  stockLowAt: z.number().int().min(0).max(1000).nullable().optional(),
};

export interface StockChange {
  variantId: string;
  stockCount?: number | null | undefined;
  stockSeq?: number | undefined;
  /** Adds to the count (or takes off). Only for a counted variant. */
  add?: number | undefined;
  stockBackorder?: boolean | undefined;
  stockLowAt?: number | null | undefined;
  /** Only for a variant that is not counted. */
  inStock?: boolean | undefined;
}

const since = "(CASE WHEN x.since IS NULL THEN 0 ELSE x.since END)";
/** Another person set the count after it was seen, or that is too long ago to tell. */
const CONFLICT =
  "(x.since IS NOT NULL AND (EXISTS (SELECT 1 FROM stock_changes c WHERE c.brand_id = v.brand_id AND c.variant_id = v.id AND c.seq > x.since AND c.op <> ?1 AND c.reason NOT IN " +
  `${BY_ITSELF}) OR (x.since > 0 AND NOT EXISTS (SELECT 1 FROM stock_changes c WHERE c.seq = x.since AND c.variant_id = v.id))))`;
const ITEMS =
  "(SELECT json_extract(value, '$.variantId') AS id, json_type(value, '$.stockCount') AS set_type, json_extract(value, '$.stockCount') AS target, json_extract(value, '$.stockSeq') AS since, json_extract(value, '$.add') AS plus FROM json_each(?2)) x";

/** The statements that set counts, back orders and low numbers. Digital products are left alone: a file never runs out. */
export function setStatements(env: Env, op: string, actor: string, items: StockChange[], reason: "correction" | "import" = "correction"): D1PreparedStatement[] {
  const brandId = getBrandId(env);
  const json = JSON.stringify(items);
  const out: D1PreparedStatement[] = [];
  if (items.some((i) => i.stockBackorder !== undefined || i.stockLowAt !== undefined)) {
    const back = "CASE json_type(j.value, '$.stockBackorder') WHEN 'true' THEN 1 WHEN 'false' THEN 0 ELSE stock_backorder END";
    out.push(
      env.DB.prepare(
        "UPDATE product_variants SET stock_low_at = CASE WHEN json_type(j.value, '$.stockLowAt') IS NULL THEN stock_low_at ELSE json_extract(j.value, '$.stockLowAt') END, " +
          `stock_backorder = ${back}, in_stock = CASE WHEN stock_count IS NULL THEN in_stock WHEN stock_count > 0 OR ${back} = 1 THEN 1 ELSE 0 END ` +
          "FROM json_each(?) j WHERE product_variants.brand_id = ? AND product_variants.id = json_extract(j.value, '$.variantId')",
      ).bind(json, brandId),
    );
  }
  if (items.some((i) => i.stockCount !== undefined || i.add !== undefined)) {
    const sold = `(SELECT COALESCE(SUM(c.delta), 0) FROM stock_changes c WHERE c.brand_id = v.brand_id AND c.variant_id = v.id AND c.seq > ${since})`;
    out.push(
      env.DB.prepare(
        "INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, actor) " +
          "SELECT brand_id, id, ?1, COALESCE(after, 0) - COALESCE(before, 0), after, ?3, ?4 FROM (SELECT v.brand_id, v.id, v.stock_count AS before, " +
          `CASE WHEN x.plus IS NOT NULL THEN v.stock_count + x.plus WHEN x.set_type = 'null' THEN NULL WHEN x.since IS NULL OR v.stock_count IS NULL THEN x.target ELSE x.target + ${sold} END AS after ` +
          `FROM ${ITEMS} JOIN product_variants v ON v.id = x.id AND v.brand_id = ?5 JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id ` +
          `WHERE (p.requires_shipping = 1 OR x.set_type = 'null') AND (x.plus IS NULL OR x.plus >= 0 OR v.stock_count + x.plus >= 0) AND (x.set_type IS NOT NULL OR x.plus IS NOT NULL) AND (x.plus IS NULL OR v.stock_count IS NOT NULL) AND NOT ${CONFLICT}) WHERE after IS NOT before`,
      ).bind(op, json, reason, actor, brandId),
      applyStatement(env, op),
    );
    // A file that had a count by mistake: without it, it can be bought.
    if (items.some((i) => i.stockCount === null)) {
      out.push(
        env.DB.prepare(
          "UPDATE product_variants SET in_stock = 1 FROM stock_changes c WHERE c.op = ? AND c.variant_id = product_variants.id AND c.count_after IS NULL AND product_variants.brand_id = ? " +
            "AND EXISTS (SELECT 1 FROM products p WHERE p.id = product_variants.product_id AND p.requires_shipping = 0)",
        ).bind(op, brandId),
      );
    }
  }
  if (items.some((i) => i.inStock !== undefined)) {
    out.push(
      env.DB.prepare(
        "UPDATE product_variants SET in_stock = json_extract(j.value, '$.inStock') FROM json_each(?) j " +
          "WHERE product_variants.brand_id = ? AND product_variants.id = json_extract(j.value, '$.variantId') AND stock_count IS NULL AND json_type(j.value, '$.inStock') IS NOT NULL",
      ).bind(json, brandId),
    );
  }
  return out;
}

interface Outcome {
  id: string;
  stock_count: number | null;
  in_stock: number;
  seq: number | null;
  changed: number;
  conflict: number;
}
const outcomeStatement = (env: Env, op: string, items: StockChange[]): D1PreparedStatement =>
  env.DB.prepare(
    "SELECT v.id, v.stock_count, v.in_stock, (SELECT MAX(c.seq) FROM stock_changes c WHERE c.brand_id = v.brand_id AND c.variant_id = v.id) AS seq, " +
      `EXISTS (SELECT 1 FROM stock_changes c WHERE c.op = ?1 AND c.variant_id = v.id) AS changed, ${CONFLICT} AS conflict FROM ${ITEMS} JOIN product_variants v ON v.id = x.id AND v.brand_id = ?3`,
  ).bind(op, JSON.stringify(items), getBrandId(env));

export const newStockOp = (): string => `set:${crypto.randomUUID()}`;
const stockConflict = (now: number | null, seq: number, title = "this variant"): ServiceError =>
  new ServiceError("stock_changed", `somebody else changed the count of ${title} while you had it open: it is ${now === null ? "not counted" : Math.max(0, now)} now. Reload and try again`, 409, { stockCount: now, stockSeq: seq });

const SaveInput = z.strictObject({
  items: z
    .array(z.strictObject({ variantId: z.string().min(1).max(120), ...stockShape, add: z.number().int().min(-MAX_STOCK).max(MAX_STOCK).optional(), inStock: z.boolean().optional() }))
    .min(1)
    .max(50)
    .refine((l) => new Set(l.map((x) => x.variantId)).size === l.length, "the same variant is listed twice")
    .refine((l) => l.every((x) => x.add === undefined || x.stockCount === undefined), "give a count or a number to add, not both"),
  reason: z.enum(["correction", "import"]).default("correction"),
});

export interface SavedStock {
  variantId: string;
  status: "saved" | "unchanged" | "conflict";
  stockCount: number | null;
  inStock: boolean;
  stockSeq: number;
}

/** Many variants at once (at most 50). A variant that another person changed meanwhile is left alone and reported as `conflict`. */
export async function saveStock(env: Env, actor: Actor, raw: unknown): Promise<{ items: SavedStock[] }> {
  const input = SaveInput.parse(raw);
  const brandId = getBrandId(env);
  const known = (
    await env.DB.prepare(
      "SELECT v.id, p.requires_shipping, v.stock_count, v.in_stock FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id WHERE v.brand_id = ? AND v.id IN (SELECT value FROM json_each(?))",
    )
      .bind(brandId, JSON.stringify(input.items.map((i) => i.variantId)))
      .all<{ id: string; requires_shipping: number; stock_count: number | null; in_stock: number }>()
  ).results;
  if (known.length !== input.items.length) throw notFound("variant");
  for (const i of input.items) {
    const k = known.find((x) => x.id === i.variantId)!;
    // Stopping to count is always fine; everything else about stock is not for a file.
    if (k.requires_shipping === 0 && !(i.stockCount === null && i.add === undefined && i.inStock === undefined && !i.stockBackorder && i.stockLowAt == null)) throw digitalError();
    if (i.add !== undefined && k.stock_count === null) throw new ServiceError("not_counted", "this variant is not counted: give it a count first", 409);
    if (i.add !== undefined && i.add < 0 && k.stock_count! + i.add < 0) throw new ServiceError("below_zero", `there ${k.stock_count === 1 ? "is" : "are"} only ${Math.max(0, k.stock_count!)}: you cannot take off more`, 409, { variantId: i.variantId });
    checkSwitch(i, k);
  }
  const op = newStockOp();
  const results = await env.DB.batch([
    ...setStatements(env, op, actor.email, input.items, input.reason),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "stock.save", "product_variants", input.items.length === 1 ? input.items[0]!.variantId : null, { reason: input.reason, items: input.items }),
    outcomeStatement(env, op, input.items),
  ]);
  const rows = new Map((results[results.length - 1]!.results as unknown as Outcome[]).map((r) => [r.id, r]));
  return {
    items: input.items.map((i) => {
      const r = rows.get(i.variantId)!;
      const settings = i.stockBackorder !== undefined || i.stockLowAt !== undefined || i.inStock !== undefined;
      return { variantId: i.variantId, status: r.conflict && i.stockCount !== undefined ? "conflict" : r.changed || settings ? "saved" : "unchanged", stockCount: r.stock_count, inStock: r.in_stock === 1, stockSeq: r.seq ?? 0 };
    }),
  };
}

export const digitalError = (): ServiceError => new ServiceError("digital_not_counted", "a digital product never runs out, so it is not counted", 409);

/** While a variant is counted, the count says whether it is in stock. A switch that says something else would be undone by the next sale. */
export function checkSwitch(input: { inStock?: boolean | undefined; stockCount?: number | null | undefined }, now: { stock_count: number | null; in_stock: number }): void {
  if (input.inStock === undefined || input.stockCount !== undefined || now.stock_count === null || input.inStock === (now.in_stock === 1)) return;
  throw new ServiceError("stock_is_counted", "the stock of this variant is counted: change the count (0 is sold out) or stop counting", 409);
}

/** For one variant: refuses when another person set the count since `stockSeq`. Asked before anything is written, and again after (`op`: this change). */
export async function checkConflict(env: Env, item: StockChange, title?: string, op = ""): Promise<void> {
  if (item.stockCount === undefined || item.stockSeq === undefined) return;
  const row = await outcomeStatement(env, op, [item]).first<Outcome>();
  if (row?.conflict) throw stockConflict(row.stock_count, row.seq ?? 0, title);
}

// ---------------------------------------------------------------------------------------------------------------------
// The Inventory page and the history

const LOW = "v.stock_count IS NOT NULL AND v.stock_count <= COALESCE(v.stock_low_at, ?)";
const SHELF = "p.brand_id = ? AND p.status <> 'archived' AND p.requires_shipping = 1";
const FROM = "FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id";

const ListInput = z.object({
  q: z.string().trim().max(100).optional(),
  show: z.enum(["all", "counted", "low", "out"]).default("all"),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().max(500).optional(),
});

export interface InventoryItem {
  variantId: string;
  productId: string;
  productTitle: string;
  productStatus: string;
  variantTitle: string;
  sku: string;
  inStock: boolean;
  stockCount: number | null;
  stockSeq: number;
  stockBackorder: boolean;
  stockLowAt: number | null;
  low: boolean;
}

export async function listInventory(env: Env, raw: unknown): Promise<{ items: InventoryItem[]; nextCursor: string | null; settings: StockSettings; counts?: { all: number; counted: number; low: number; out: number } }> {
  const input = ListInput.parse(raw ?? {});
  const brandId = getBrandId(env);
  const settings = await loadStockSettings(env);
  const where = [SHELF];
  const params: (string | number)[] = [brandId];
  if (input.q) {
    where.push("(instr(lower(p.title), ?) > 0 OR instr(lower(v.title), ?) > 0 OR instr(lower(v.sku), ?) > 0)");
    const q = input.q.toLowerCase();
    params.push(q, q, q);
  }
  if (input.show === "counted") where.push("v.stock_count IS NOT NULL");
  if (input.show === "low") {
    where.push(LOW);
    params.push(settings.lowAt);
  }
  if (input.show === "out") where.push("v.in_stock = 0");
  const cur = decodeCursor(input.cursor);
  if (cur) {
    where.push("(p.slug, v.sort_order, v.id) > (?, ?, ?)");
    params.push(String(cur[0]), Number(cur[1]), String(cur[2]));
  }
  const rows = (
    await env.DB.prepare(
      `SELECT v.id, v.product_id, p.slug, p.title AS product_title, p.status, v.title, v.sku, v.sort_order, ${STOCK_COLUMNS}, v.stock_low_at, ` +
        `(SELECT MAX(c.seq) FROM stock_changes c WHERE c.brand_id = v.brand_id AND c.variant_id = v.id) AS seq ${FROM} WHERE ${where.join(" AND ")} ORDER BY p.slug, v.sort_order, v.id LIMIT ?`,
    )
      .bind(...params, input.limit + 1)
      .all<StockRow & { id: string; product_id: string; slug: string; product_title: string; status: string; title: string; sku: string; sort_order: number; stock_low_at: number | null; seq: number | null }>()
  ).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  const counts = cur
    ? null
    : await env.DB.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(v.stock_count IS NOT NULL), 0) AS counted, COALESCE(SUM(${LOW}), 0) AS low, COALESCE(SUM(v.in_stock = 0), 0) AS out ${FROM} WHERE ${SHELF}`)
        .bind(settings.lowAt, brandId)
        .first<{ total: number; counted: number; low: number; out: number }>();
  return {
    items: page.map((r) => ({
      variantId: r.id, productId: r.product_id, productTitle: r.product_title, productStatus: r.status, variantTitle: r.title === "Default" ? "" : r.title, sku: r.sku,
      inStock: r.in_stock === 1, stockCount: r.stock_count, stockSeq: r.seq ?? 0, stockBackorder: r.stock_backorder === 1, stockLowAt: r.stock_low_at,
      low: r.stock_count !== null && r.stock_count <= (r.stock_low_at ?? settings.lowAt),
    })),
    nextCursor: rows.length > input.limit && last ? encodeCursor([last.slug, last.sort_order, last.id]) : null,
    settings,
    ...(counts ? { counts: { all: counts.total, counted: counts.counted, low: counts.low, out: counts.out } } : {}),
  };
}

/** For Home: counted variants of products in the store that are low or have run out. */
export async function lowStockCount(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n ${FROM} WHERE v.brand_id = ?1 AND v.stock_count IS NOT NULL AND p.status = 'active' AND p.requires_shipping = 1 AND v.stock_count <= COALESCE(v.stock_low_at, ` +
      "(SELECT json_extract(value_json, '$.lowAt') FROM content_blocks WHERE brand_id = ?1 AND key = ?2), ?3)",
  )
    .bind(getBrandId(env), SETTINGS_KEY, DEFAULT_STOCK_SETTINGS.lowAt)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export interface StockHistoryItem {
  id: number;
  at: string;
  change: number;
  countAfter: number | null;
  reason: "sale" | "returned" | "correction" | "import";
  actor: string;
  order: { id: string; number: number } | null;
}

export async function stockHistory(env: Env, variantId: string, raw: unknown = {}): Promise<{ items: StockHistoryItem[]; nextCursor: number | null }> {
  const input = z.object({ limit: z.number().int().min(1).max(100).default(30), cursor: z.number().int().positive().optional() }).parse(raw);
  const brandId = getBrandId(env);
  const known = await env.DB.prepare("SELECT 1 AS ok FROM product_variants WHERE brand_id = ? AND id = ?").bind(brandId, variantId).first();
  if (!known) throw notFound("variant");
  const rows = (
    await env.DB.prepare(
      "SELECT c.seq, c.created_at, c.delta, c.count_after, c.reason, c.actor, c.order_id, o.number FROM stock_changes c LEFT JOIN orders o ON o.id = c.order_id AND o.brand_id = c.brand_id " +
        `WHERE c.brand_id = ? AND c.variant_id = ? ${input.cursor ? "AND c.seq < ?" : ""} ORDER BY c.seq DESC LIMIT ?`,
    )
      .bind(brandId, variantId, ...(input.cursor ? [input.cursor] : []), input.limit + 1)
      .all<{ seq: number; created_at: string; delta: number; count_after: number | null; reason: StockHistoryItem["reason"]; actor: string; order_id: string | null; number: number | null }>()
  ).results;
  const page = rows.slice(0, input.limit);
  return {
    items: page.map((r) => ({ id: r.seq, at: r.created_at, change: r.delta, countAfter: r.count_after, reason: r.reason, actor: r.actor, order: r.order_id && r.number !== null ? { id: r.order_id, number: r.number } : null })),
    nextCursor: rows.length > input.limit ? page[page.length - 1]!.seq : null,
  };
}

/** Old history goes, a few hundred rows an hour. It looks only at the oldest rows, so an hour with nothing to do costs next to nothing. */
export async function pruneStockHistory(env: Env): Promise<void> {
  try {
    await env.DB.prepare(
      `DELETE FROM stock_changes WHERE seq IN (SELECT seq FROM (SELECT seq, created_at FROM stock_changes NOT INDEXED WHERE brand_id = ? ORDER BY seq LIMIT 300) WHERE created_at < datetime('now', '${KEEP}'))`,
    )
      .bind(getBrandId(env))
      .run();
  } catch (err) {
    console.error("stock: history could not be pruned", err);
  }
}
