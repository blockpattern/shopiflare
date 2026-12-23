import type { Env } from "../env.ts";
import { authenticateAdmin } from "./auth.ts";

const PLAIN = { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" };
const esc = (v: string): string => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * What a person sees instead of the admin while its lock is not finished. This is the first screen of a new store when a step was missed, so it says
 * which step and what to do. It names settings, never their values, because anybody can open this address.
 */
export function closedPage(status: number, env: Env, email?: string): string {
  const missing = [!env.CF_ACCESS_TEAM_DOMAIN && "CF_ACCESS_TEAM_DOMAIN", !env.CF_ACCESS_AUD && "CF_ACCESS_AUD"].filter(Boolean);
  const [title, body] = status === 503
    ? missing.length
      ? ["One step left: the lock on your admin", `<p>Your store is online. Its admin stays closed to everybody until Cloudflare Access is in front of it, so nobody else can get in first.</p><ol><li>Open a terminal in your store's folder.</li><li>Run <code>pnpm go-live</code>. It carries on where you stopped and tells you what to click in Cloudflare.</li></ol><p class="s">Not set yet: ${missing.map((m) => `<code>${String(m)}</code>`).join(", ")}</p>`]
      : ["The admin cannot check who you are right now", "<p>Cloudflare Access did not answer, or its team name in the store's settings is wrong. Wait a minute and reload. If it stays like this, run <code>pnpm go-live</code> in your store's folder and check the team name.</p>"]
    : status === 403
      ? ["This email is not on the staff list", `<p>You are signed in as <strong>${esc(email ?? "an unknown email")}</strong>, and this store's staff list does not have that address.</p><p>If somebody else owns this store, ask them to add you under <strong>Settings, Staff</strong>.</p><p>If it is yours, sign in with the email you gave when you made the store.</p>`]
      : ["Sign in to open the admin", "<p>This address needs Cloudflare Access to sign you in, and that did not happen.</p><p>If you own this store, check that the Access application covers this exact address and that <code>CF_ACCESS_AUD</code> is that application's AUD tag. Running <code>pnpm go-live</code> in your store's folder shows both.</p>"];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>:root{color-scheme:light dark}body{margin:0;font:16px/1.6 system-ui,sans-serif;background:light-dark(#f3f3f4,#0d0d10);color:light-dark(#16181d,#f2f2f4)}main{max-width:36rem;margin:12vh auto;padding:2rem;background:light-dark(#fff,#1a1a1f);border-radius:14px;box-sizing:border-box;width:calc(100% - 2rem)}h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem}code{font:14px ui-monospace,monospace;background:light-dark(#eceef1,#2a2a31);padding:.15em .4em;border-radius:5px;overflow-wrap:anywhere}li{margin:.5rem 0}.s{font-size:.875rem}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`;
}

// The admin app is a static single-page app in `public/_admin/`. Its HTML shell is only handed out after the same Access JWT and
// staff checks as the API, so the shell is never served to anonymous visitors. The JS/CSS under /_admin/ are plain static files
// (no secrets; everything sensitive is behind /api/admin/*), served by the assets layer without waking the Worker.
export async function serveAdminShell(request: Request, env: Env, deps: { fetchImpl?: typeof fetch; nowSeconds?: number } = {}): Promise<Response> {
  const auth = await authenticateAdmin(request, env, deps);
  if (!auth.ok) {
    if (auth.status === 404) return new Response("Not found", { status: 404, headers: PLAIN });
    return new Response(closedPage(auth.status, env, auth.email), { status: auth.status, headers: { ...PLAIN, "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } });
  }
  const url = new URL(request.url);
  const asset = await env.ASSETS.fetch(new Request(new URL("/_admin/index.html", url.origin), { method: "GET" }));
  const headers = new Headers(asset.headers);
  headers.set("cache-control", "no-store");
  headers.set("x-frame-options", "SAMEORIGIN");
  headers.set("referrer-policy", "same-origin");
  return new Response(asset.body, { status: asset.status, headers });
}
