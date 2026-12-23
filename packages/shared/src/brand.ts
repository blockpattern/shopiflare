/**
 * Brand scoping (1.0 doc section 4). Every table has `brand_id INTEGER NOT NULL DEFAULT 1`.
 * One install runs one brand; this is the ONLY place that decides which one.
 * No route, handler or component may write the literal brand id.
 */

export interface BrandEnv {
  /** Wrangler var. Optional: defaults to 1. */
  BRAND_ID?: string | undefined;
}

export const DEFAULT_BRAND_ID = 1;

export function getBrandId(env: BrandEnv): number {
  const raw = env.BRAND_ID;
  if (raw === undefined || raw === "") return DEFAULT_BRAND_ID;
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`BRAND_ID must be a positive integer, got "${raw}"`);
  }
  const id = Number(raw);
  if (!Number.isSafeInteger(id)) {
    throw new Error(`BRAND_ID is too large: "${raw}"`);
  }
  return id;
}
