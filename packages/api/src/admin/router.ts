import { ZodError } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { EMPTY_THEMES, type ThemeRegistry } from "../storefront/themes.ts";
import type { AdminUser } from "./auth.ts";

// A tiny route table for the admin API. Route modules (admin/routes/*.ts) export `AdminRoute[]`; admin/routes.ts joins them.
// Handlers are THIN: parse, call a service function in packages/api/src/services, return a value. No business logic here.

export const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
export const MAX_JSON_BODY_BYTES = 64 * 1024;

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

export interface AdminRequest {
  request: Request;
  env: Env;
  user: AdminUser;
  url: URL;
  /** Values of `:name` segments in the route path. */
  params: Record<string, string>;
  /** Parses the JSON body (must be `application/json`, at most 64 KB, an object). Throws ServiceError otherwise. */
  body(): Promise<Record<string, unknown>>;
  /** Number from a query parameter, or undefined when absent. */
  queryNumber(name: string): number | undefined;
  /** Waits for a custom header that cross-site forms cannot send. Use on routes that take a non-JSON body (uploads). */
  requireXhr(): void;
  /** Schedules background work after the response. */
  waitUntil(p: Promise<unknown>): void;
  /** The themes this install offers (empty when the install has a single fixed theme with no picker). */
  themes: ThemeRegistry;
  /** Outbound fetch for services that call vendor APIs (Stripe). Tests inject a fake; undefined means the global `fetch`. */
  fetchImpl?: typeof fetch;
}

export interface AdminRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** e.g. `/api/admin/products/:id/variants`. Each `:name` matches `[A-Za-z0-9_.-]{1,120}`. */
  path: string;
  /** Owner-only when set; staff get 403. */
  role?: "owner";
  /** Return a plain object (sent as 200 JSON) or a Response. */
  handler(r: AdminRequest): Promise<unknown>;
}

interface Compiled {
  route: AdminRoute;
  re: RegExp;
  names: string[];
}

export function compileRoutes(routes: AdminRoute[]): Compiled[] {
  return routes.map((route) => {
    const names: string[] = [];
    const source = route.path
      .split("/")
      .map((seg) => {
        if (seg.startsWith(":")) {
          names.push(seg.slice(1));
          return "([A-Za-z0-9_.-]{1,120})";
        }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      })
      .join("/");
    return { route, re: new RegExp(`^${source}$`), names };
  });
}

/** True for requests a cross-site form cannot make: a JSON content type or our custom header. */
export function isXhr(request: Request): boolean {
  return request.headers.get("x-shopiflare") === "1" || (request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json");
}

export async function dispatch(compiled: Compiled[], request: Request, env: Env, user: AdminUser, waitUntil: (p: Promise<unknown>) => void, fetchImpl?: typeof fetch, themes: ThemeRegistry = EMPTY_THEMES): Promise<Response> {
  const url = new URL(request.url);
  let pathMatched = false;
  for (const c of compiled) {
    const m = c.re.exec(url.pathname);
    if (!m) continue;
    pathMatched = true;
    if (c.route.method !== request.method) continue;
    // CSRF guard for EVERY change (not only routes that read a JSON body): a cross-site page can send a body-less POST as a plain
    // form, but it cannot set a JSON content type or the X-Shopiflare header without a CORS preflight, which we never approve.
    if (request.method !== "GET" && !isXhr(request)) return json({ error: "xhr_required", message: "send application/json or the X-Shopiflare header" }, 400);
    if (c.route.role === "owner" && user.role !== "owner") return json({ error: "forbidden" }, 403);
    const params: Record<string, string> = {};
    c.names.forEach((n, i) => (params[n] = m[i + 1]!));
    const r: AdminRequest = {
      request,
      env,
      user,
      url,
      params,
      waitUntil,
      themes,
      ...(fetchImpl ? { fetchImpl } : {}),
      queryNumber(name) {
        const raw = url.searchParams.get(name);
        return raw === null || raw === "" ? undefined : Number(raw);
      },
      requireXhr() {
        if (request.headers.get("x-shopiflare") !== "1") throw new ServiceError("xhr_required", "missing X-Shopiflare header", 400);
      },
      async body() {
        if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) throw new ServiceError("content_type_must_be_json", "send application/json", 415);
        const text = await request.text();
        if (text.length > MAX_JSON_BODY_BYTES) throw new ServiceError("body_too_large", "body too large", 413);
        try {
          const value: unknown = text === "" ? {} : JSON.parse(text);
          if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ServiceError("invalid_body", "body must be a JSON object", 400);
          return value as Record<string, unknown>;
        } catch (err) {
          if (err instanceof ServiceError) throw err;
          throw new ServiceError("invalid_json", "invalid JSON", 400);
        }
      },
    };
    try {
      const out = await c.route.handler(r);
      return out instanceof Response ? out : json(out);
    } catch (err) {
      return errorResponse(err);
    }
  }
  return pathMatched ? json({ error: "method_not_allowed" }, 405) : json({ error: "not_found" }, 404);
}

const BIG_BODY_BYTES = 1_000_000;

/** Like `r.body()` but with a 1 MB cap, for markdown page bodies, imports and previews. */
export async function bigBody(r: AdminRequest): Promise<Record<string, unknown>> {
  if (!(r.request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) throw new ServiceError("content_type_must_be_json", "send application/json", 415);
  const text = await r.request.text();
  if (text.length > BIG_BODY_BYTES) throw new ServiceError("body_too_large", "body too large", 413);
  try {
    const value: unknown = text === "" ? {} : JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ServiceError("invalid_body", "body must be a JSON object", 400);
    return value as Record<string, unknown>;
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    throw new ServiceError("invalid_json", "invalid JSON", 400);
  }
}

/** Maps a thrown error to a response. Domain errors from older services keep their own mapping in admin/routes.ts. */
export function errorResponse(err: unknown): Response {
  if (err instanceof ServiceError) return json({ error: err.code, message: err.message, ...err.extra }, err.status);
  if (err instanceof ZodError) return json({ error: "invalid_input", issues: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }, 400);
  throw err;
}
