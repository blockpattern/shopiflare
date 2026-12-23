import { z } from "zod";
import { ServiceError } from "../../errors.ts";
import { productBatchFile } from "../../dsers/products.ts";
import { checkOrders, exportOrders, getBatchFile, getBatchKind, listBatches, markOrdered, releaseOrders } from "../../dsers/orders.ts";
import { applyTracking, previewTracking } from "../../dsers/tracking.ts";
import type { AdminRoute } from "../router.ts";

// DSers hand-off routes (orders and tracking). Thin: parse, call the service in packages/api/src/dsers, return. The contract is
// packages/api/src/dsers/types.ts and docs/notes/dsers-plan.md. Every non-GET needs the XHR guard (router) and is open to staff and owners.

const ids = (body: Record<string, unknown>): unknown => body["orderIds"];

export const dsersOrderRoutes: AdminRoute[] = [
  { method: "POST", path: "/api/admin/dsers/orders/check", async handler(r) { return checkOrders(r.env, (ids(await r.body()) as string[]) ?? []); } },
  { method: "POST", path: "/api/admin/dsers/orders/export", async handler(r) { return exportOrders(r.env, { orderIds: ids(await r.body()), actor: r.user.email }); } },
  { method: "POST", path: "/api/admin/dsers/orders/release", async handler(r) { return releaseOrders(r.env, { orderIds: ids(await r.body()), actor: r.user.email }); } },
  { method: "POST", path: "/api/admin/dsers/orders/mark-ordered", async handler(r) { return markOrdered(r.env, { orderIds: ids(await r.body()), actor: r.user.email }); } },
  { method: "POST", path: "/api/admin/dsers/tracking/preview", async handler(r) { return previewTracking(r.env, (await r.body())["rows"]); } },
  { method: "POST", path: "/api/admin/dsers/tracking/apply", async handler(r) { return applyTracking(r.env, { items: (await r.body())["items"], actor: r.user.email }); } },
  {
    method: "GET",
    path: "/api/admin/dsers/batches",
    async handler(r) {
      const q = r.url.searchParams;
      const limit = q.get("limit");
      return listBatches(r.env, {
        ...(q.get("kind") ? { kind: q.get("kind") } : {}),
        ...(limit ? { limit: Number(limit) } : {}),
        ...(q.get("cursor") ? { cursor: q.get("cursor") } : {}),
      });
    },
  },
  {
    method: "GET",
    path: "/api/admin/dsers/batches/:id/file",
    async handler(r) {
      const id = z.string().min(1).max(120).parse(r.params["id"]);
      const kind = await getBatchKind(r.env, id);
      if (kind === null) throw new ServiceError("batch_not_found", "Batch not found.", 404);
      if (kind === "dsers_orders") return getBatchFile(r.env, id);
      return productBatchFile(r.env, id);
    },
  },
];
