import type { Addon, AddonRuntime } from "../addon.ts";
import type { Env } from "../env.ts";
import { clientAddress, hitRateLimit } from "../services/storefront-ratelimit.ts";
import type { ThemeRegistry } from "../storefront/themes.ts";

export interface HostDeps {
  themes: ThemeRegistry;
  waitUntil: (p: Promise<unknown>) => void;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

export function runtime(env: Env, addon: Addon, deps: HostDeps): AddonRuntime {
  return { env, addonId: addon.id, themes: deps.themes, waitUntil: deps.waitUntil, fetchImpl: deps.fetchImpl ?? ((input, init) => fetch(input, init)), nowMs: deps.nowMs ?? Date.now() };
}

/** `allow` for one visitor and one add-on, with the same counters for its public addresses and the sign-up form. Only a hash of the address is kept. */
export const allowFor = (env: Env, addon: Addon, request: Request) => async (bucket: string, limit: number, windowSeconds: number): Promise<boolean> =>
  (await hitRateLimit(env, { bucket: `x-${addon.id}-${bucket}`.slice(0, 60), limit, windowSeconds: Math.min(windowSeconds, 86_400) }, clientAddress(request))).allowed;

// Which add-ons this Worker has, kept beside its themes: page rendering already receives the themes everywhere, the admin's preview included.
const installed = new WeakMap<ThemeRegistry, readonly Addon[]>();
const NONE: readonly Addon[] = [];
export const setAddons = (themes: ThemeRegistry, addons: readonly Addon[]): void => void installed.set(themes, addons);
export const addonsOf = (themes: ThemeRegistry): readonly Addon[] => installed.get(themes) ?? NONE;
