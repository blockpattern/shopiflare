import type { Addon } from "../addon.ts";
import type { Env } from "../env.ts";
import { optOut, sendAddonEmails } from "./emails.ts";
import { getBrandId } from "@shopiflare/shared";
import { allowFor, runtime, type HostDeps } from "./runtime.ts";
import { ensureTables } from "./tables.ts";

// Public addresses of add-ons: /x/<id>/... on the store's own hostname, and the one unsubscribe page they share, /x/unsubscribe/<email>.
// Answers are private and not for search engines unless the add-on says otherwise.

export type PageMaker = (input: { title: string; bodyHtml: string; status?: number }) => Promise<Response>;
const OUTBOX_ID = /^eml_[0-9a-f-]{36}$/;

function harden(res: Response): Response {
  const h = new Headers(res.headers);
  if (!h.has("cache-control")) h.set("cache-control", "private, no-store");
  if (!h.has("x-robots-tag")) h.set("x-robots-tag", "noindex");
  h.set("x-content-type-options", "nosniff");
  if (!h.has("referrer-policy")) h.set("referrer-policy", "no-referrer");
  h.delete("set-cookie"); // the store promises no cookies
  return new Response(res.body, { status: res.status, headers: h });
}

export async function handleVisit(request: Request, env: Env, addons: readonly Addon[], deps: HostDeps & { page: PageMaker }): Promise<Response | null> {
  const url = new URL(request.url);
  const m = /^\/x\/([a-z][a-z0-9-]{1,30})(\/.*)?$/.exec(url.pathname);
  if (!m) return null;
  const path = m[2] ?? "/";
  try {
    if (m[1] === "unsubscribe") return harden(await unsubscribe(request, env, path.slice(1), deps.page));
    const addon = addons.find((a) => a.id === m[1] && a.visit);
    if (!addon) return null;
    const usable = await ensureTables(env, addons);
    if (!usable.includes(addon)) throw new Error("its tables are not ready");
    const res = await addon.visit!(request, {
      ...runtime(env, addon, deps),
      path,
      page: deps.page,
      sendSoon: () => deps.waitUntil(sendAddonEmails(env, usable, deps)),
      allow: allowFor(env, addon, request),
    });
    return res ? harden(res) : null;
  } catch (err) {
    // Not the whole address: what follows can be somebody's private key.
    console.error(`add-on ${m[1]}: a public page failed`, err);
    return harden(await deps.page({ title: "Something went wrong", bodyHtml: "<p>Please try again in a moment.</p>", status: 500 }));
  }
}

/** GET shows a button, so a mail scanner that opens every link unsubscribes nobody. POST (the button, or the mail app's own, RFC 8058) does it. */
async function unsubscribe(request: Request, env: Env, id: string, page: PageMaker): Promise<Response> {
  const row = OUTBOX_ID.test(id) ? await env.DB.prepare("SELECT to_email, kind FROM email_outbox WHERE brand_id = ? AND id = ? AND kind LIKE 'addon:%'").bind(getBrandId(env), id).first<{ to_email: string; kind: string }>() : null;
  if (!row) return page({ title: "This link does not work", bodyHtml: "<p>It may have been cut off. Open it again from the email.</p>", status: 404 });
  if (request.method === "POST") {
    await optOut(env, row.to_email, row.kind);
    return page({ title: "You are unsubscribed", bodyHtml: "<p>We will not send you these emails again. You still get emails about orders you place.</p>" });
  }
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD, POST" } });
  return page({ title: "Unsubscribe?", bodyHtml: `<p>You will not get these emails again. You still get emails about orders you place.</p><form method="post"><button class="btn" type="submit">Unsubscribe</button></form>` });
}
