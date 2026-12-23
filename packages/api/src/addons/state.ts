import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";

// `addon_state` (migration 0023): small JSON values, one row each. Settings of an add-on, how far it has read the store's events, and the
// number of add-on emails sent today. Not for secrets, and not for lists: an add-on keeps those in its own tables.

export async function getState<T>(env: Env, addonId: string, key: string): Promise<T | null> {
  const row = await env.DB.prepare("SELECT value FROM addon_state WHERE brand_id = ? AND addon_id = ? AND key = ?").bind(getBrandId(env), addonId, key).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

/** A statement, so it can go in the same batch as what it belongs to. */
export function setStateStatement(env: Env, addonId: string, key: string, value: unknown): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (?, ?, ?, ?) ON CONFLICT (brand_id, addon_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')",
  ).bind(getBrandId(env), addonId, key, JSON.stringify(value));
}
