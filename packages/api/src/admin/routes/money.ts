import { createDiscount, deleteDiscount, getDiscount, listDiscounts, updateDiscount } from "../../services/discounts-admin.ts";
import type { AdminRoute } from "../router.ts";

// Marketing > Discounts. Staff can look; what costs the store money is the owner's. Documented in docs/api-admin-operations.md.
export const moneyRoutes: AdminRoute[] = [
  { method: "GET", path: "/api/admin/discounts", handler: (r) => listDiscounts(r.env, { q: r.url.searchParams.get("q") || undefined, cursor: r.queryNumber("cursor"), limit: r.queryNumber("limit") }) },
  { method: "POST", path: "/api/admin/discounts", role: "owner", async handler(r) { return createDiscount(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "GET", path: "/api/admin/discounts/:id", handler: (r) => getDiscount(r.env, r.params["id"]!) },
  { method: "PATCH", path: "/api/admin/discounts/:id", role: "owner", async handler(r) { return updateDiscount(r.env, { ...(await r.body()), actor: r.user.email, id: r.params["id"] }); } },
  { method: "DELETE", path: "/api/admin/discounts/:id", role: "owner", handler: (r) => deleteDiscount(r.env, { actor: r.user.email, id: r.params["id"] }) },
];
