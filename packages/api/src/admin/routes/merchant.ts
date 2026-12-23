import { createDataSource, merchantOverview, registerDeveloper, syncNow, updateMerchantSettings } from "../../services/merchant.ts";
import type { Actor } from "../../services/products-common.ts";
import type { AdminRequest, AdminRoute } from "../router.ts";

// Google Merchant Center routes. Thin: build the actor from the Access identity and call the service (services/merchant.ts).
// Everyone signed in can read the status; only the owner can change settings, register, create the data source or sync.
// Every non-GET carries the xhr guard (router).

const actorOf = (r: AdminRequest): Actor => ({ email: r.user.email, isOwner: r.user.role === "owner" });
const P = "/api/admin/merchant";

export const merchantRoutes: AdminRoute[] = [
  { method: "GET", path: P, handler: (r) => merchantOverview(r.env) },
  { method: "PUT", path: `${P}/settings`, role: "owner", handler: async (r) => updateMerchantSettings(r.env, actorOf(r), await r.body()) },
  { method: "POST", path: `${P}/register`, role: "owner", handler: async (r) => registerDeveloper(r.env, actorOf(r), await r.body(), r.fetchImpl) },
  { method: "POST", path: `${P}/data-source`, role: "owner", handler: async (r) => createDataSource(r.env, actorOf(r), await r.body(), r.fetchImpl) },
  { method: "POST", path: `${P}/sync`, role: "owner", handler: (r) => syncNow(r.env, actorOf(r), r.fetchImpl) },
];
