import { adjustGiftCard, createGiftCard, findGiftCard, getGiftCard, listGiftCards, refundToGiftCards, sendGiftCard, setGiftCardActive } from "../../services/gift-cards-admin.ts";
import { createDiscount, deleteDiscount, getDiscount, listDiscounts, updateDiscount } from "../../services/discounts-admin.ts";
import type { AdminRoute } from "../router.ts";

// Marketing > Discounts and Gift cards. Staff can look; what costs the store money is the owner's. Documented in docs/api-admin-operations.md.
export const moneyRoutes: AdminRoute[] = [
  { method: "GET", path: "/api/admin/discounts", handler: (r) => listDiscounts(r.env, { q: r.url.searchParams.get("q") || undefined, cursor: r.queryNumber("cursor"), limit: r.queryNumber("limit") }) },
  { method: "POST", path: "/api/admin/discounts", role: "owner", async handler(r) { return createDiscount(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "GET", path: "/api/admin/discounts/:id", handler: (r) => getDiscount(r.env, r.params["id"]!) },
  { method: "PATCH", path: "/api/admin/discounts/:id", role: "owner", async handler(r) { return updateDiscount(r.env, { ...(await r.body()), actor: r.user.email, id: r.params["id"] }); } },
  { method: "DELETE", path: "/api/admin/discounts/:id", role: "owner", handler: (r) => deleteDiscount(r.env, { actor: r.user.email, id: r.params["id"] }) },

  { method: "GET", path: "/api/admin/gift-cards", handler: (r) => listGiftCards(r.env, { q: r.url.searchParams.get("q") || undefined, state: r.url.searchParams.get("state") || undefined, cursor: r.queryNumber("cursor"), limit: r.queryNumber("limit") }) },
  { method: "POST", path: "/api/admin/gift-cards", role: "owner", async handler(r) { return createGiftCard(r.env, { ...(await r.body()), actor: r.user.email }); } },
  // A POST, so the code a customer reads out is in no address, history or log.
  { method: "POST", path: "/api/admin/gift-cards/find", async handler(r) { return findGiftCard(r.env, await r.body()); } },
  { method: "GET", path: "/api/admin/gift-cards/:id", handler: (r) => getGiftCard(r.env, r.params["id"]!) },
  { method: "PATCH", path: "/api/admin/gift-cards/:id", role: "owner", async handler(r) { return setGiftCardActive(r.env, { ...(await r.body()), actor: r.user.email, id: r.params["id"] }, r.fetchImpl ? { fetchImpl: r.fetchImpl } : {}); } },
  { method: "POST", path: "/api/admin/gift-cards/:id/adjust", role: "owner", async handler(r) { return adjustGiftCard(r.env, { ...(await r.body()), actor: r.user.email, id: r.params["id"] }); } },
  { method: "POST", path: "/api/admin/gift-cards/:id/send", role: "owner", async handler(r) { return sendGiftCard(r.env, { ...(await r.body()), actor: r.user.email, id: r.params["id"] }); } },
  { method: "POST", path: "/api/admin/orders/:id/gift-card-refund", role: "owner", async handler(r) { return refundToGiftCards(r.env, { ...(await r.body()), actor: r.user.email, orderId: r.params["id"] }); } },
];
