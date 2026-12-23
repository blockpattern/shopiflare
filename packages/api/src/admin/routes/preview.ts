import { previewPage } from "../../services/preview.ts";
import { type AdminRoute, bigBody } from "../router.ts";

// POST because it carries unsaved edits; it changes nothing. Staff may preview content; the service refuses themes and colours to them.
export const previewRoutes: AdminRoute[] = [
  { method: "POST", path: "/api/admin/preview", async handler(r) { return previewPage(r.env, r.themes, { owner: r.user.role === "owner" }, await bigBody(r)); } },
];
