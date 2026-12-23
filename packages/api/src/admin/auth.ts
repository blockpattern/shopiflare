import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { isValidTeamDomain, verifyAccessJwt } from "./access.ts";

// Admin authentication and authorisation (1.0 doc section 2, rules 1 and 3; spec v2 section 6.4).
//   1. The request hostname must equal ADMIN_HOSTNAME, else 404 (the admin does not exist on any other hostname,
//      which also covers workers.dev and preview URLs if one is ever left on).
//   2. A valid Cloudflare Access JWT (header `Cf-Access-Jwt-Assertion`), else 401.
//   3. The email must be in `staff` for this brand, else 403. `role` is `owner` or `staff`.
// Anything misconfigured fails closed.

export type Role = "owner" | "staff";

export interface AdminUser {
  email: string;
  role: Role;
}

export type AuthResult = { ok: true; user: AdminUser } | { ok: false; status: 401 | 403 | 404 | 503; error: string; email?: string };

export async function authenticateAdmin(request: Request, env: Env, deps: { fetchImpl?: typeof fetch; nowSeconds?: number } = {}): Promise<AuthResult> {
  const hostname = new URL(request.url).hostname;
  if (!env.ADMIN_HOSTNAME || hostname !== env.ADMIN_HOSTNAME) return { ok: false, status: 404, error: "not_found" };

  let email: string;
  if (env.ENVIRONMENT === "development" && env.DEV_ADMIN_EMAIL) {
    email = env.DEV_ADMIN_EMAIL.toLowerCase();
  } else {
    if (!env.CF_ACCESS_TEAM_DOMAIN || !env.CF_ACCESS_AUD || !isValidTeamDomain(env.CF_ACCESS_TEAM_DOMAIN)) {
      console.error("admin: CF_ACCESS_TEAM_DOMAIN / CF_ACCESS_AUD are missing or invalid; refusing all admin requests");
      return { ok: false, status: 503, error: "admin_not_configured" };
    }
    const result = await verifyAccessJwt(request.headers.get("Cf-Access-Jwt-Assertion"), { teamDomain: env.CF_ACCESS_TEAM_DOMAIN, aud: env.CF_ACCESS_AUD }, deps);
    if (!result.ok) {
      if (result.reason === "keys_unavailable") return { ok: false, status: 503, error: "auth_unavailable" };
      return { ok: false, status: 401, error: "unauthorized" };
    }
    email = result.email;
  }

  const staff = await env.DB.prepare("SELECT role FROM staff WHERE brand_id = ? AND lower(email) = ?").bind(getBrandId(env), email).first<{ role: string }>();
  if (!staff || (staff.role !== "owner" && staff.role !== "staff")) return { ok: false, status: 403, error: "forbidden", email };
  return { ok: true, user: { email, role: staff.role } };
}
