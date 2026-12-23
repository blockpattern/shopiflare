import { getBrandId, mediaUrl } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { serviceAccountStatus } from "../merchant/auth.ts";
import { createApiDataSource, deleteProductInput, insertProductInput, listProducts, MerchantApiError, type MerchantClient, registerGcp } from "../merchant/client.ts";
import { type Approval, approvalFor, buildOffer, type BuiltOffer, CONDITIONS, issuesFor, type Market, type OfferSource } from "../merchant/mapping.ts";
import { auditStatement, parseCountries } from "./audit.ts";
import { type Actor, chunk, newId, requireOwner, runBatch } from "./products-common.ts";

// Google Merchant Center sync (Merchant API v1). Admin logic lives here; the routes and the cron handler are thin wrappers.
//
// Free-plan budget (CLAUDE.md): 50 subrequests and 50 D1 queries per invocation, 10 ms CPU. One run therefore makes at most
// MAX_OPS_PER_RUN product calls (+1 token call, +MAX_STATUS_PAGES list calls) and a bounded number of D1 statements. Whatever does not fit
// is picked up by the next run (the hourly cron, or the admin's "Sync now" which repeats until nothing remains).

export const DEFAULT_OPS_PER_RUN = 15;
export const MAX_OPS_PER_RUN = 20;
const MAX_STATUS_PAGES = 5;
const MAX_STATUS_WRITES_PER_RUN = 12;
const MAX_ATTEMPTS = 5;
/** Re-read Google's verdicts at most this often when nothing else asks for it (the cron runs hourly). */
const STATUS_REFRESH_MS = 50 * 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------------
// Configuration

export interface MerchantConfig {
  enabled: boolean;
  merchantId: string | null;
  dataSource: string | null;
  contentLanguage: string;
  condition: (typeof CONDITIONS)[number];
  feedBrand: string | null;
  developerRegisteredAt: string | null;
  lastRunAt: string | null;
  lastRunStatus: string | null;
  lastRunMessage: string | null;
  lastStatusPullAt: string | null;
}

interface ConfigRow {
  enabled: number;
  merchant_id: string | null;
  data_source: string | null;
  content_language: string;
  item_condition: string;
  feed_brand: string | null;
  developer_registered_at: string | null;
  last_run_at: string | null;
  last_run_status: string | null;
  last_run_message: string | null;
  last_status_pull_at: string | null;
}

export async function loadConfig(env: Env): Promise<MerchantConfig> {
  const row = await env.DB.prepare(
    "SELECT enabled, merchant_id, data_source, content_language, item_condition, feed_brand, developer_registered_at, last_run_at, last_run_status, last_run_message, last_status_pull_at FROM merchant_center WHERE brand_id = ?",
  )
    .bind(getBrandId(env))
    .first<ConfigRow>();
  const condition = CONDITIONS.find((c) => c === row?.item_condition) ?? "NEW";
  return {
    enabled: row?.enabled === 1,
    merchantId: row?.merchant_id ?? null,
    dataSource: row?.data_source ?? null,
    contentLanguage: row?.content_language ?? "en",
    condition,
    feedBrand: row?.feed_brand ?? null,
    developerRegisteredAt: row?.developer_registered_at ?? null,
    lastRunAt: row?.last_run_at ?? null,
    lastRunStatus: row?.last_run_status ?? null,
    lastRunMessage: row?.last_run_message ?? null,
    lastStatusPullAt: row?.last_status_pull_at ?? null,
  };
}

/** What still blocks a sync. Empty means ready. */
export function readiness(env: Env, cfg: MerchantConfig): string[] {
  const out: string[] = [];
  if (!serviceAccountStatus(env).configured) out.push("add the Google service account key (GOOGLE_SERVICE_ACCOUNT_JSON secret)");
  if (!cfg.merchantId) out.push("enter the Merchant Center ID");
  if (!cfg.dataSource) out.push("create or enter an API data source");
  return out;
}

const blankToNull = (v: unknown): unknown => (typeof v === "string" && v.trim() === "" ? null : v);

const SettingsInput = z.object({
  enabled: z.boolean(),
  merchantId: z.preprocess(blankToNull, z.string().trim().regex(/^\d{1,20}$/, "the Merchant Center ID is digits only").nullable()),
  dataSource: z.preprocess(blankToNull, z.string().trim().max(200).nullable()),
  contentLanguage: z.string().trim().toLowerCase().regex(/^[a-z]{2}$/, "use a two-letter language code such as en"),
  condition: z.enum(CONDITIONS),
  feedBrand: z.preprocess(blankToNull, z.string().trim().max(70).nullable()),
});

/** A bare numeric id becomes `accounts/{merchant}/dataSources/{id}`; a full name must belong to the same account. */
function normaliseDataSource(value: string | null, merchantId: string | null): string | null {
  if (!value) return null;
  if (!merchantId) throw new ServiceError("invalid_input", "enter the Merchant Center ID before the data source", 400);
  if (/^\d{1,20}$/.test(value)) return `accounts/${merchantId}/dataSources/${value}`;
  const m = /^accounts\/(\d{1,20})\/dataSources\/(\d{1,20})$/.exec(value);
  if (!m) throw new ServiceError("invalid_input", "the data source is a number or looks like accounts/123/dataSources/456", 400);
  if (m[1] !== merchantId) throw new ServiceError("invalid_input", "the data source belongs to a different Merchant Center account", 400);
  return value;
}

async function offersOnGoogle(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM merchant_offers WHERE brand_id = ? AND input_name IS NOT NULL").bind(getBrandId(env)).first<{ n: number }>();
  return row?.n ?? 0;
}

export async function updateMerchantSettings(env: Env, actor: Actor, raw: unknown): Promise<MerchantConfig> {
  requireOwner(actor, "change the Google Merchant Center settings");
  const parsed = SettingsInput.safeParse(raw);
  if (!parsed.success) throw new ServiceError("invalid_input", parsed.error.issues.map((i) => i.message).join("; "), 400);
  const input = parsed.data;
  const before = await loadConfig(env);
  const dataSource = normaliseDataSource(input.dataSource, input.merchantId);

  // Offers already on Google belong to one account and one data source: moving them silently would strand them there.
  if ((input.merchantId !== before.merchantId || dataSource !== before.dataSource) && (await offersOnGoogle(env)) > 0) {
    throw new ServiceError("merchant_locked", "products are already on Google: turn syncing off and remove them in Merchant Center before changing the account or data source", 409);
  }
  if (input.enabled) {
    const problems = readiness(env, { ...before, merchantId: input.merchantId, dataSource });
    if (problems.length) throw new ServiceError("merchant_not_ready", `Before syncing: ${problems.join("; ")}`, 409);
  }
  const brandId = getBrandId(env);
  await runBatch(env, [
    env.DB.prepare(
      "INSERT INTO merchant_center (brand_id, enabled, merchant_id, data_source, content_language, item_condition, feed_brand, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT (brand_id) DO UPDATE SET enabled = excluded.enabled, merchant_id = excluded.merchant_id, data_source = excluded.data_source, content_language = excluded.content_language, item_condition = excluded.item_condition, feed_brand = excluded.feed_brand, updated_at = excluded.updated_at",
    ).bind(brandId, input.enabled ? 1 : 0, input.merchantId, dataSource, input.contentLanguage, input.condition, input.feedBrand, new Date().toISOString()),
    auditStatement(env, actor.email, "merchant.settings", "merchant_center", String(brandId), {
      before: { enabled: before.enabled, merchantId: before.merchantId, dataSource: before.dataSource, condition: before.condition, feedBrand: before.feedBrand, contentLanguage: before.contentLanguage },
      after: { enabled: input.enabled, merchantId: input.merchantId, dataSource, condition: input.condition, feedBrand: input.feedBrand, contentLanguage: input.contentLanguage },
    }),
  ]);
  return loadConfig(env);
}

function clientFor(env: Env, fetchImpl?: typeof fetch): MerchantClient {
  return { env, fetchImpl: fetchImpl ?? fetch };
}

/** One-time setup: tells Google which Cloud project calls the API (guide "Register as a developer"). The service account must already be an Admin user in Merchant Center. */
export async function registerDeveloper(env: Env, actor: Actor, raw: unknown, fetchImpl?: typeof fetch): Promise<MerchantConfig> {
  requireOwner(actor, "register with Google");
  const cfg = await loadConfig(env);
  if (!cfg.merchantId) throw new ServiceError("merchant_not_ready", "enter and save the Merchant Center ID first", 409);
  if (!serviceAccountStatus(env).configured) throw new ServiceError("merchant_not_ready", "add the Google service account key first", 409);
  const email = z.string().trim().email().max(200).safeParse((raw as { developerEmail?: unknown } | null)?.developerEmail ?? actor.email);
  if (!email.success) throw new ServiceError("invalid_input", "the developer contact must be an email address", 400);
  try {
    await registerGcp(clientFor(env, fetchImpl), cfg.merchantId, email.data);
  } catch (err) {
    // Google answers 409 "... is already registered" when this Cloud project was registered before. That is the state we want, so record it.
    if (!(err instanceof MerchantApiError && err.httpStatus === 409 && /already registered/i.test(err.message))) throw err;
  }
  const now = new Date().toISOString();
  await runBatch(env, [
    env.DB.prepare("UPDATE merchant_center SET developer_registered_at = ?, updated_at = ? WHERE brand_id = ?").bind(now, now, getBrandId(env)),
    auditStatement(env, actor.email, "merchant.register", "merchant_center", String(getBrandId(env)), { developerEmail: email.data }),
  ]);
  return loadConfig(env);
}

/** Creates the API data source that offers are inserted into, and saves it. No feed label or language, so one source serves every market. */
export async function createDataSource(env: Env, actor: Actor, raw: unknown, fetchImpl?: typeof fetch): Promise<MerchantConfig> {
  requireOwner(actor, "create a data source");
  const cfg = await loadConfig(env);
  if (!cfg.merchantId) throw new ServiceError("merchant_not_ready", "enter and save the Merchant Center ID first", 409);
  if (cfg.dataSource) throw new ServiceError("merchant_locked", "a data source is already saved", 409);
  const name = z.string().trim().min(1).max(80).safeParse((raw as { displayName?: unknown } | null)?.displayName ?? "Shopiflare API");
  if (!name.success) throw new ServiceError("invalid_input", "give the data source a name (up to 80 characters)", 400);
  const created = await createApiDataSource(clientFor(env, fetchImpl), cfg.merchantId, name.data);
  const full = typeof created?.name === "string" ? created.name : "";
  if (!normaliseDataSourceOrNull(full, cfg.merchantId)) throw new ServiceError("merchant_bad_response", "Google created the data source but returned no usable name", 502);
  await runBatch(env, [
    env.DB.prepare("INSERT INTO merchant_center (brand_id, data_source, updated_at) VALUES (?, ?, ?) ON CONFLICT (brand_id) DO UPDATE SET data_source = excluded.data_source, updated_at = excluded.updated_at").bind(getBrandId(env), full, new Date().toISOString()),
    auditStatement(env, actor.email, "merchant.data_source", "merchant_center", String(getBrandId(env)), { dataSource: full }),
  ]);
  return loadConfig(env);
}

function normaliseDataSourceOrNull(value: string, merchantId: string): string | null {
  try {
    return normaliseDataSource(value, merchantId);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// What we want on Google

interface Desired {
  key: string;
  variantId: string;
  country: string;
  built: BuiltOffer;
}

interface OfferRow {
  id: string;
  variant_id: string;
  country: string;
  offer_id: string;
  content_hash: string | null;
  input_name: string | null;
  state: string;
  last_error: string | null;
  attempts: number;
  approval: string;
  issues_json: string | null;
}

/** Markets are the enabled currencies' countries that the store also ships to. */
export async function loadMarkets(env: Env): Promise<{ markets: Market[]; domain: string }> {
  const brandId = getBrandId(env);
  const [brand, cur] = await Promise.all([
    env.DB.prepare("SELECT domain, allowed_countries FROM brands WHERE id = ?").bind(brandId).first<{ domain: string; allowed_countries: string }>(),
    env.DB.prepare("SELECT currency, countries_json FROM brand_currencies WHERE brand_id = ? AND enabled = 1 ORDER BY currency").bind(brandId).all<{ currency: string; countries_json: string | null }>(),
  ]);
  if (!brand) throw new ServiceError("brand_not_found", "brand not found", 503);
  const allowed = new Set(parseCountries(brand.allowed_countries).map((c) => c.toUpperCase()));
  const seen = new Set<string>();
  const markets: Market[] = [];
  for (const row of cur.results) {
    for (const c of parseCountries(row.countries_json ?? "[]").map((x) => x.toUpperCase())) {
      if (!/^[A-Z]{2}$/.test(c) || !allowed.has(c) || seen.has(c)) continue;
      seen.add(c);
      markets.push({ country: c, currency: row.currency });
    }
  }
  return { markets, domain: brand.domain };
}

async function loadDesired(env: Env, cfg: MerchantConfig): Promise<{ desired: Desired[]; markets: Market[] }> {
  const brandId = getBrandId(env);
  const { markets, domain } = await loadMarkets(env);
  if (markets.length === 0) return { desired: [], markets };
  const [rows, media] = await Promise.all([
    // Digital products are left out. Google's list of unsupported Shopping content names eBooks (for ads), streaming and digital subscriptions, and
    // does not say that other downloads are allowed in free listings (support.google.com/merchants/answer/6150006, read 2026-12-23). An offer
    // that was sent before its product became digital is removed like any other that is no longer wanted.
    env.DB.prepare(
      "SELECT p.id AS product_id, p.slug, p.title AS product_title, p.description_html, v.id AS variant_id, v.sku, v.title AS variant_title, v.in_stock, v.stock_backorder = 1 AND v.stock_count <= 0 AS owed, vp.currency, vp.amount_minor " +
        "FROM products p JOIN product_variants v ON v.product_id = p.id AND v.brand_id = p.brand_id " +
        "LEFT JOIN variant_prices vp ON vp.variant_id = v.id AND vp.brand_id = p.brand_id " +
        "WHERE p.brand_id = ? AND p.status = 'active' AND p.requires_shipping = 1 ORDER BY p.slug, v.sort_order, v.sku",
    )
      .bind(brandId)
      .all<{ product_id: string; slug: string; product_title: string; description_html: string; variant_id: string; sku: string; variant_title: string; in_stock: number; owed: number | null; currency: string | null; amount_minor: number | null }>(),
    env.DB.prepare(
      "SELECT product_id, variant_id, r2_key, external_url FROM product_media WHERE kind = 'image' AND product_id IN (SELECT id FROM products WHERE brand_id = ? AND status = 'active') ORDER BY product_id, sort_order",
    )
      .bind(brandId)
      .all<{ product_id: string; variant_id: string | null; r2_key: string | null; external_url: string | null }>(),
  ]);
  const origin = `https://${domain}`;
  const mediaBase = (env.MEDIA_BASE_URL ?? "").replace(/\/+$/, "") || `${origin}/media`;
  const abs = (u: string): string => (/^https:\/\//i.test(u) ? u : "");

  const imagesByProduct = new Map<string, { variantId: string | null; url: string }[]>();
  for (const m of media.results) {
    const url = abs(mediaUrl({ mediaBase }, { r2Key: m.r2_key, externalUrl: m.external_url }));
    if (!url) continue;
    const list = imagesByProduct.get(m.product_id) ?? [];
    list.push({ variantId: m.variant_id, url });
    imagesByProduct.set(m.product_id, list);
  }
  const variants = new Map<string, OfferSource>();
  const perProduct = new Map<string, number>();
  for (const r of rows.results) {
    let v = variants.get(r.variant_id);
    if (!v) {
      perProduct.set(r.product_id, (perProduct.get(r.product_id) ?? 0) + 1);
      const all = imagesByProduct.get(r.product_id) ?? [];
      // A variant's own pictures first, then the product's shared ones, without repeats.
      const ordered = [...all.filter((i) => i.variantId === r.variant_id), ...all.filter((i) => !i.variantId)].map((i) => i.url);
      v = {
        productId: r.product_id,
        slug: r.slug,
        productTitle: r.product_title,
        descriptionHtml: r.description_html,
        variantId: r.variant_id,
        sku: r.sku,
        variantTitle: r.variant_title,
        inStock: r.in_stock === 1 && r.owed !== 1, // on back order is not "in stock", and Google asks for a date with "backorder"
        siblings: 1,
        images: [...new Set(ordered)],
        prices: new Map<string, number>(),
      };
      variants.set(r.variant_id, v);
    }
    if (r.currency && r.amount_minor !== null) (v.prices as Map<string, number>).set(r.currency, r.amount_minor);
  }
  for (const v of variants.values()) v.siblings = perProduct.get(v.productId) ?? 1;

  const settings = { origin, contentLanguage: cfg.contentLanguage, condition: cfg.condition, feedBrand: cfg.feedBrand, dataSource: cfg.dataSource ?? "" };
  const desired: Desired[] = [];
  for (const v of variants.values()) {
    for (const market of markets) {
      desired.push({ key: `${v.variantId}|${market.country}`, variantId: v.variantId, country: market.country, built: await buildOffer(v, market, settings) });
    }
  }
  return { desired, markets };
}

// ---------------------------------------------------------------------------------------------------------------------
// The run

export interface SyncOptions {
  trigger: "cron" | "manual";
  actor?: string;
  fetchImpl?: typeof fetch;
  limit?: number;
  now?: Date;
}

export interface SyncResult {
  ran: boolean;
  skipped: "off" | "not_ready" | null;
  pushed: number;
  removed: number;
  blocked: number;
  failed: number;
  unchanged: number;
  /** Planned changes that did not fit this run. A manual sync repeats until this is 0. */
  remaining: number;
  statusPulled: boolean;
  /** Set when the run had to stop early (credentials, permissions, quota): the reason. A manual sync must not repeat. */
  stopped: string | null;
  message: string;
}

type Op =
  | { kind: "push"; d: Desired; ex: OfferRow | undefined; built: Extract<BuiltOffer, { ok: true }> }
  | { kind: "remove"; ex: OfferRow; blockedReason: string | null; d: Desired | undefined };

const cut = (text: string, n: number): string => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

const KEY_ERRORS = new Set(["merchant_auth_failed", "merchant_key_invalid", "merchant_key_missing"]);
/** Failures that affect the whole run (credentials, permissions, quota), not one offer. */
function stopsRun(err: unknown): boolean {
  return (err instanceof MerchantApiError && err.stopsRun) || (err instanceof ServiceError && KEY_ERRORS.has(err.code));
}

export async function runSync(env: Env, opts: SyncOptions): Promise<SyncResult> {
  const result: SyncResult = { ran: false, skipped: null, pushed: 0, removed: 0, blocked: 0, failed: 0, unchanged: 0, remaining: 0, statusPulled: false, stopped: null, message: "" };
  const cfg = await loadConfig(env);
  if (!cfg.enabled) return { ...result, skipped: "off", message: "Syncing is off." };
  const problems = readiness(env, cfg);
  if (problems.length) return { ...result, skipped: "not_ready", message: `Not ready: ${problems.join("; ")}.` };
  const merchantId = cfg.merchantId!;
  const dataSource = cfg.dataSource!;

  const brandId = getBrandId(env);
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const limit = Math.max(1, Math.min(opts.limit ?? DEFAULT_OPS_PER_RUN, MAX_OPS_PER_RUN));
  const client = clientFor(env, opts.fetchImpl);
  const stmts: D1PreparedStatement[] = [];
  let fatal: string | null = null;
  result.ran = true;

  try {
    const [{ desired }, existingRes] = await Promise.all([
      loadDesired(env, cfg),
      env.DB.prepare("SELECT id, variant_id, country, offer_id, content_hash, input_name, state, last_error, attempts, approval, issues_json FROM merchant_offers WHERE brand_id = ?").bind(brandId).all<OfferRow>(),
    ]);
    const existing = new Map(existingRes.results.map((r) => [`${r.variant_id}|${r.country}`, r]));
    const wanted = new Set(desired.map((d) => d.key));

    // ---- plan
    const ops: Op[] = [];
    const blockedWrites: { id: string; variantId: string; country: string; offerId: string; reason: string }[] = [];
    const localDeletes: string[] = [];
    for (const d of desired) {
      const ex = existing.get(d.key);
      if (!d.built.ok) {
        result.blocked++;
        if (ex?.input_name) ops.push({ kind: "remove", ex, blockedReason: d.built.reason, d });
        else if (!ex || ex.state !== "blocked" || ex.last_error !== d.built.reason) blockedWrites.push({ id: ex?.id ?? newId("mof"), variantId: d.variantId, country: d.country, offerId: d.built.offerId, reason: d.built.reason });
        continue;
      }
      if (ex && ex.state === "synced" && ex.content_hash === d.built.hash) result.unchanged++;
      else if (ex && ex.state === "error" && ex.content_hash === d.built.hash && ex.attempts >= MAX_ATTEMPTS && opts.trigger !== "manual") result.failed++;
      else ops.push({ kind: "push", d, ex, built: d.built });
    }
    for (const ex of existing.values()) {
      if (wanted.has(`${ex.variant_id}|${ex.country}`)) continue;
      if (ex.input_name) ops.push({ kind: "remove", ex, blockedReason: null, d: undefined });
      else localDeletes.push(ex.id);
    }
    // Take things down before putting things up.
    ops.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "remove" ? -1 : 1));
    const todo = ops.slice(0, limit);
    result.remaining = ops.length - todo.length;

    // ---- act
    for (const [i, op] of todo.entries()) {
      try {
        if (op.kind === "push") {
          const res = await insertProductInput(client, merchantId, dataSource, op.built.input);
          if (typeof res?.name !== "string" || !res.name) throw new ServiceError("merchant_bad_response", "Google accepted the product but returned no name", 502);
          stmts.push(
            env.DB.prepare(
              "INSERT INTO merchant_offers (id, brand_id, variant_id, country, offer_id, content_hash, input_name, state, last_error, attempts, synced_at, approval, issues_json) VALUES (?, ?, ?, ?, ?, ?, ?, 'synced', NULL, 0, ?, 'pending', NULL) " +
                "ON CONFLICT (brand_id, variant_id, country) DO UPDATE SET offer_id = excluded.offer_id, content_hash = excluded.content_hash, input_name = excluded.input_name, state = 'synced', last_error = NULL, attempts = 0, synced_at = excluded.synced_at, approval = 'pending', issues_json = NULL",
            ).bind(op.ex?.id ?? newId("mof"), brandId, op.d.variantId, op.d.country, op.built.offerId, op.built.hash, res.name, nowIso),
          );
          result.pushed++;
        } else {
          await deleteProductInput(client, op.ex.input_name!, dataSource);
          if (op.blockedReason) {
            stmts.push(
              env.DB.prepare("UPDATE merchant_offers SET state = 'blocked', last_error = ?, input_name = NULL, content_hash = NULL, approval = 'unknown', issues_json = NULL WHERE id = ? AND brand_id = ?").bind(cut(op.blockedReason, 300), op.ex.id, brandId),
            );
          } else stmts.push(env.DB.prepare("DELETE FROM merchant_offers WHERE id = ? AND brand_id = ?").bind(op.ex.id, brandId));
          result.removed++;
        }
      } catch (err) {
        const message = cut(err instanceof Error ? err.message : "unknown error", 300);
        // A refused key, a missing permission or a rate limit says nothing about this offer: stop, mark nothing, and try again next run.
        if (stopsRun(err)) {
          fatal = message;
          result.remaining = ops.length - i;
          break;
        }
        result.failed++;
        if (op.kind === "push") {
          stmts.push(
            env.DB.prepare(
              "INSERT INTO merchant_offers (id, brand_id, variant_id, country, offer_id, content_hash, state, last_error, attempts) VALUES (?, ?, ?, ?, ?, ?, 'error', ?, 1) " +
                "ON CONFLICT (brand_id, variant_id, country) DO UPDATE SET offer_id = excluded.offer_id, state = 'error', last_error = excluded.last_error, " +
                "attempts = CASE WHEN merchant_offers.content_hash IS excluded.content_hash THEN merchant_offers.attempts + 1 ELSE 1 END, content_hash = excluded.content_hash",
            ).bind(op.ex?.id ?? newId("mof"), brandId, op.d.variantId, op.d.country, op.built.offerId, op.built.hash, message),
          );
        } else {
          stmts.push(env.DB.prepare("UPDATE merchant_offers SET state = 'error', last_error = ?, attempts = attempts + 1 WHERE id = ? AND brand_id = ?").bind(message, op.ex.id, brandId));
        }
      }
    }

    // ---- local bookkeeping that needs no network
    for (const group of chunk(blockedWrites, 40)) {
      stmts.push(
        env.DB.prepare(
          "INSERT INTO merchant_offers (id, brand_id, variant_id, country, offer_id, state, last_error) " +
            "SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.variantId'), json_extract(value, '$.country'), json_extract(value, '$.offerId'), 'blocked', json_extract(value, '$.reason') FROM json_each(?) WHERE true " +
            "ON CONFLICT (brand_id, variant_id, country) DO UPDATE SET offer_id = excluded.offer_id, state = 'blocked', last_error = excluded.last_error",
        ).bind(brandId, JSON.stringify(group.map((g) => ({ ...g, reason: cut(g.reason, 300) })))),
      );
    }
    for (const group of chunk(localDeletes, 40)) {
      stmts.push(env.DB.prepare("DELETE FROM merchant_offers WHERE brand_id = ? AND id IN (SELECT value FROM json_each(?))").bind(brandId, JSON.stringify(group)));
    }

    // ---- Google's verdicts
    const due = !cfg.lastStatusPullAt || now.getTime() - Date.parse(cfg.lastStatusPullAt) >= STATUS_REFRESH_MS;
    const anyOnGoogle = result.pushed > 0 || existingRes.results.some((r) => r.input_name);
    if (!fatal && anyOnGoogle && (opts.trigger === "manual" || due)) {
      try {
        const writes = await pullStatuses(env, client, merchantId, existingRes.results);
        stmts.push(...writes);
        result.statusPulled = true;
      } catch (err) {
        if (stopsRun(err)) fatal = cut(err instanceof Error ? err.message : "unknown error", 300);
        else result.message = `Could not read Google's status: ${cut(err instanceof Error ? err.message : "unknown error", 160)}`;
      }
    }
  } catch (err) {
    fatal = cut(err instanceof Error ? err.message : "unknown error", 300);
  }

  result.stopped = fatal;
  const status = fatal ? "error" : result.failed > 0 ? "partial" : "ok";
  const summary = fatal
    ? `Stopped: ${fatal}`
    : [`${result.pushed} sent`, `${result.removed} removed`, `${result.unchanged} already up to date`, result.blocked ? `${result.blocked} held back` : "", result.failed ? `${result.failed} failed` : "", result.remaining ? `${result.remaining} still to do` : ""].filter(Boolean).join(", ") + ".";
  result.message = fatal ? summary : result.message ? `${summary} ${result.message}` : summary;
  stmts.push(
    env.DB.prepare(
      "UPDATE merchant_center SET last_run_at = ?, last_run_status = ?, last_run_message = ?" + (result.statusPulled ? ", last_status_pull_at = ?" : "") + " WHERE brand_id = ?",
    ).bind(...[nowIso, status, cut(result.message, 400), ...(result.statusPulled ? [nowIso] : []), brandId]),
  );
  if (opts.trigger === "manual" && opts.actor) stmts.push(auditStatement(env, opts.actor, "merchant.sync", "merchant_center", String(brandId), { pushed: result.pushed, removed: result.removed, failed: result.failed, remaining: result.remaining }));
  // Everything this run learned is written in one go; a crash before this point only means the next run repeats idempotent calls.
  for (const group of chunk(stmts, 40)) await runBatch(env, group);
  return result;
}

/** Reads Google's products and returns the writes for offers whose approval or issues changed (bounded per run). */
async function pullStatuses(env: Env, client: MerchantClient, merchantId: string, rows: OfferRow[]): Promise<D1PreparedStatement[]> {
  const byKey = new Map(rows.filter((r) => r.input_name).map((r) => [`${r.country}|${r.offer_id}`, r]));
  const writes: D1PreparedStatement[] = [];
  let token: string | undefined;
  let loggedUnknown = false;
  for (let page = 0; page < MAX_STATUS_PAGES; page++) {
    const res = await listProducts(client, merchantId, token);
    for (const p of res.products ?? []) {
      const row = byKey.get(`${String(p?.feedLabel ?? "")}|${String(p?.offerId ?? "")}`);
      if (!row || writes.length >= MAX_STATUS_WRITES_PER_RUN) continue;
      // A product that is still being processed has no status yet: keep "pending" rather than claiming anything.
      const approval: Approval = p?.productStatus ? approvalFor(row.country, p.productStatus) : "pending";
      // Diagnostic (VERIFY item): Google sent a status but none of its country lists names this country. Log one trimmed example per pull so the real shape can be read in Workers Logs.
      if (approval === "unknown" && p?.productStatus && !loggedUnknown) {
        loggedUnknown = true;
        console.warn("merchant: status without a verdict for", row.country, JSON.stringify(p.productStatus).slice(0, 1500));
      }
      const issues = p?.productStatus ? issuesFor(row.country, p.productStatus) : [];
      const issuesJson = issues.length ? JSON.stringify(issues) : null;
      if (approval === row.approval && issuesJson === row.issues_json) continue;
      writes.push(env.DB.prepare("UPDATE merchant_offers SET approval = ?, issues_json = ? WHERE id = ? AND brand_id = ?").bind(approval, issuesJson, row.id, getBrandId(env)));
    }
    token = res.nextPageToken;
    if (!token) break;
  }
  return writes;
}

// ---------------------------------------------------------------------------------------------------------------------
// What the admin screen shows

export async function merchantOverview(env: Env) {
  const brandId = getBrandId(env);
  const config = await loadConfig(env);
  const [counts, offers, marketInfo] = await Promise.all([
    env.DB.prepare("SELECT state, approval, COUNT(*) AS n FROM merchant_offers WHERE brand_id = ? GROUP BY state, approval").bind(brandId).all<{ state: string; approval: string; n: number }>(),
    env.DB.prepare(
      "SELECT o.id, o.country, o.offer_id, o.state, o.last_error, o.approval, o.issues_json, o.synced_at, p.title AS product_title, v.title AS variant_title " +
        "FROM merchant_offers o LEFT JOIN product_variants v ON v.id = o.variant_id LEFT JOIN products p ON p.id = v.product_id WHERE o.brand_id = ? " +
        "ORDER BY (o.state = 'error') DESC, (o.approval = 'disapproved') DESC, (o.state = 'blocked') DESC, (o.approval = 'pending') DESC, p.title, o.country LIMIT 200",
    )
      .bind(brandId)
      .all<{ id: string; country: string; offer_id: string; state: string; last_error: string | null; approval: string; issues_json: string | null; synced_at: string | null; product_title: string | null; variant_title: string | null }>(),
    loadMarkets(env).catch(() => ({ markets: [] as Market[], domain: "" })),
  ]);
  const tally = { total: 0, synced: 0, blocked: 0, error: 0, pending: 0, approved: 0, disapproved: 0, approvalPending: 0, approvalUnknown: 0 };
  for (const c of counts.results) {
    tally.total += c.n;
    if (c.state === "synced") tally.synced += c.n;
    else if (c.state === "blocked") tally.blocked += c.n;
    else if (c.state === "error") tally.error += c.n;
    else tally.pending += c.n;
    if (c.approval === "approved") tally.approved += c.n;
    else if (c.approval === "disapproved") tally.disapproved += c.n;
    else if (c.approval === "pending") tally.approvalPending += c.n;
    else tally.approvalUnknown += c.n;
  }
  return {
    config,
    serviceAccount: serviceAccountStatus(env),
    missing: readiness(env, config),
    markets: marketInfo.markets,
    counts: tally,
    offers: offers.results.map((o) => ({
      id: o.id,
      country: o.country,
      offerId: o.offer_id,
      title: o.product_title ? (o.variant_title && !/^default/i.test(o.variant_title) ? `${o.product_title} (${o.variant_title})` : o.product_title) : o.offer_id,
      state: o.state,
      error: o.last_error,
      approval: o.approval,
      issues: parseIssues(o.issues_json),
      syncedAt: o.synced_at,
    })),
  };
}

function parseIssues(json: string | null): unknown[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** Manual "Sync now": same as the cron run, audited, owner only. */
export async function syncNow(env: Env, actor: Actor, fetchImpl?: typeof fetch): Promise<SyncResult> {
  requireOwner(actor, "sync with Google");
  return runSync(env, { trigger: "manual", actor: actor.email, ...(fetchImpl ? { fetchImpl } : {}) });
}
