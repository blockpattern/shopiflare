import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { filesToDrop } from "./product-files.ts";
import { ServiceError } from "../errors.ts";
import { type StockChange, checkConflict, checkSwitch, digitalError, newStockOp, setStatements, stockShape } from "./stock.ts";
import {
  type VariantView,
  BasePriceSchema,
  getPricingRule,
  loadCurrencies,
  loadTax,
  loadVariantPrices,
  loadVariantViews,
  planAutoPrices,
  priceWriteStatements,
} from "./pricing-admin.ts";
import {
  type Actor,
  assertSameSet,
  auditStatement,
  bumpVersion,
  hasMarker,
  isUniqueViolation,
  newId,
  notFound,
  requireOwner,
  requireProduct,
  reorderStatement,
  runBatch,
  unconfirmedClaims,
} from "./products-common.ts";

// Variants of a product: create, update, delete, reorder, option names. Prices follow the pricing engine (pricing-admin.ts).

export const MAX_VARIANTS_PER_PRODUCT = 40;
const SKU = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, "SKU: 1-64 characters, letters, digits, . _ - (no spaces)");
const OptionName = z.string().trim().min(1).max(40);
const OptionValue = z.string().trim().min(1).max(60);

const CreateSchema = z
  .strictObject({
    sku: SKU,
    title: z.string().trim().min(1).max(120),
    baseUsdMinor: BasePriceSchema,
    option1Name: OptionName.nullable().optional(),
    option1Value: OptionValue.nullable().optional(),
    option2Name: OptionName.nullable().optional(),
    option2Value: OptionValue.nullable().optional(),
    inStock: z.boolean().default(true),
    ...stockShape,
  });

const UpdateSchema = z
  .strictObject({
    sku: SKU.optional(),
    title: z.string().trim().min(1).max(120).optional(),
    baseUsdMinor: BasePriceSchema.optional(),
    option1Name: OptionName.nullable().optional(),
    option1Value: OptionValue.nullable().optional(),
    option2Name: OptionName.nullable().optional(),
    option2Value: OptionValue.nullable().optional(),
    inStock: z.boolean().optional(),
    ...stockShape,
  });

interface VariantRow {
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
  sort_order: number;
  product_status: string;
  requires_shipping: number;
}

/** What the input says about counting, or null when it says nothing. */
function stockChange(input: z.infer<typeof UpdateSchema>, variantId: string, posted: boolean): StockChange | null {
  const { stockCount, stockSeq, stockBackorder, stockLowAt } = input;
  if (stockCount === undefined && stockBackorder === undefined && stockLowAt === undefined) return null;
  if (!posted && typeof stockCount === "number") throw digitalError();
  return { variantId, stockCount, stockSeq, stockBackorder, stockLowAt };
}

function checkOptions(o: { n1: string | null; v1: string | null; n2: string | null; v2: string | null }): void {
  if ((o.n1 === null) !== (o.v1 === null)) throw new ServiceError("invalid_input", "option 1 needs both a name and a value", 400);
  if ((o.n2 === null) !== (o.v2 === null)) throw new ServiceError("invalid_input", "option 2 needs both a name and a value", 400);
  if (o.n2 !== null && o.n1 === null) throw new ServiceError("invalid_input", "option 2 needs option 1", 400);
}

async function loadVariant(env: Env, brandId: number, variantId: string): Promise<VariantRow> {
  const row = await env.DB.prepare(
    "SELECT v.id, v.product_id, v.sku, v.title, v.option1_name, v.option1_value, v.option2_name, v.option2_value, v.base_price_usd_minor, v.in_stock, v.stock_count, v.sort_order, p.status AS product_status, p.requires_shipping " +
      "FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id WHERE v.brand_id = ? AND v.id = ?",
  )
    .bind(brandId, variantId)
    .first<VariantRow>();
  if (!row) throw notFound("variant");
  return row;
}

export async function getVariantView(env: Env, variantId: string): Promise<VariantView> {
  const brandId = getBrandId(env);
  const row = await loadVariant(env, brandId, variantId);
  const [currencies, tax, rule] = await Promise.all([loadCurrencies(env, brandId, true), loadTax(env, brandId), getPricingRule(env)]);
  const views = await loadVariantViews(env, brandId, [row.product_id], currencies, tax, rule);
  const view = views.get(row.product_id)?.find((v) => v.id === variantId);
  if (!view) throw notFound("variant");
  return view;
}

async function siblingOptions(env: Env, brandId: number, productId: string, exceptId: string | null): Promise<{ id: string; option1_value: string | null; option2_value: string | null; sort_order: number }[]> {
  return (
    await env.DB.prepare("SELECT id, option1_value, option2_value, sort_order FROM product_variants WHERE brand_id = ? AND product_id = ? LIMIT 100")
      .bind(brandId, productId)
      .all<{ id: string; option1_value: string | null; option2_value: string | null; sort_order: number }>()
  ).results.filter((r) => r.id !== exceptId);
}

function assertUniqueCombination(siblings: { option1_value: string | null; option2_value: string | null }[], v1: string | null, v2: string | null): void {
  if (v1 === null) return; // a product with a single, option-less variant
  if (siblings.some((s) => (s.option1_value ?? "").toLowerCase() === v1.toLowerCase() && (s.option2_value ?? "").toLowerCase() === (v2 ?? "").toLowerCase())) {
    throw new ServiceError("duplicate_options", "another variant of this product already has these option values", 409);
  }
}

export async function createVariant(env: Env, actor: Actor, productId: string, raw: unknown): Promise<{ variant: VariantView; problems: string[] }> {
  requireOwner(actor, "add a variant (it sets a price)");
  const input = CreateSchema.parse(raw);
  const brandId = getBrandId(env);
  const product = await requireProduct(env, productId);
  const o = { n1: input.option1Name ?? null, v1: input.option1Value ?? null, n2: input.option2Name ?? null, v2: input.option2Value ?? null };
  checkOptions(o);
  if (product.status === "active" && hasMarker(input.title)) throw unconfirmedClaims("variant title");

  const siblings = await siblingOptions(env, brandId, productId, null);
  if (siblings.length >= MAX_VARIANTS_PER_PRODUCT) throw new ServiceError("too_many_variants", `a product can have at most ${MAX_VARIANTS_PER_PRODUCT} variants`, 409);
  assertUniqueCombination(siblings, o.v1, o.v2);
  const taken = await env.DB.prepare("SELECT 1 AS hit FROM product_variants WHERE brand_id = ? AND sku = ?").bind(brandId, input.sku).first();
  if (taken) throw new ServiceError("sku_taken", `SKU ${input.sku} is already used`, 409);

  const id = newId("var");
  const sortOrder = siblings.reduce((m, s) => Math.max(m, s.sort_order), -1) + 1;
  const currencies = await loadCurrencies(env, brandId, true);
  const plan = planAutoPrices(input.baseUsdMinor, currencies, new Map(), input.sku);
  const stock = stockChange(input, id, input.stockCount == null || (await env.DB.prepare("SELECT requires_shipping AS posted FROM products WHERE brand_id = ? AND id = ?").bind(brandId, productId).first<{ posted: number }>())?.posted === 1);
  const prices = priceWriteStatements(env, brandId, id, plan.wanted, new Map(), actor.email);
  try {
    await runBatch(env, [
      env.DB.prepare(
        "INSERT INTO product_variants (id, brand_id, product_id, sku, title, option1_name, option1_value, option2_name, option2_value, base_price_usd_minor, in_stock, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(id, brandId, productId, input.sku, input.title, o.n1, o.v1, o.n2, o.v2, input.baseUsdMinor, input.inStock ? 1 : 0, sortOrder),
      ...prices.statements,
      ...(stock ? setStatements(env, newStockOp(), actor.email, [{ ...stock, stockSeq: undefined }]) : []),
      env.DB.prepare("UPDATE products SET updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, productId),
      bumpVersion(env, brandId),
      auditStatement(env, brandId, actor.email, "variant.create", "product_variants", id, { productId, sku: input.sku, baseUsdMinor: input.baseUsdMinor, prices: prices.written, stockCount: input.stockCount ?? undefined }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("sku_taken", `SKU ${input.sku} is already used`, 409);
    throw err;
  }
  return { variant: await getVariantView(env, id), problems: plan.problems };
}

export async function updateVariant(env: Env, actor: Actor, variantId: string, raw: unknown): Promise<{ variant: VariantView; problems: string[]; warnings: string[] }> {
  const input = UpdateSchema.parse(raw);
  const brandId = getBrandId(env);
  const row = await loadVariant(env, brandId, variantId);
  const priceChange = input.baseUsdMinor !== undefined && input.baseUsdMinor !== row.base_price_usd_minor;
  if (priceChange) requireOwner(actor, "change a variant's price");

  const next = {
    sku: input.sku ?? row.sku,
    title: input.title ?? row.title,
    n1: input.option1Name === undefined ? row.option1_name : input.option1Name,
    v1: input.option1Value === undefined ? row.option1_value : input.option1Value,
    n2: input.option2Name === undefined ? row.option2_name : input.option2Name,
    v2: input.option2Value === undefined ? row.option2_value : input.option2Value,
    inStock: input.inStock === undefined ? row.in_stock : input.inStock ? 1 : 0,
    base: input.baseUsdMinor ?? row.base_price_usd_minor,
  };
  checkOptions(next);
  checkSwitch(input, row);
  const stock = stockChange(input, variantId, row.requires_shipping === 1);
  const stockOp = newStockOp();
  const stockName = next.title === "Default" ? undefined : next.title;
  if (stock) await checkConflict(env, stock, stockName);
  if (row.product_status === "active" && hasMarker(next.title)) throw unconfirmedClaims("variant title");

  if (next.sku !== row.sku) {
    const taken = await env.DB.prepare("SELECT 1 AS hit FROM product_variants WHERE brand_id = ? AND sku = ? AND id <> ?").bind(brandId, next.sku, variantId).first();
    if (taken) throw new ServiceError("sku_taken", `SKU ${next.sku} is already used`, 409);
  }
  if (next.v1 !== row.option1_value || next.v2 !== row.option2_value) {
    assertUniqueCombination(await siblingOptions(env, brandId, row.product_id, variantId), next.v1, next.v2);
  }

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      "UPDATE product_variants SET sku = ?, title = ?, option1_name = ?, option1_value = ?, option2_name = ?, option2_value = ?, in_stock = CASE WHEN stock_count IS NULL THEN ? ELSE in_stock END, base_price_usd_minor = ? WHERE brand_id = ? AND id = ?",
    ).bind(next.sku, next.title, next.n1, next.v1, next.n2, next.v2, next.inStock, next.base, brandId, variantId),
    ...(stock ? setStatements(env, stockOp, actor.email, [stock]) : []),
  ];
  let problems: string[] = [];
  let written = 0;
  if (priceChange) {
    const currencies = await loadCurrencies(env, brandId, true);
    const existing = (await loadVariantPrices(env, brandId, [variantId])).get(variantId) ?? new Map();
    const plan = planAutoPrices(next.base, currencies, existing, next.sku);
    problems = plan.problems;
    const writes = priceWriteStatements(env, brandId, variantId, plan.wanted, existing, actor.email);
    statements.push(...writes.statements);
    written = writes.written;
  }
  statements.push(
    env.DB.prepare("UPDATE products SET updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, row.product_id),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "variant.update", "product_variants", variantId, {
      sku: next.sku !== row.sku ? { from: row.sku, to: next.sku } : undefined,
      title: next.title !== row.title ? { from: row.title, to: next.title } : undefined,
      inStock: next.inStock !== row.in_stock ? { from: row.in_stock === 1, to: next.inStock === 1 } : undefined,
      baseUsdMinor: priceChange ? { from: row.base_price_usd_minor, to: next.base } : undefined,
      stock: stock ? { from: row.stock_count, to: stock.stockCount, backorder: stock.stockBackorder, lowAt: stock.stockLowAt } : undefined,
      pricesWritten: priceChange ? written : undefined,
    }),
  );
  try {
    await runBatch(env, statements);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("sku_taken", `SKU ${next.sku} is already used`, 409);
    throw err;
  }
  if (stock) await checkConflict(env, stock, stockName, stockOp);
  // DSers maps products by SKU: a SKU that DSers already holds and that now differs breaks that mapping until the new SKU is sent and mapped.
  const warnings: string[] = [];
  if (next.sku !== row.sku) {
    const sent = await env.DB.prepare("SELECT COUNT(*) AS n FROM variant_sources WHERE brand_id = ? AND variant_id = ? AND dsers_sent_at IS NOT NULL").bind(brandId, variantId).first<{ n: number }>();
    if ((sent?.n ?? 0) > 0) {
      warnings.push(`This variant was already sent to DSers with SKU ${row.sku}. The DSers mapping will break until the new SKU ${next.sku} is sent to DSers (DSers > Products) and mapped there.`);
    }
  }
  return { variant: await getVariantView(env, variantId), problems, warnings };
}

export async function deleteVariant(env: Env, actor: Actor, variantId: string): Promise<{ ok: true }> {
  const brandId = getBrandId(env);
  const row = await loadVariant(env, brandId, variantId);
  const used = await env.DB.prepare("SELECT 1 AS hit FROM order_items WHERE brand_id = ? AND variant_id = ? LIMIT 1").bind(brandId, variantId).first();
  if (used) throw new ServiceError("in_use", "an order contains this variant: mark it out of stock instead of deleting it", 409);
  if (row.product_status === "active") {
    const others = await env.DB.prepare("SELECT COUNT(*) AS n FROM product_variants WHERE brand_id = ? AND product_id = ? AND id <> ?").bind(brandId, row.product_id, variantId).first<{ n: number }>();
    if ((others?.n ?? 0) === 0) throw new ServiceError("last_variant", "an active product needs at least one variant: archive the product first", 409);
  }
  const files = await filesToDrop(env, { variantId });
  await runBatch(env, [
    ...files.statements,
    env.DB.prepare("DELETE FROM variant_prices WHERE brand_id = ? AND variant_id = ?").bind(brandId, variantId),
    env.DB.prepare("DELETE FROM variant_sources WHERE brand_id = ? AND variant_id = ?").bind(brandId, variantId),
    env.DB.prepare("DELETE FROM stock_changes WHERE brand_id = ? AND variant_id = ?").bind(brandId, variantId),
    env.DB.prepare("DELETE FROM price_history WHERE brand_id = ? AND variant_id = ?").bind(brandId, variantId),
    env.DB.prepare("UPDATE product_media SET variant_id = NULL WHERE brand_id = ? AND variant_id = ?").bind(brandId, variantId),
    env.DB.prepare("DELETE FROM product_variants WHERE brand_id = ? AND id = ?").bind(brandId, variantId),
    env.DB.prepare("UPDATE products SET updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(brandId, row.product_id),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "variant.delete", "product_variants", variantId, { productId: row.product_id, sku: row.sku }),
  ]);
  await files.drop();
  return { ok: true };
}

export async function reorderVariants(env: Env, actor: Actor, productId: string, raw: unknown): Promise<{ ok: true }> {
  const { ids } = z.strictObject({ ids: z.array(z.string().min(1).max(120)).min(1).max(MAX_VARIANTS_PER_PRODUCT) }).parse(raw);
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const existing = (await env.DB.prepare("SELECT id FROM product_variants WHERE brand_id = ? AND product_id = ? LIMIT 100").bind(brandId, productId).all<{ id: string }>()).results.map((r) => r.id);
  assertSameSet(ids, existing, "variants");
  await runBatch(env, [
    reorderStatement(env, "product_variants", brandId, ids, { sql: "product_id = ?", params: [productId] }),
    bumpVersion(env, brandId),
    auditStatement(env, brandId, actor.email, "variant.reorder", "products", productId, { ids }),
  ]);
  return { ok: true };
}

export async function renameOptionNames(env: Env, actor: Actor, productId: string, raw: unknown): Promise<{ ok: true }> {
  const input = z.strictObject({ option1Name: OptionName.optional(), option2Name: OptionName.optional() }).parse(raw);
  const brandId = getBrandId(env);
  await requireProduct(env, productId);
  const statements: D1PreparedStatement[] = [];
  if (input.option1Name !== undefined) {
    statements.push(env.DB.prepare("UPDATE product_variants SET option1_name = ? WHERE brand_id = ? AND product_id = ? AND option1_value IS NOT NULL").bind(input.option1Name, brandId, productId));
  }
  if (input.option2Name !== undefined) {
    statements.push(env.DB.prepare("UPDATE product_variants SET option2_name = ? WHERE brand_id = ? AND product_id = ? AND option2_value IS NOT NULL").bind(input.option2Name, brandId, productId));
  }
  if (statements.length === 0) return { ok: true };
  statements.push(bumpVersion(env, brandId), auditStatement(env, brandId, actor.email, "variant.option_names", "products", productId, input));
  await runBatch(env, statements);
  return { ok: true };
}
