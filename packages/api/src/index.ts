import { getBrandId } from "@shopiflare/shared";
import { handleBeacon } from "./analytics/ingest.ts";
import type { Env } from "./env.ts";
import { type Addon, checkAddons } from "./addon.ts";
import { addonsSoon, runAddonsHour } from "./addons/hourly.ts";
import { signedUp } from "./addons/signup.ts";
import { setAddons } from "./addons/runtime.ts";
import { ensureTables } from "./addons/tables.ts";
import { handleVisit } from "./addons/visit.ts";
import { authenticateAdmin } from "./admin/auth.ts";
import { handleAdmin } from "./admin/routes.ts";
import { serveAdminShell } from "./admin/shell.ts";
import { handlePublicApi } from "./public/api.ts";
import { handlePublic } from "./public/routes.ts";
import { handleSite, storePage } from "./storefront/routes.ts";
import { type ThemeOptions, createThemeRegistry } from "./storefront/themes.ts";
import { CheckoutError, createCheckoutSession } from "./services/checkout.ts";
import { backupHour } from "./services/backup-store.ts";
import { clearOldAccountData } from "./services/accounts.ts";
import { settleOverdue } from "./services/checkout-codes.ts";
import { flushOutbox } from "./services/email.ts";
import { pruneRestores } from "./services/restore.ts";
import { runSync } from "./services/merchant.ts";
import { pruneStockHistory } from "./services/stock.ts";
import { handleStripeWebhook } from "./stripe/webhook.ts";

export type { Addon } from "./addon.ts";
export type { Env } from "./env.ts";
export type { ThemeOptions } from "./storefront/themes.ts";

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

/**
 * `{ theme }`: one theme for the whole store, served from `/s` (an install with its own theme).
 * `{ themes, defaultThemeId }`: the owner picks a theme in the admin (Settings, Theme); an unknown or removed pick falls back to the default.
 */
export type WorkerOptions = ThemeOptions & { /** Installed add-ons (see addon.ts). */ addons?: readonly Addon[] };

/** Builds the Worker for one install: the platform (this package) plus the install's theme. Wired in `worker/index.ts`. */
export function createWorker(options: WorkerOptions): ExportedHandler<Env> {
  const themes = createThemeRegistry(options);
  const addons = checkAddons(options.addons ?? []);
  setAddons(themes, addons);
  return {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    const visitorCountry = (request as Request & { cf?: { country?: string } }).cf?.country ?? null;
    const cache = typeof caches === "undefined" ? undefined : caches.default;
    const waitUntil = (p: Promise<unknown>): void => ctx.waitUntil(p);

    // Walking-skeleton route: proves the Worker, the D1 binding and brand scoping work end to end.
    if (url.pathname === "/api/health" && request.method === "GET") {
      const brandId = getBrandId(env);
      const brand = await env.DB.prepare("SELECT id, name, content_version FROM brands WHERE id = ?")
        .bind(brandId)
        .first<{ id: number; name: string; content_version: number }>();
      if (!brand) return json({ ok: false, error: "brand_not_found", brandId }, 503);
      return json({ ok: true, brandId: brand.id, brand: brand.name, contentVersion: brand.content_version });
    }

    // Admin: answers only on ADMIN_HOSTNAME, behind Access plus our own JWT check (see admin/auth.ts).
    if (url.pathname.startsWith("/api/admin/") || url.pathname === "/api/admin") return handleAdmin(request, env, { waitUntil, themes, addons });
    // An add-on's own address, for tools that are not the admin (for example /mcp). Same hostname, same sign-in, same staff list.
    if (env.ADMIN_HOSTNAME && url.hostname === env.ADMIN_HOSTNAME) {
      const endpoint = addons.find((a) => a.endpoint?.path === url.pathname)?.endpoint;
      if (endpoint) {
        const auth = await authenticateAdmin(request, env);
        if (!auth.ok) return json({ error: auth.error }, auth.status);
        await ensureTables(env, addons);
        return endpoint.handler(request, { env, user: auth.user, themes, waitUntil });
      }
    }
    // On the admin hostname everything that is not an API call, a public media file or a static file is the admin app shell (after the same checks).
    // /media/* is public on every hostname, so the admin's thumbnails and video previews load from the same URLs the storefront uses.
    if (env.ADMIN_HOSTNAME && url.hostname === env.ADMIN_HOSTNAME && !url.pathname.startsWith("/api/") && !url.pathname.startsWith("/media/")) return serveAdminShell(request, env);

    // First-party analytics beacon: answers 204 to everything (see analytics/ingest.ts). Placed before the storefront handlers.
    if (url.pathname === "/api/t") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      return handleBeacon(request, env, { waitUntil, visitorCountry });
    }

    // Add-ons' own public addresses (/x/<id>/...). Nothing in the store itself uses /x/. The unsubscribe page works also after the add-on that sent
    // the email is gone: the links in people's inboxes stay.
    if ((addons.length && url.pathname.startsWith("/x/")) || url.pathname.startsWith("/x/unsubscribe/")) {
      const answer = await handleVisit(request, env, addons, { themes, waitUntil, page: storePage(request, env, { themes, cache, waitUntil, visitorCountry }) });
      if (answer) return answer;
    }

    // Public catalogue (read-only, edge-cached by content version).
    const publicResponse = await handlePublic(request, env, cache, waitUntil, visitorCountry);
    if (publicResponse) return publicResponse;
    const apiResponse = await handlePublicApi(request, env, { waitUntil, visitorCountry, ...(addons.length ? { signedUp: (r) => signedUp(env, addons, { themes, waitUntil }, r, request) } : {}) });
    if (apiResponse) return apiResponse;

    if (url.pathname === "/api/stripe/webhook") {
      const first: Promise<unknown>[] = [];
      const res = await handleStripeWebhook(request, env, undefined, undefined, (p) => { first.push(p); waitUntil(p); });
      // After the order confirmation: both share the 50 database calls of this run and the email provider's limit, and the confirmation matters more.
      if (addons.length && res.ok) waitUntil(Promise.allSettled(first).then(() => addonsSoon(env, addons, { themes, waitUntil })));
      return res;
    }

    // Thin wrapper: all logic is in services/checkout.ts. The body is capped before parsing.
    if (url.pathname === "/api/checkout") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      const text = await request.text();
      if (text.length > 8192) return json({ error: "invalid_cart" }, 413);
      let input: unknown;
      try {
        input = JSON.parse(text);
      } catch {
        return json({ error: "invalid_cart" }, 400);
      }
      try {
        const { clientSecret, contact, checkoutId } = await createCheckoutSession(env, input, { request });
        const answer = { clientSecret, ...(checkoutId ? { checkoutId } : {}) };
        // With somebody's address in it, the answer is for them alone.
        return contact ? new Response(JSON.stringify({ ...answer, contact }), { headers: { ...JSON_HEADERS, "cache-control": "private, no-store" } }) : json(answer);
      } catch (err) {
        if (err instanceof CheckoutError) return json({ error: err.code, ...err.extra }, err.status);
        console.error("checkout failed", err);
        return json({ error: "internal_error" }, 500);
      }
    }

    // Server-rendered storefront pages (theme-rendered HTML).
    const page = await handleSite(request, env, { themes, cache, waitUntil, visitorCountry });
    if (page) return page;

    return json({ error: "not_found" }, 404);
  },
  // Cron Trigger (wrangler.jsonc `triggers.crons`). Three jobs: order emails that could not go out earlier (the email
  // provider's day was used up), catalogue changes to Google Merchant Center and its verdicts back (a no-op until the
  // owner turns syncing on in Settings), and the add-ons' hour. With "17,47 * * * *" each has a run of its own, and so all of the free plan's
  // limits; with one run an hour they share it. Errors are recorded where they belong, so nothing here may throw.
  async scheduled(controller, env, ctx): Promise<void> {
    const waitUntil = (p: Promise<unknown>): void => ctx.waitUntil(p);
    const split = (controller?.cron ?? "") === "17,47 * * * *";
    const late = new Date(controller?.scheduledTime ?? Date.now()).getUTCMinutes() >= 30;
    if (!split || !late) {
      // At most 5 emails, about 30 of the run's 50 queries; the sync needs few, because it writes in groups. One when the add-ons share this run.
      // Codes held by checkouts that ended without our hearing of it. One query when there are none.
      ctx.waitUntil(settleOverdue(env, { limit: 3 }).then(() => undefined, (err) => console.error("checkout codes: tidying up failed", err)));
      const emails = flushOutbox(env, addons.length && !split ? { limit: 1 } : {});
      ctx.waitUntil(pruneStockHistory(env));
      ctx.waitUntil(clearOldAccountData(env));
      const sync = runSync(env, { trigger: "cron" }).then(
        () => undefined,
        (err) => console.error("merchant sync failed", err),
      );
      ctx.waitUntil(emails);
      ctx.waitUntil(sync);
      // Last, so that a run which is out of queries only makes the weekly backup wait: it goes on in the next hour.
      ctx.waitUntil(Promise.allSettled([emails, sync]).then(async () => {
        await backupHour(env, async () => (await ensureTables(env, addons)).flatMap((a) => a.tables?.names ?? []));
        if (new Date(controller?.scheduledTime ?? Date.now()).getUTCHours() === 3) await pruneRestores(env);
      }));
    }
    if (addons.length && (!split || late)) ctx.waitUntil(runAddonsHour(env, addons, { themes, waitUntil }));
  },
  };
}
