import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { type Actor, newId, runBatch } from "../services/products-common.ts";
import { type VariantRef, matchRows, sameUrl } from "./matching.ts";
import { COST_NOT_SET_NOTE, DSERS_KIND, MAX_IDS_PER_REQUEST, MAX_URL_LENGTH, VARIANT_FROM_SQL, chooseDsersSupplier, cleanUrl, freePriority } from "./products.ts";
import { productRowSignature } from "./templates.ts";
import type { ImportApplyResponse, ImportPreviewResponse } from "./types.ts";

// Import (reverse direction): rows of a DSers `import_products`-style file are matched to variants we already have, the owner confirms,
// and the supplier link, supplier SKU and DSers product id are filled in. Nothing is created from a file (it has no title or price).

export const MAX_IMPORT_ROWS = 500;
/** More variants than this and the matcher refuses (it keeps every variant in memory and compares rows against them under a 10 ms CPU limit). */
export const MAX_MATCH_VARIANTS = 5000;
const PAGE = 1000;
/** Serialised JSON handed to one statement as a bound parameter stays under this many bytes (D1 limits SQL length to 100 KB; VERIFY for bound values). */
const MAX_JSON_BYTES = 60_000;

const Text = (max: number): z.ZodDefault<z.ZodString> => z.string().trim().max(max).default("");

const PreviewSchema = z.strictObject({
  rows: z
    .array(z.strictObject({ index: z.number().int().min(0).max(1_000_000), productId: Text(200), sku: Text(200), supplierUrl: Text(MAX_URL_LENGTH), supplierSku: Text(200) }))
    .max(MAX_IMPORT_ROWS),
});

// ------------------------------------------------------------------ preview

interface RefDb {
  id: string;
  sku: string;
  product_title: string;
  variant_title: string;
  product_slug: string;
  source_id: string | null;
  supplier_url: string | null;
  supplier_sku: string | null;
  dsers_product_id: string | null;
}

/** Every variant of the brand with its primary DSers source, read by keyset in pages of 1000 (at most 6 queries; refuses above 5000 variants). */
export async function loadVariantRefs(env: Env, brandId: number): Promise<VariantRef[]> {
  const out: VariantRef[] = [];
  let after = "";
  for (;;) {
    const rows = (
      await env.DB.prepare(
        "SELECT v.id, v.sku, p.title AS product_title, v.title AS variant_title, p.slug AS product_slug, s.id AS source_id, s.supplier_url, s.supplier_sku, s.dsers_product_id " +
          `${VARIANT_FROM_SQL} WHERE v.brand_id = ? AND v.id > ? ORDER BY v.id LIMIT ?`,
      )
        .bind(brandId, after, PAGE)
        .all<RefDb>()
    ).results;
    for (const r of rows) {
      out.push({
        variantId: r.id, sku: r.sku, productTitle: r.product_title, variantTitle: r.variant_title, productSlug: r.product_slug,
        supplierUrl: r.supplier_url, supplierSku: r.supplier_sku, dsersProductId: r.dsers_product_id, hasDsersSource: r.source_id !== null,
      });
    }
    if (out.length > MAX_MATCH_VARIANTS) throw new ServiceError("catalogue_too_large", `matching a file works for up to ${MAX_MATCH_VARIANTS} variants; this store has more`, 413);
    if (rows.length < PAGE) return out;
    after = rows[rows.length - 1]!.id;
  }
}

export async function previewImport(env: Env, raw: unknown): Promise<ImportPreviewResponse> {
  const input = PreviewSchema.parse(raw);
  const seen = new Set<number>();
  for (const r of input.rows) {
    if (seen.has(r.index)) throw new ServiceError("invalid_input", `row index ${r.index} appears twice`, 400);
    seen.add(r.index);
  }
  const refs = await loadVariantRefs(env, getBrandId(env));
  return matchRows(input.rows, refs);
}

// ------------------------------------------------------------------ apply

const DecisionSchema = z.strictObject({
  index: z.number().int().min(0).max(1_000_000),
  variantId: z.string().min(1).max(120),
  productId: Text(100),
  supplierUrl: Text(MAX_URL_LENGTH),
  supplierSku: Text(200),
  overwrite: z.boolean().default(false),
  /**
   * Optional, additive to the contract: the SKU the FILE row had. When it differs from the variant's SKU (a suggested match), DSers does
   * not hold our SKU yet, so the variant is NOT marked as sent and the next export sends it.
   */
  sku: z.string().trim().max(200).optional(),
});
const ApplySchema = z.strictObject({ decisions: z.array(DecisionSchema).min(1).max(MAX_IDS_PER_REQUEST) });

/** Splits items into groups whose JSON text stays under `maxBytes` (a group always has at least one item). */
export function jsonChunks<T>(items: T[], maxBytes = MAX_JSON_BYTES): string[] {
  const out: string[] = [];
  let group: string[] = [];
  let size = 2;
  for (const item of items) {
    const text = JSON.stringify(item);
    if (group.length > 0 && size + text.length + 1 > maxBytes) {
      out.push(`[${group.join(",")}]`);
      group = [];
      size = 2;
    }
    group.push(text);
    size += text.length + 1;
  }
  if (group.length > 0) out.push(`[${group.join(",")}]`);
  return out;
}

interface VariantDb {
  id: string;
  sku: string;
  slug: string;
}
interface SourceDb {
  id: string;
  variant_id: string;
  priority: number;
  kind: string;
  supplier_url: string | null;
  supplier_sku: string | null;
  dsers_product_id: string | null;
  dsers_sent_at: string | null;
  dsers_sent_sig: string | null;
}

const UPDATE_SQL =
  "WITH j AS (SELECT json_extract(value, '$.id') AS id, json_extract(value, '$.url') AS url, json_extract(value, '$.sku') AS sku, json_extract(value, '$.pid') AS pid, " +
  "json_extract(value, '$.sent') AS sent, json_extract(value, '$.sig') AS sig FROM json_each(?)) " +
  "UPDATE variant_sources SET supplier_url = (SELECT j.url FROM j WHERE j.id = variant_sources.id), supplier_sku = (SELECT j.sku FROM j WHERE j.id = variant_sources.id), " +
  "dsers_product_id = (SELECT j.pid FROM j WHERE j.id = variant_sources.id), " +
  "dsers_sent_at = CASE WHEN (SELECT j.sent FROM j WHERE j.id = variant_sources.id) = 1 THEN datetime('now') ELSE dsers_sent_at END, " +
  "dsers_sent_sig = CASE WHEN (SELECT j.sent FROM j WHERE j.id = variant_sources.id) = 1 THEN (SELECT j.sig FROM j WHERE j.id = variant_sources.id) ELSE dsers_sent_sig END, " +
  "dsers_mapped_at = CASE WHEN (SELECT j.sent FROM j WHERE j.id = variant_sources.id) = 1 THEN NULL ELSE dsers_mapped_at END, updated_at = datetime('now') " +
  "WHERE brand_id = ? AND id IN (SELECT j.id FROM j)";

const INSERT_SQL =
  "INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, supplier_sku, unit_cost_usd_minor, ship_cost_usd_minor, priority, notes, dsers_product_id, dsers_sent_at, dsers_sent_sig) " +
  "SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.variantId'), json_extract(value, '$.supplierId'), json_extract(value, '$.url'), json_extract(value, '$.sku'), 0, 0, " +
  "json_extract(value, '$.priority'), ?, json_extract(value, '$.pid'), CASE WHEN json_extract(value, '$.sent') = 1 THEN datetime('now') END, " +
  "CASE WHEN json_extract(value, '$.sent') = 1 THEN json_extract(value, '$.sig') END FROM json_each(?)";

const AUDIT_SQL =
  "INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) " +
  "SELECT 'aud_' || lower(hex(randomblob(16))), ?, ?, 'dsers.import_apply', 'variant_sources', json_extract(value, '$.id'), json_extract(value, '$.diff') FROM json_each(?)";

const q = (s: string | null): string => (s === null || s === "" ? "(empty)" : s.length > 60 ? `${s.slice(0, 57)}...` : s);

/**
 * Applies the owner's decisions. Reads: variants, their sources, the DSers supplier (only when a source must be created), then ONE batch
 * (updates, inserts and audit rows are bulk statements over json_each, so 90 decisions cost a handful of queries).
 *
 * Per decision: the primary DSers source of the variant is updated (or one is created with the DSers supplier, unit cost 0 = "cost not
 * set"). Only fields that are non-empty in the decision are touched; a field that already holds a different value is replaced only when
 * `overwrite` is true, otherwise it is kept and reported in `errors`.
 *
 * "Sent" marker: an imported row means DSers ALREADY holds that product id and SKU, so the source is marked sent (dsers_sent_at = now,
 * dsers_sent_sig = signature of the applied values) and dsers_mapped_at is left empty (we cannot know whether it was mapped there). The
 * next export then lists it only if something changes later. The marker is NOT set when the decision has no product id, when a field
 * was kept because of a conflict, or when the optional `sku` of the file row differs from the variant's SKU. Applying the same decision
 * twice writes nothing the second time (counted as `unchanged`).
 */
export async function applyImport(env: Env, actor: Actor, raw: unknown): Promise<ImportApplyResponse> {
  const input = ApplySchema.parse(raw);
  const brandId = getBrandId(env);
  const result: ImportApplyResponse = { applied: 0, createdSources: 0, updatedSources: 0, unchanged: 0, errors: [] };
  const err = (index: number, message: string): void => void result.errors.push({ index, message });

  const ids = JSON.stringify([...new Set(input.decisions.map((d) => d.variantId))]);
  const variants = new Map(
    (
      await env.DB.prepare("SELECT v.id, v.sku, p.slug FROM product_variants v JOIN products p ON p.id = v.product_id AND p.brand_id = v.brand_id WHERE v.brand_id = ? AND v.id IN (SELECT value FROM json_each(?))")
        .bind(brandId, ids)
        .all<VariantDb>()
    ).results.map((v) => [v.id, v]),
  );
  const sourcesBy = new Map<string, SourceDb[]>();
  if (variants.size > 0) {
    const sources = (
      await env.DB.prepare(
        "SELECT s.id, s.variant_id, s.priority, su.kind, s.supplier_url, s.supplier_sku, s.dsers_product_id, s.dsers_sent_at, s.dsers_sent_sig FROM variant_sources s " +
          "JOIN suppliers su ON su.id = s.supplier_id AND su.brand_id = s.brand_id WHERE s.brand_id = ? AND s.variant_id IN (SELECT value FROM json_each(?)) ORDER BY s.variant_id, s.priority, s.id LIMIT 1000",
      )
        .bind(brandId, ids)
        .all<SourceDb>()
    ).results;
    for (const s of sources) sourcesBy.set(s.variant_id, [...(sourcesBy.get(s.variant_id) ?? []), s]);
  }

  const updates: Record<string, unknown>[] = [];
  const inserts: Record<string, unknown>[] = [];
  const audits: { id: string; diff: Record<string, unknown> }[] = [];
  const creations: { index: number; variantId: string; url: string | null; sku: string | null; pid: string | null; sent: boolean; sig: string | null; priority: number }[] = [];
  const done = new Set<string>();

  for (const d of input.decisions) {
    const v = variants.get(d.variantId);
    if (!v) {
      err(d.index, "That variant was not found in this store.");
      continue;
    }
    if (done.has(d.variantId)) {
      err(d.index, `Another row in this request already targets ${v.sku}: only the first was applied.`);
      continue;
    }
    done.add(d.variantId);
    let url: string | null;
    try {
      url = cleanUrl(d.supplierUrl);
    } catch {
      err(d.index, `The supplier link for ${v.sku} is not a valid http(s) link, so the row was not applied.`);
      continue;
    }
    const sku = d.supplierSku === "" ? null : d.supplierSku;
    const pid = d.productId === "" ? null : d.productId;
    if (url === null && sku === null && pid === null) {
      err(d.index, `The row for ${v.sku} has no supplier link, supplier SKU or product id, so there is nothing to apply.`);
      continue;
    }
    const skuMatches = d.sku === undefined || d.sku.trim() === v.sku;
    const sources = sourcesBy.get(v.id) ?? [];
    const primary = sources.find((s) => s.kind === DSERS_KIND) ?? null; // already ordered by priority, id

    if (!primary) {
      let priority: number;
      try {
        priority = freePriority(sources.map((s) => s.priority));
      } catch (e) {
        err(d.index, e instanceof ServiceError ? `${v.sku}: ${e.message}` : `${v.sku}: could not add a source`);
        continue;
      }
      const sent = pid !== null && skuMatches;
      creations.push({ index: d.index, variantId: v.id, url, sku, pid, sent, sig: sent ? productRowSignature({ productId: pid, sku: v.sku, supplierUrl: url, supplierSku: sku }) : null, priority });
      continue;
    }

    // ---- update the existing DSers source
    const kept: string[] = [];
    let wrote = false;
    let newUrl = primary.supplier_url;
    let newSku = primary.supplier_sku;
    let newPid = primary.dsers_product_id;
    const changed: Record<string, unknown> = {};
    if (url !== null && !sameUrl(primary.supplier_url, url)) {
      if ((primary.supplier_url ?? "").trim() === "" || d.overwrite) {
        newUrl = url;
        wrote = true;
        changed["supplierUrl"] = "changed";
      } else kept.push(`supplier link (${q(primary.supplier_url)})`);
    }
    if (sku !== null && (primary.supplier_sku ?? "").trim() !== sku) {
      if ((primary.supplier_sku ?? "").trim() === "" || d.overwrite) {
        changed["supplierSku"] = { from: primary.supplier_sku, to: sku };
        newSku = sku;
        wrote = true;
      } else kept.push(`supplier SKU (${q(primary.supplier_sku)}, file has ${q(sku)})`);
    }
    if (pid !== null && (primary.dsers_product_id ?? "").trim() !== pid) {
      if ((primary.dsers_product_id ?? "").trim() === "" || d.overwrite) {
        changed["dsersProductId"] = { from: primary.dsers_product_id, to: pid };
        newPid = pid;
        wrote = true;
      } else kept.push(`DSers product id (${q(primary.dsers_product_id)}, file has ${q(pid)})`);
    }
    if (kept.length > 0) err(d.index, `${v.sku}: kept the existing ${kept.join(", ")}. Tick "overwrite" to replace ${kept.length === 1 ? "it" : "them"}.`);

    let marker = false;
    let sig: string | null = null;
    if (pid !== null && kept.length === 0 && skuMatches) {
      sig = productRowSignature({ productId: newPid ?? v.slug, sku: v.sku, supplierUrl: newUrl, supplierSku: newSku });
      marker = primary.dsers_sent_at === null || primary.dsers_sent_sig !== sig;
    }
    if (!wrote && !marker) {
      if (kept.length === 0) result.unchanged++;
      continue;
    }
    if (marker) changed["sent"] = true;
    updates.push({ id: primary.id, url: newUrl, sku: newSku, pid: newPid, sent: marker ? 1 : 0, sig: marker ? sig : null });
    audits.push({ id: primary.id, diff: { variantId: v.id, index: d.index, ...changed } });
    result.updatedSources++;
  }

  // ---- creating sources needs the DSers supplier (created in the same batch when the store has none)
  const statements: D1PreparedStatement[] = [];
  if (creations.length > 0) {
    const supplier = await chooseDsersSupplier(env, brandId, actor);
    statements.push(...supplier.create);
    for (const c of creations) {
      const id = newId("src");
      inserts.push({ id, variantId: c.variantId, supplierId: supplier.id, url: c.url, sku: c.sku, pid: c.pid, priority: c.priority, sent: c.sent ? 1 : 0, sig: c.sig });
      audits.push({ id, diff: { variantId: c.variantId, index: c.index, created: true, supplierId: supplier.id, dsersProductId: c.pid ?? undefined, supplierSku: c.sku ?? undefined, sent: c.sent || undefined } });
      result.createdSources++;
    }
  }
  for (const json of jsonChunks(updates)) statements.push(env.DB.prepare(UPDATE_SQL).bind(json, brandId));
  for (const json of jsonChunks(inserts)) statements.push(env.DB.prepare(INSERT_SQL).bind(brandId, COST_NOT_SET_NOTE, json));
  for (const json of jsonChunks(audits)) statements.push(env.DB.prepare(AUDIT_SQL).bind(brandId, actor.email, json));
  if (statements.length > 0) {
    await runBatch(env, statements);
  }
  result.applied = result.createdSources + result.updatedSources;
  return result;
}
