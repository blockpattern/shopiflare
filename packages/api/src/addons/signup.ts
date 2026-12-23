import type { Addon } from "../addon.ts";
import type { Env } from "../env.ts";
import type { FormResult } from "../services/contact.ts";
import { addonsSoon } from "./hourly.ts";
import { inTime } from "./places.ts";
import { runtime, type HostDeps } from "./runtime.ts";
import { ensureTables } from "./tables.ts";

/**
 * After an accepted sign-up: what an add-on wants the shopper to read instead of the usual thanks, or null. Everybody gets the same answer, a robot
 * that filled in the hidden field too, and the work itself happens after it: neither the words nor the time they take say who is on the list.
 */
export async function signedUp(env: Env, addons: readonly Addon[], deps: HostDeps, result: FormResult, request: Request): Promise<string | null> {
  if (!addons.length) return null;
  const message = await words(env, addons, deps);
  if (result.signup) deps.waitUntil(addonsSoon(env, addons, deps, { ...result.signup, request }));
  return message;
}

async function words(env: Env, addons: readonly Addon[], deps: HostDeps): Promise<string | null> {
  const asked = addons.filter((a) => a.signup?.message);
  if (!asked.length) return null;
  try {
    const usable = await ensureTables(env, addons);
    for (const a of asked.filter((x) => usable.includes(x))) {
      try {
        const text = await inTime(a.signup!.message!(runtime(env, a, deps)));
        if (text) return text;
      } catch (err) {
        console.error(`add-on ${a.id}: its sign-up message failed`, err);
      }
    }
  } catch (err) {
    console.error("add-ons: tables are not ready", err);
  }
  return null;
}
