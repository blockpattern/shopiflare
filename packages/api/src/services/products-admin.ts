import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { MISSING_FILE_SQL } from "./product-files.ts";

// Product status changes with the publish guard (spec v2 section 14, criterion 7; 1.0 section 5 compliance guardrails).
// A product cannot become `active` while any of its text still contains a `[CONFIRM` or `[TODO` marker, while it has
// no variants, or while any variant lacks a price in an enabled currency (checkout would reject it). This exists
// because of the earlier Merchant Center "misrepresentation" rejections: unverified claims must never go live.

export class ProductError extends Error {
  constructor(
    readonly code: "not_found" | "invalid_input" | "publish_blocked",
    message: string,
    readonly problems: string[] = [],
  ) {
    super(message);
  }
}

const MARKERS = ["[CONFIRM", "[TODO"];

const Schema = z
  .object({
    actor: z.string().trim().min(1).max(100),
    productId: z.string().min(1).max(100),
    status: z.enum(["draft", "active", "archived"]),
  })
  .strict();

/** Returns a list of human-readable reasons the product cannot be published. Empty means it can. */
export async function publishProblems(env: Env, brandId: number, productId: string): Promise<string[]> {
  const problems: string[] = [];
  const marker = (col: string): string => MARKERS.map(() => `${col} LIKE ?`).join(" OR ");
  const markerParams = MARKERS.map((m) => `%${m}%`);

  const fields = ["title", "subtitle", "description_html", "specs_json", "highlights_json", "delivery_note", "seo_title", "seo_description", "tags"];
  for (const col of fields) {
    const hit = await env.DB.prepare(`SELECT 1 AS hit FROM products WHERE brand_id = ? AND id = ? AND (${marker(col)})`).bind(brandId, productId, ...markerParams).first();
    if (hit) problems.push(`product ${col} still contains a [CONFIRM or [TODO marker`);
  }
  const content = await env.DB.prepare(`SELECT 1 AS hit FROM product_content WHERE brand_id = ? AND product_id = ? AND (${marker("title")} OR ${marker("body_html")})`)
    .bind(brandId, productId, ...markerParams, ...markerParams)
    .first();
  if (content) problems.push("product content (FAQ, in the box, accordions) still contains a [CONFIRM or [TODO marker");
  const variantText = await env.DB.prepare(`SELECT 1 AS hit FROM product_variants WHERE brand_id = ? AND product_id = ? AND (${marker("title")} OR ${marker("sku")})`)
    .bind(brandId, productId, ...markerParams, ...markerParams)
    .first();
  if (variantText) problems.push("a variant title still contains a [CONFIRM or [TODO marker");

  const variants = (await env.DB.prepare("SELECT id FROM product_variants WHERE brand_id = ? AND product_id = ?").bind(brandId, productId).all<{ id: string }>()).results;
  if (variants.length === 0) {
    problems.push("the product has no variants");
  } else {
    const missing = (
      await env.DB.prepare(
        "SELECT v.sku, c.currency FROM product_variants v JOIN brand_currencies c ON c.brand_id = v.brand_id AND c.enabled = 1 " +
          "LEFT JOIN variant_prices pr ON pr.variant_id = v.id AND pr.currency = c.currency " +
          "WHERE v.brand_id = ? AND v.product_id = ? AND pr.variant_id IS NULL LIMIT 20",
      )
        .bind(brandId, productId)
        .all<{ sku: string; currency: string }>()
    ).results;
    for (const m of missing) problems.push(`variant ${m.sku} has no ${m.currency} price (run a price recompute)`);
  }
  const noFile = await env.DB.prepare(`SELECT 1 AS hit FROM products p WHERE p.brand_id = ? AND p.id = ? AND ${MISSING_FILE_SQL}`).bind(brandId, productId).first();
  if (noFile) problems.push("the digital product has a variant with no file to download");
  return problems;
}

export async function setProductStatus(env: Env, rawInput: unknown): Promise<{ from: string; to: string }> {
  const parsed = Schema.safeParse(rawInput);
  if (!parsed.success) throw new ProductError("invalid_input", parsed.error.issues.map((i) => i.message).join("; "));
  const input = parsed.data;
  const brandId = getBrandId(env);
  const product = await env.DB.prepare("SELECT status FROM products WHERE brand_id = ? AND id = ?").bind(brandId, input.productId).first<{ status: string }>();
  if (!product) throw new ProductError("not_found", "product not found");
  if (product.status === input.status) return { from: product.status, to: input.status };

  if (input.status === "active") {
    const problems = await publishProblems(env, brandId, input.productId);
    if (problems.length > 0) throw new ProductError("publish_blocked", "this product cannot be published yet", problems);
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE products SET status = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(input.status, brandId, input.productId),
    env.DB.prepare("UPDATE brands SET content_version = content_version + 1 WHERE id = ?").bind(brandId),
    env.DB.prepare("INSERT INTO audit_log (id, brand_id, actor, action, entity, entity_id, diff_json) VALUES (?, ?, ?, 'product.status', 'products', ?, ?)").bind(
      `aud_${crypto.randomUUID()}`, brandId, input.actor, input.productId, JSON.stringify({ from: product.status, to: input.status }),
    ),
  ]);
  return { from: product.status, to: input.status };
}
