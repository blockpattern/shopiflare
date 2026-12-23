import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { DEFAULT_TIME_ZONE, isValidTimeZone } from "../analytics/time.ts";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, DayString, addDays, auditStatement, bumpVersionStatement, loadBrand, newId, notFound } from "./audit.ts";
import { type DiscountRow, normalizeCode } from "./checkout-codes.ts";

// Discount codes for the admin. What a code does at the checkout is in services/checkout-codes.ts. Every change bumps `content_version`,
// because the checkout page shows its code field only while the store has a code that works.

const MONEY_MAX = 99_999_999;
const Amounts = z.record(z.string().regex(/^[A-Z]{3}$/), z.number().int().min(1).max(MONEY_MAX));
const Fields = {
  /** Letters, digits, - and _: it goes into Stripe's metadata, and people type it. */
  code: z.string().transform(normalizeCode).pipe(z.string().regex(/^[A-Z0-9][A-Z0-9_-]{2,39}$/, "use 3 to 40 letters, numbers, - or _")),
  kind: z.enum(["percent", "amount"]),
  /** Basis points: 1000 is 10%. */
  percentBp: z.number().int().min(1).max(10_000).nullable(),
  /** By currency, in minor units. */
  amounts: Amounts,
  minimums: Amounts,
  scope: z.enum(["all", "chosen"]),
  productIds: z.array(z.string().min(1).max(120)).max(200),
  collectionIds: z.array(z.string().min(1).max(120)).max(200),
  /** Days in the store's time zone; the last day counts in full. */
  startsOn: DayString.nullable(),
  endsOn: DayString.nullable(),
  maxUses: z.number().int().min(1).max(1_000_000).nullable(),
  oncePerCustomer: z.boolean(),
  active: z.boolean(),
};
const CreateInput = z.strictObject({
  actor: Actor,
  code: Fields.code,
  kind: Fields.kind,
  percentBp: Fields.percentBp.default(null),
  amounts: Fields.amounts.default({}),
  minimums: Fields.minimums.default({}),
  scope: Fields.scope.default("all"),
  productIds: Fields.productIds.default([]),
  collectionIds: Fields.collectionIds.default([]),
  startsOn: Fields.startsOn.default(null),
  endsOn: Fields.endsOn.default(null),
  maxUses: Fields.maxUses.default(null),
  oncePerCustomer: Fields.oncePerCustomer.default(false),
  active: Fields.active.default(true),
});
const UpdateInput = z.strictObject({ actor: Actor, id: z.string().min(1).max(120), ...z.object(Fields).partial().shape });

interface Row extends DiscountRow {
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface DiscountView {
  id: string;
  code: string;
  kind: "percent" | "amount";
  percentBp: number | null;
  amounts: Record<string, number>;
  minimums: Record<string, number>;
  scope: "all" | "chosen";
  productIds: string[];
  collectionIds: string[];
  startsOn: string | null;
  endsOn: string | null;
  maxUses: number | null;
  oncePerCustomer: boolean;
  active: boolean;
  /** Working now, not yet, not any more, all used, or switched off. */
  state: "on" | "scheduled" | "ended" | "used_up" | "off";
  uses: number;
  /** In checkouts that are open right now. */
  held: number;
  /** Taken off paid orders, by currency. */
  takenOff: { currency: string; orders: number; amountMinor: number }[];
  createdAt: string;
}

const parse = <T>(json: string | null, fallback: T): T => (json ? (JSON.parse(json) as T) : fallback);
const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** The moment a day begins in a time zone, in milliseconds. Two rounds are enough also on a day the clocks change. */
export function startOfDay(day: string, timeZone: string): number {
  const wanted = Date.parse(`${day}T00:00:00Z`);
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  let t = wanted;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    t += wanted - Date.parse(`${p["year"]}-${p["month"]}-${p["day"]}T${p["hour"]}:${p["minute"]}:00Z`);
  }
  return t;
}
function dayAt(ms: number, timeZone: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p["year"]}-${p["month"]}-${p["day"]}`;
}
const ms = (sql: string): number => Date.parse(`${sql.replace(" ", "T")}Z`);
const zoneOf = async (env: Env): Promise<string> => {
  const tz = (await loadBrand(env)).timezone;
  return isValidTimeZone(tz) ? tz : DEFAULT_TIME_ZONE;
};

function toView(r: Row, zone: string, held: number, takenOff: DiscountView["takenOff"]): DiscountView {
  const now = sqlTime(Date.now());
  return {
    id: r.id, code: r.code, kind: r.kind, percentBp: r.percent_bp, amounts: parse(r.amounts_json, {}), minimums: parse(r.minimums_json, {}), scope: r.scope, productIds: parse(r.product_ids_json, []), collectionIds: parse(r.collection_ids_json, []),
    startsOn: r.starts_at ? dayAt(ms(r.starts_at), zone) : null,
    endsOn: r.ends_at ? dayAt(ms(r.ends_at) - 1000, zone) : null,
    maxUses: r.max_uses, oncePerCustomer: r.once_per_customer === 1, active: r.active === 1,
    state: r.active !== 1 ? "off" : r.ends_at && r.ends_at <= now ? "ended" : r.max_uses !== null && r.uses >= r.max_uses ? "used_up" : r.starts_at && r.starts_at > now ? "scheduled" : "on",
    uses: r.uses, held, takenOff, createdAt: r.created_at,
  };
}

async function views(env: Env, rows: Row[]): Promise<DiscountView[]> {
  if (rows.length === 0) return [];
  const brandId = getBrandId(env);
  const ids = JSON.stringify(rows.map((r) => r.id));
  const [zone, res] = await Promise.all([
    zoneOf(env),
    env.DB.batch([
      env.DB.prepare("SELECT code_id, currency, COUNT(*) AS n, SUM(amount_minor) AS off FROM discount_uses WHERE brand_id = ? AND code_id IN (SELECT value FROM json_each(?)) AND state = 'used' GROUP BY code_id, currency ORDER BY currency").bind(brandId, ids),
      env.DB.prepare("SELECT code_id, COUNT(*) AS n FROM discount_uses WHERE brand_id = ? AND code_id IN (SELECT value FROM json_each(?)) AND state = 'held' GROUP BY code_id").bind(brandId, ids),
    ]),
  ]);
  const off = (res[0] as D1Result<{ code_id: string; currency: string; n: number; off: number }>).results;
  const held = new Map((res[1] as D1Result<{ code_id: string; n: number }>).results.map((r) => [r.code_id, r.n]));
  return rows.map((r) => toView(r, zone, held.get(r.id) ?? 0, off.filter((o) => o.code_id === r.id).map((o) => ({ currency: o.currency, orders: o.n, amountMinor: o.off }))));
}

/** Newest first, a page at a time. `q`: the start of a code. */
export async function listDiscounts(env: Env, raw: unknown): Promise<{ discounts: DiscountView[]; nextCursor: number | null }> {
  const input = z.object({ q: z.string().trim().max(40).optional(), cursor: z.number().int().positive().optional(), limit: z.number().int().min(1).max(100).default(50) }).parse(raw ?? {});
  const where = ["brand_id = ?"];
  const params: (string | number)[] = [getBrandId(env)];
  if (input.q) {
    const q = normalizeCode(input.q);
    where.push("code >= ? AND code < ?");
    params.push(q, `${q}\u{10FFFF}`);
  }
  if (input.cursor !== undefined) (where.push("rowid < ?"), params.push(input.cursor));
  const rows = (await env.DB.prepare(`SELECT rowid AS _r, * FROM discount_codes WHERE ${where.join(" AND ")} ORDER BY rowid DESC LIMIT ?`).bind(...params, input.limit + 1).all<Row & { _r: number }>()).results;
  const page = rows.slice(0, input.limit);
  return { discounts: await views(env, page), nextCursor: rows.length > input.limit ? page[page.length - 1]!._r : null };
}

async function load(env: Env, id: string): Promise<Row> {
  const row = await env.DB.prepare("SELECT * FROM discount_codes WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id).first<Row>();
  if (!row) throw notFound("discount code");
  return row;
}

/** One code, with the names of what it is for and its last orders. */
export async function getDiscount(env: Env, id: string) {
  const row = await load(env, id);
  const brandId = getBrandId(env);
  const [[view], res] = await Promise.all([
    views(env, [row]),
    env.DB.batch([
      env.DB.prepare("SELECT id, title FROM products WHERE brand_id = ? AND id IN (SELECT value FROM json_each(?)) ORDER BY title").bind(brandId, row.product_ids_json ?? "[]"),
      env.DB.prepare("SELECT o.id, o.number, u.currency, u.amount_minor, o.created_at FROM discount_uses u JOIN orders o ON o.id = u.order_id AND o.brand_id = u.brand_id WHERE u.brand_id = ? AND u.code_id = ? AND u.state = 'used' ORDER BY u.rowid DESC LIMIT 20").bind(brandId, id),
    ]),
  ]);
  const { order_prefix: prefix } = await loadBrand(env);
  return {
    discount: view!,
    products: (res[0] as D1Result<{ id: string; title: string }>).results,
    orders: (res[1] as D1Result<{ id: string; number: number; currency: string; amount_minor: number; created_at: string }>).results.map((o) => ({ id: o.id, reference: `${prefix}${o.number}`, currency: o.currency, amountMinor: o.amount_minor, createdAt: o.created_at })),
  };
}

type Complete = z.infer<typeof CreateInput>;

/** Rules between fields, and the row's values. */
async function columns(env: Env, d: Omit<Complete, "actor">): Promise<(string | number | null)[]> {
  const bad = (message: string): never => {
    throw new ServiceError("invalid_input", message, 400, { issues: [message] });
  };
  if (d.kind === "percent" && d.percentBp === null) bad("percentBp: say how much comes off");
  if (d.kind === "amount" && Object.keys(d.amounts).length === 0) bad("amounts: type an amount for at least one currency");
  if (d.scope === "chosen" && d.productIds.length === 0 && d.collectionIds.length === 0) bad("scope: choose at least one product or category");
  if (d.startsOn && d.endsOn && d.endsOn < d.startsOn) bad("endsOn: the last day is before the first");
  if (looksLikeGiftCard(d.code)) bad("code: this looks like a gift card code, choose another");
  const zone = await zoneOf(env);
  return [
    d.code, d.kind, d.kind === "percent" ? d.percentBp : null, d.kind === "amount" ? JSON.stringify(d.amounts) : null, Object.keys(d.minimums).length ? JSON.stringify(d.minimums) : null,
    d.scope, d.scope === "chosen" ? JSON.stringify(d.productIds) : null, d.scope === "chosen" ? JSON.stringify(d.collectionIds) : null,
    d.startsOn ? sqlTime(startOfDay(d.startsOn, zone)) : null, d.endsOn ? sqlTime(startOfDay(addDays(d.endsOn, 1), zone)) : null, d.maxUses, d.oncePerCustomer ? 1 : 0, d.active ? 1 : 0,
  ];
}
/** A gift card code is 16 characters without 0, O, 1, I and L; a discount code of that shape could be mistaken for one. */
const looksLikeGiftCard = (code: string): boolean => /^[2-9A-HJKMNP-Z]{16}$/.test(code.replace(/[-_]/g, ""));

const taken = (err: unknown): boolean => /UNIQUE constraint failed: discount_codes/i.test(String((err as Error)?.message ?? err));
const run = async (env: Env, statements: D1PreparedStatement[]): Promise<void> => {
  try {
    await env.DB.batch(statements);
  } catch (err) {
    if (taken(err)) throw new ServiceError("code_taken", "there is already a discount with that code", 409);
    throw err;
  }
};

export async function createDiscount(env: Env, raw: unknown) {
  const { actor, ...d } = CreateInput.parse(raw);
  const id = newId("dsc");
  const values = await columns(env, d);
  await run(env, [
    env.DB.prepare(
      "INSERT INTO discount_codes (id, brand_id, created_by, code, kind, percent_bp, amounts_json, minimums_json, scope, product_ids_json, collection_ids_json, starts_at, ends_at, max_uses, once_per_customer, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, getBrandId(env), actor, ...values),
    auditStatement(env, actor, "discount.create", "discount_codes", id, d),
    bumpVersionStatement(env),
  ]);
  return getDiscount(env, id);
}

/** Checkouts that are open keep the price they showed; a change counts for the next one. */
export async function updateDiscount(env: Env, raw: unknown) {
  const { actor, id, ...patch } = UpdateInput.parse(raw);
  const row = await load(env, id);
  const before = toView(row, await zoneOf(env), 0, []);
  const given = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const { code, kind, percentBp, amounts, minimums, scope, productIds, collectionIds, startsOn, endsOn, maxUses, oncePerCustomer, active } = { ...before, ...given } as Omit<Complete, "actor">;
  if (code !== row.code && row.uses > 0) throw new ServiceError("code_in_use", "orders were made with this code, so it keeps its name: make a new one instead", 409);
  const values = await columns(env, { code, kind, percentBp, amounts, minimums, scope, productIds, collectionIds, startsOn, endsOn, maxUses, oncePerCustomer, active });
  await run(env, [
    env.DB.prepare(
      "UPDATE discount_codes SET code = ?, kind = ?, percent_bp = ?, amounts_json = ?, minimums_json = ?, scope = ?, product_ids_json = ?, collection_ids_json = ?, starts_at = ?, ends_at = ?, max_uses = ?, once_per_customer = ?, active = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?",
    ).bind(...values, getBrandId(env), id),
    auditStatement(env, actor, "discount.update", "discount_codes", id, given),
    bumpVersionStatement(env),
  ]);
  return getDiscount(env, id);
}

/** Only a code nobody has used, or is using now. Others are switched off, so the figures and old orders keep their meaning. */
export async function deleteDiscount(env: Env, raw: unknown): Promise<{ ok: true }> {
  const input = z.strictObject({ actor: Actor, id: z.string().min(1).max(120) }).parse(raw);
  const row = await load(env, input.id);
  const brandId = getBrandId(env);
  const free = "NOT EXISTS (SELECT 1 FROM discount_uses u WHERE u.brand_id = ? AND u.code_id = ? AND u.state IN ('held', 'used'))";
  const gone = await env.DB.prepare(`DELETE FROM discount_codes WHERE brand_id = ? AND id = ? AND ${free} RETURNING id`).bind(brandId, input.id, brandId, input.id).first();
  if (!gone) throw new ServiceError("code_in_use", "this code has been used, or is in an open checkout: switch it off instead", 409);
  await env.DB.batch([auditStatement(env, input.actor, "discount.delete", "discount_codes", input.id, { code: row.code }), bumpVersionStatement(env)]);
  return { ok: true };
}
