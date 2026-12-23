import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { normaliseUrl } from "../services/suppliers-admin.ts";
import { type Actor, auditStatement, decodeCursor, encodeCursor, newId, notFound, runBatch } from "../services/products-common.ts";
import { normaliseSku } from "./matching.ts";
import { MAX_FILE_ROWS, PRODUCT_HEADERS } from "./templates.ts";
import type { BatchListItem, DsersCounts, DsersFilePayload, DsersSummary, DsersVariantRow, DsersVariantState, DsersVariantsResponse } from "./types.ts";

// DSers hand-off, products half (docs/notes/dsers-plan.md). A variant's "DSers source" is its primary source (lowest priority number) whose
// supplier has kind 'dsers'. What was sent to DSers is stored on that source (migration 0014):
//   dsers_product_id  the product_id value DSers holds, frozen at the first export (a later slug edit does not change it)
//   dsers_sent_at     when it was last put in a file (or imported from one)
//   dsers_sent_sig    productRowSignature() of the four values sent, to notice later edits
//   dsers_mapped_at   when the owner said "I finished mapping it in DSers" (we cannot know)
// State: no DSers source = no_source; never sent = unsent; signature differs from today's values = changed; else mapped or sent.
// The SQL below repeats the signature rule in SQL (so states can be filtered and counted without loading every row);
// a test compares it with productRowSignature for the same rows, so the two cannot drift apart.

export const DSERS_KIND = "dsers";
export const MAX_IDS_PER_REQUEST = 90;
export const MAX_URL_LENGTH = 2000;
export const COST_NOT_SET_NOTE = "Cost not set yet: this source was created from the DSers screen. Enter the unit cost before relying on the margin.";
/** Audit action of a products export; its diff_json lists the variant ids so a batch can be rebuilt (see productBatchFile). */
export const EXPORT_AUDIT_ACTION = "dsers.products_export";
const MAX_AUDIT_VARIANT_IDS = 2000;

// ------------------------------------------------------------------ SQL building blocks

const SEP = "char(9247)"; // U+241F, the separator productRowSignature() joins with
const SIG_SQL = `(COALESCE(s.dsers_product_id, p.slug) || ${SEP} || v.sku || ${SEP} || COALESCE(s.supplier_url, '') || ${SEP} || COALESCE(s.supplier_sku, ''))`;
export const STATE_SQL =
  "CASE WHEN s.id IS NULL THEN 'no_source' WHEN s.dsers_sent_at IS NULL THEN 'unsent' " +
  `WHEN s.dsers_sent_sig IS NOT ${SIG_SQL} THEN 'changed' WHEN s.dsers_mapped_at IS NOT NULL THEN 'mapped' ELSE 'sent' END`;
export const INCOMPLETE_SQL = "(s.id IS NOT NULL AND (COALESCE(TRIM(s.supplier_url), '') = '' OR COALESCE(TRIM(s.supplier_sku), '') = ''))";

/** One row per variant, joined to its primary DSers source (if any). Aliases: v variant, p product, s source, su supplier. */
export const VARIANT_FROM_SQL =
  "FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id AND p.requires_shipping = 1 " + // files are not ordered from a supplier
  "LEFT JOIN variant_sources s ON s.id = (SELECT s2.id FROM variant_sources s2 JOIN suppliers su2 ON su2.id = s2.supplier_id AND su2.brand_id = s2.brand_id " +
  `WHERE s2.brand_id = v.brand_id AND s2.variant_id = v.id AND su2.kind = '${DSERS_KIND}' ORDER BY s2.priority, s2.id LIMIT 1) ` +
  "LEFT JOIN suppliers su ON su.id = s.supplier_id AND su.brand_id = s.brand_id";

const ROW_COLUMNS =
  "v.id AS variant_id, v.product_id, p.title AS product_title, p.slug AS product_slug, v.title AS variant_title, v.sku, v.sort_order, " +
  "s.id AS source_id, su.id AS supplier_id, su.name AS supplier_name, s.supplier_url, s.supplier_sku, s.dsers_product_id, s.dsers_sent_at, s.dsers_mapped_at, " +
  `${STATE_SQL} AS state`;

interface RowDb {
  variant_id: string;
  product_id: string;
  product_title: string;
  product_slug: string;
  variant_title: string;
  sku: string;
  sort_order: number;
  source_id: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  supplier_url: string | null;
  supplier_sku: string | null;
  dsers_product_id: string | null;
  dsers_sent_at: string | null;
  dsers_mapped_at: string | null;
  state: DsersVariantState;
}

const blank = (s: string | null | undefined): boolean => (s ?? "").trim() === "";

export function toVariantRow(r: RowDb): DsersVariantRow {
  const missing: DsersVariantRow["missing"] = [];
  if (r.source_id !== null) {
    if (blank(r.supplier_url)) missing.push("supplierUrl");
    if (blank(r.supplier_sku)) missing.push("supplierSku");
  }
  return {
    variantId: r.variant_id, productId: r.product_id, productTitle: r.product_title, productSlug: r.product_slug, variantTitle: r.variant_title, sku: r.sku,
    sourceId: r.source_id, supplierId: r.supplier_id, supplierName: r.supplier_name, supplierUrl: r.supplier_url, supplierSku: r.supplier_sku,
    dsersProductId: r.dsers_product_id, plannedProductId: r.dsers_product_id ?? r.product_slug, sentAt: r.dsers_sent_at, mappedAt: r.dsers_mapped_at, state: r.state, missing,
  };
}

const likeEscape = (q: string): string => q.replace(/[\\%_]/g, (c) => `\\${c}`);

// ------------------------------------------------------------------ summary and supplier

export async function dsersSupplier(env: Env): Promise<{ id: string; name: string } | null> {
  const row = await env.DB.prepare(`SELECT id, name FROM suppliers WHERE brand_id = ? AND kind = '${DSERS_KIND}' AND active = 1 ORDER BY rowid LIMIT 1`).bind(getBrandId(env)).first<{ id: string; name: string }>();
  return row ?? null;
}

export async function variantSummary(env: Env): Promise<DsersSummary["variants"]> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS total, COALESCE(SUM(st = 'no_source'), 0) AS no_source, COALESCE(SUM(st = 'unsent'), 0) AS unsent, COALESCE(SUM(st = 'changed'), 0) AS changed, " +
      "COALESCE(SUM(st = 'sent'), 0) AS sent, COALESCE(SUM(st = 'mapped'), 0) AS mapped, COALESCE(SUM(inc), 0) AS incomplete FROM " +
      `(SELECT ${STATE_SQL} AS st, ${INCOMPLETE_SQL} AS inc ${VARIANT_FROM_SQL} WHERE v.brand_id = ?)`,
  )
    .bind(getBrandId(env))
    .first<{ total: number; no_source: number; unsent: number; changed: number; sent: number; mapped: number; incomplete: number }>();
  return { total: row?.total ?? 0, noSource: row?.no_source ?? 0, unsent: row?.unsent ?? 0, changed: row?.changed ?? 0, sent: row?.sent ?? 0, mapped: row?.mapped ?? 0, incomplete: row?.incomplete ?? 0 };
}

// ------------------------------------------------------------------ surfacing (products list/editor, dashboard, suppliers)
// Set-based reads built on the SAME fragments as the DSers screen (VARIANT_FROM_SQL, STATE_SQL, INCOMPLETE_SQL), so every screen agrees.
// "Needs attention" = a variant that is not finished in DSers: no DSers source, unsent, changed, sent but not mapped, or incomplete.

/** Non-archived product ids (brand bound once) with at least one variant needing attention. Use as `p.id IN (${...})`; the inner aliases shadow any outer `p`. */
export const ATTENTION_PRODUCT_IDS_SQL = `SELECT v.product_id ${VARIANT_FROM_SQL} WHERE v.brand_id = ? AND p.status <> 'archived' AND ((${STATE_SQL}) <> 'mapped' OR ${INCOMPLETE_SQL})`;

export const emptyDsersCounts = (): DsersCounts => ({ total: 0, linked: 0, unsent: 0, changed: 0, sent: 0, mapped: 0, incomplete: 0 });

/** One grouped query for up to 50 products (ids go in as a JSON array, so no bound-parameter limit). Products without variants get all zeros. */
export async function dsersCountsByProduct(env: Env, brandId: number, productIds: string[]): Promise<Map<string, DsersCounts>> {
  const out = new Map<string, DsersCounts>(productIds.map((id) => [id, emptyDsersCounts()]));
  if (productIds.length === 0) return out;
  const rows = (
    await env.DB.prepare(
      "SELECT pid, COUNT(*) AS total, COALESCE(SUM(linked), 0) AS linked, COALESCE(SUM(st = 'unsent'), 0) AS unsent, COALESCE(SUM(st = 'changed'), 0) AS changed, " +
        "COALESCE(SUM(st = 'sent'), 0) AS sent, COALESCE(SUM(st = 'mapped'), 0) AS mapped, COALESCE(SUM(inc), 0) AS incomplete FROM " +
        `(SELECT v.product_id AS pid, (s.id IS NOT NULL) AS linked, ${STATE_SQL} AS st, ${INCOMPLETE_SQL} AS inc ${VARIANT_FROM_SQL} ` +
        "WHERE v.brand_id = ? AND v.product_id IN (SELECT value FROM json_each(?))) GROUP BY pid",
    )
      .bind(brandId, JSON.stringify(productIds))
      .all<{ pid: string } & DsersCounts>()
  ).results;
  for (const r of rows) out.set(r.pid, { total: r.total, linked: r.linked, unsent: r.unsent, changed: r.changed, sent: r.sent, mapped: r.mapped, incomplete: r.incomplete });
  return out;
}

/** Number of products with at least one variant needing attention (the same rule as the products list filter `dsers=attention`). */
export async function productsNeedingAttention(env: Env): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM (${ATTENTION_PRODUCT_IDS_SQL.replace("SELECT v.product_id", "SELECT DISTINCT v.product_id")})`).bind(getBrandId(env)).first<{ n: number }>();
  return row?.n ?? 0;
}

export interface SupplierDsersCounts { variantCount: number; mappedCount: number; attentionCount: number }

/**
 * Per DSers-kind supplier: variants whose primary DSers source belongs to it, how many are mapped, how many need attention (unsent, changed,
 * sent-not-mapped or incomplete). Suppliers of other kinds (or with no variants) are absent from the map: callers use zeros.
 */
export async function dsersCountsBySupplier(env: Env, brandId: number, supplierIds: string[]): Promise<Map<string, SupplierDsersCounts>> {
  const out = new Map<string, SupplierDsersCounts>();
  if (supplierIds.length === 0) return out;
  const rows = (
    await env.DB.prepare(
      "SELECT sid, COUNT(*) AS variants, COALESCE(SUM(st = 'mapped'), 0) AS mapped, COALESCE(SUM(st <> 'mapped' OR inc), 0) AS attention FROM " +
        `(SELECT s.supplier_id AS sid, ${STATE_SQL} AS st, ${INCOMPLETE_SQL} AS inc ${VARIANT_FROM_SQL} ` +
        "WHERE v.brand_id = ? AND s.id IS NOT NULL AND s.supplier_id IN (SELECT value FROM json_each(?))) GROUP BY sid",
    )
      .bind(brandId, JSON.stringify(supplierIds))
      .all<{ sid: string; variants: number; mapped: number; attention: number }>()
  ).results;
  for (const r of rows) out.set(r.sid, { variantCount: r.variants, mappedCount: r.mapped, attentionCount: r.attention });
  return out;
}

// ------------------------------------------------------------------ list

const ListSchema = z.strictObject({
  state: z.enum(["all", "no_source", "unsent", "changed", "sent", "mapped", "incomplete"]).default("all"),
  q: z.string().trim().max(100).optional(),
  limit: z.number().int().min(1).max(50).default(25),
  cursor: z.string().max(600).optional(),
});

export async function listDsersVariants(env: Env, raw: unknown): Promise<DsersVariantsResponse> {
  const input = ListSchema.parse(raw);
  const brandId = getBrandId(env);
  const where = ["v.brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.state === "no_source") where.push("s.id IS NULL");
  else if (input.state === "incomplete") where.push(INCOMPLETE_SQL);
  else if (input.state !== "all") {
    where.push(`(${STATE_SQL}) = ?`);
    params.push(input.state);
  }
  if (input.q) {
    const like = `%${likeEscape(input.q)}%`;
    where.push("(v.sku LIKE ? ESCAPE '\\' OR p.title LIKE ? ESCAPE '\\' OR v.title LIKE ? ESCAPE '\\' OR s.supplier_sku LIKE ? ESCAPE '\\')");
    params.push(like, like, like, like);
  }
  const cur = decodeCursor(input.cursor);
  const filter = where.join(" AND ");
  const pageWhere = [...where];
  const pageParams = [...params];
  if (cur) {
    if (cur.length !== 3 || typeof cur[0] !== "string" || typeof cur[1] !== "number" || typeof cur[2] !== "string") throw new ServiceError("invalid_cursor", "invalid cursor", 400);
    pageWhere.push("(p.title, v.sort_order, v.id) > (?, ?, ?)");
    pageParams.push(cur[0], cur[1], cur[2]);
  }
  const rows = (
    await env.DB.prepare(`SELECT ${ROW_COLUMNS} ${VARIANT_FROM_SQL} WHERE ${pageWhere.join(" AND ")} ORDER BY p.title, v.sort_order, v.id LIMIT ?`)
      .bind(...pageParams, input.limit + 1)
      .all<RowDb>()
  ).results;
  const total = await env.DB.prepare(`SELECT COUNT(*) AS n ${VARIANT_FROM_SQL} WHERE ${filter}`).bind(...params).first<{ n: number }>();
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return { items: page.map(toVariantRow), nextCursor: rows.length > input.limit && last ? encodeCursor([last.product_title, last.sort_order, last.variant_id]) : null, total: total?.n ?? 0 };
}

export async function loadVariantRow(env: Env, brandId: number, variantId: string): Promise<DsersVariantRow> {
  const row = await env.DB.prepare(`SELECT ${ROW_COLUMNS} ${VARIANT_FROM_SQL} WHERE v.brand_id = ? AND v.id = ?`).bind(brandId, variantId).first<RowDb>();
  if (!row) throw notFound("variant");
  return toVariantRow(row);
}

// ------------------------------------------------------------------ the DSers supplier, and creating a source

export interface SupplierChoice {
  id: string;
  name: string;
  /** Statements that create the supplier first (empty when it already exists). Put them before any statement that uses `id`. */
  create: D1PreparedStatement[];
}

/** The first active supplier of kind 'dsers'; when the store has none at all, a supplier "DSers" is created by the returned statements. */
export async function chooseDsersSupplier(env: Env, brandId: number, actor: Actor): Promise<SupplierChoice> {
  const row = await env.DB.prepare(`SELECT id, name, active FROM suppliers WHERE brand_id = ? AND kind = '${DSERS_KIND}' ORDER BY active DESC, rowid LIMIT 1`).bind(brandId).first<{ id: string; name: string; active: number }>();
  if (row) {
    if (row.active !== 1) throw new ServiceError("dsers_supplier_inactive", `the supplier "${row.name}" is switched off: turn it on in Suppliers first`, 409);
    return { id: row.id, name: row.name, create: [] };
  }
  const id = newId("sup");
  return {
    id,
    name: "DSers",
    create: [
      env.DB.prepare("INSERT INTO suppliers (id, brand_id, name, kind, notes, active) VALUES (?, ?, 'DSers', ?, ?, 1)").bind(id, brandId, DSERS_KIND, "Created from the DSers screen."),
      auditStatement(env, brandId, actor.email, "supplier.create", "suppliers", id, { name: "DSers", kind: DSERS_KIND, via: "dsers" }),
    ],
  };
}

/** Lowest free source priority (1 = primary ... 9) for a variant that already has sources at `taken`. */
export function freePriority(taken: number[]): number {
  for (let p = 1; p <= 9; p++) if (!taken.includes(p)) return p;
  throw new ServiceError("too_many_sources", "this variant already has 9 sources", 409);
}

/** Validates a supplier link typed by the owner: http(s), at most 2000 characters. Empty text means "no link" (null). */
export function cleanUrl(text: string, what = "supplierUrl"): string | null {
  const t = text.trim();
  if (t === "") return null;
  if (t.length > MAX_URL_LENGTH) throw new ServiceError("invalid_input", `${what} is longer than ${MAX_URL_LENGTH} characters`, 400);
  return normaliseUrl(t);
}

// ------------------------------------------------------------------ quick edit of a variant's DSers source

const PatchSchema = z.strictObject({
  supplierUrl: z.string().trim().max(MAX_URL_LENGTH).optional(),
  supplierSku: z.string().trim().max(200).optional(),
  dsersProductId: z.string().trim().max(100).nullable().optional(),
  mapped: z.boolean().optional(),
});

export async function patchVariantSource(env: Env, actor: Actor, variantId: string, raw: unknown): Promise<DsersVariantRow> {
  const input = PatchSchema.parse(raw);
  if (Object.keys(input).length === 0) throw new ServiceError("invalid_input", "nothing to change", 400);
  const brandId = getBrandId(env);
  const url = input.supplierUrl === undefined ? undefined : cleanUrl(input.supplierUrl);
  const sku = input.supplierSku === undefined ? undefined : input.supplierSku === "" ? null : input.supplierSku;
  const pid = input.dsersProductId === undefined ? undefined : input.dsersProductId === null || input.dsersProductId === "" ? null : input.dsersProductId;

  const before = await loadVariantRow(env, brandId, variantId);

  if (before.sourceId === null) {
    if (input.mapped === true) throw new ServiceError("not_sent", "this variant has not been sent to DSers yet: send it first, then mark it mapped", 409);
    if (url === undefined && sku === undefined && pid === undefined) return before; // only "mapped: false" on a variant with nothing to unmap
    const taken = (await env.DB.prepare("SELECT priority FROM variant_sources WHERE brand_id = ? AND variant_id = ? LIMIT 20").bind(brandId, variantId).all<{ priority: number }>()).results.map((r) => r.priority);
    const priority = freePriority(taken);
    const supplier = await chooseDsersSupplier(env, brandId, actor);
    const id = newId("src");
    await runBatch(env, [
      ...supplier.create,
      env.DB.prepare(
        "INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, ship_cost_usd_minor, priority, notes, dsers_product_id) VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)",
      ).bind(id, brandId, variantId, supplier.id, url ?? null, sku ?? null, priority, COST_NOT_SET_NOTE, pid ?? null),
      auditStatement(env, brandId, actor.email, "source.create", "variant_sources", id, { variantId, supplierId: supplier.id, via: "dsers", unitCostUsdMinor: 0, priority, supplierUrl: url ? "set" : undefined, supplierSku: sku ?? undefined, dsersProductId: pid ?? undefined }),
    ]);
    return loadVariantRow(env, brandId, variantId);
  }

  if (input.mapped === true && before.sentAt === null) throw new ServiceError("not_sent", "this variant has not been sent to DSers yet: send it first, then mark it mapped", 409);
  const next = {
    url: url === undefined ? before.supplierUrl : url,
    sku: sku === undefined ? before.supplierSku : sku,
    pid: pid === undefined ? before.dsersProductId : pid,
    mapped: input.mapped === undefined ? before.mappedAt !== null : input.mapped,
  };
  const diff = {
    supplierUrl: next.url !== before.supplierUrl ? "changed" : undefined,
    supplierSku: next.sku !== before.supplierSku ? { from: before.supplierSku, to: next.sku } : undefined,
    dsersProductId: next.pid !== before.dsersProductId ? { from: before.dsersProductId, to: next.pid } : undefined,
    dsersMapped: next.mapped !== (before.mappedAt !== null) ? next.mapped : undefined,
  };
  if (Object.values(diff).every((v) => v === undefined)) return before;
  await runBatch(env, [
    env.DB.prepare(
      "UPDATE variant_sources SET supplier_url = ?, supplier_sku = ?, dsers_product_id = ?, " +
        "dsers_mapped_at = CASE WHEN ? = 1 THEN COALESCE(dsers_mapped_at, datetime('now')) ELSE NULL END, updated_at = datetime('now') WHERE brand_id = ? AND id = ?",
    ).bind(next.url, next.sku, next.pid, next.mapped ? 1 : 0, brandId, before.sourceId),
    auditStatement(env, brandId, actor.email, "source.update", "variant_sources", before.sourceId, { variantId, via: "dsers", ...diff }),
  ]);
  return loadVariantRow(env, brandId, variantId);
}

// ------------------------------------------------------------------ export (variants -> import_products rows)

const ExportSchema = z.strictObject({
  variantIds: z.array(z.string().min(1).max(120)).max(MAX_IDS_PER_REQUEST).optional(),
  scope: z.enum(["unsent_or_changed", "all"]).default("unsent_or_changed"),
});

interface ExportDb extends RowDb {
  any_source: number;
}

const MAX_WARNING_LINES = 30;

function capLines(lines: string[], what: string): string[] {
  return lines.length <= MAX_WARNING_LINES ? lines : [...lines.slice(0, MAX_WARNING_LINES), `... and ${lines.length - MAX_WARNING_LINES} more ${what}`];
}

/** Builds the rows and warnings for variants that have a DSers source. Pure. */
export function buildFile(rows: DsersVariantRow[]): { rows: string[][]; warnings: string[] } {
  const out: string[][] = [];
  const missing: string[] = [];
  const skuRows = new Map<string, string[]>();
  const productOwners = new Map<string, Set<string>>();
  for (const r of rows) {
    out.push([r.plannedProductId, r.sku, r.supplierUrl ?? "", r.supplierSku ?? ""]);
    if (r.missing.length === 2) missing.push(`${r.sku}: no supplier link and no supplier SKU, so it will need manual mapping in DSers`);
    else if (r.missing[0] === "supplierUrl") missing.push(`${r.sku}: no supplier link, so it will need manual mapping in DSers`);
    else if (r.missing[0] === "supplierSku") missing.push(`${r.sku}: no supplier SKU, so it will need manual mapping in DSers`);
    const key = normaliseSku(r.sku);
    skuRows.set(key, [...(skuRows.get(key) ?? []), r.sku]);
    const owners = productOwners.get(r.plannedProductId) ?? new Set<string>();
    owners.add(r.productId);
    productOwners.set(r.plannedProductId, owners);
  }
  const warnings = capLines(missing, "variants with missing supplier details");
  const dupSkus = [...skuRows.values()].filter((l) => l.length > 1).map((l) => `SKU ${l[0]} appears ${l.length} times in the file (DSers maps each SKU to exactly one supplier SKU)`);
  warnings.push(...capLines(dupSkus, "duplicate SKUs"));
  const sharedIds = [...productOwners.entries()].filter(([, o]) => o.size > 1).map(([id]) => `product_id ${id} is used by more than one of our products, so DSers would treat them as one product`);
  warnings.push(...capLines(sharedIds, "shared product ids"));
  return { rows: out, warnings };
}

function fileBase(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `dsers-products-${now.getUTCFullYear()}-${p(now.getUTCMonth() + 1)}-${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}`;
}

const SLUG_SUB = "(SELECT sp.slug FROM products sp JOIN product_variants sv ON sv.product_id = sp.id AND sv.brand_id = sp.brand_id WHERE sv.id = variant_sources.variant_id AND sv.brand_id = variant_sources.brand_id)";
const SKU_SUB = "(SELECT sv2.sku FROM product_variants sv2 WHERE sv2.id = variant_sources.variant_id AND sv2.brand_id = variant_sources.brand_id)";
const SIG_NOW_SQL = `(COALESCE(dsers_product_id, ${SLUG_SUB}) || ${SEP} || ${SKU_SUB} || ${SEP} || COALESCE(supplier_url, '') || ${SEP} || COALESCE(supplier_sku, ''))`;

export async function exportDsersProducts(env: Env, actor: Actor, raw: unknown, now: Date = new Date()): Promise<DsersFilePayload> {
  const input = ExportSchema.parse(raw);
  const brandId = getBrandId(env);
  const explicit = input.variantIds ? [...new Set(input.variantIds)] : null;
  const warnings: string[] = [];

  let selected: ExportDb[];
  if (explicit) {
    if (explicit.length === 0) throw new ServiceError("nothing_to_export", "no variants selected", 400);
    selected = (
      await env.DB.prepare(
        `SELECT ${ROW_COLUMNS}, EXISTS (SELECT 1 FROM variant_sources x WHERE x.brand_id = v.brand_id AND x.variant_id = v.id) AS any_source ${VARIANT_FROM_SQL} ` +
          "WHERE v.brand_id = ? AND v.id IN (SELECT value FROM json_each(?)) ORDER BY p.title, v.sort_order, v.id LIMIT ?",
      )
        .bind(brandId, JSON.stringify(explicit), MAX_FILE_ROWS + 1)
        .all<ExportDb>()
    ).results;
    const found = new Set(selected.map((r) => r.variant_id));
    const gone = explicit.filter((id) => !found.has(id));
    if (gone.length > 0) warnings.push(...capLines(gone.map((id) => `variant ${id} was not found and was left out`), "variants not found"));
  } else {
    const stateWhere = input.scope === "all" ? "s.id IS NOT NULL" : `s.id IS NOT NULL AND (${STATE_SQL}) IN ('unsent', 'changed')`;
    selected = (
      await env.DB.prepare(`SELECT ${ROW_COLUMNS}, 1 AS any_source ${VARIANT_FROM_SQL} WHERE v.brand_id = ? AND ${stateWhere} ORDER BY p.title, v.sort_order, v.id LIMIT ?`)
        .bind(brandId, MAX_FILE_ROWS + 1)
        .all<ExportDb>()
    ).results;
    // Variants whose only sources belong to other suppliers are never in a DSers file: say so once.
    const other = (
      await env.DB.prepare(
        "SELECT v.sku " + VARIANT_FROM_SQL + " WHERE v.brand_id = ? AND s.id IS NULL AND EXISTS (SELECT 1 FROM variant_sources x WHERE x.brand_id = v.brand_id AND x.variant_id = v.id) ORDER BY v.sku LIMIT 11",
      )
        .bind(brandId)
        .all<{ sku: string }>()
    ).results;
    if (other.length > 0) warnings.push(`${other.length > 10 ? "More than 10 variants have" : `${other.length} variant(s) have`} a supplier that is not DSers and were left out: ${other.slice(0, 10).map((o) => o.sku).join(", ")}${other.length > 10 ? ", ..." : ""}`);
  }

  if (selected.length > MAX_FILE_ROWS) {
    selected = selected.slice(0, MAX_FILE_ROWS);
    warnings.push(`Only the first ${MAX_FILE_ROWS} variants are in this file: export again for the rest.`);
  }
  const usable = selected.filter((r) => r.source_id !== null);
  if (explicit) {
    const left = selected.filter((r) => r.source_id === null);
    if (left.length > 0) {
      warnings.push(...capLines(left.map((r) => (r.any_source === 1 ? `${r.sku}: its supplier is not DSers, so it was left out` : `${r.sku}: it has no supplier source, so it was left out`)), "variants left out"));
    }
  }
  if (usable.length === 0) throw new ServiceError("nothing_to_export", explicit ? "none of the selected variants has a DSers source" : "no variants are waiting to be sent to DSers", 400);

  const variantRows = usable.map(toVariantRow);
  const file = buildFile(variantRows);
  warnings.push(...file.warnings);

  const batchId = `exb_${crypto.randomUUID()}`;
  const base = fileBase(now);
  const sourceIds = variantRows.map((r) => r.sourceId as string);
  const supplierIds = new Set(variantRows.map((r) => r.supplierId));
  const variantIds = variantRows.map((r) => r.variantId);
  await runBatch(env, [
    env.DB.prepare("INSERT INTO export_batches (id, brand_id, supplier_id, kind, order_count, created_by, file_name) VALUES (?, ?, ?, 'dsers_products', ?, ?, ?)").bind(
      batchId, brandId, supplierIds.size === 1 ? ([...supplierIds][0] ?? null) : null, variantRows.length, actor.email, base,
    ),
    // The product_id is frozen here (COALESCE keeps an earlier one); a mapped tick survives only when nothing that was sent has changed.
    env.DB.prepare(
      `UPDATE variant_sources SET dsers_mapped_at = CASE WHEN dsers_sent_at IS NOT NULL AND dsers_sent_sig IS ${SIG_NOW_SQL} THEN dsers_mapped_at ELSE NULL END, ` +
        `dsers_product_id = COALESCE(dsers_product_id, ${SLUG_SUB}), dsers_sent_sig = ${SIG_NOW_SQL}, dsers_sent_at = datetime('now') ` +
        "WHERE brand_id = ? AND id IN (SELECT value FROM json_each(?))",
    ).bind(brandId, JSON.stringify(sourceIds)),
    auditStatement(env, brandId, actor.email, EXPORT_AUDIT_ACTION, "export_batches", batchId, {
      count: variantRows.length,
      scope: explicit ? "selection" : input.scope,
      fileName: base,
      variantIds: variantIds.slice(0, MAX_AUDIT_VARIANT_IDS),
    }),
  ]);
  return { batchId, kind: "dsers_products", fileBase: base, headers: [...PRODUCT_HEADERS], rows: file.rows, count: variantRows.length, warnings };
}

// ------------------------------------------------------------------ batch history (the lead merges these into GET /batches and /batches/:id/file)

const BatchListSchema = z.strictObject({ limit: z.number().int().min(1).max(100).default(25), cursor: z.string().max(200).optional() });

/** Products batches of this brand, newest first. `cursor` is opaque. `createdAt` is the stored UTC text 'YYYY-MM-DD HH:MM:SS'. */
export async function listProductBatches(env: Env, raw: { limit?: number | undefined; cursor?: string | undefined } = {}): Promise<{ items: BatchListItem[]; nextCursor: string | null }> {
  const input = BatchListSchema.parse(raw);
  const brandId = getBrandId(env);
  const cur = decodeCursor(input.cursor);
  if (cur && (cur.length !== 2 || typeof cur[0] !== "string" || typeof cur[1] !== "string")) throw new ServiceError("invalid_cursor", "invalid cursor", 400);
  const rows = (
    await env.DB.prepare(
      "SELECT id, order_count, created_by, created_at, file_name FROM export_batches WHERE brand_id = ? AND kind = 'dsers_products'" +
        (cur ? " AND (created_at < ? OR (created_at = ? AND id < ?))" : "") +
        " ORDER BY created_at DESC, id DESC LIMIT ?",
    )
      .bind(...(cur ? [brandId, cur[0] as string, cur[0] as string, cur[1] as string] : [brandId]), input.limit + 1)
      .all<{ id: string; order_count: number | null; created_by: string; created_at: string; file_name: string | null }>()
  ).results;
  const page = rows.slice(0, input.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((r) => ({ id: r.id, kind: "dsers_products" as const, count: r.order_count ?? 0, createdAt: r.created_at, createdBy: r.created_by, fileName: r.file_name, stillExported: null })),
    nextCursor: rows.length > input.limit && last ? encodeCursor([last.created_at, last.id]) : null,
  };
}

/**
 * Rebuilds the file of an earlier products batch from CURRENT data for the variants it contained. The variant ids are kept in the
 * `diff_json` of the audit row written with the batch (action 'dsers.products_export', entity_id = batch id; at most 2000 ids), so no
 * extra table or column is needed. A variant deleted since then, or no longer on a DSers source, is left out and reported.
 */
export async function productBatchFile(env: Env, batchId: string): Promise<DsersFilePayload> {
  const brandId = getBrandId(env);
  const batch = await env.DB.prepare("SELECT id, created_at, file_name FROM export_batches WHERE brand_id = ? AND id = ? AND kind = 'dsers_products'").bind(brandId, batchId).first<{ id: string; created_at: string; file_name: string | null }>();
  if (!batch) throw new ServiceError("batch_not_found", "batch not found", 404);
  const audit = await env.DB.prepare("SELECT diff_json FROM audit_log WHERE brand_id = ? AND created_at >= ? AND action = ? AND entity_id = ? LIMIT 1").bind(brandId, batch.created_at, EXPORT_AUDIT_ACTION, batchId).first<{ diff_json: string | null }>();
  let ids: string[] = [];
  try {
    const parsed: unknown = audit?.diff_json ? JSON.parse(audit.diff_json) : null;
    const list = (parsed as { variantIds?: unknown } | null)?.variantIds;
    if (Array.isArray(list)) ids = list.filter((x): x is string => typeof x === "string");
  } catch {
    ids = [];
  }
  if (ids.length === 0) throw new ServiceError("batch_data_missing", "the list of variants in this batch is no longer stored, so the file cannot be rebuilt", 404);
  const rows = (
    await env.DB.prepare(`SELECT ${ROW_COLUMNS} ${VARIANT_FROM_SQL} WHERE v.brand_id = ? AND s.id IS NOT NULL AND v.id IN (SELECT value FROM json_each(?)) ORDER BY p.title, v.sort_order, v.id LIMIT ?`)
      .bind(brandId, JSON.stringify(ids), MAX_FILE_ROWS)
      .all<RowDb>()
  ).results;
  const file = buildFile(rows.map(toVariantRow));
  const warnings = [...file.warnings];
  if (rows.length < ids.length) warnings.unshift(`${ids.length - rows.length} variant(s) of this batch no longer exist or no longer have a DSers source and are not in this file`);
  return { batchId, kind: "dsers_products", fileBase: batch.file_name ?? `dsers-products-${batchId}`, headers: [...PRODUCT_HEADERS], rows: file.rows, count: rows.length, warnings };
}
