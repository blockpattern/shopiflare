import { esc, formatMoney } from "@shopiflare/shared";
import type { AccountPageData, PageData, PageMeta, SiteContext, Theme } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import {
  type AccountDeps, type AccountOrder, type AskResult, type CustomerSession, CODE_TRIES, accountOrders, askForCode, changeEmail, clearCookie, deleteAccountStatements, isFresh, isLocalRequest,
  keepSession, pendingCode, readSession, saveDetails, signIn, signOut, tryCode,
} from "../services/accounts.ts";
import { flushOutbox } from "../services/email.ts";
import type { StoreBase } from "../services/storefront-context.ts";
import { countryName, toIso } from "../services/storefront-util.ts";
import { referenceFor } from "../services/tracking.ts";
import { html, readBody } from "./http.ts";

// `/account`: one address for everything, so nothing personal is ever in a URL, a referrer or the visitor statistics. Plain forms that work without
// JavaScript; every change is a POST from this store's own page, then a redirect. The engine writes the forms, so they are the same and safe in every
// theme: a theme draws them with its `page` function, or with `account` when it has one.

export interface AccountRequest {
  request: Request;
  env: Env;
  theme: Theme;
  ctx: SiteContext;
  base: StoreBase;
  waitUntil: (p: Promise<unknown>) => void;
  deps?: AccountDeps;
}

const HEADERS = {
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex",
  // same-origin, not no-referrer: with that, browsers send `Origin: null` with our own forms.
  "referrer-policy": "same-origin",
  // Nobody may show this page inside theirs and have a customer press Delete without knowing.
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
} as const;

const DONE: Record<string, string> = {
  saved: "Your details are saved.",
  out: "You are signed out.",
  everywhere: "You are signed out on every device.",
  deleted: "Your account is deleted.",
  email: "Your email address is changed.",
};

/** A form on this store's own page. Browsers say where a request comes from in Sec-Fetch-Site; older ones only in Origin. One that says nothing is refused. */
export function fromOwnPage(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin";
  return request.headers.get("origin") === new URL(request.url).origin;
}

export async function handleAccount(r: AccountRequest): Promise<Response> {
  const { request } = r;
  const url = new URL(request.url);
  // The cookies only work over https (or on this computer).
  if (url.protocol === "http:" && !isLocalRequest(request)) return go(`https://${url.host}/account`, [], 302);
  if (request.method === "GET" || request.method === "HEAD") return await show(r, url);
  if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD, POST" } });
  return await act(r);
}

function go(location: string, cookies: string[] = [], status = 303): Response {
  const headers = new Headers({ ...HEADERS, location });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status, headers });
}

// ---------------------------------------------------------------------------------------------------------------------
// Pages

type View = { title: string; state: AccountPageData["state"]; body: string };

function draw(r: AccountRequest, v: View, status = 200, cookies: string[] = [], extra: Record<string, string> = {}): Response {
  const meta: PageMeta = { title: `${v.title} | ${r.ctx.store.name}`, description: v.title, canonicalUrl: `https://${r.ctx.store.domain}/account`, noindex: true };
  const bodyHtml = `${STYLE}<div class="sf-acc">${v.body}</div>`;
  const page: PageData = { meta, slug: "account", title: v.title, kind: "page", bodyHtml, updatedAt: "" };
  const out = html(r.theme.account ? r.theme.account(r.ctx, { meta, title: v.title, state: v.state, bodyHtml }) : r.theme.page(r.ctx, page), status, { ...HEADERS, ...extra });
  for (const c of cookies) out.headers.append("set-cookie", c);
  return r.request.method === "HEAD" ? new Response(null, { status, headers: out.headers }) : out;
}

async function show(r: AccountRequest, url: URL): Promise<Response> {
  const note = DONE[url.searchParams.get("done") ?? ""];
  const said = note ? `<p role="status"><strong>${esc(note)}</strong></p>` : "";
  const s = await readSession(r.env, r.request, r.deps);
  if (s) {
    const cookie = await keepSession(r.env, r.request, s, r.deps);
    return draw(r, await accountView(r, s, { said, before: orderNumber(url.searchParams.get("before")) }), 200, cookie ? [cookie] : []);
  }
  const waiting = await pendingCode(r.env, r.request, r.deps);
  if (waiting?.purpose === "sign_in") return draw(r, codeView(waiting.email, said));
  // Came back from asking for a code, and the browser has no trace of it.
  const lost = url.searchParams.has("code") ? alert("That code is too old, or your browser does not keep cookies for this store. Ask for a new one.") : "";
  return draw(r, signInView(said + lost));
}

const orderNumber = (raw: string | null): number | null => (raw && /^[1-9][0-9]{0,8}$/.test(raw) ? Number(raw) : null);
const alert = (text: string): string => `<p class="alert" role="alert">${esc(text)}</p>`;
/** Every form posts here and says in `do` what it wants. */
const form = (what: string, body: string, cls = "form"): string => `<form${cls ? ` class="${cls}"` : ""} method="post" action="/account"><input type="hidden" name="do" value="${what}">${body}</form>`;
const input = (id: string, label: string, attrs: string, value = "", hint = ""): string =>
  `<div class="frow"><label for="ac-${id}">${esc(label)}</label>${hint ? `<p class="small muted" id="ac-${id}-h">${esc(hint)}</p>` : ""}<input class="field" id="ac-${id}" name="${id}" value="${esc(value)}" ${attrs}${hint ? ` aria-describedby="ac-${id}-h"` : ""}></div>`;
const button = (label: string, quiet = false): string => `<button class="btn${quiet ? " btn--quiet" : ""}" type="submit">${esc(label)}</button>`;

const signInView = (top: string, email = ""): View => ({
  title: "Sign in",
  state: "sign_in",
  body: `${top}<p>Enter your email address and we will send you a code. You do not need a password.</p>
${form("ask", input("email", "Email address", 'type="email" required maxlength="254" autocomplete="email" inputmode="email"', email) + button("Send me a code"))}
<p>Looking for one order? You can <a href="/track">track it</a> with its number and your email address.</p>`,
});

const codeForm = (label: string): string => form("code", input("code", "Code", 'type="text" required maxlength="12" inputmode="numeric" autocomplete="one-time-code" autocapitalize="off" spellcheck="false" autofocus') + button(label));
// The same words whether a new code went out or not, and true in both cases.
const codeText = (email: string): string =>
  `<p>Type the newest code we sent to <strong>${esc(email)}</strong>. It has 6 digits and works for 10 minutes. No new email? Look in your spam folder. If you asked a few times already, wait an hour before you ask again.</p>`;

const codeView = (email: string, top = ""): View => ({ title: "Enter your code", state: "code", body: `${top}${codeText(email)}${codeForm("Sign in")}${form("cancel", button("Start again", true))}` });

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function day(sqlTime: string): string {
  const d = new Date(toIso(sqlTime));
  return Number.isNaN(d.getTime()) ? "" : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

export function orderState(o: Pick<AccountOrder, "payment_status" | "fulfillment_status">): string {
  if (o.payment_status === "refunded") return "Refunded";
  if (o.fulfillment_status === "cancelled") return "Cancelled";
  const step = o.fulfillment_status === "delivered" ? "Delivered" : o.fulfillment_status === "shipped" ? "Dispatched" : "Processing";
  return o.payment_status === "partially_refunded" ? `${step}, partly refunded` : step;
}

function ordersHtml(r: AccountRequest, list: { orders: AccountOrder[]; next: number | null }, later: boolean): string {
  if (!list.orders.length) return `<p>${later ? "There are no older orders." : "No orders yet. Orders you place with this email address show here."}</p>`;
  const symbol = (code: string): string => r.ctx.store.currencies.find((c) => c.currency === code)?.symbol ?? `${code} `;
  const rows = list.orders.map((o) => {
    const ref = esc(referenceFor(r.base.brand.orderPrefix, o.number));
    return `<tr><td>${o.public_token ? `<a href="/order/${esc(encodeURIComponent(o.public_token))}">${ref}</a>` : ref}</td><td>${esc(day(o.created_at))}</td><td>${esc(formatMoney(o.total_minor, symbol(o.currency)))}</td><td>${esc(orderState(o))}</td></tr>`;
  });
  return `<table><thead><tr><th scope="col">Order</th><th scope="col">Date</th><th scope="col">Total</th><th scope="col">Status</th></tr></thead><tbody>${rows.join("")}</tbody></table>${list.next ? `<p><a href="/account?before=${list.next}">Older orders</a></p>` : ""}`;
}

async function accountView(r: AccountRequest, s: CustomerSession, o: { said?: string; before?: number | null; email?: string } = {}): Promise<View> {
  const [orders, waiting] = await Promise.all([accountOrders(r.env, s, o.before ?? null), pendingCode(r.env, r.request, r.deps)]);
  const a = s.address;
  const countries = r.base.brand.allowedCountries.map((c) => ({ c, name: countryName(c) })).sort((x, y) => (x.name < y.name ? -1 : 1));
  const chosen = a?.country ?? (countries.length === 1 ? countries[0]!.c : "");
  const details =
    input("name", "Name", 'type="text" maxlength="80" autocomplete="name"', s.name) +
    `<h3>Delivery address</h3><p>Add your name and postcode too, and we fill it in for you at checkout. You can still change it there. Leave it empty if you do not want that.</p>` +
    input("line1", "Address", 'type="text" maxlength="120" autocomplete="address-line1"', a?.line1) +
    input("line2", "Apartment, unit (optional)", 'type="text" maxlength="120" autocomplete="address-line2"', a?.line2) +
    input("city", "City or suburb", 'type="text" maxlength="80" autocomplete="address-level2"', a?.city) +
    input("state", "State or region", 'type="text" maxlength="80" autocomplete="address-level1"', a?.state) +
    input("postal_code", "Postcode", 'type="text" maxlength="20" autocomplete="postal-code"', a?.postalCode) +
    `<div class="frow"><label for="ac-country">Country</label><select class="field" id="ac-country" name="country" autocomplete="country"><option value="">Choose a country</option>${countries.map((x) => `<option value="${esc(x.c)}"${x.c === chosen ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></div>` +
    input("phone", "Phone (optional)", 'type="tel" maxlength="30" autocomplete="tel"', a?.phone) +
    button("Save details");
  const changing = waiting?.purpose === "change_email" && waiting.customerId === s.id;
  const email = changing
    ? `${codeText(waiting.email)}${codeForm("Change my email address")}${form("cancel", button("Keep the old address", true))}`
    : `<p>You sign in with <strong>${esc(s.email)}</strong>, and checkout uses it too.</p><details${o.email === undefined ? "" : " open"}><summary>Change it</summary>${form("email", input("email", "New email address", 'type="email" required maxlength="254" autocomplete="email" inputmode="email"', o.email ?? "", "We send a code to the new address. Your orders stay in your account.") + button("Send me a code"))}</details>`;
  return {
    title: "Your account",
    state: "account",
    body: `${o.said ?? ""}<h2>Orders</h2>${ordersHtml(r, orders, Boolean(o.before))}
<h2>Email address</h2>${email}
<h2>Your details</h2><details><summary>${s.name || a ? "Name and delivery address" : "Add your name and delivery address"}</summary>${form("save", details)}</details>
<h2>Sign out</h2><div class="sf-acc__row">${form("out", button("Sign out", true), "")}${form("out_everywhere", button("Sign out on every device", true), "")}</div>
${form("delete", button("Delete my account", true))}`,
  };
}

// Only what the layout needs, and at no weight (`:where`), so the store's own styles always win. In a theme that has none of these classes it still reads well.
const STYLE =
  "<style>:where(.sf-acc .frow){margin:0 0 1rem}:where(.sf-acc .frow label){display:block;margin-bottom:.375rem;font-weight:600}:where(.sf-acc .field){box-sizing:border-box;width:100%;min-height:2.75rem;padding:.5rem .75rem;font:inherit;border:1px solid}" +
  ":where(.sf-acc .form){max-width:28rem;margin:0 0 1rem}:where(.sf-acc .btn){min-height:2.75rem;padding:.5rem 1.25rem;font:inherit;cursor:pointer}:where(.sf-acc h2){margin:2.5rem 0 .75rem}:where(.sf-acc details){margin:0 0 1rem}" +
  ":where(.sf-acc summary){cursor:pointer;min-height:2.75rem;padding:.5rem 0;text-decoration:underline;text-underline-offset:.2em}:where(.sf-acc__row){display:flex;flex-wrap:wrap;gap:.75rem;margin:0 0 1rem}:where(.sf-acc strong){overflow-wrap:anywhere}" +
  ":where(.sf-acc table){width:100%}:where(.sf-acc th,.sf-acc td){text-align:left;padding:.5rem .75rem .5rem 0;vertical-align:top}:where(.sf-acc td:first-child){white-space:nowrap}</style>";

// ---------------------------------------------------------------------------------------------------------------------
// Changes

const field = (body: Record<string, unknown>, name: string): string => (typeof body[name] === "string" ? (body[name] as string) : "");
const askProblem = (a: Exclude<AskResult, { kind: "asked" }>): { text: string; status: number; extra: Record<string, string> } =>
  a.kind === "bad_email"
    ? { text: "Check the email address and try again.", status: 400, extra: {} }
    : a.kind === "slow_down"
      ? { text: "Too many codes were asked for from your connection. Try again later.", status: 429, extra: { "retry-after": String(a.retryAfterSeconds) } }
      : { text: "We cannot send codes just now. Try again later. You can still buy without an account, and track an order with its number and email address.", status: 503, extra: {} };

async function act(r: AccountRequest): Promise<Response> {
  const { request, env, deps = {} } = r;
  if (!fromOwnPage(request)) return draw(r, { title: "Sign in", state: "message", body: `${alert("Something went wrong. Open your account page and try again.")}<p><a href="/account">Your account</a></p>` }, 403);
  const body = await readBody(request, 8_192);
  if (!body.ok) return draw(r, signInView(alert("We could not read that. Try again.")), body.status);
  const what = field(body.value, "do");
  const s = await readSession(env, request, deps);

  if (what === "cancel") return go("/account", [clearCookie(request, "signin")]);
  if (what === "code") {
    const t = await tryCode(env, request, body.value["code"], deps);
    if (t.kind === "right" && t.purpose === "sign_in") return go("/account", await signIn(env, request, t.email, deps));
    if (t.kind === "right") {
      // The code for a new address only counts together with the account it was asked for.
      if (!s || s.id !== t.customerId) return go("/account", [clearCookie(request, "signin")]);
      const changed = await changeEmail(env, request, s, t.email, deps);
      if (changed !== "taken") {
        if (changed.notice) r.waitUntil(flushOutbox(env, { onlyId: changed.notice, ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}) }));
        return go("/account?done=email", changed.cookies);
      }
      return draw(r, await accountView(r, s, { said: alert(`${t.email} has an account of its own here. Sign in with that address and delete it first, then change this one.`) }), 409, [clearCookie(request, "signin")]);
    }
    const again = t.kind === "wrong" ? `That is not the code. You can try ${t.triesLeft === 1 ? "once more" : `${t.triesLeft} more times`}.` : t.kind === "slow_down" ? "Too many tries. Wait a few minutes and try again." : `That code no longer works. A code can be used once, within 10 minutes, and tried ${CODE_TRIES} times. Ask for a new one.`;
    const status = t.kind === "slow_down" ? 429 : 400;
    const extra: Record<string, string> = t.kind === "slow_down" ? { "retry-after": String(t.retryAfterSeconds) } : {};
    if (s) return draw(r, await accountView(r, s, { said: alert(again) }), status, [], extra);
    const waiting = t.kind === "gone" ? null : await pendingCode(env, request, deps);
    return draw(r, waiting ? codeView(waiting.email, alert(again)) : signInView(alert(again)), status, t.kind === "gone" ? [clearCookie(request, "signin")] : [], extra);
  }
  if (what === "ask") {
    if (s) return go("/account");
    const a = await askForCode(env, request, { email: body.value["email"], purpose: "sign_in" }, deps);
    if (a.kind === "asked") return go("/account?code", [a.cookie]);
    const p = askProblem(a);
    // The code this browser already has still works, so its form stays.
    const waiting = await pendingCode(env, request, deps);
    return draw(r, waiting?.purpose === "sign_in" ? codeView(waiting.email, alert(p.text)) : signInView(alert(p.text), field(body.value, "email").slice(0, 254)), p.status, [], p.extra);
  }

  // Everything below changes an account.
  if (!s) return go("/account");
  switch (what) {
    case "save":
      if (await saveDetails(env, s, body.value, r.base.brand.allowedCountries)) return go("/account?done=saved");
      return draw(r, await accountView(r, s, { said: alert("Nothing was saved. An address needs at least a street, a city and a country we deliver to.") }), 400);
    case "email": {
      const typed = field(body.value, "email").slice(0, 254);
      const again = async (text: string, status: number, extra = {}): Promise<Response> => draw(r, await accountView(r, s, { said: alert(text), email: typed }), status, [], extra);
      if (typed.trim().toLowerCase() === s.email) return await again("That is the address you have now.", 400);
      if (!isFresh(s, deps)) return await again("To keep your account safe, sign out and sign in again before you change your email address.", 403);
      const a = await askForCode(env, request, { email: typed, purpose: "change_email", customerId: s.id }, deps);
      if (a.kind === "asked") return go("/account", [a.cookie]);
      const p = askProblem(a);
      return await again(p.text, p.status, p.extra);
    }
    case "out":
    case "out_everywhere":
      await signOut(env, s, what === "out_everywhere");
      return go(`/account?done=${what === "out" ? "out" : "everywhere"}`, [clearCookie(request, "account"), clearCookie(request, "signin")]);
    case "delete":
      if (body.value["sure"] !== "yes") {
        return draw(r, {
          title: "Delete your account?",
          state: "message",
          body: `<p>This deletes your account and the name and address you saved. You cannot undo it. The store keeps your orders, because it has to keep its sales records.</p>${form("delete", `<input type="hidden" name="sure" value="yes">${button("Yes, delete my account")}`)}<p><a href="/account">No, keep it</a></p>`,
        });
      }
      await env.DB.batch(deleteAccountStatements(env, s.id));
      return go("/account?done=deleted", [clearCookie(request, "account"), clearCookie(request, "signin")]);
    default:
      return go("/account");
  }
}
