import { selectTheme, themeOverview, updateThemeSettings } from "../../services/theme.ts";
import type { AdminRoute } from "../router.ts";

// Theme routes (Settings > Theme). Thin: the services validate and write. Only the owner can change the look of the store.

const P = "/api/admin/theme";

export const themeRoutes: AdminRoute[] = [
  { method: "GET", path: P, handler: (r) => themeOverview(r.env, r.themes) },
  { method: "PUT", path: `${P}/active`, role: "owner", async handler(r) { return selectTheme(r.env, r.themes, { ...(await r.body()), actor: r.user.email }); } },
  { method: "PUT", path: `${P}/settings`, role: "owner", async handler(r) { return updateThemeSettings(r.env, r.themes, { ...(await r.body()), actor: r.user.email }); } },
];
