import { convertMinor, getBrandId, localPriceMinor } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { type DsersSourceState, dsersSourceState } from "../dsers/matching.ts";
import { type Actor, auditStatement, bumpVersion, chunk, decodeCursor, encodeCursor, newId, notFound, placeholders, requireOwner, requireProduct, runBatch } from "./products-common.ts";
import { type RecomputeResult, recomputePrices } from "./pricing.ts";

// Admin pricing: the price matrix (per variant and currency, auto or manual), price history, currency settings,
// "what would change" previews, rate-change apply, the pricing rule (margin floor, markup) and the margin report.
// The pricing engine itself is `@shopiflare/shared` (localPriceMinor) and `services/pricing.ts` (recompute); this file reuses them.

/** The base currency: its price IS the variant's base price (never converted or rounded). Same constant as services/pricing.ts. */
export const BASE_CURRENCY = "USD";
const BASE_RATE_MICRO = 1_000_000;
export const RATE_STALE_DAYS = 14;
export const DEFAULT_MARGIN_FLOOR_BP = 2000;
const MAX_PRICE_MINOR = 100_000_000;
const MAX_RATE_MICRO = 100_000_000_000;
const CODE = z.string().regex(/^[A-Z]{3}$/, "currency must be a 3-letter upper-case code");

export interface CurrencyRow {
  currency: string;
  symbol: string;
  rate_micro: number;
  rate_updated_at: string;
  round_step_minor: number;
  round_ending_minor: number;
  stripe_fee_bp: number | null;
  stripe_fee_fixed_minor: number | null;
  fx_fee_bp: number | null;
  enabled: number;
  countries_json: string | null;
}

export async function loadCurrencies(env: Env, brandId: number, onlyEnabled: boolean): Promise<CurrencyRow[]> {
  return (
    await env.DB.prepare(`SELECT currency, symbol, rate_micro, rate_updated_at, round_step_minor, round_ending_minor, stripe_fee_bp, stripe_fee_fixed_minor, fx_fee_bp, enabled, countries_json FROM brand_currencies WHERE brand_id = ?${onlyEnabled ? " AND enabled = 1" : ""} ORDER BY currency LIMIT 50`)
      .bind(brandId)
      .all<CurrencyRow>()
  ).results;
}

export interface TaxSettings {
  mode: string;
  rateBp: number;
  defaultCurrency: string;
}

export async function loadTax(env: Env, brandId: number): Promise<TaxSettings> {
  const row = await env.DB.prepare("SELECT tax_mode, tax_rate_bp, default_currency FROM brands WHERE id = ?").bind(brandId).first<{ tax_mode: string; tax_rate_bp: number; default_currency: string }>();
  return { mode: row?.tax_mode ?? "none", rateBp: row?.tax_rate_bp ?? 0, defaultCurrency: row?.default_currency ?? BASE_CURRENCY };
}

// ------------------------------------------------------------------ pricing rule (margin floor, markup)

export interface PricingRule {
  marginFloorBp: number;
  markupBp: number | null;
}

const RuleSchema = z.strictObject({
  marginFloorBp: z.number().int().min(0).max(9500).optional(),
  markupBp: z.number().int().min(10001).max(100000).nullable().optional(),
});

export async function getPricingRule(env: Env): Promise<PricingRule> {
  const row = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = 'pricing_rule'").bind(getBrandId(env)).first<{ value_json: string }>();
  let parsed: Partial<PricingRule> = {};
  try {
    parsed = row ? (JSON.parse(row.value_json) as Partial<PricingRule>) : {};
  } catch {
    parsed = {};
  }
  return {
    marginFloorBp: Number.isInteger(parsed.marginFloorBp) ? (parsed.marginFloorBp as number) : DEFAULT_MARGIN_FLOOR_BP,
    markupBp: Number.isInteger(parsed.markupBp) ? (parsed.markupBp as number) : null,
  };
}

export async function updatePricingRule(env: Env, actor: Actor, raw: unknown): Promise<PricingRule> {
  requireOwner(actor, "change the pricing rule");
  const input = RuleSchema.parse(raw);
  const brandId = getBrandId(env);
  const current = await getPricingRule(env);
  const next: PricingRule = {
    marginFloorBp: input.marginFloorBp ?? current.marginFloorBp,
    markupBp: input.markupBp === undefined ? current.markupBp : input.markupBp,
  };
  await runBatch(env, [
    env.DB.prepare(
      "INSERT INTO content_blocks (brand_id, key, value_json, updated_at, updated_by) VALUES (?, 'pricing_rule', ?, datetime('now'), ?) " +
        "ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    ).bind(brandId, JSON.stringify(next), actor.email),
    auditStatement(env, brandId, actor.email, "pricing.rule", "content_blocks", "pricing_rule", { from: current, to: next }),
  ]);
  return next;
}

// ------------------------------------------------------------------ margin maths (spec v2 section 4.4)

export interface MarginFields {
  rate_micro: number;
  stripe_fee_bp: number | null;
  stripe_fee_fixed_minor: number | null;
  fx_fee_bp: number | null;
}

export interface Margin {
  stripeFeeMinor: number;
  fxFeeMinor: number;
  taxMinor: number;
  costMinor: number | null;
  marginMinor: number | null;
  marginUsdMinor: number | null;
  marginBp: number | null;
}

const ceilDiv = (a: number, b: number): number => Math.ceil(a / b);

/** Converts minor units of a currency back to USD minor units with the stored rate (half up, integer maths, sign-safe). */
export function toUsdMinor(minor: number, rateMicro: number): number {
  if (!Number.isSafeInteger(rateMicro) || rateMicro <= 0) return 0;
  const abs = Math.floor((Math.abs(minor) * 1_000_000 + Math.floor(rateMicro / 2)) / rateMicro);
  return minor < 0 ? -abs : abs;
}

/**
 * margin = amount - stripeFee - fxFee - tax - cost, all in the charge currency's minor units. Fees are the estimates stored on the
 * currency row (percentage fees round UP, so the estimate is never flattering). The cost is the primary source's unit + shipping cost in
 * USD, converted at the stored rate. `costUsdMinor` null (no source) gives a null margin.
 */
export function computeMargin(amountMinor: number, c: MarginFields, costUsdMinor: number | null, tax: Pick<TaxSettings, "mode" | "rateBp">): Margin {
  const stripeFeeMinor = ceilDiv(amountMinor * (c.stripe_fee_bp ?? 0), 10_000) + (c.stripe_fee_fixed_minor ?? 0);
  const fxFeeMinor = ceilDiv(amountMinor * (c.fx_fee_bp ?? 0), 10_000);
  const taxMinor = tax.mode === "gst_inclusive" && tax.rateBp > 0 ? Math.floor((amountMinor * tax.rateBp) / (10_000 + tax.rateBp)) : 0;
  if (costUsdMinor === null) return { stripeFeeMinor, fxFeeMinor, taxMinor, costMinor: null, marginMinor: null, marginUsdMinor: null, marginBp: null };
  let costMinor: number;
  try {
    costMinor = c.rate_micro === BASE_RATE_MICRO ? costUsdMinor : convertMinor(costUsdMinor, c.rate_micro);
  } catch {
    return { stripeFeeMinor, fxFeeMinor, taxMinor, costMinor: null, marginMinor: null, marginUsdMinor: null, marginBp: null };
  }
  const marginMinor = amountMinor - stripeFeeMinor - fxFeeMinor - taxMinor - costMinor;
  return {
    stripeFeeMinor, fxFeeMinor, taxMinor, costMinor, marginMinor,
    marginUsdMinor: toUsdMinor(marginMinor, c.rate_micro),
    marginBp: amountMinor > 0 ? Math.floor((marginMinor * 10_000) / amountMinor) : null,
  };
}

/** The auto price of one variant in one currency (throws RangeError when it cannot be computed). */
export function autoPriceMinor(baseUsdMinor: number, c: Pick<CurrencyRow, "currency" | "rate_micro" | "round_step_minor" | "round_ending_minor">): number {
  if (c.currency === BASE_CURRENCY) return baseUsdMinor;
  if (!Number.isSafeInteger(c.rate_micro) || c.rate_micro <= 0) throw new RangeError(`no usable exchange rate for ${c.currency}`);
  const amount = localPriceMinor(baseUsdMinor, c.rate_micro, { stepMinor: c.round_step_minor, endingMinor: c.round_ending_minor });
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError(`computed a non-positive price for ${c.currency}`);
  return amount;
}

// ------------------------------------------------------------------ variant views (price matrix)

export interface SourceView {
  id: string;
  variantId: string;
  supplierId: string;
  supplierName: string;
  supplierUrl: string | null;
  supplierSku: string | null;
  unitCostUsdMinor: number;
  shipCostUsdMinor: number;
  priority: number;
  notes: string | null;
  updatedAt: string;
  /** False while the unit cost is 0: a source created from the DSers screen has no cost yet, and the margin must read "cost not set", not 100%. */
  costSet: boolean;
  /** Kind of the supplier ('dsers', 'pod', 'manual'). */
  supplierKind: string;
  /** DSers hand-off (docs/notes/dsers-plan.md): the product_id DSers holds (frozen at the first export), when it was sent and when the owner marked it mapped. */
  dsersProductId: string | null;
  dsersSentAt: string | null;
  dsersMappedAt: string | null;
  /** unsent | changed | sent | mapped for a source whose supplier kind is 'dsers'; null for any other supplier. */
  dsersState: DsersSourceState | null;
}

export interface PriceCell {
  amountMinor: number;
  mode: "auto" | "manual";
  autoMinor: number | null;
  computedAt: string;
  marginMinor: number | null;
  marginBp: number | null;
}

export interface VariantView {
  id: string;
  productId: string;
  sku: string;
  title: string;
  option1Name: string | null;
  option1Value: string | null;
  option2Name: string | null;
  option2Value: string | null;
  baseUsdMinor: number;
  inStock: boolean;
  /** null = not counted. Below zero = that many are owed. */
  stockCount: number | null;
  /** Send it back with a new count, so what sold meanwhile is not lost (services/stock.ts). */
  stockSeq: number;
  stockBackorder: boolean;
  stockLowAt: number | null;
  sortOrder: number;
  suggestedBaseUsdMinor: number | null;
  prices: Record<string, PriceCell | null>;
  sources: SourceView[];
}

interface VariantDbRow {
  id: string;
  product_id: string;
  sku: string;
  title: string;
  option1_name: string | null;
  option1_value: string | null;
  option2_name: string | null;
  option2_value: string | null;
  base_price_usd_minor: number;
  in_stock: number;
  stock_count: number | null;
  stock_backorder: number;
  stock_low_at: number | null;
  stock_seq: number | null;
  sort_order: number;
}
interface SourceDbRow {
  id: string;
  variant_id: string;
  supplier_id: string;
  supplier_name: string;
  supplier_url: string | null;
  supplier_sku: string | null;
  unit_cost_usd_minor: number;
  ship_cost_usd_minor: number;
  priority: number;
  notes: string | null;
  updated_at: string;
  supplier_kind: string;
  dsers_product_id: string | null;
  dsers_sent_at: string | null;
  dsers_sent_sig: string | null;
  dsers_mapped_at: string | null;
  variant_sku: string | null;
  product_slug: string | null;
}
interface PriceDbRow {
  variant_id: string;
  currency: string;
  amount_minor: number;
  mode: string;
  computed_at: string;
}

export function toSourceView(s: SourceDbRow): SourceView {
  return {
    id: s.id, variantId: s.variant_id, supplierId: s.supplier_id, supplierName: s.supplier_name, supplierUrl: s.supplier_url, supplierSku: s.supplier_sku,
    unitCostUsdMinor: s.unit_cost_usd_minor, shipCostUsdMinor: s.ship_cost_usd_minor, priority: s.priority, notes: s.notes, updatedAt: s.updated_at,
    costSet: s.unit_cost_usd_minor > 0, supplierKind: s.supplier_kind,
    dsersProductId: s.dsers_product_id, dsersSentAt: s.dsers_sent_at, dsersMappedAt: s.dsers_mapped_at,
    dsersState: s.supplier_kind === "dsers"
      ? dsersSourceState({
          productSlug: s.product_slug ?? "", sku: s.variant_sku ?? "", dsersProductId: s.dsers_product_id, supplierUrl: s.supplier_url, supplierSku: s.supplier_sku,
          sentAt: s.dsers_sent_at, sentSig: s.dsers_sent_sig, mappedAt: s.dsers_mapped_at,
        })
      : null,
  };
}

/** The cost of one unit in USD minor units, or null when it is not known: a source with unit cost 0 means "cost not set", never "free". */
export function sourceCostUsdMinor(unitCostUsdMinor: number, shipCostUsdMinor: number): number | null {
  return unitCostUsdMinor > 0 ? unitCostUsdMinor + shipCostUsdMinor : null;
}

export const SOURCE_SELECT =
  "SELECT s.id, s.variant_id, s.supplier_id, su.name AS supplier_name, su.kind AS supplier_kind, s.supplier_url, s.supplier_sku, s.unit_cost_usd_minor, s.ship_cost_usd_minor, s.priority, s.notes, s.updated_at, " +
  "s.dsers_product_id, s.dsers_sent_at, s.dsers_sent_sig, s.dsers_mapped_at, " +
  "(SELECT sv.sku FROM product_variants sv WHERE sv.id = s.variant_id AND sv.brand_id = s.brand_id) AS variant_sku, " +
  "(SELECT sp.slug FROM products sp JOIN product_variants sv2 ON sv2.product_id = sp.id AND sv2.brand_id = sp.brand_id WHERE sv2.id = s.variant_id AND sv2.brand_id = s.brand_id) AS product_slug " +
  "FROM variant_sources s JOIN suppliers su ON su.id = s.supplier_id AND su.brand_id = s.brand_id";

export function primarySource(sources: { priority: number; id: string; unitCostUsdMinor: number; shipCostUsdMinor: number }[]): { unitCostUsdMinor: number; shipCostUsdMinor: number } | null {
  let best: (typeof sources)[number] | null = null;
  for (const s of sources) if (!best || s.priority < best.priority || (s.priority === best.priority && s.id < best.id)) best = s;
  return best;
}

export function suggestedBase(costUsdMinor: number | null, rule: PricingRule, usd: Pick<CurrencyRow, "round_step_minor" | "round_ending_minor"> | undefined): number | null {
  if (costUsdMinor === null || rule.markupBp === null) return null;
  const raw = ceilDiv(costUsdMinor * rule.markupBp, 10_000);
  try {
    return localPriceMinor(raw, BASE_RATE_MICRO, { stepMinor: usd?.round_step_minor ?? 100, endingMinor: usd?.round_ending_minor ?? 1 });
  } catch {
    return null;
  }
}

/** Builds the price matrix for every variant of the given products (at most 50 products: bound parameters stay under D1's limit). */
export async function loadVariantViews(env: Env, brandId: number, productIds: string[], currencies: CurrencyRow[], tax: TaxSettings, rule: PricingRule): Promise<Map<string, VariantView[]>> {
  const out = new Map<string, VariantView[]>();
  if (productIds.length === 0) return out;
  if (productIds.length > 50) throw new Error("loadVariantViews: at most 50 products");
  const ph = placeholders(productIds.length);
  const variants = (
    await env.DB.prepare(`SELECT id, product_id, sku, title, option1_name, option1_value, option2_name, option2_value, base_price_usd_minor, in_stock, stock_count, stock_backorder, stock_low_at, (SELECT MAX(c.seq) FROM stock_changes c WHERE c.brand_id = product_variants.brand_id AND c.variant_id = product_variants.id) AS stock_seq, sort_order FROM product_variants WHERE brand_id = ? AND product_id IN (${ph}) ORDER BY product_id, sort_order, sku LIMIT 1000`)
      .bind(brandId, ...productIds)
      .all<VariantDbRow>()
  ).results;
  const prices = (
    await env.DB.prepare(
      "SELECT vp.variant_id, vp.currency, vp.amount_minor, vp.mode, vp.computed_at FROM variant_prices vp JOIN product_variants v ON v.id = vp.variant_id AND v.brand_id = vp.brand_id " +
        `WHERE v.brand_id = ? AND v.product_id IN (${ph}) LIMIT 10000`,
    )
      .bind(brandId, ...productIds)
      .all<PriceDbRow>()
  ).results;
  const sources = (
    await env.DB.prepare(`${SOURCE_SELECT} JOIN product_variants v ON v.id = s.variant_id AND v.brand_id = s.brand_id WHERE s.brand_id = ? AND v.product_id IN (${ph}) ORDER BY s.priority, s.id LIMIT 3000`)
      .bind(brandId, ...productIds)
      .all<SourceDbRow>()
  ).results;

  const priceByVariant = new Map<string, Map<string, PriceDbRow>>();
  for (const p of prices) {
    let m = priceByVariant.get(p.variant_id);
    if (!m) priceByVariant.set(p.variant_id, (m = new Map()));
    m.set(p.currency, p);
  }
  const sourcesByVariant = new Map<string, SourceView[]>();
  for (const s of sources) {
    const list = sourcesByVariant.get(s.variant_id) ?? [];
    list.push(toSourceView(s));
    sourcesByVariant.set(s.variant_id, list);
  }
  const usd = currencies.find((c) => c.currency === BASE_CURRENCY);

  for (const v of variants) {
    const vs = sourcesByVariant.get(v.id) ?? [];
    const primary = primarySource(vs);
    const cost = primary ? sourceCostUsdMinor(primary.unitCostUsdMinor, primary.shipCostUsdMinor) : null;
    const cells: Record<string, PriceCell | null> = {};
    for (const c of currencies) {
      const row = priceByVariant.get(v.id)?.get(c.currency);
      if (!row) {
        cells[c.currency] = null;
        continue;
      }
      let auto: number | null = null;
      try {
        auto = autoPriceMinor(v.base_price_usd_minor, c);
      } catch {
        auto = null;
      }
      const m = computeMargin(row.amount_minor, c, cost, tax);
      cells[c.currency] = { amountMinor: row.amount_minor, mode: row.mode === "manual" ? "manual" : "auto", autoMinor: auto, computedAt: row.computed_at, marginMinor: m.marginMinor, marginBp: m.marginBp };
    }
    const view: VariantView = {
      id: v.id, productId: v.product_id, sku: v.sku, title: v.title,
      option1Name: v.option1_name, option1Value: v.option1_value, option2Name: v.option2_name, option2Value: v.option2_value,
      baseUsdMinor: v.base_price_usd_minor, inStock: v.in_stock === 1, stockCount: v.stock_count, stockSeq: v.stock_seq ?? 0, stockBackorder: v.stock_backorder === 1, stockLowAt: v.stock_low_at, sortOrder: v.sort_order,
      suggestedBaseUsdMinor: suggestedBase(cost, rule, usd), prices: cells, sources: vs,
    };
    const list = out.get(v.product_id) ?? [];
    list.push(view);
    out.set(v.product_id, list);
  }
  return out;
}

export interface MatrixResponse {
  currencies: { currency: string; symbol: string; rateMicro: number; isBase: boolean }[];
  variants: VariantView[];
}

export const toCurrencyColumns = (currencies: CurrencyRow[]): MatrixResponse["currencies"] =>
  currencies.map((c) => ({ currency: c.currency, symbol: c.symbol, rateMicro: c.rate_micro, isBase: c.currency === BASE_CURRENCY }));

export async function getPriceMatrix(env: Env, productId: string): Promise<MatrixResponse> {
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const [currencies, tax, rule] = await Promise.all([loadCurrencies(env, brandId, true), loadTax(env, brandId), getPricingRule(env)]);
  const views = await loadVariantViews(env, brandId, [productId], currencies, tax, rule);
  return { currencies: toCurrencyColumns(currencies), variants: views.get(productId) ?? [] };
}

// ------------------------------------------------------------------ writing prices

export interface PriceWrite {
  currency: string;
  amountMinor: number;
  mode: "auto" | "manual";
}

/**
 * Statements that bring one variant's `variant_prices` rows to `wanted`, writing `price_history` where the amount changed.
 * `existing` is the variant's current rows by currency. Returns the number of rows written.
 */
export function priceWriteStatements(env: Env, brandId: number, variantId: string, wanted: PriceWrite[], existing: Map<string, { amount_minor: number; mode: string }>, actor: string): { statements: D1PreparedStatement[]; written: number } {
  const changed = wanted.filter((w) => {
    const prior = existing.get(w.currency);
    return !prior || prior.amount_minor !== w.amountMinor || prior.mode !== w.mode;
  });
  const statements: D1PreparedStatement[] = [];
  for (const group of chunk(changed, 10)) {
    const values = group.map(() => "(?, ?, ?, ?, ?, datetime('now'))").join(", ");
    statements.push(
      env.DB.prepare(
        `INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode, computed_at) VALUES ${values} ` +
          "ON CONFLICT (variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor, mode = excluded.mode, computed_at = excluded.computed_at",
      ).bind(...group.flatMap((r) => [variantId, brandId, r.currency, r.amountMinor, r.mode])),
    );
    const amountChanged = group.filter((r) => existing.get(r.currency)?.amount_minor !== r.amountMinor);
    if (amountChanged.length > 0) {
      statements.push(
        env.DB.prepare(`INSERT INTO price_history (id, brand_id, variant_id, currency, old_minor, new_minor, actor) VALUES ${amountChanged.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}`).bind(
          ...amountChanged.flatMap((r) => [newId("ph"), brandId, variantId, r.currency, existing.get(r.currency)?.amount_minor ?? null, r.amountMinor, actor]),
        ),
      );
    }
  }
  return { statements, written: changed.length };
}

/** What every enabled currency's price should be after a base price or rate change: auto rows follow the rule, manual rows stay. */
export function planAutoPrices(baseUsdMinor: number, currencies: CurrencyRow[], existing: Map<string, { amount_minor: number; mode: string }>, sku: string): { wanted: PriceWrite[]; problems: string[] } {
  const wanted: PriceWrite[] = [];
  const problems: string[] = [];
  for (const c of currencies) {
    const prior = existing.get(c.currency);
    if (prior?.mode === "manual") continue;
    try {
      wanted.push({ currency: c.currency, amountMinor: autoPriceMinor(baseUsdMinor, c), mode: "auto" });
    } catch (err) {
      problems.push(`${sku} ${c.currency}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { wanted, problems };
}

export async function loadVariantPrices(env: Env, brandId: number, variantIds: string[]): Promise<Map<string, Map<string, { amount_minor: number; mode: string }>>> {
  const out = new Map<string, Map<string, { amount_minor: number; mode: string }>>();
  if (variantIds.length === 0) return out;
  const rows = (
    await env.DB.prepare(`SELECT variant_id, currency, amount_minor, mode FROM variant_prices WHERE brand_id = ? AND variant_id IN (${placeholders(variantIds.length)})`)
      .bind(brandId, ...variantIds)
      .all<{ variant_id: string; currency: string; amount_minor: number; mode: string }>()
  ).results;
  for (const r of rows) {
    let m = out.get(r.variant_id);
    if (!m) out.set(r.variant_id, (m = new Map()));
    m.set(r.currency, r);
  }
  return out;
}

const MoneySchema = z.number().int().min(1).max(MAX_PRICE_MINOR);
export const BasePriceSchema = z.number().int().min(1).max(10_000_000);

const MatrixSchema = z.strictObject({
  variants: z
    .array(
      z.strictObject({
        variantId: z.string().min(1).max(120),
        baseUsdMinor: BasePriceSchema.optional(),
        prices: z
          .array(
            z.discriminatedUnion("mode", [
              z.strictObject({ currency: CODE, mode: z.literal("manual"), amountMinor: MoneySchema }),
              z.strictObject({ currency: CODE, mode: z.literal("auto") }),
            ]),
          )
          .max(30)
          .optional(),
      }),
    )
    .min(1)
    .max(12),
});

/** Saves price matrix edits: base prices, manual overrides and resets to auto. Owner only. One batch. */
export async function savePriceMatrix(env: Env, actor: Actor, productId: string, raw: unknown): Promise<MatrixResponse & { problems: string[] }> {
  requireOwner(actor, "change prices");
  const input = MatrixSchema.parse(raw);
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const ids = input.variants.map((v) => v.variantId);
  if (new Set(ids).size !== ids.length) throw new ServiceError("invalid_input", "a variant appears twice", 400);

  const variants = (
    await env.DB.prepare(`SELECT id, sku, base_price_usd_minor FROM product_variants WHERE brand_id = ? AND product_id = ? AND id IN (${placeholders(ids.length)})`)
      .bind(brandId, productId, ...ids)
      .all<{ id: string; sku: string; base_price_usd_minor: number }>()
  ).results;
  if (variants.length !== ids.length) throw new ServiceError("variant_not_in_product", "a variant does not belong to this product", 400);
  const byId = new Map(variants.map((v) => [v.id, v]));
  const currencies = await loadCurrencies(env, brandId, true);
  const enabled = new Map(currencies.map((c) => [c.currency, c]));
  const existing = await loadVariantPrices(env, brandId, ids);

  const statements: D1PreparedStatement[] = [];
  const problems: string[] = [];
  const diff: Record<string, unknown>[] = [];
  for (const edit of input.variants) {
    const variant = byId.get(edit.variantId)!;
    const base = edit.baseUsdMinor ?? variant.base_price_usd_minor;
    const prior = new Map(existing.get(variant.id) ?? []);
    const manual = new Map<string, number>();
    const resetToAuto = new Set<string>();
    for (const p of edit.prices ?? []) {
      const c = enabled.get(p.currency);
      if (!c) throw new ServiceError("currency_not_enabled", `${p.currency} is not an enabled currency`, 400);
      if (p.currency === BASE_CURRENCY) {
        if (p.mode === "manual") throw new ServiceError("base_currency_is_base_price", `the ${BASE_CURRENCY} price is the base price: change baseUsdMinor instead`, 400);
        continue; // "auto" on the base currency is a no-op: it always equals the base price
      }
      if (p.mode === "manual") manual.set(p.currency, p.amountMinor);
      else resetToAuto.add(p.currency);
    }
    // Rows reset to auto are treated as not manual for planning.
    for (const code of resetToAuto) {
      const row = prior.get(code);
      if (row) prior.set(code, { ...row, mode: "auto" });
    }
    const plan = planAutoPrices(base, currencies, prior, variant.sku);
    problems.push(...plan.problems);
    const wanted: PriceWrite[] = plan.wanted.filter((w) => !manual.has(w.currency));
    for (const [currency, amountMinor] of manual) wanted.push({ currency, amountMinor, mode: "manual" });
    // Compare against the ORIGINAL rows so a reset of a manual row to the same amount still flips the mode.
    const original = existing.get(variant.id) ?? new Map();
    const writes = priceWriteStatements(env, brandId, variant.id, wanted, original, actor.email);
    statements.push(...writes.statements);
    if (base !== variant.base_price_usd_minor) {
      statements.push(env.DB.prepare("UPDATE product_variants SET base_price_usd_minor = ? WHERE brand_id = ? AND id = ?").bind(base, brandId, variant.id));
    }
    if (writes.written > 0 || base !== variant.base_price_usd_minor) {
      diff.push({ variantId: variant.id, sku: variant.sku, base: base !== variant.base_price_usd_minor ? { from: variant.base_price_usd_minor, to: base } : undefined, written: writes.written });
    }
  }
  if (diff.length > 0) {
    statements.push(bumpVersion(env, brandId), auditStatement(env, brandId, actor.email, "prices.matrix", "variant_prices", productId, { variants: diff }));
    await runBatch(env, statements);
  }
  return { ...(await getPriceMatrix(env, productId)), problems };
}

export async function listPriceHistory(env: Env, variantId: string, query: { currency?: string | undefined; limit?: number | undefined; cursor?: string | undefined }): Promise<{ items: unknown[]; nextCursor: string | null }> {
  const input = z.object({ currency: CODE.optional(), limit: z.number().int().min(1).max(100).default(50), cursor: z.string().max(300).optional() }).parse(query);
  const brandId = getBrandId(env);
  const exists = await env.DB.prepare("SELECT 1 AS ok FROM product_variants WHERE brand_id = ? AND id = ?").bind(brandId, variantId).first();
  if (!exists) throw notFound("variant");
  const cur = decodeCursor(input.cursor);
  const where = ["brand_id = ?", "variant_id = ?"];
  const params: (string | number)[] = [brandId, variantId];
  if (input.currency) {
    where.push("currency = ?");
    params.push(input.currency);
  }
  if (cur) {
    where.push("(changed_at < ? OR (changed_at = ? AND rowid < ?))");
    params.push(String(cur[0]), String(cur[0]), Number(cur[1]));
  }
  const rows = (
    await env.DB.prepare(`SELECT id, rowid AS rid, currency, old_minor, new_minor, actor, changed_at FROM price_history WHERE ${where.join(" AND ")} ORDER BY changed_at DESC, rowid DESC LIMIT ?`)
      .bind(...params, input.limit + 1)
      .all<{ id: string; rid: number; currency: string; old_minor: number | null; new_minor: number; actor: string; changed_at: string }>()
  ).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ id: r.id, currency: r.currency, oldMinor: r.old_minor, newMinor: r.new_minor, actor: r.actor, changedAt: r.changed_at })),
    nextCursor: rows.length > input.limit && last ? encodeCursor([last.changed_at, last.rid]) : null,
  };
}

// ------------------------------------------------------------------ currency settings

export interface CurrencyView {
  currency: string;
  symbol: string;
  rateMicro: number;
  rateUpdatedAt: string;
  rateStale: boolean;
  roundStepMinor: number;
  roundEndingMinor: number;
  stripeFeeBp: number | null;
  stripeFeeFixedMinor: number | null;
  fxFeeBp: number | null;
  enabled: boolean;
  countries: string[];
  isDefault: boolean;
  isBase: boolean;
}

function toCurrencyView(c: CurrencyRow, defaultCurrency: string, nowMs: number): CurrencyView {
  let countries: string[] = [];
  try {
    const v: unknown = c.countries_json ? JSON.parse(c.countries_json) : [];
    if (Array.isArray(v)) countries = v.filter((x): x is string => typeof x === "string");
  } catch {
    countries = [];
  }
  const updated = Date.parse(`${c.rate_updated_at.replace(" ", "T")}${c.rate_updated_at.endsWith("Z") ? "" : "Z"}`);
  return {
    currency: c.currency, symbol: c.symbol, rateMicro: c.rate_micro, rateUpdatedAt: c.rate_updated_at,
    rateStale: c.currency !== BASE_CURRENCY && Number.isFinite(updated) && nowMs - updated > RATE_STALE_DAYS * 86_400_000,
    roundStepMinor: c.round_step_minor, roundEndingMinor: c.round_ending_minor,
    stripeFeeBp: c.stripe_fee_bp, stripeFeeFixedMinor: c.stripe_fee_fixed_minor, fxFeeBp: c.fx_fee_bp,
    enabled: c.enabled === 1, countries, isDefault: c.currency === defaultCurrency, isBase: c.currency === BASE_CURRENCY,
  };
}

export async function listCurrencies(env: Env, nowMs: number = Date.now()): Promise<{ items: CurrencyView[] }> {
  const brandId = getBrandId(env);
  const [rows, tax] = await Promise.all([loadCurrencies(env, brandId, false), loadTax(env, brandId)]);
  return { items: rows.map((c) => toCurrencyView(c, tax.defaultCurrency, nowMs)) };
}

const CurrencySettingsSchema = z.strictObject({
  symbol: z.string().trim().min(1).max(8).optional(),
  rateMicro: z.number().int().min(1).max(MAX_RATE_MICRO).optional(),
  roundStepMinor: z.number().int().min(1).max(100_000).optional(),
  roundEndingMinor: z.number().int().min(0).max(99_999).optional(),
  stripeFeeBp: z.number().int().min(0).max(10_000).nullable().optional(),
  stripeFeeFixedMinor: z.number().int().min(0).max(100_000).nullable().optional(),
  fxFeeBp: z.number().int().min(0).max(10_000).nullable().optional(),
  enabled: z.boolean().optional(),
  countries: z.array(z.string().regex(/^[A-Z]{2}$/)).max(80).optional(),
});

type CurrencySettings = z.infer<typeof CurrencySettingsSchema>;

/** Validates and writes one currency row (insert or update). Does not reprice. Returns whether a reprice is needed. */
async function writeCurrency(env: Env, actor: Actor, code: string, settings: CurrencySettings): Promise<{ currency: CurrencyRow; repriceNeeded: boolean }> {
  const brandId = getBrandId(env);
  const [rows, tax] = await Promise.all([loadCurrencies(env, brandId, false), loadTax(env, brandId)]);
  const prior = rows.find((r) => r.currency === code);
  if (!prior && (settings.symbol === undefined || settings.rateMicro === undefined)) {
    throw new ServiceError("invalid_input", "a new currency needs symbol and rateMicro", 400);
  }
  const next: CurrencyRow = {
    currency: code,
    symbol: settings.symbol ?? prior?.symbol ?? code,
    rate_micro: settings.rateMicro ?? prior?.rate_micro ?? BASE_RATE_MICRO,
    rate_updated_at: prior?.rate_updated_at ?? "",
    round_step_minor: settings.roundStepMinor ?? prior?.round_step_minor ?? 100,
    round_ending_minor: settings.roundEndingMinor ?? prior?.round_ending_minor ?? 1,
    stripe_fee_bp: settings.stripeFeeBp === undefined ? (prior?.stripe_fee_bp ?? null) : settings.stripeFeeBp,
    stripe_fee_fixed_minor: settings.stripeFeeFixedMinor === undefined ? (prior?.stripe_fee_fixed_minor ?? null) : settings.stripeFeeFixedMinor,
    fx_fee_bp: settings.fxFeeBp === undefined ? (prior?.fx_fee_bp ?? null) : settings.fxFeeBp,
    enabled: settings.enabled === undefined ? (prior?.enabled ?? 1) : settings.enabled ? 1 : 0,
    countries_json: settings.countries === undefined ? (prior?.countries_json ?? null) : JSON.stringify(settings.countries),
  };
  if (next.round_ending_minor >= next.round_step_minor) throw new ServiceError("invalid_input", "roundEndingMinor must be smaller than roundStepMinor", 400);
  if (code === BASE_CURRENCY && next.rate_micro !== BASE_RATE_MICRO) throw new ServiceError("base_currency_rate_fixed", `the ${BASE_CURRENCY} rate is always 1.000000`, 400);
  if (code === tax.defaultCurrency && next.enabled === 0) throw new ServiceError("default_currency", "the default currency cannot be disabled", 409);
  if (code === BASE_CURRENCY && next.enabled === 0) throw new ServiceError("base_currency_required", `${BASE_CURRENCY} prices are the base prices and cannot be disabled`, 409);

  // Every price in the store is shown with two decimals. A currency that is on already stays as it is; a new one that would be shown wrong is not switched on.
  if (next.enabled === 1 && prior?.enabled !== 1 && new Intl.NumberFormat("en", { style: "currency", currency: code }).resolvedOptions().maximumFractionDigits !== 2) {
    throw new ServiceError("currency_not_supported", `${code} is not counted in hundredths, and this store shows every price with two decimals, so its prices would be wrong. Choose another currency.`, 409);
  }

  const rateChanged = !prior || prior.rate_micro !== next.rate_micro;
  const repriceNeeded = !prior || rateChanged || prior.round_step_minor !== next.round_step_minor || prior.round_ending_minor !== next.round_ending_minor || (prior.enabled === 0 && next.enabled === 1);
  const unchanged =
    prior &&
    !rateChanged &&
    prior.symbol === next.symbol && prior.round_step_minor === next.round_step_minor && prior.round_ending_minor === next.round_ending_minor &&
    prior.stripe_fee_bp === next.stripe_fee_bp && prior.stripe_fee_fixed_minor === next.stripe_fee_fixed_minor && prior.fx_fee_bp === next.fx_fee_bp &&
    prior.enabled === next.enabled && prior.countries_json === next.countries_json;
  if (!unchanged) {
    await runBatch(env, [
      env.DB.prepare(
        "INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro, rate_updated_at, round_step_minor, round_ending_minor, stripe_fee_bp, stripe_fee_fixed_minor, fx_fee_bp, enabled, countries_json) " +
          "VALUES (?, ?, ?, ?, datetime('now'), ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT (brand_id, currency) DO UPDATE SET symbol = excluded.symbol, rate_micro = excluded.rate_micro, " +
          "rate_updated_at = CASE WHEN brand_currencies.rate_micro = excluded.rate_micro THEN brand_currencies.rate_updated_at ELSE datetime('now') END, " +
          "round_step_minor = excluded.round_step_minor, round_ending_minor = excluded.round_ending_minor, stripe_fee_bp = excluded.stripe_fee_bp, " +
          "stripe_fee_fixed_minor = excluded.stripe_fee_fixed_minor, fx_fee_bp = excluded.fx_fee_bp, enabled = excluded.enabled, countries_json = excluded.countries_json",
      ).bind(brandId, code, next.symbol, next.rate_micro, next.round_step_minor, next.round_ending_minor, next.stripe_fee_bp, next.stripe_fee_fixed_minor, next.fx_fee_bp, next.enabled, next.countries_json),
      bumpVersion(env, brandId),
      auditStatement(env, brandId, actor.email, prior ? "currency.update" : "currency.create", "brand_currencies", code, {
        from: prior ?? null,
        to: { symbol: next.symbol, rateMicro: next.rate_micro, step: next.round_step_minor, ending: next.round_ending_minor, stripeFeeBp: next.stripe_fee_bp, stripeFeeFixed: next.stripe_fee_fixed_minor, fxFeeBp: next.fx_fee_bp, enabled: next.enabled },
      }),
    ]);
  }
  return { currency: next, repriceNeeded };
}

export async function saveCurrency(env: Env, actor: Actor, code: string, raw: unknown): Promise<{ currency: CurrencyView; repriceNeeded: boolean }> {
  requireOwner(actor, "change currency settings");
  const parsedCode = CODE.parse(code);
  const settings = CurrencySettingsSchema.parse(raw);
  const { currency, repriceNeeded } = await writeCurrency(env, actor, parsedCode, settings);
  const tax = await loadTax(env, getBrandId(env));
  const fresh = (await loadCurrencies(env, getBrandId(env), false)).find((c) => c.currency === currency.currency) ?? currency;
  return { currency: toCurrencyView(fresh, tax.defaultCurrency, Date.now()), repriceNeeded };
}

// ------------------------------------------------------------------ preview and apply a rate change

export interface PreviewItem {
  variantId: string;
  sku: string;
  productId: string;
  productTitle: string;
  variantTitle: string;
  mode: "auto" | "manual" | "none";
  nowMinor: number | null;
  newMinor: number | null;
  change: "changed" | "unchanged" | "manual_unchanged" | "new" | "error";
  error?: string;
  marginNowBp: number | null;
  marginNewBp: number | null;
}

const PreviewSchema = z.object({
  currency: CODE,
  rateMicro: z.number().int().min(1).max(MAX_RATE_MICRO).optional(),
  roundStepMinor: z.number().int().min(1).max(100_000).optional(),
  roundEndingMinor: z.number().int().min(0).max(99_999).optional(),
  limit: z.number().int().min(1).max(40).default(25),
  cursor: z.string().max(200).optional(),
});

export async function previewRateChange(env: Env, raw: unknown): Promise<{
  currency: string;
  settings: { rateMicro: number; roundStepMinor: number; roundEndingMinor: number };
  items: PreviewItem[];
  summary: { changed: number; unchanged: number; manualUnchanged: number; new: number; errors: number };
  nextCursor: string | null;
}> {
  const input = PreviewSchema.parse(raw);
  const brandId = getBrandId(env);
  const [rows, tax] = await Promise.all([loadCurrencies(env, brandId, false), loadTax(env, brandId)]);
  const stored = rows.find((r) => r.currency === input.currency);
  if (!stored) throw notFound("currency");
  const proposed: CurrencyRow = {
    ...stored,
    rate_micro: input.rateMicro ?? stored.rate_micro,
    round_step_minor: input.roundStepMinor ?? stored.round_step_minor,
    round_ending_minor: input.roundEndingMinor ?? stored.round_ending_minor,
  };
  if (proposed.round_ending_minor >= proposed.round_step_minor) throw new ServiceError("invalid_input", "roundEndingMinor must be smaller than roundStepMinor", 400);
  if (proposed.currency === BASE_CURRENCY && proposed.rate_micro !== BASE_RATE_MICRO) throw new ServiceError("base_currency_rate_fixed", `the ${BASE_CURRENCY} rate is always 1.000000`, 400);

  const variants = (
    await env.DB.prepare(
      "SELECT v.id, v.sku, v.title, v.product_id, v.base_price_usd_minor, p.title AS product_title FROM product_variants v " +
        "JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id WHERE v.brand_id = ? AND v.sku > ? ORDER BY v.sku LIMIT ?",
    )
      .bind(brandId, String(decodeCursor(input.cursor)?.[0] ?? ""), input.limit + 1)
      .all<{ id: string; sku: string; title: string; product_id: string; base_price_usd_minor: number; product_title: string }>()
  ).results;
  const page = variants.slice(0, input.limit);
  const last = page[page.length - 1];
  const items: PreviewItem[] = [];
  const summary = { changed: 0, unchanged: 0, manualUnchanged: 0, new: 0, errors: 0 };
  if (page.length > 0) {
    const ids = page.map((v) => v.id);
    const ph = placeholders(ids.length);
    const prices = (
      await env.DB.prepare(`SELECT variant_id, amount_minor, mode FROM variant_prices WHERE brand_id = ? AND currency = ? AND variant_id IN (${ph})`)
        .bind(brandId, input.currency, ...ids)
        .all<{ variant_id: string; amount_minor: number; mode: string }>()
    ).results;
    const priceBy = new Map(prices.map((p) => [p.variant_id, p]));
    const sources = (
      await env.DB.prepare(`SELECT variant_id, priority, id, unit_cost_usd_minor, ship_cost_usd_minor FROM variant_sources WHERE brand_id = ? AND variant_id IN (${ph})`)
        .bind(brandId, ...ids)
        .all<{ variant_id: string; priority: number; id: string; unit_cost_usd_minor: number; ship_cost_usd_minor: number }>()
    ).results;
    const costBy = new Map<string, number>();
    const bestBy = new Map<string, { priority: number; id: string }>();
    for (const s of sources) {
      const best = bestBy.get(s.variant_id);
      if (!best || s.priority < best.priority || (s.priority === best.priority && s.id < best.id)) {
        bestBy.set(s.variant_id, { priority: s.priority, id: s.id });
        const known = sourceCostUsdMinor(s.unit_cost_usd_minor, s.ship_cost_usd_minor);
        if (known === null) costBy.delete(s.variant_id);
        else costBy.set(s.variant_id, known);
      }
    }
    for (const v of page) {
      const now = priceBy.get(v.id);
      const cost = costBy.get(v.id) ?? null;
      const item: PreviewItem = {
        variantId: v.id, sku: v.sku, productId: v.product_id, productTitle: v.product_title, variantTitle: v.title,
        mode: now ? (now.mode === "manual" ? "manual" : "auto") : "none", nowMinor: now?.amount_minor ?? null, newMinor: null, change: "unchanged",
        marginNowBp: now ? computeMargin(now.amount_minor, stored, cost, tax).marginBp : null, marginNewBp: null,
      };
      if (now?.mode === "manual") {
        item.newMinor = now.amount_minor;
        item.change = "manual_unchanged";
        item.marginNewBp = computeMargin(now.amount_minor, proposed, cost, tax).marginBp;
        summary.manualUnchanged++;
      } else {
        try {
          const amount = autoPriceMinor(v.base_price_usd_minor, proposed);
          item.newMinor = amount;
          item.marginNewBp = computeMargin(amount, proposed, cost, tax).marginBp;
          if (!now) {
            item.change = "new";
            summary.new++;
          } else if (now.amount_minor === amount) {
            item.change = "unchanged";
            summary.unchanged++;
          } else {
            item.change = "changed";
            summary.changed++;
          }
        } catch (err) {
          item.change = "error";
          item.error = err instanceof Error ? err.message : String(err);
          summary.errors++;
        }
      }
      items.push(item);
    }
  }
  return {
    currency: input.currency,
    settings: { rateMicro: proposed.rate_micro, roundStepMinor: proposed.round_step_minor, roundEndingMinor: proposed.round_ending_minor },
    items, summary,
    nextCursor: variants.length > input.limit && last ? encodeCursor([last.sku]) : null,
  };
}

const ApplySchema = z.strictObject({
  currency: CODE,
  rateMicro: z.number().int().min(1).max(MAX_RATE_MICRO).optional(),
  roundStepMinor: z.number().int().min(1).max(100_000).optional(),
  roundEndingMinor: z.number().int().min(0).max(99_999).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(15).optional(),
});

/** Saves the settings (first call, no cursor) and reprices one page with the existing engine. The caller loops on `nextCursor`. Owner only. */
export async function applyRateChange(env: Env, actor: Actor, raw: unknown): Promise<RecomputeResult & { settingsApplied: boolean }> {
  requireOwner(actor, "apply a rate change");
  const input = ApplySchema.parse(raw);
  let settingsApplied = false;
  if (input.cursor === undefined) {
    const { currency, ...settings } = input;
    const change: CurrencySettings = {};
    if (settings.rateMicro !== undefined) change.rateMicro = settings.rateMicro;
    if (settings.roundStepMinor !== undefined) change.roundStepMinor = settings.roundStepMinor;
    if (settings.roundEndingMinor !== undefined) change.roundEndingMinor = settings.roundEndingMinor;
    if (Object.keys(change).length > 0) {
      await writeCurrency(env, actor, currency, change);
      settingsApplied = true;
    }
  }
  const result = await recomputePrices(env, { actor: actor.email, ...(input.cursor !== undefined ? { cursor: decodeSku(input.cursor) } : {}), ...(input.limit !== undefined ? { limit: input.limit } : {}) });
  return { settingsApplied, ...result, nextCursor: result.nextCursor === null ? null : encodeCursor([result.nextCursor]) };
}

function decodeSku(cursor: string): string {
  const v = decodeCursor(cursor);
  if (!v || typeof v[0] !== "string") throw new ServiceError("invalid_cursor", "invalid cursor", 400);
  return v[0];
}

// ------------------------------------------------------------------ margin report

export interface MarginRow {
  variantId: string;
  sku: string;
  productId: string;
  productTitle: string;
  productStatus: string;
  variantTitle: string;
  currency: string;
  amountMinor: number;
  amountUsdMinor: number;
  costUsdMinor: number | null;
  stripeFeeMinor: number;
  fxFeeMinor: number;
  taxMinor: number;
  marginMinor: number | null;
  marginUsdMinor: number | null;
  marginBp: number | null;
  belowFloor: boolean;
  supplierName: string | null;
}

const MarginQuerySchema = z.object({
  currency: CODE.optional(),
  sort: z.enum(["margin", "price", "sku", "product"]).default("margin"),
  dir: z.enum(["asc", "desc"]).default("asc"),
  belowFloor: z.boolean().default(false),
  floorBp: z.number().int().min(0).max(9500).optional(),
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().max(400).optional(),
});

const MAX_REPORT_VARIANTS = 1000;

export async function marginReport(env: Env, raw: unknown): Promise<{ floorBp: number; items: MarginRow[]; nextCursor: string | null; truncated: boolean }> {
  const input = MarginQuerySchema.parse(raw);
  const brandId = getBrandId(env);
  const [currencies, tax, rule] = await Promise.all([loadCurrencies(env, brandId, true), loadTax(env, brandId), getPricingRule(env)]);
  const floorBp = input.floorBp ?? rule.marginFloorBp;
  const useCurrencies = input.currency ? currencies.filter((c) => c.currency === input.currency) : currencies;
  if (input.currency && useCurrencies.length === 0) throw new ServiceError("currency_not_enabled", `${input.currency} is not an enabled currency`, 400);

  const variantRows = (
    await env.DB.prepare(
      "SELECT v.id, v.sku, v.title, v.product_id, p.title AS product_title, p.status AS product_status FROM product_variants v " +
        "JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id WHERE v.brand_id = ? ORDER BY v.id LIMIT ?",
    )
      .bind(brandId, MAX_REPORT_VARIANTS + 1)
      .all<{ id: string; sku: string; title: string; product_id: string; product_title: string; product_status: string }>()
  ).results;
  const truncated = variantRows.length > MAX_REPORT_VARIANTS;
  const variants = variantRows.slice(0, MAX_REPORT_VARIANTS);
  const priceSql = "SELECT variant_id, currency, amount_minor FROM variant_prices WHERE brand_id = ?" + (input.currency ? " AND currency = ?" : "") + " LIMIT 20000";
  const prices = (
    await env.DB.prepare(priceSql)
      .bind(...(input.currency ? [brandId, input.currency] : [brandId]))
      .all<{ variant_id: string; currency: string; amount_minor: number }>()
  ).results;
  const sources = (
    await env.DB.prepare(`${SOURCE_SELECT} WHERE s.brand_id = ? ORDER BY s.priority, s.id LIMIT 5000`).bind(brandId).all<SourceDbRow>()
  ).results;
  const primaryBy = new Map<string, SourceDbRow>();
  for (const s of sources) if (!primaryBy.has(s.variant_id)) primaryBy.set(s.variant_id, s);
  const priceBy = new Map(prices.map((p) => [`${p.variant_id}|${p.currency}`, p.amount_minor]));

  let rows: MarginRow[] = [];
  for (const v of variants) {
    const src = primaryBy.get(v.id);
    const cost = src ? sourceCostUsdMinor(src.unit_cost_usd_minor, src.ship_cost_usd_minor) : null;
    for (const c of useCurrencies) {
      const amount = priceBy.get(`${v.id}|${c.currency}`);
      if (amount === undefined) continue;
      const m = computeMargin(amount, c, cost, tax);
      rows.push({
        variantId: v.id, sku: v.sku, productId: v.product_id, productTitle: v.product_title, productStatus: v.product_status, variantTitle: v.title,
        currency: c.currency, amountMinor: amount, amountUsdMinor: toUsdMinor(amount, c.rate_micro), costUsdMinor: cost,
        stripeFeeMinor: m.stripeFeeMinor, fxFeeMinor: m.fxFeeMinor, taxMinor: m.taxMinor, marginMinor: m.marginMinor, marginUsdMinor: m.marginUsdMinor, marginBp: m.marginBp,
        belowFloor: m.marginBp !== null && m.marginBp < floorBp, supplierName: src?.supplier_name ?? null,
      });
    }
  }
  if (input.belowFloor) rows = rows.filter((r) => r.belowFloor);

  const dir = input.dir === "asc" ? 1 : -1;
  const keyOf = (r: MarginRow): number | string | null => (input.sort === "margin" ? r.marginBp : input.sort === "price" ? r.amountUsdMinor : input.sort === "sku" ? r.sku : r.productTitle.toLowerCase());
  const compare = (a: MarginRow, b: MarginRow): number => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka !== kb) {
      if (ka === null) return 1; // unknown margins always last
      if (kb === null) return -1;
      return (ka < kb ? -1 : 1) * dir;
    }
    if (a.variantId !== b.variantId) return a.variantId < b.variantId ? -1 : 1;
    return a.currency < b.currency ? -1 : a.currency > b.currency ? 1 : 0;
  };
  rows.sort(compare);

  const cur = decodeCursor(input.cursor);
  let start = 0;
  if (cur) {
    const marker = { variantId: String(cur[1]), currency: String(cur[2]), marginBp: cur[0] as number | null, amountUsdMinor: cur[0] as number, sku: String(cur[0]), productTitle: String(cur[0]) } as unknown as MarginRow;
    start = rows.findIndex((r) => compare(r, marker) > 0);
    if (start === -1) start = rows.length;
  }
  const page = rows.slice(start, start + input.limit);
  const last = page[page.length - 1];
  return {
    floorBp,
    items: page,
    nextCursor: last && start + input.limit < rows.length ? encodeCursor([keyOf(last), last.variantId, last.currency]) : null,
    truncated,
  };
}
