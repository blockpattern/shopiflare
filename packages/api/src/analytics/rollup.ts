import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { addDays } from "../services/audit.ts";
import { LIMITS } from "./types.ts";

// Daily roll-ups of `an_sessions` (docs/notes/analytics-plan.md section 5) and the retention sweep.
//
// ONE SOURCE OF TRUTH FOR THE MATHS. The SELECTs below (`sessionFactsSelect`, `visitorFactsSelect`, `pageFactsSelect`) are used twice:
// here, wrapped in INSERT ... SELECT to fill the `an_daily_*` tables, and in query.ts, run live over the days that are not rolled up yet.
// Because both paths run the same text, a number cannot depend on whether its day happened to be rolled up (tests prove it).
//
// CONCURRENCY. Many admin requests can start `rollupPending` at once (every summary request does, through waitUntil). Each day is
// rolled up in ONE `env.DB.batch` (a D1 batch is one transaction, and a D1 database processes one write at a time, so two batches
// never interleave; VERIFY on a real D1). Every INSERT of the batch is guarded by `NOT EXISTS (an_rollups row for this day)`, and the
// last statement inserts that row. Whichever batch runs second sees the row written by the first and inserts nothing, so a day can
// never be counted twice. If a batch fails half way it rolls back as a whole, so there is never a half rolled-up day.
//
// D1 FREE BUDGET. 4 statements per day, at most 7 days per call, plus one statement to find the days and one for the sweep:
// at most 30 queries (the limit is 50 per invocation, and the summary request that triggers this already used about 10).

export const MAX_ROLLUP_DAYS_PER_CALL = 7;
/** Raw sessions deleted per call. Each deleted row also rewrites its index entries, so this bounds rows written (about 4 per session). */
export const MAX_DELETE_PER_CALL = 500;

/** Bounce (plan section 2): one page view, no interaction (add to cart, checkout, second page view) and no order. */
const BOUNCE = "pageviews = 1 AND interacted = 0 AND order_id IS NULL";

/** Weighted sums; `weight` is 1 normally and N for a visit admitted by 1-in-N sampling. Revenue is weighted too: it is an estimate while sampling. */
export const SESSION_AGGREGATES = [
  "SUM(weight) AS sessions",
  `SUM(CASE WHEN ${BOUNCE} THEN weight ELSE 0 END) AS bounces`,
  "SUM(pageviews * weight) AS pageviews",
  "SUM(engaged_ms * weight) AS engaged_ms",
  "SUM(product_viewed * weight) AS product_sessions",
  "SUM(cart_added * weight) AS cart_sessions",
  "SUM(checkout_started * weight) AS checkout_sessions",
  "SUM(CASE WHEN order_id IS NOT NULL THEN weight ELSE 0 END) AS orders",
  "SUM(revenue_minor * weight) AS revenue_minor",
].join(", ");

export const SESSION_FACT_COLUMNS = "day, country, region, device, browser, os, channel, source, campaign, landing, currency, sessions, bounces, pageviews, engaged_ms, product_sessions, cart_sessions, checkout_sessions, orders, revenue_minor";
export const VISITOR_FACT_COLUMNS = "day, country, device, browser, os, visitors";
export const PAGE_FACT_COLUMNS = "day, path, views, sessions, entrances, exits";

/**
 * One row per (day, every dimension, currency). Blank dimension -> ''. `where` is a condition on `an_sessions` (unqualified columns).
 * Output column order: brand_id, day, country, region, device, browser, os, channel, source, campaign, landing, currency, then aggregates.
 * GROUP BY uses ordinals because an alias such as `country` would resolve to the raw column and treat NULL and '' as different groups.
 */
export function sessionFactsSelect(where: string): string {
  return (
    "SELECT brand_id, day, COALESCE(country, '') AS country, COALESCE(region, '') AS region, COALESCE(device, '') AS device, COALESCE(browser, '') AS browser, " +
    "COALESCE(os, '') AS os, COALESCE(channel, '') AS channel, COALESCE(source, '') AS source, COALESCE(campaign, '') AS campaign, entry_path AS landing, " +
    `COALESCE(currency, '') AS currency, ${SESSION_AGGREGATES} FROM an_sessions WHERE ${where} GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12`
  );
}

/**
 * Distinct visitors per (day, country, device, browser, os). A visitor is a daily hash, so it has one value per dimension; the
 * inner GROUP BY takes each visitor once (MAX(weight) because every session of a visitor carries the same weight) and the outer one
 * adds the weights up. Output: brand_id, day, country, device, browser, os, visitors.
 */
export function visitorFactsSelect(where: string): string {
  return (
    "SELECT brand_id, day, country, device, browser, os, SUM(w) AS visitors FROM (" +
    "SELECT brand_id, day, visitor_hash, COALESCE(country, '') AS country, COALESCE(device, '') AS device, COALESCE(browser, '') AS browser, COALESCE(os, '') AS os, MAX(weight) AS w " +
    `FROM an_sessions WHERE ${where} GROUP BY 1, 2, 3, 4, 5, 6, 7) GROUP BY 1, 2, 3, 4, 5, 6`
  );
}

/**
 * Page level facts. `where` is a condition on `an_sessions` written with the alias `s` (for example `s.brand_id = ? AND s.day = ?`) and is
 * applied three times, so its bound parameters must be passed three times (`PAGE_FACT_WHERE_REPEATS`).
 * views: every entry of `pages_json` (the stored journey is capped at LIMITS.maxPagesPerSession entries); sessions: visits that saw the
 * page at least once; entrances/exits come from `entry_path` / `exit_path`, which stay exact even when the journey was capped.
 * `json_valid` keeps one malformed journey from failing the whole roll-up. Output: brand_id, day, path, views, sessions, entrances, exits.
 */
export const PAGE_FACT_WHERE_REPEATS = 3;
// json_each yields the bare text of a string element (not JSON), and json_extract on that would fail the whole statement with
// "malformed JSON"; the CASE (evaluated in order, unlike AND) only looks inside objects.
const PAGE_PATH = "CASE WHEN j.type = 'object' THEN json_extract(j.value, '$.p') END";
export function pageFactsSelect(where: string): string {
  return (
    "SELECT brand_id, day, path, SUM(views) AS views, SUM(sessions) AS sessions, SUM(entrances) AS entrances, SUM(exits) AS exits FROM (" +
    `SELECT s.brand_id AS brand_id, s.day AS day, ${PAGE_PATH} AS path, COUNT(*) * s.weight AS views, s.weight AS sessions, 0 AS entrances, 0 AS exits ` +
    `FROM an_sessions s, json_each(CASE WHEN json_valid(s.pages_json) THEN s.pages_json ELSE '[]' END) j WHERE ${where} AND typeof(${PAGE_PATH}) = 'text' GROUP BY s.id, 3 ` +
    `UNION ALL SELECT s.brand_id, s.day, s.entry_path, 0, 0, s.weight, 0 FROM an_sessions s WHERE ${where} ` +
    `UNION ALL SELECT s.brand_id, s.day, s.exit_path, 0, 0, 0, s.weight FROM an_sessions s WHERE ${where}` +
    ") GROUP BY 1, 2, 3"
  );
}

const GUARD = "NOT EXISTS (SELECT 1 FROM an_rollups WHERE brand_id = ? AND day = ?)";

/** The statements that roll up one day. They are only meaningful together, in one batch, in this order. */
export function rollupDayStatements(env: Env, brandId: number, day: string, nowMs: number): D1PreparedStatement[] {
  const base = [brandId, day];
  const guardParams = [brandId, day];
  const plain = `brand_id = ? AND day = ? AND ${GUARD}`;
  const aliased = `s.brand_id = ? AND s.day = ? AND NOT EXISTS (SELECT 1 FROM an_rollups r WHERE r.brand_id = s.brand_id AND r.day = s.day)`;
  return [
    env.DB.prepare(
      `INSERT INTO an_daily_sessions (brand_id, day, country, region, device, browser, os, channel, source, campaign, landing, currency, sessions, bounces, pageviews, engaged_ms, product_sessions, cart_sessions, checkout_sessions, orders, revenue_minor) ${sessionFactsSelect(plain)}`,
    ).bind(...base, ...guardParams),
    env.DB.prepare(`INSERT INTO an_daily_visitors (brand_id, day, country, device, browser, os, visitors) ${visitorFactsSelect(plain)}`).bind(...base, ...guardParams),
    env.DB.prepare(`INSERT INTO an_daily_pages (brand_id, day, path, views, sessions, entrances, exits) ${pageFactsSelect(aliased)}`).bind(...Array.from({ length: PAGE_FACT_WHERE_REPEATS }, () => base).flat()),
    // Last: it marks the day done. INSERT OR IGNORE + the same guard; RETURNING tells the caller whether THIS batch rolled the day up.
    // `rolled_at` is the unix ms of the run; `sampled` is 1 when the day holds a visit admitted by sampling (weight > 1). The roll-up
    // tables do not keep weights, so this column is what keeps the "estimate" flag exact after the raw visits are pruned
    // (read by query.ts `sampledStmt`).
    env.DB.prepare(
      `INSERT OR IGNORE INTO an_rollups (brand_id, day, rolled_at, sampled) SELECT ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM an_sessions WHERE brand_id = ? AND day = ? AND weight > 1) THEN 1 ELSE 0 END WHERE ${GUARD} RETURNING day`,
    ).bind(brandId, day, nowMs, brandId, day, ...guardParams),
  ];
}

/** Rolls up one day. Returns false when another run had already done it (nothing was written). Exported for tests that simulate the race. */
export async function rollupDay(env: Env, day: string, nowMs: number = Date.now()): Promise<boolean> {
  const results = await env.DB.batch(rollupDayStatements(env, getBrandId(env), day, nowMs));
  const marker = results[results.length - 1] as D1Result<{ day: string }> | undefined;
  return (marker?.results?.length ?? 0) > 0;
}

const YMD = /^\d{4}-\d{2}-\d{2}$/;

export interface RollupResult {
  rolledDays: string[];
  deletedSessions: number;
}

/**
 * Rolls up completed days (store-local day <= today - LIMITS.rollupAfterDays, so today and yesterday stay live), oldest first, at most
 * `maxDays` (7) per call, then deletes raw sessions older than LIMITS.rawRetentionDays whose day is already rolled up (max 500 per call).
 * `today` is the store-local date; `an_sessions.day` is already store-local, so `timezone` is only validated and not needed for conversions.
 *
 * Finding the days: everything after the newest rolled-up day (MAX(day) is one index probe) up to the cutoff that has sessions. Looking
 * only forward keeps this cheap: raw sessions of rolled days stay for 180 days and must not be re-read on every request. A session that
 * arrives for a day older than the newest rolled-up day (it cannot happen with the ingest rules) is still counted correctly, live, but
 * is not rolled up.
 */
export async function rollupPending(env: Env, opts: { today: string; timezone: string; maxDays?: number; nowMs?: number }): Promise<RollupResult> {
  if (!YMD.test(opts.today)) throw new Error("rollupPending: today must be YYYY-MM-DD");
  const brandId = getBrandId(env);
  const maxDays = Math.max(0, Math.min(opts.maxDays ?? MAX_ROLLUP_DAYS_PER_CALL, MAX_ROLLUP_DAYS_PER_CALL));
  const nowMs = opts.nowMs ?? Date.now();
  const cutoff = addDays(opts.today, -LIMITS.rollupAfterDays);

  const rolledDays: string[] = [];
  if (maxDays > 0) {
    const candidates = await env.DB.prepare(
      "SELECT day FROM an_sessions WHERE brand_id = ? AND day > COALESCE((SELECT MAX(day) FROM an_rollups WHERE brand_id = ?), '') AND day <= ? GROUP BY day ORDER BY day LIMIT ?",
    )
      .bind(brandId, brandId, cutoff, maxDays)
      .all<{ day: string }>();
    for (const { day } of candidates.results) {
      if (await rollupDay(env, day, nowMs)) rolledDays.push(day);
    }
  }

  // Retention sweep: only rows whose day is rolled up, so nothing that a report still needs live is ever deleted.
  const floor = addDays(opts.today, -LIMITS.rawRetentionDays);
  const deleted = await env.DB.prepare(
    "DELETE FROM an_sessions WHERE brand_id = ? AND id IN (SELECT id FROM an_sessions WHERE brand_id = ? AND day < ? AND day IN (SELECT day FROM an_rollups WHERE brand_id = ? AND day < ?) LIMIT ?) RETURNING id",
  )
    .bind(brandId, brandId, floor, brandId, floor, MAX_DELETE_PER_CALL)
    .all<{ id: string }>();
  return { rolledDays, deletedSessions: deleted.results.length };
}
