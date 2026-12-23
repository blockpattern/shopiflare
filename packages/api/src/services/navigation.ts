import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { SafeUrlSchema } from "../content/schemas.ts";
import type { Env } from "../env.ts";
import { Actor, assertNoMarkers, auditStatement, bumpVersionStatement, currentVersion, newId } from "./audit.ts";

// Header and footer menus (`nav_items`). Saving replaces a whole menu in one batch; the array order is the display order.

const Item = z.object({ label: z.string().trim().min(1).max(60), url: SafeUrlSchema });
/** The two menus as a save accepts them (also used by the preview). */
export const MenusSchema = z.object({ header: z.array(Item).max(12).optional(), footer: z.array(Item).max(30).optional() }).strict();
const SaveInput = z
  .object({
    actor: Actor,
    header: z.array(Item).max(12).optional(),
    footer: z.array(Item).max(30).optional(),
  })
  .strict();

interface NavRow {
  id: string;
  menu: string;
  label: string;
  url: string;
}

export async function getNavigation(env: Env) {
  const rows = (await env.DB.prepare("SELECT id, menu, label, url FROM nav_items WHERE brand_id = ? ORDER BY menu, sort_order, id").bind(getBrandId(env)).all<NavRow>()).results;
  const pick = (menu: string) => rows.filter((r) => r.menu === menu).map((r) => ({ id: r.id, label: r.label, url: r.url }));
  return { header: pick("header"), footer: pick("footer") };
}

export async function saveNavigation(env: Env, rawInput: unknown) {
  const input = SaveInput.parse(rawInput);
  assertNoMarkers({ header: input.header, footer: input.footer }, "navigation");
  const brandId = getBrandId(env);
  const before = await getNavigation(env);
  const statements: D1PreparedStatement[] = [];
  const diff: Record<string, unknown> = {};
  for (const menu of ["header", "footer"] as const) {
    const items = input[menu];
    if (!items) continue;
    statements.push(env.DB.prepare("DELETE FROM nav_items WHERE brand_id = ? AND menu = ?").bind(brandId, menu));
    items.forEach((it, i) => statements.push(env.DB.prepare("INSERT INTO nav_items (id, brand_id, menu, label, url, sort_order) VALUES (?, ?, ?, ?, ?, ?)").bind(newId("nav"), brandId, menu, it.label, it.url, i)));
    diff[menu] = { before: before[menu].map((b) => ({ label: b.label, url: b.url })), after: items };
  }
  if (statements.length > 0) {
    statements.push(auditStatement(env, input.actor, "navigation.save", "navigation", null, diff), bumpVersionStatement(env));
    await env.DB.batch(statements);
  }
  return { ...(await getNavigation(env)), contentVersion: await currentVersion(env) };
}
