import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { OrderError } from "../services/orders-admin.ts";
import { ProductError } from "../services/products-admin.ts";
import { adminBranding } from "../services/settings.ts";
import type { Addon } from "../addon.ts";
import { addonProblems } from "../addons/hourly.ts";
import { ensureTables } from "../addons/tables.ts";
import type { ThemeRegistry } from "../storefront/themes.ts";
import { authenticateAdmin } from "./auth.ts";
import { type AdminRoute, compileRoutes, dispatch, errorResponse, json } from "./router.ts";
import { analyticsRoutes } from "./routes/analytics.ts";
import { backupRoutes } from "./routes/backup.ts";
import { catalogRoutes } from "./routes/catalog.ts";
import { dsersOrderRoutes } from "./routes/dsers-orders.ts";
import { dsersProductRoutes } from "./routes/dsers-products.ts";
import { merchantRoutes } from "./routes/merchant.ts";
import { moneyRoutes } from "./routes/money.ts";
import { onboardingRoutes } from "./routes/onboarding.ts";
import { opsRoutes } from "./routes/ops.ts";
import { orderRoutes } from "./routes/orders.ts";
import { themeRoutes } from "./routes/theme.ts";
import { previewRoutes } from "./routes/preview.ts";

// Admin HTTP entry. Conventions from spec v2 section 6.3: everything under /api/admin/*, JSON only, mutations need
// `Content-Type: application/json` (a cheap CSRF guard on top of Access), no unbounded lists. Logic lives in services.

const ORDER_ERROR_STATUS: Record<OrderError["code"], number> = {
  not_found: 404,
  invalid_input: 400,
  invalid_transition: 409,
  conflict: 409,
  tracking_required: 400,
};

/** Whether the store has a supplier that takes DSers files. The admin leaves DSers out without one. */
const usesDsers = async (env: Env): Promise<boolean> => (await env.DB.prepare("SELECT 1 AS ok FROM suppliers WHERE brand_id = ? AND kind = 'dsers' LIMIT 1").bind(getBrandId(env)).first()) !== null;

const meRoute: AdminRoute = { method: "GET", path: "/api/admin/me", handler: async (r) => ({ email: r.user.email, role: r.user.role, branding: await adminBranding(r.env), dsers: await usesDsers(r.env) }) };

/** What the store has installed. Everything about add-ons that are for sale is in the admin app, so this needs no request to anybody. */
const addonList = (addons: readonly Addon[]): AdminRoute => ({ method: "GET", path: "/api/admin/addons", handler: async (r) => {
  const problems = await addonProblems(r.env, addons);
  return { installed: addons.map(({ id, name, version, description, page, endpoint }) => ({ id, name, version, description, page: page === true, endpoint: endpoint?.path ?? null, ...(problems[id] ? { problem: problems[id] } : {}) })) };
} });

const BASE: AdminRoute[] = [meRoute, ...orderRoutes, ...catalogRoutes, ...opsRoutes, ...backupRoutes, ...analyticsRoutes, ...dsersProductRoutes, ...dsersOrderRoutes, ...merchantRoutes, ...themeRoutes, ...previewRoutes, ...onboardingRoutes, ...moneyRoutes];
/** Compiled once per set of add-ons (a Worker has one). */
const compiledFor = new WeakMap<readonly Addon[], ReturnType<typeof compileRoutes>>();
const NO_ADDONS: readonly Addon[] = [];
function routesWith(addons: readonly Addon[]): ReturnType<typeof compileRoutes> {
  let c = compiledFor.get(addons);
  if (!c) compiledFor.set(addons, (c = compileRoutes([...BASE, addonList(addons), ...addons.flatMap((a) => a.routes ?? [])])));
  return c;
}

export async function handleAdmin(
  request: Request,
  env: Env,
  deps: { fetchImpl?: typeof fetch; nowSeconds?: number; waitUntil?: (p: Promise<unknown>) => void; themes?: ThemeRegistry; addons?: readonly Addon[] } = {},
): Promise<Response> {
  const auth = await authenticateAdmin(request, env, deps);
  if (!auth.ok) return json(auth.email ? { error: auth.error, email: auth.email } : { error: auth.error }, auth.status);
  try {
    if (deps.addons?.length && new URL(request.url).pathname.startsWith("/api/admin/addons/")) await ensureTables(env, deps.addons);
    return await dispatch(routesWith(deps.addons ?? NO_ADDONS), request, env, auth.user, deps.waitUntil ?? (() => {}), deps.fetchImpl, deps.themes);
  } catch (err) {
    if (err instanceof OrderError) return json({ error: err.code, message: err.message }, ORDER_ERROR_STATUS[err.code]);
    if (err instanceof ProductError) return json({ error: err.code, message: err.message, problems: err.problems }, err.code === "not_found" ? 404 : err.code === "publish_blocked" ? 422 : 400);
    try {
      return errorResponse(err);
    } catch {
      console.error("admin route failed", err);
      return json({ error: "internal_error" }, 500);
    }
  }
}
