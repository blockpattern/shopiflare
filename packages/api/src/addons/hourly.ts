import { getBrandId } from "@shopiflare/shared";
import type { Addon } from "../addon.ts";
import type { Env } from "../env.ts";
import { sendAddonEmails } from "./emails.ts";
import { pumpEvents } from "./events.ts";
import { allowFor, runtime, type HostDeps } from "./runtime.ts";
import { ensureTables } from "./tables.ts";

/**
 * What the add-ons' own jobs may use together. Cloudflare's free plan allows 50 database queries in a run (a batch counts as one), and the rest of the
 * run needs up to about 30 with three add-ons: reading events and what the add-ons do with them, and sending two groups of emails.
 */
const SHARED_CALLS = 16;

/** The add-ons' hour: what happened since the last one, each add-on's own job, then the emails that are waiting. Never throws. */
export async function runAddonsHour(env: Env, addons: readonly Addon[], deps: HostDeps): Promise<void> {
  if (!addons.some((a) => a.events || a.hourly || a.emails)) return;
  let usable: readonly Addon[] = [];
  try {
    usable = await ensureTables(env, addons);
    await pumpEvents(env, usable, deps);
  } catch (err) {
    console.error("add-ons: reading events failed", err);
  }
  const jobs = usable.filter((a) => a.hourly);
  // A different one goes first each hour, so the last one is not always the one that is cut off.
  const start = jobs.length ? new Date(deps.nowMs ?? Date.now()).getUTCHours() % jobs.length : 0;
  for (const a of [...jobs.slice(start), ...jobs.slice(0, start)]) {
    try {
      await a.hourly!({ ...runtime(env, a, deps), calls: Math.floor(SHARED_CALLS / jobs.length) });
    } catch (err) {
      console.error(`add-on ${a.id}: the hourly job failed`, err);
    }
  }
  await sendAddonEmails(env, usable, deps);
}

/** After an order or a sign-up: hands over the news and sends what follows from it, without waiting for the hour. Never throws. */
export async function addonsSoon(env: Env, addons: readonly Addon[], deps: HostDeps, signup?: { email: string; source: string | null; request: Request }): Promise<void> {
  if (!addons.some((a) => a.events || (signup && a.signup))) return;
  try {
    const usable = await ensureTables(env, addons);
    if (signup) for (const a of usable) {
      try {
        await a.signup?.handle({ email: signup.email, source: signup.source }, { ...runtime(env, a, deps), allow: allowFor(env, a, signup.request) });
      } catch (err) {
        console.error(`add-on ${a.id}: a sign-up failed`, err);
      }
    }
    await pumpEvents(env, usable, deps);
    await sendAddonEmails(env, usable, deps);
  } catch (err) {
    console.error("add-ons: reading events failed", err);
  }
}

/** What went wrong lately, for the Add-ons page. */
export async function addonProblems(env: Env, addons: readonly Addon[]): Promise<Record<string, string>> {
  if (!addons.some((a) => a.events)) return {};
  const rows = (await env.DB.prepare("SELECT addon_id, json_extract(value, '$.error') AS error FROM addon_state WHERE brand_id = ? AND key IN ('events:orders', 'events:signups') AND json_extract(value, '$.error') IS NOT NULL").bind(getBrandId(env)).all<{ addon_id: string; error: string }>()).results;
  return Object.fromEntries(rows.map((r) => [r.addon_id, r.error]));
}
