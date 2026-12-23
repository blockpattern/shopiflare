import { getBrandId, localPriceMinor } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";

// Service function (CLAUDE.md: admin logic lives in services; HTTP routes and the future MCP server are thin wrappers).
//
// Recomputes `variant_prices` from each variant's canonical USD base price and the brand's exchange rates and
// rounding rules. Checkout reads variant_prices and never recomputes at pay time.
//
// Limits (all VERIFY against current D1 docs; see docs/verify.md): Workers Free allows 50 D1 queries per invocation
// and D1 limits bound parameters per statement (believed to be 100). This service therefore works in pages of at
// most PAGE_LIMIT variants, uses one multi-row statement per variant for prices and one for history, and returns a
// cursor so the caller can continue. Worst case per call: 3 reads + 2 x PAGE_LIMIT + 2 writes = 35 statements.

/** The base currency. Its price IS the base price: never converted, never rounded. */
const BASE_CURRENCY = "USD";
export const PAGE_LIMIT = 15;
const ROWS_PER_STATEMENT = 10; // keeps history inserts (7 params a row) well under 100 bound parameters

const InputSchema = z.object({
  actor: z.string().trim().min(1).max(100),
  /** Resume after this SKU (from a previous result's `nextCursor`). */
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(PAGE_LIMIT).default(PAGE_LIMIT),
});

export interface RecomputeResult {
  processedVariants: number;
  pricesWritten: number;
  pricesUnchanged: number;
  pricesSkippedManual: number;
  /** Human-readable reasons something was not priced (for example a currency with no usable rate). */
  problems: string[];
  /** Pass back as `cursor` to continue; null when the last page has been processed. */
  nextCursor: string | null;
}

interface CurrencyRow {
  currency: string;
  rate_micro: number;
  round_step_minor: number;
  round_ending_minor: number;
}
interface VariantRow {
  id: string;
  sku: string;
  base_price_usd_minor: number;
}
interface PriceRow {
  variant_id: string;
  currency: string;
  amount_minor: number;
  mode: string;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

export async function recomputePrices(env: Env, rawInput: unknown): Promise<RecomputeResult> {
  const input = InputSchema.parse(rawInput);
  const brandId = getBrandId(env);

  const currencies = (
    await env.DB.prepare(
      "SELECT currency, rate_micro, round_step_minor, round_ending_minor FROM brand_currencies WHERE brand_id = ? AND enabled = 1 ORDER BY currency",
    )
      .bind(brandId)
      .all<CurrencyRow>()
  ).results;

  // Fetch one extra row to know whether another page exists.
  const fetched = (
    await env.DB.prepare(
      "SELECT id, sku, base_price_usd_minor FROM product_variants WHERE brand_id = ? AND sku > ? ORDER BY sku LIMIT ?",
    )
      .bind(brandId, input.cursor ?? "", input.limit + 1)
      .all<VariantRow>()
  ).results;
  const variants = fetched.slice(0, input.limit);
  const last = variants[variants.length - 1];
  const nextCursor = fetched.length > input.limit && last ? last.sku : null;

  const result: RecomputeResult = {
    processedVariants: variants.length,
    pricesWritten: 0,
    pricesUnchanged: 0,
    pricesSkippedManual: 0,
    problems: [],
    nextCursor,
  };
  if (variants.length === 0) return result;

  const existing = (
    await env.DB.prepare(
      `SELECT variant_id, currency, amount_minor, mode FROM variant_prices WHERE brand_id = ? AND variant_id IN (${placeholders(variants.length)})`,
    )
      .bind(brandId, ...variants.map((v) => v.id))
      .all<PriceRow>()
  ).results;
  const current = new Map(existing.map((p) => [`${p.variant_id}|${p.currency}`, p]));

  const statements: D1PreparedStatement[] = [];
  const reportedProblems = new Set<string>();

  for (const variant of variants) {
    const rows: { currency: string; oldMinor: number | null; newMinor: number }[] = [];

    for (const c of currencies) {
      const key = `${variant.id}|${c.currency}`;
      const prior = current.get(key);
      if (prior?.mode === "manual") {
        result.pricesSkippedManual++;
        continue;
      }

      let amount: number;
      try {
        if (c.currency === BASE_CURRENCY) {
          amount = variant.base_price_usd_minor;
        } else {
          if (!Number.isSafeInteger(c.rate_micro) || c.rate_micro <= 0) {
            throw new RangeError(`no usable exchange rate for ${c.currency}`);
          }
          amount = localPriceMinor(variant.base_price_usd_minor, c.rate_micro, {
            stepMinor: c.round_step_minor,
            endingMinor: c.round_ending_minor,
          });
        }
        if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError(`computed a non-positive price for ${c.currency}`);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const message = `${variant.sku} ${c.currency}: ${reason}`;
        if (!reportedProblems.has(message)) {
          reportedProblems.add(message);
          result.problems.push(message);
        }
        continue;
      }

      if (prior && prior.amount_minor === amount) {
        result.pricesUnchanged++;
        continue;
      }
      rows.push({ currency: c.currency, oldMinor: prior ? prior.amount_minor : null, newMinor: amount });
    }

    for (const group of chunk(rows, ROWS_PER_STATEMENT)) {
      const values = group.map(() => "(?, ?, ?, ?, 'auto', datetime('now'))").join(", ");
      statements.push(
        env.DB.prepare(
          `INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode, computed_at) VALUES ${values} ` +
            "ON CONFLICT (variant_id, currency) DO UPDATE SET amount_minor = excluded.amount_minor, computed_at = excluded.computed_at " +
            "WHERE variant_prices.mode = 'auto'",
        ).bind(...group.flatMap((r) => [variant.id, brandId, r.currency, r.newMinor])),
      );
      const historyValues = group.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ");
      statements.push(
        env.DB.prepare(
          `INSERT INTO price_history (id, brand_id, variant_id, currency, old_minor, new_minor, actor) VALUES ${historyValues}`,
        ).bind(...group.flatMap((r) => [crypto.randomUUID(), brandId, variant.id, r.currency, r.oldMinor, r.newMinor, input.actor])),
      );
    }
    result.pricesWritten += rows.length;
  }

  if (result.pricesWritten > 0) {
    // Public data changed: bump the cache version in the same batch as the change (1.0 doc, section 2).
    statements.push(env.DB.prepare("UPDATE brands SET content_version = content_version + 1 WHERE id = ?").bind(brandId));
    statements.push(
      env.DB.prepare(
        "INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) VALUES (?, ?, ?, 'prices.recompute', 'variant_prices', NULL, ?)",
      ).bind(
        crypto.randomUUID(),
        brandId,
        input.actor,
        JSON.stringify({
          variants: variants.length,
          written: result.pricesWritten,
          skippedManual: result.pricesSkippedManual,
          problems: result.problems.length,
          cursor: input.cursor ?? null,
        }),
      ),
    );
    await env.DB.batch(statements);
  }
  return result;
}
