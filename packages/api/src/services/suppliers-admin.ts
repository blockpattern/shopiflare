import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { dsersCountsBySupplier } from "../dsers/products.ts";
import { SOURCE_SELECT, type SourceView, toSourceView } from "./pricing-admin.ts";
import { type Actor, auditStatement, decodeCursor, encodeCursor, isUniqueViolation, newId, notFound, runBatch } from "./products-common.ts";

// Suppliers, per-variant sources (cost, supplier SKU, link) and the "variants without a source" report.
// Supplier order export / product import is parked (build plan): nothing here exports anything.
// Costs and suppliers are internal, so these writes are audited but do not bump `content_version`.

const Money = z.number().int().min(0).max(10_000_000);
const KIND = z.string().trim().regex(/^[a-z][a-z0-9_]{0,31}$/, "kind: lower-case letters, digits and _ (1-32 chars)");

export function normaliseUrl(text: string): string {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new ServiceError("invalid_input", "supplierUrl is not a valid link", 400);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ServiceError("invalid_input", "supplierUrl must be an http(s) link", 400);
  return url.toString();
}

const UrlField = z
  .string()
  .trim()
  .min(1)
  .max(2000)
  .transform(normaliseUrl);

// ------------------------------------------------------------------ suppliers

export interface SupplierView {
  id: string;
  name: string;
  kind: string;
  notes: string | null;
  active: boolean;
  sourceCount: number;
  productCount: number;
  /** DSers-kind suppliers only (others 0): variants whose primary DSers source is this supplier, how many are mapped, how many need attention. */
  variantCount: number;
  mappedCount: number;
  attentionCount: number;
}

interface SupplierDbRow {
  id: string;
  name: string;
  kind: string;
  notes: string | null;
  active: number;
  source_count: number;
  product_count: number;
}

const toSupplier = (r: SupplierDbRow, dsers?: { variantCount: number; mappedCount: number; attentionCount: number }): SupplierView => ({
  id: r.id, name: r.name, kind: r.kind, notes: r.notes, active: r.active === 1, sourceCount: r.source_count, productCount: r.product_count,
  variantCount: dsers?.variantCount ?? 0, mappedCount: dsers?.mappedCount ?? 0, attentionCount: dsers?.attentionCount ?? 0,
});

/** Adds the DSers counts (one grouped query for the whole page) to supplier rows; only suppliers of kind 'dsers' get any. */
async function withDsersCounts(env: Env, brandId: number, rows: SupplierDbRow[]): Promise<SupplierView[]> {
  const counts = await dsersCountsBySupplier(env, brandId, rows.filter((r) => r.kind === "dsers").map((r) => r.id));
  return rows.map((r) => toSupplier(r, r.kind === "dsers" ? counts.get(r.id) : undefined));
}

const SUPPLIER_SELECT =
  "SELECT su.id, su.name, su.kind, su.notes, su.active, " +
  "(SELECT COUNT(*) FROM variant_sources s WHERE s.brand_id = su.brand_id AND s.supplier_id = su.id) AS source_count, " +
  "(SELECT COUNT(DISTINCT v.product_id) FROM variant_sources s JOIN product_variants v ON v.id = s.variant_id AND v.brand_id = s.brand_id WHERE s.brand_id = su.brand_id AND s.supplier_id = su.id) AS product_count " +
  "FROM suppliers su";

async function loadSupplier(env: Env, brandId: number, id: string): Promise<SupplierView> {
  const row = await env.DB.prepare(`${SUPPLIER_SELECT} WHERE su.brand_id = ? AND su.id = ?`).bind(brandId, id).first<SupplierDbRow>();
  if (!row) throw notFound("supplier");
  return (await withDsersCounts(env, brandId, [row]))[0]!;
}

export async function listSuppliers(env: Env, raw: { limit?: number | undefined; cursor?: string | undefined }): Promise<{ items: SupplierView[]; nextCursor: string | null }> {
  const input = z.object({ limit: z.number().int().min(1).max(100).default(50), cursor: z.string().max(200).optional() }).parse(raw);
  const brandId = getBrandId(env);
  const after = String(decodeCursor(input.cursor)?.[0] ?? "");
  const rows = (await env.DB.prepare(`${SUPPLIER_SELECT} WHERE su.brand_id = ? AND su.id > ? ORDER BY su.id LIMIT ?`).bind(brandId, after, input.limit + 1).all<SupplierDbRow>()).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return { items: await withDsersCounts(env, brandId, page), nextCursor: rows.length > input.limit && last ? encodeCursor([last.id]) : null };
}

const SupplierCreate = z.strictObject({
  name: z.string().trim().min(1).max(120),
  kind: KIND.default("manual"),
  notes: z.string().trim().max(4000).nullable().optional(),
  active: z.boolean().default(true),
});
const SupplierUpdate = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  kind: KIND.optional(),
  notes: z.string().trim().max(4000).nullable().optional(),
  active: z.boolean().optional(),
});

export async function createSupplier(env: Env, actor: Actor, raw: unknown): Promise<SupplierView> {
  const input = SupplierCreate.parse(raw);
  const brandId = getBrandId(env);
  const id = newId("sup");
  await runBatch(env, [
    env.DB.prepare("INSERT INTO suppliers (id, brand_id, name, kind, notes, active) VALUES (?, ?, ?, ?, ?, ?)").bind(id, brandId, input.name, input.kind, input.notes ?? null, input.active ? 1 : 0),
    auditStatement(env, brandId, actor.email, "supplier.create", "suppliers", id, { name: input.name, kind: input.kind }),
  ]);
  return loadSupplier(env, brandId, id);
}

export async function updateSupplier(env: Env, actor: Actor, id: string, raw: unknown): Promise<SupplierView> {
  const input = SupplierUpdate.parse(raw);
  const brandId = getBrandId(env);
  const prior = await loadSupplier(env, brandId, id);
  const next = {
    name: input.name ?? prior.name,
    kind: input.kind ?? prior.kind,
    notes: input.notes === undefined ? prior.notes : input.notes,
    active: input.active === undefined ? prior.active : input.active,
  };
  await runBatch(env, [
    env.DB.prepare("UPDATE suppliers SET name = ?, kind = ?, notes = ?, active = ? WHERE brand_id = ? AND id = ?").bind(next.name, next.kind, next.notes, next.active ? 1 : 0, brandId, id),
    auditStatement(env, brandId, actor.email, "supplier.update", "suppliers", id, {
      name: next.name !== prior.name ? { from: prior.name, to: next.name } : undefined,
      kind: next.kind !== prior.kind ? { from: prior.kind, to: next.kind } : undefined,
      notes: next.notes !== prior.notes ? "changed" : undefined,
      active: next.active !== prior.active ? { from: prior.active, to: next.active } : undefined,
    }),
  ]);
  return loadSupplier(env, brandId, id);
}

export async function deleteSupplier(env: Env, actor: Actor, id: string): Promise<{ ok: true }> {
  const brandId = getBrandId(env);
  const prior = await loadSupplier(env, brandId, id);
  if (prior.sourceCount > 0) throw new ServiceError("in_use", `${prior.sourceCount} variant source(s) use this supplier: move them first, or mark the supplier inactive`, 409);
  await runBatch(env, [env.DB.prepare("DELETE FROM suppliers WHERE brand_id = ? AND id = ?").bind(brandId, id), auditStatement(env, brandId, actor.email, "supplier.delete", "suppliers", id, { name: prior.name })]);
  return { ok: true };
}

// ------------------------------------------------------------------ sources

const SourceCreate = z.strictObject({
  supplierId: z.string().min(1).max(120),
  unitCostUsdMinor: Money,
  shipCostUsdMinor: Money.default(0),
  supplierUrl: UrlField.nullable().optional(),
  supplierSku: z.string().trim().min(1).max(120).nullable().optional(),
  priority: z.number().int().min(1).max(9).default(1),
  notes: z.string().trim().max(2000).nullable().optional(),
});
const SourceUpdate = z.strictObject({
  supplierId: z.string().min(1).max(120).optional(),
  unitCostUsdMinor: Money.optional(),
  shipCostUsdMinor: Money.optional(),
  supplierUrl: UrlField.nullable().optional(),
  supplierSku: z.string().trim().min(1).max(120).nullable().optional(),
  priority: z.number().int().min(1).max(9).optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  /** DSers hand-off: the product_id DSers holds for this source (empty clears it). */
  dsersProductId: z.string().trim().max(100).nullable().optional(),
  /** DSers hand-off: true records that the owner finished mapping this product in DSers (keeps the first date), false clears it. */
  dsersMapped: z.boolean().optional(),
});

async function requireVariantId(env: Env, brandId: number, variantId: string): Promise<void> {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM product_variants WHERE brand_id = ? AND id = ?").bind(brandId, variantId).first();
  if (!row) throw notFound("variant");
}

async function requireSupplierId(env: Env, brandId: number, supplierId: string): Promise<void> {
  const row = await env.DB.prepare("SELECT 1 AS ok FROM suppliers WHERE brand_id = ? AND id = ?").bind(brandId, supplierId).first();
  if (!row) throw new ServiceError("supplier_not_found", "supplier not found", 400);
}

async function loadSource(env: Env, brandId: number, id: string): Promise<SourceView> {
  const row = await env.DB.prepare(`${SOURCE_SELECT} WHERE s.brand_id = ? AND s.id = ?`).bind(brandId, id).first<Parameters<typeof toSourceView>[0]>();
  if (!row) throw notFound("source");
  return toSourceView(row);
}

export async function listSources(env: Env, variantId: string): Promise<{ items: SourceView[] }> {
  const brandId = getBrandId(env);
  await requireVariantId(env, brandId, variantId);
  const rows = (await env.DB.prepare(`${SOURCE_SELECT} WHERE s.brand_id = ? AND s.variant_id = ? ORDER BY s.priority, s.id LIMIT 20`).bind(brandId, variantId).all<Parameters<typeof toSourceView>[0]>()).results;
  return { items: rows.map(toSourceView) };
}

async function assertPriorityFree(env: Env, brandId: number, variantId: string, priority: number, exceptId: string | null): Promise<void> {
  const clash = await env.DB.prepare("SELECT id FROM variant_sources WHERE brand_id = ? AND variant_id = ? AND priority = ?").bind(brandId, variantId, priority).first<{ id: string }>();
  if (clash && clash.id !== exceptId) throw new ServiceError("priority_taken", `this variant already has a priority ${priority} source (1 = primary, 2 = backup)`, 409);
}

export async function createSource(env: Env, actor: Actor, variantId: string, raw: unknown): Promise<SourceView> {
  const input = SourceCreate.parse(raw);
  const brandId = getBrandId(env);
  await requireVariantId(env, brandId, variantId);
  await requireSupplierId(env, brandId, input.supplierId);
  await assertPriorityFree(env, brandId, variantId, input.priority, null);
  const id = newId("src");
  await runBatch(env, [
    env.DB.prepare(
      "INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, ship_cost_usd_minor, priority, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(id, brandId, variantId, input.supplierId, input.supplierUrl ?? null, input.supplierSku ?? null, input.unitCostUsdMinor, input.shipCostUsdMinor, input.priority, input.notes ?? null),
    auditStatement(env, brandId, actor.email, "source.create", "variant_sources", id, { variantId, supplierId: input.supplierId, unitCostUsdMinor: input.unitCostUsdMinor, shipCostUsdMinor: input.shipCostUsdMinor, priority: input.priority }),
  ]);
  return loadSource(env, brandId, id);
}

export async function updateSource(env: Env, actor: Actor, id: string, raw: unknown): Promise<SourceView> {
  const input = SourceUpdate.parse(raw);
  const brandId = getBrandId(env);
  const prior = await loadSource(env, brandId, id);
  const next = {
    supplierId: input.supplierId ?? prior.supplierId,
    unit: input.unitCostUsdMinor ?? prior.unitCostUsdMinor,
    ship: input.shipCostUsdMinor ?? prior.shipCostUsdMinor,
    url: input.supplierUrl === undefined ? prior.supplierUrl : input.supplierUrl,
    sku: input.supplierSku === undefined ? prior.supplierSku : input.supplierSku,
    priority: input.priority ?? prior.priority,
    notes: input.notes === undefined ? prior.notes : input.notes,
    dsersProductId: input.dsersProductId === undefined ? prior.dsersProductId : input.dsersProductId === "" ? null : input.dsersProductId,
  };
  if (input.dsersMapped === true && !prior.dsersSentAt) throw new ServiceError("not_sent", "this product has not been sent to DSers yet: send it first, then mark it mapped", 409);
  const mapped = input.dsersMapped === undefined ? prior.dsersMappedAt !== null : input.dsersMapped;
  if (next.supplierId !== prior.supplierId) await requireSupplierId(env, brandId, next.supplierId);
  if (next.priority !== prior.priority) await assertPriorityFree(env, brandId, prior.variantId, next.priority, id);
  try {
    await runBatch(env, [
      env.DB.prepare(
        "UPDATE variant_sources SET supplier_id = ?, supplier_url = ?, supplier_sku = ?, unit_cost_usd_minor = ?, ship_cost_usd_minor = ?, priority = ?, notes = ?, dsers_product_id = ?, " +
          "dsers_mapped_at = CASE WHEN ? = 1 THEN COALESCE(dsers_mapped_at, datetime('now')) ELSE NULL END, updated_at = datetime('now') WHERE brand_id = ? AND id = ?",
      ).bind(next.supplierId, next.url, next.sku, next.unit, next.ship, next.priority, next.notes, next.dsersProductId, mapped ? 1 : 0, brandId, id),
      auditStatement(env, brandId, actor.email, "source.update", "variant_sources", id, {
        variantId: prior.variantId,
        unitCostUsdMinor: next.unit !== prior.unitCostUsdMinor ? { from: prior.unitCostUsdMinor, to: next.unit } : undefined,
        shipCostUsdMinor: next.ship !== prior.shipCostUsdMinor ? { from: prior.shipCostUsdMinor, to: next.ship } : undefined,
        supplierId: next.supplierId !== prior.supplierId ? { from: prior.supplierId, to: next.supplierId } : undefined,
        priority: next.priority !== prior.priority ? { from: prior.priority, to: next.priority } : undefined,
        dsersProductId: next.dsersProductId !== prior.dsersProductId ? { from: prior.dsersProductId, to: next.dsersProductId } : undefined,
        dsersMapped: mapped !== (prior.dsersMappedAt !== null) ? mapped : undefined,
      }),
    ]);
  } catch (err) {
    if (isUniqueViolation(err)) throw new ServiceError("priority_taken", "priority already used", 409);
    throw err;
  }
  return loadSource(env, brandId, id);
}

export async function deleteSource(env: Env, actor: Actor, id: string): Promise<{ ok: true }> {
  const brandId = getBrandId(env);
  const prior = await loadSource(env, brandId, id);
  await runBatch(env, [
    env.DB.prepare("DELETE FROM variant_sources WHERE brand_id = ? AND id = ?").bind(brandId, id),
    auditStatement(env, brandId, actor.email, "source.delete", "variant_sources", id, { variantId: prior.variantId, supplierId: prior.supplierId }),
  ]);
  return { ok: true };
}

// ------------------------------------------------------------------ report

export async function variantsWithoutSource(env: Env, raw: unknown): Promise<{ items: unknown[]; nextCursor: string | null }> {
  const input = z.object({ limit: z.number().int().min(1).max(100).default(50), cursor: z.string().max(200).optional(), status: z.enum(["draft", "active", "archived"]).optional() }).parse(raw);
  const brandId = getBrandId(env);
  const after = String(decodeCursor(input.cursor)?.[0] ?? "");
  const rows = (
    await env.DB.prepare(
      "SELECT v.id, v.sku, v.title, v.product_id, p.title AS product_title, p.status AS product_status FROM product_variants v " +
        "JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id AND p.requires_shipping = 1 " +
        "WHERE v.brand_id = ? AND v.id > ? AND NOT EXISTS (SELECT 1 FROM variant_sources s WHERE s.brand_id = v.brand_id AND s.variant_id = v.id)" +
        (input.status ? " AND p.status = ?" : "") +
        " ORDER BY v.id LIMIT ?",
    )
      .bind(...[brandId, after, ...(input.status ? [input.status] : []), input.limit + 1])
      .all<{ id: string; sku: string; title: string; product_id: string; product_title: string; product_status: string }>()
  ).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ variantId: r.id, sku: r.sku, variantTitle: r.title, productId: r.product_id, productTitle: r.product_title, productStatus: r.product_status })),
    nextCursor: rows.length > input.limit && last ? encodeCursor([last.id]) : null,
  };
}
