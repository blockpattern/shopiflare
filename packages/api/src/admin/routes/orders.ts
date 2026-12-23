import { OrderError, editOrderShipping, getOrder, listOrders, resolveReview, transitionOrder } from "../../services/orders-admin.ts";
import { recomputePrices } from "../../services/pricing.ts";
import { ProductError, setProductStatus } from "../../services/products-admin.ts";
import type { AdminRoute } from "../router.ts";

export { OrderError, ProductError };

// Original Phase 4 routes, moved here unchanged in behaviour when the route table was introduced.
export const orderRoutes: AdminRoute[] = [
  {
    method: "GET",
    path: "/api/admin/orders",
    async handler(r) {
      const review = r.url.searchParams.get("needs_review");
      return listOrders(r.env, {
        status: r.url.searchParams.get("status") ?? undefined,
        needsReview: review === null ? undefined : review === "1",
        cursor: r.queryNumber("cursor"),
        limit: r.queryNumber("limit"),
      });
    },
  },
  { method: "GET", path: "/api/admin/orders/:id", handler: (r) => getOrder(r.env, r.params["id"]!, { owner: r.user.role === "owner" }) },
  {
    method: "POST",
    path: "/api/admin/orders/:id/transition",
    async handler(r) {
      const body = await r.body();
      // Backward moves are an owner-only power. A staff member's flag is dropped, not honoured.
      const allowBackward = r.user.role === "owner" && body["allowBackward"] === true;
      return transitionOrder(r.env, { ...body, actor: r.user.email, orderId: r.params["id"], allowBackward });
    },
  },
  {
    method: "POST",
    path: "/api/admin/orders/:id/resolve-review",
    async handler(r) {
      await resolveReview(r.env, { ...(await r.body()), actor: r.user.email, orderId: r.params["id"] });
      return { ok: true };
    },
  },
  {
    method: "PATCH",
    path: "/api/admin/orders/:id/shipping",
    async handler(r) {
      return editOrderShipping(r.env, { ...(await r.body()), actor: r.user.email, orderId: r.params["id"] });
    },
  },
  {
    method: "POST",
    path: "/api/admin/products/:id/status",
    role: "owner",
    async handler(r) {
      return setProductStatus(r.env, { ...(await r.body()), actor: r.user.email, productId: r.params["id"] });
    },
  },
  {
    method: "POST",
    path: "/api/admin/prices/recompute",
    role: "owner",
    async handler(r) {
      return recomputePrices(r.env, { ...(await r.body()), actor: r.user.email });
    },
  },
];
