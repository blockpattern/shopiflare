import { applyImport, previewImport } from "../../dsers/import.ts";
import { orderSummary } from "../../dsers/orders.ts";
import { dsersSupplier, exportDsersProducts, listDsersVariants, patchVariantSource, variantSummary } from "../../dsers/products.ts";
import type { DsersSummary } from "../../dsers/types.ts";
import type { Actor } from "../../services/products-common.ts";
import type { AdminRequest, AdminRoute } from "../router.ts";

// DSers hand-off routes (products). Thin: build the actor from the Access identity, pass the data to a service in packages/api/src/dsers,
// return the result. Contract: packages/api/src/dsers/types.ts and docs/notes/dsers-plan.md. Open to staff and owners; every non-GET has the xhr guard (router).
// GET /batches and GET /batches/:id/file live in dsers-orders.ts (they call listProductBatches / productBatchFile from dsers/products.ts).

const actorOf = (r: AdminRequest): Actor => ({ email: r.user.email, isOwner: r.user.role === "owner" });
const P = "/api/admin/dsers";

export const dsersProductRoutes: AdminRoute[] = [
  {
    method: "GET",
    path: `${P}/summary`,
    async handler(r): Promise<DsersSummary> {
      const [supplier, variants, orders] = await Promise.all([dsersSupplier(r.env), variantSummary(r.env), orderSummary(r.env)]);
      return { dsersSupplier: supplier, variants, orders };
    },
  },
  {
    method: "GET",
    path: `${P}/variants`,
    handler: (r) =>
      listDsersVariants(r.env, {
        ...(r.url.searchParams.get("state") ? { state: r.url.searchParams.get("state") } : {}),
        ...(r.url.searchParams.get("q") ? { q: r.url.searchParams.get("q") } : {}),
        ...(r.queryNumber("limit") !== undefined ? { limit: r.queryNumber("limit") } : {}),
        ...(r.url.searchParams.get("cursor") ? { cursor: r.url.searchParams.get("cursor") } : {}),
      }),
  },
  { method: "PATCH", path: `${P}/variants/:variantId`, handler: async (r) => patchVariantSource(r.env, actorOf(r), r.params["variantId"]!, await r.body()) },
  { method: "POST", path: `${P}/products/export`, handler: async (r) => exportDsersProducts(r.env, actorOf(r), await r.body()) },
  { method: "POST", path: `${P}/products/import/preview`, handler: async (r) => previewImport(r.env, await r.body()) },
  { method: "POST", path: `${P}/products/import/apply`, handler: async (r) => applyImport(r.env, actorOf(r), await r.body()) },
];
