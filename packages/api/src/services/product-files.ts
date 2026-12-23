import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { type Actor, auditStatement, bumpVersion, newId, notFound, requireOwner, requireProduct, runBatch } from "./products-common.ts";

// The files of a digital product: upload, replace, rename, remove. Buying and downloading them is in services/order-files.ts.
//
// Files are private. They live under `files/<random>/`, a prefix the public `/media/*` route refuses (public/api.ts, MEDIA_KEY), and the
// browser is never told a key. When MEDIA has a public address of its own (MEDIA_BASE_URL) everything in that bucket can be fetched by anybody
// who knows its key, so files then need a bucket of their own, bound as FILES.
//
// Uploads go through R2 multipart, one part per request. Read 2026-12-23:
//   developers.cloudflare.com/workers/platform/limits: a request body is at most 100 MB on Free (and Pro), a Worker has 128 MB of memory.
//   developers.cloudflare.com/r2/objects/upload-objects: parts are at least 5 MiB and all the same size, except the last one; at most 10,000;
//     an upload that is never completed is aborted by R2 after 7 days.
//   developers.cloudflare.com/r2/api/workers/workers-api-reference: `uploadPart` takes a ReadableStream of known length, so a part is passed
//     through without being held in memory; `resumeMultipartUpload` checks nothing until it is used.
// VERIFY on a deployed Free plan Worker: that passing a 16 MiB part through stays inside 10 ms of CPU (it is I/O, not work done here).

export const PART_BYTES = 16 * 1024 * 1024;
export const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_FILES_PER_PRODUCT = 20;

/** Where new files go, or why they cannot go anywhere. */
export function filesBucket(env: Env): { bucket: R2Bucket; problem: null } | { bucket: null; problem: "not_configured" | "public_bucket" } {
  if (env.FILES) return { bucket: env.FILES, problem: null };
  if (!env.MEDIA) return { bucket: null, problem: "not_configured" };
  if ((env.MEDIA_BASE_URL ?? "").trim() !== "") return { bucket: null, problem: "public_bucket" };
  return { bucket: env.MEDIA, problem: null };
}

const PROBLEMS = {
  not_configured: "File storage is not set up. Create an R2 bucket and bind it as MEDIA.",
  public_bucket: "Your media bucket has a public web address, so files for sale cannot go there. Create a second R2 bucket and bind it as FILES.",
} as const;

function needBucket(env: Env): R2Bucket {
  const b = filesBucket(env);
  if (!b.bucket) throw new ServiceError(b.problem === "public_bucket" ? "files_bucket_public" : "files_not_configured", PROBLEMS[b.problem], 503);
  return b.bucket;
}

/** Every bucket a stored file may be in: a store that added FILES later still has its earlier files in MEDIA. */
export const fileBuckets = (env: Env): R2Bucket[] => [env.FILES, env.MEDIA].filter((b): b is R2Bucket => !!b);

/** The row is the truth: an object that cannot be deleted is only left behind, unreachable. */
async function dropObject(env: Env, key: string): Promise<void> {
  for (const b of fileBuckets(env)) await b.delete(key).catch((err) => console.error("R2 delete failed for a product file", err));
}

/** "Guide.pdf" -> "PDF". */
export function fileType(name: string): string {
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1];
  return ext ? ext.toUpperCase() : "File";
}

/** The last part of a path, without control characters. */
const cleanName = (raw: string): string => (raw.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "").trim();
const FileName = z.string().max(400).transform(cleanName).pipe(z.string().min(1, "the file needs a name").max(200));

interface FileRow {
  id: string;
  product_id: string;
  variant_id: string | null;
  name: string;
  size_bytes: number;
  r2_key: string;
  state: string;
  upload_id: string | null;
  replaces_id: string | null;
  created_at: string;
  updated_at: string;
  sold?: number;
}

export interface ProductFileView {
  id: string;
  variantId: string | null;
  name: string;
  type: string;
  sizeBytes: number;
  /** How many orders contain it. */
  sold: number;
  createdAt: string;
  updatedAt: string;
}

const COLS = "f.id, f.product_id, f.variant_id, f.name, f.size_bytes, f.r2_key, f.state, f.upload_id, f.replaces_id, f.created_at, f.updated_at";
const SOLD = "(SELECT COUNT(*) FROM order_files o WHERE o.brand_id = f.brand_id AND o.file_id = f.id) AS sold";
const SOLD_ROW = "EXISTS (SELECT 1 FROM order_files o WHERE o.brand_id = product_files.brand_id AND o.file_id = product_files.id)";
const toView = (r: FileRow): ProductFileView => ({ id: r.id, variantId: r.variant_id, name: r.name, type: fileType(r.name), sizeBytes: r.size_bytes, sold: r.sold ?? 0, createdAt: r.created_at, updatedAt: r.updated_at });

async function loadFile(env: Env, id: string): Promise<FileRow> {
  const row = await env.DB.prepare(`SELECT ${COLS}, ${SOLD} FROM product_files f WHERE f.brand_id = ? AND f.id = ? AND f.removed_at IS NULL`).bind(getBrandId(env), id).first<FileRow>();
  if (!row) throw notFound("file");
  return row;
}

async function readyFiles(env: Env, productId: string): Promise<ProductFileView[]> {
  return (
    await env.DB.prepare(`SELECT ${COLS}, ${SOLD} FROM product_files f WHERE f.brand_id = ? AND f.product_id = ? AND f.state = 'ready' AND f.removed_at IS NULL ORDER BY f.created_at, f.rowid LIMIT 100`)
      .bind(getBrandId(env), productId)
      .all<FileRow>()
  ).results.map(toView);
}

export async function listProductFiles(env: Env, productId: string) {
  await requireProduct(env, productId);
  await sweepUploads(env);
  const { problem } = filesBucket(env);
  return { files: await readyFiles(env, productId), maxBytes: MAX_FILE_BYTES, maxFiles: MAX_FILES_PER_PRODUCT, storage: { ready: problem === null, message: problem ? PROBLEMS[problem] : null } };
}

/** Uploads nobody finished (a closed tab, a lost connection) are dropped after a day. R2 would drop the parts after a week by itself. */
async function sweepUploads(env: Env): Promise<void> {
  const brandId = getBrandId(env);
  const old = (await env.DB.prepare(`SELECT ${COLS} FROM product_files f WHERE f.brand_id = ? AND f.state = 'uploading' AND f.created_at < datetime('now', '-1 day') LIMIT 5`).bind(brandId).all<FileRow>()).results;
  for (const r of old) await dropUpload(env, brandId, r);
}

async function dropUpload(env: Env, brandId: number, r: FileRow): Promise<void> {
  if (r.upload_id) {
    // Aborting in the bucket that does not know the upload fails, and so does aborting twice. Neither matters.
    for (const b of fileBuckets(env)) await b.resumeMultipartUpload(r.r2_key, r.upload_id).abort().catch(() => {});
  }
  await env.DB.prepare("DELETE FROM product_files WHERE brand_id = ? AND id = ? AND state = 'uploading'").bind(brandId, r.id).run();
}

// ------------------------------------------------------------------ upload: start, parts, complete

const partCount = (bytes: number): number => Math.max(1, Math.ceil(bytes / PART_BYTES));

const StartSchema = z.strictObject({
  name: FileName,
  sizeBytes: z.number().int().min(1, "the file is empty").max(MAX_FILE_BYTES, `a file can be at most ${MAX_FILE_BYTES / 1024 ** 3} GB`),
  variantId: z.string().min(1).max(120).nullable().optional(),
  /** The file this one takes the place of. People who already bought it get the new one. */
  replaces: z.string().min(1).max(120).optional(),
});

async function checkVariant(env: Env, productId: string, variantId: string | null | undefined): Promise<void> {
  if (!variantId) return;
  const hit = await env.DB.prepare("SELECT 1 AS ok FROM product_variants WHERE brand_id = ? AND product_id = ? AND id = ?").bind(getBrandId(env), productId, variantId).first();
  if (!hit) throw new ServiceError("variant_not_found", "that variant is not part of this product", 400);
}

export async function startFileUpload(env: Env, actor: Actor, productId: string, raw: unknown) {
  const input = StartSchema.parse(raw);
  const bucket = needBucket(env);
  const brandId = getBrandId(env);
  const product = await requireProduct(env, productId);
  await sweepUploads(env);
  await checkVariant(env, productId, input.variantId);
  let variantId = input.variantId ?? null;
  if (input.replaces) {
    const old = await loadFile(env, input.replaces);
    if (old.product_id !== productId || old.state !== "ready") throw notFound("file");
    if (product.status !== "draft") requireOwner(actor, "replace a file of a published product");
    variantId = old.variant_id;
  } else {
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM product_files WHERE brand_id = ? AND product_id = ? AND state = 'ready' AND removed_at IS NULL").bind(brandId, productId).first<{ n: number }>();
    if ((n?.n ?? 0) >= MAX_FILES_PER_PRODUCT) throw new ServiceError("too_many_files", `a product can have at most ${MAX_FILES_PER_PRODUCT} files`, 409);
  }
  const id = newId("fil");
  const secret = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = `files/${secret}/${id}`;
  const upload = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: "application/octet-stream", cacheControl: "private, no-store" } });
  await env.DB.prepare("INSERT INTO product_files (id, brand_id, product_id, variant_id, name, size_bytes, r2_key, state, upload_id, replaces_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?)")
    .bind(id, brandId, productId, variantId, input.name, input.sizeBytes, key, upload.uploadId, input.replaces ?? null, actor.email)
    .run();
  return { id, partBytes: PART_BYTES, parts: partCount(input.sizeBytes) };
}

async function ownerIfPublished(env: Env, actor: Actor, productId: string, what: string): Promise<void> {
  const product = await env.DB.prepare("SELECT status FROM products WHERE brand_id = ? AND id = ?").bind(getBrandId(env), productId).first<{ status: string }>();
  if (product && product.status !== "draft") requireOwner(actor, what);
}

async function loadUpload(env: Env, id: string): Promise<FileRow & { upload_id: string }> {
  const row = await loadFile(env, id);
  if (row.state !== "uploading" || !row.upload_id) throw new ServiceError("upload_finished", "this upload is already finished", 409);
  return row as FileRow & { upload_id: string };
}

/** One part, streamed straight to R2. The size must be exactly what the start said it would be. */
export async function uploadFilePart(env: Env, id: string, partNumber: number, request: Request): Promise<{ partNumber: number; etag: string }> {
  const row = await loadUpload(env, id);
  const parts = partCount(row.size_bytes);
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > parts) throw new ServiceError("invalid_part", `part must be 1 to ${parts}`, 400);
  const expected = partNumber < parts ? PART_BYTES : row.size_bytes - (parts - 1) * PART_BYTES;
  const declared = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(declared) || declared <= 0) throw new ServiceError("length_required", "Content-Length is required", 411);
  if (declared !== expected || !request.body) throw new ServiceError("wrong_part_size", `part ${partNumber} must be ${expected} bytes`, 400);
  const part = await needBucket(env).resumeMultipartUpload(row.r2_key, row.upload_id).uploadPart(partNumber, request.body);
  return { partNumber: part.partNumber, etag: part.etag };
}

const CompleteSchema = z.strictObject({ parts: z.array(z.strictObject({ partNumber: z.number().int().min(1).max(10_000), etag: z.string().min(1).max(200) })).min(1).max(10_000) });

export async function completeFileUpload(env: Env, actor: Actor, id: string, raw: unknown): Promise<{ file: ProductFileView }> {
  const input = CompleteSchema.parse(raw);
  const brandId = getBrandId(env);
  const row = await loadUpload(env, id);
  if (row.replaces_id) await ownerIfPublished(env, actor, row.product_id, "replace a file of a published product");
  const parts = [...input.parts].sort((a, b) => a.partNumber - b.partNumber);
  if (parts.length !== partCount(row.size_bytes) || parts.some((p, i) => p.partNumber !== i + 1)) throw new ServiceError("parts_missing", "some parts of the file did not arrive: upload it again", 400);
  let object: R2Object;
  try {
    object = await needBucket(env).resumeMultipartUpload(row.r2_key, row.upload_id).complete(parts);
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    console.error("product file: R2 could not complete the upload", err);
    await dropUpload(env, brandId, row);
    throw new ServiceError("upload_failed", "the file could not be put together: upload it again", 502);
  }
  const fail = async (e: unknown): Promise<never> => {
    await dropObject(env, row.r2_key);
    await env.DB.prepare("DELETE FROM product_files WHERE brand_id = ? AND id = ? AND state = 'uploading'").bind(brandId, id).run();
    throw e;
  };
  if (object.size !== row.size_bytes) return fail(new ServiceError("size_mismatch", "the file that arrived is not the size it should be: upload it again", 400));

  // A replacement moves into the old file's row, so every order that points at that file hands out the new one from now on.
  const old = row.replaces_id ? await loadFile(env, row.replaces_id).catch(() => null) : null;
  const audit = (action: string, entityId: string, diff: Record<string, unknown>) => auditStatement(env, brandId, actor.email, action, "product_files", entityId, { productId: row.product_id, ...diff });
  try {
    await runBatch(env, [
      ...(old
        ? [
            env.DB.prepare("DELETE FROM product_files WHERE brand_id = ? AND id = ?").bind(brandId, id),
            env.DB.prepare("UPDATE product_files SET name = ?, size_bytes = ?, r2_key = ?, etag = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(row.name, row.size_bytes, row.r2_key, object.httpEtag, brandId, old.id),
            audit("product.file_replace", old.id, { from: old.name, to: row.name, bytes: row.size_bytes }),
          ]
        : [
            env.DB.prepare("UPDATE product_files SET state = 'ready', upload_id = NULL, replaces_id = NULL, etag = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(object.httpEtag, brandId, id),
            audit("product.file_add", id, { name: row.name, bytes: row.size_bytes }),
          ]),
      bumpVersion(env, brandId),
    ]);
  } catch (err) {
    return fail(err);
  }
  if (old) await dropObject(env, old.r2_key);
  return { file: toView(await loadFile(env, old?.id ?? id)) };
}

// ------------------------------------------------------------------ rename, assign, remove

const PatchSchema = z.strictObject({ name: FileName.optional(), variantId: z.string().min(1).max(120).nullable().optional() });

export async function updateProductFile(env: Env, actor: Actor, id: string, raw: unknown): Promise<{ file: ProductFileView }> {
  const input = PatchSchema.parse(raw);
  const brandId = getBrandId(env);
  const row = await loadFile(env, id);
  if (row.state !== "ready") throw notFound("file");
  await checkVariant(env, row.product_id, input.variantId);
  // Taking the file away from the other variants is like removing it.
  if (input.variantId && input.variantId !== row.variant_id) await ownerIfPublished(env, actor, row.product_id, "move a file of a published product to another variant");
  const next = { name: input.name ?? row.name, variantId: input.variantId === undefined ? row.variant_id : input.variantId };
  if (next.name !== row.name || next.variantId !== row.variant_id) {
    await runBatch(env, [
      env.DB.prepare("UPDATE product_files SET name = ?, variant_id = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(next.name, next.variantId, brandId, id),
      auditStatement(env, brandId, actor.email, "product.file_update", "product_files", id, { productId: row.product_id, from: { name: row.name, variantId: row.variant_id }, to: next }),
      bumpVersion(env, brandId),
    ]);
  }
  return { file: toView(await loadFile(env, id)) };
}

/** Stops an upload, or takes a file off the product. A file somebody bought is only taken off sale: their download goes on working. */
export async function deleteProductFile(env: Env, actor: Actor, id: string): Promise<{ ok: true; kept: boolean }> {
  const brandId = getBrandId(env);
  const row = await loadFile(env, id);
  if (row.state === "uploading") {
    await dropUpload(env, brandId, row);
    return { ok: true, kept: false };
  }
  await ownerIfPublished(env, actor, row.product_id, "remove a file of a published product");
  // Decided inside the statements, so an order that arrives at this moment keeps its file.
  await runBatch(env, [
    env.DB.prepare(`UPDATE product_files SET removed_at = datetime('now') WHERE brand_id = ? AND id = ? AND ${SOLD_ROW}`).bind(brandId, id),
    env.DB.prepare(`DELETE FROM product_files WHERE brand_id = ? AND id = ? AND NOT ${SOLD_ROW}`).bind(brandId, id),
    auditStatement(env, brandId, actor.email, "product.file_remove", "product_files", id, { productId: row.product_id, name: row.name }),
    bumpVersion(env, brandId),
  ]);
  const kept = !!(await env.DB.prepare("SELECT 1 AS ok FROM product_files WHERE brand_id = ? AND id = ?").bind(brandId, id).first());
  if (!kept) await dropObject(env, row.r2_key);
  return { ok: true, kept };
}

/** For the deletion of a whole product or variant. A file that was sold (it can have been moved to a variant nobody bought) is kept for its buyers. */
export async function filesToDrop(env: Env, where: { productId: string } | { variantId: string }): Promise<{ statements: D1PreparedStatement[]; drop: () => Promise<void> }> {
  const brandId = getBrandId(env);
  const [col, id] = "productId" in where ? ["product_id", where.productId] : ["variant_id", where.variantId];
  const rows = (await env.DB.prepare(`SELECT r2_key FROM product_files WHERE brand_id = ? AND ${col} = ? AND NOT ${SOLD_ROW} LIMIT 100`).bind(brandId, id).all<{ r2_key: string }>()).results;
  return {
    statements: [
      env.DB.prepare(`UPDATE product_files SET removed_at = COALESCE(removed_at, datetime('now')) WHERE brand_id = ? AND ${col} = ? AND ${SOLD_ROW}`).bind(brandId, id),
      env.DB.prepare(`DELETE FROM product_files WHERE brand_id = ? AND ${col} = ? AND NOT ${SOLD_ROW}`).bind(brandId, id),
    ],
    drop: async () => { for (const r of rows) await dropObject(env, r.r2_key); },
  };
}

/** SQL: product `p` is digital and has a variant with nothing to download (or no file at all). Brand-scoped and indexed. */
export const MISSING_FILE_SQL =
  "(p.requires_shipping = 0 AND p.gift_card = 0 AND (NOT EXISTS (SELECT 1 FROM product_files f WHERE f.brand_id = p.brand_id AND f.product_id = p.id AND f.state = 'ready' AND f.removed_at IS NULL) " +
  "OR EXISTS (SELECT 1 FROM product_variants v WHERE v.brand_id = p.brand_id AND v.product_id = p.id AND NOT EXISTS " +
  "(SELECT 1 FROM product_files f WHERE f.brand_id = v.brand_id AND f.product_id = v.product_id AND f.state = 'ready' AND f.removed_at IS NULL AND (f.variant_id IS NULL OR f.variant_id = v.id)))))";
