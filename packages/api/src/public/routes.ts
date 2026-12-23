import type { Env } from "../env.ts";
import { CatalogError, getProduct, getStoreConfig, listProducts } from "../services/catalog.ts";
import { type CacheLike, withEdgeCache } from "./cache.ts";

// Public read-only routes. Thin wrappers over services/catalog.ts, cached at the edge by content version.

const STATUS: Record<CatalogError["code"], number> = { not_found: 404, invalid_input: 400, currency_not_available: 400 };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

function num(url: URL, name: string): number | undefined {
  const raw = url.searchParams.get(name);
  return raw === null || raw === "" ? undefined : Number(raw);
}

/** Returns null when the path is not a public catalogue route, so the caller can carry on routing. */
export async function handlePublic(
  request: Request,
  env: Env,
  cache: CacheLike | undefined,
  waitUntil: (p: Promise<unknown>) => void,
  visitorCountry?: string | null,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const isStore = path === "/api/store";
  const isList = path === "/api/products";
  const productMatch = /^\/api\/products\/([a-z0-9][a-z0-9-]{0,99})$/.exec(path);
  if (!isStore && !isList && !productMatch) return null;
  if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

  const produce = async (): Promise<Response> => {
    try {
      if (isStore) return json(await getStoreConfig(env, visitorCountry));
      if (isList) {
        return json(
          await listProducts(env, {
            currency: url.searchParams.get("currency") ?? "",
            collection: url.searchParams.get("collection") ?? undefined,
            cursor: url.searchParams.get("cursor") ?? undefined,
            limit: num(url, "limit"),
          }),
        );
      }
      return json(await getProduct(env, productMatch![1]!, url.searchParams.get("currency") ?? ""));
    } catch (err) {
      if (err instanceof CatalogError) return json({ error: err.code }, STATUS[err.code]);
      console.error("public route failed", err);
      return json({ error: "internal_error" }, 500);
    }
  };

  // /api/store depends on the visitor's country, so its cache key includes it (a few hundred possible values).
  return withEdgeCache(request, env, cache, waitUntil, produce, isStore ? (visitorCountry ?? "") .toUpperCase() : undefined);
}
