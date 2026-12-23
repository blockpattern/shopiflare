import { getBrandId } from "@shopiflare/shared";
import type { Addon, StoreEvent, StoreEventType } from "../addon.ts";
import type { Env } from "../env.ts";
import { runtime, type HostDeps } from "./runtime.ts";

// What happened in the store, handed to add-ons. Nothing extra is written when an order changes: every change already leaves a line in
// `order_events`, in the same transaction as the change (and nothing ever deletes from it, so its row numbers only go up). A new sign-up leaves one
// in `store_events`. Each add-on has its own place in those two lists and is given what is new since then. So an add-on can never slow down or
// break an order, and a store without add-ons does nothing.
//
// At least once: when an add-on fails, or two Workers run at the same moment, it can see an event again. An add-on must cope with that
// (a unique key on the order is enough). A new add-on starts at "now": orders from before it was installed are not handed over.

/** How many events go in one call. After a failure fewer, so one bad event is found quickly and holds up few good ones. */
const GROUPS = [50, 10, 1];
const TRIES = 6;
/** An add-on that was away for longer than this does not get old news (nobody wants a review request for last summer's order). */
const OLDEST = "-30 days";
const ORDER_TYPES: Record<string, StoreEventType> = { created: "order.paid", shipped: "order.shipped", delivered: "order.delivered", cancelled: "order.cancelled", refund: "order.refunded", refund_synced: "order.refunded" };
/** Queries and outside calls one add-on may make for one group of events. */
const EVENT_CALLS = 4;
type Source = "orders" | "signups";
const TOP: Record<Source, string> = { orders: "SELECT COALESCE(MAX(rowid), 0) FROM order_events", signups: "SELECT COALESCE(MAX(seq), 0) FROM store_events" };
const wants = (a: Addon, source: Source): boolean => Boolean(a.events?.on.some((t) => (source === "signups") === (t === "subscriber.added")));

interface Place {
  at: number;
  fails: number;
  /** Which of GROUPS is used until `until` is passed. */
  level?: number;
  until?: number;
  error?: string;
}

/** Marks where add-ons that listen for the first time begin. Runs when an add-on is first used, before anything it could miss. */
export async function startPlaces(env: Env, addons: readonly Addon[]): Promise<void> {
  const list = addons.flatMap((a) => (["orders", "signups"] as const).filter((s) => wants(a, s)).map((s) =>
    env.DB.prepare(`INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (?, ?, ?, json_object('at', (${TOP[s]}), 'fails', 0)) ON CONFLICT (brand_id, addon_id, key) DO NOTHING`).bind(getBrandId(env), a.id, `events:${s}`)));
  if (list.length) await env.DB.batch(list);
}

/** Gives every add-on that listens what is new. Call it with add-ons that went through `ensureTables`. */
export async function pumpEvents(env: Env, addons: readonly Addon[], deps: HostDeps): Promise<void> {
  const listening = addons.filter((a) => a.events);
  if (!listening.length) return;
  const [places, top] = await env.DB.batch([
    env.DB.prepare("SELECT addon_id, key, value FROM addon_state WHERE brand_id = ? AND key IN ('events:orders', 'events:signups')").bind(getBrandId(env)),
    env.DB.prepare(`SELECT (${TOP.orders}) AS orders, (${TOP.signups}) AS signups`),
  ]);
  const placeOf = new Map((places!.results as { addon_id: string; key: string; value: string }[]).map((r) => [`${r.addon_id} ${r.key}`, JSON.parse(r.value) as Place]));
  const newest = top!.results[0] as Record<Source, number>;
  for (const addon of listening) for (const source of ["orders", "signups"] as const) {
    if (!wants(addon, source)) continue;
    const key = `events:${source}`;
    const place = placeOf.get(`${addon.id} ${key}`);
    // A place past the end means the database was put back from a copy, whose rows can be numbered again: start at the newest.
    if (!place || place.at > newest[source]) await save(env, addon.id, key, { at: newest[source], fails: 0 }, true);
    else if (place.at < newest[source]) await give(env, addon, source, key, place, newest[source], deps);
  }
}

interface Row { seq: number; at: string; order_id: string; type: string; email: string; source: string | null }

async function give(env: Env, addon: Addon, source: Source, key: string, place: Place, newest: number, deps: HostDeps): Promise<void> {
  const level = place.until !== undefined && place.at < place.until ? (place.level ?? 0) : 0;
  const size = GROUPS[level]!;
  const types = Object.keys(ORDER_TYPES).filter((t) => addon.events!.on.includes(ORDER_TYPES[t]!));
  const sql = source === "orders"
    ? `SELECT rowid AS seq, order_id, type, created_at AS at FROM order_events WHERE rowid > ?1 AND rowid <= ?2 AND brand_id = ?3 AND type IN (SELECT value FROM json_each(?4)) AND created_at > datetime('now', '${OLDEST}') ORDER BY rowid LIMIT ?5`
    : `SELECT e.seq, s.email, s.source, e.created_at AS at FROM store_events e JOIN email_signups s ON s.id = e.ref AND s.brand_id = e.brand_id WHERE e.seq > ?1 AND e.seq <= ?2 AND e.brand_id = ?3 AND e.type IN (SELECT value FROM json_each(?4)) AND e.created_at > datetime('now', '${OLDEST}') ORDER BY e.seq LIMIT ?5`;
  const rows = (await env.DB.prepare(sql).bind(place.at, newest, getBrandId(env), JSON.stringify(source === "orders" ? types : ["subscriber.added"]), size).all<Row>()).results;
  const end = rows.length === size ? rows[rows.length - 1]!.seq : newest;
  const passed: Place = place.until !== undefined && end < place.until ? { at: end, fails: 0, level, until: place.until } : { at: end, fails: 0 };
  if (!rows.length) return await save(env, addon.id, key, passed);

  const events = rows.map((r): StoreEvent =>
    source === "orders" ? { seq: r.seq, type: ORDER_TYPES[r.type]! as Exclude<StoreEventType, "subscriber.added">, orderId: r.order_id, at: r.at } : { seq: r.seq, type: "subscriber.added", email: r.email, source: r.source ?? null, at: r.at },
  );
  const failed = (error: string): Place => {
    if (size > 1) return { at: place.at, fails: 0, level: level + 1, until: end, error };
    // The reason stays on the Add-ons page until the next event goes well.
    return place.fails + 1 >= TRIES ? { at: end, fails: 0, error } : { at: place.at, fails: place.fails + 1, level, until: place.until ?? end, error };
  };
  // Written down as failed before it is tried: when the Worker is stopped half way (it used too much time), the next run still knows.
  await save(env, addon.id, key, failed("it was stopped before it finished"));
  try {
    await addon.events!.handle(events, { ...runtime(env, addon, deps), calls: EVENT_CALLS });
    await save(env, addon.id, key, passed);
  } catch (err) {
    console.error(`add-on ${addon.id}: events failed`, err);
    await save(env, addon.id, key, failed((err instanceof Error ? err.message : "unknown").slice(0, 200)));
  }
}

async function save(env: Env, addonId: string, key: string, place: Place, reset = false): Promise<void> {
  // Never backwards: a slower Worker must not undo what a faster one finished.
  await env.DB.prepare(
    "INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (?, ?, ?, ?) ON CONFLICT (brand_id, addon_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now') " +
      "WHERE json_extract(excluded.value, '$.at') >= json_extract(addon_state.value, '$.at') OR ?",
  )
    .bind(getBrandId(env), addonId, key, JSON.stringify(place), reset ? 1 : 0)
    .run();
}
