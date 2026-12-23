import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ACCOUNTS_KEY, accountsOn, isDevelopment, parseAccountSettings } from "./accounts-config.ts";
import { emailConfigured, oneLine, sendViaResend, textToHtml } from "./email.ts";
import { type RateRule, clientAddress, hitRateLimit } from "./storefront-ratelimit.ts";

// Customer accounts without passwords. A shopper types an email address, gets a six-digit code, and is signed in. docs/accounts.md has the whole
// picture, the threats and what is left.
//
//  - A code belongs to one address and to the browser that asked for it (a random cookie). So a code that was talked out of somebody is no use in
//    another browser, nobody can use up another person's tries, and nobody can be signed in to a stranger's account by a link or a form elsewhere.
//  - Only hashes are stored. The code's hash is mixed with the browser's cookie, which is not in the database, so six digits cannot be guessed from a copy.
//  - Every address gets the same answer and the same email, known or not. An account is made at the first sign-in.
//  - A code is sent once, at once, outside the queue of order emails, and inside a daily share of its own.
//  - Asking never takes a working code away: every browser has its own, and one that gets no new code keeps the one it has.

export const CODE_SECONDS = 600;
export const CODE_TRIES = 5;
const DAY = 86_400;
export const SESSION_SECONDS = 60 * DAY;
/** However often it is used, a session ends a year after the sign-in. */
export const SESSION_MAX_SECONDS = 365 * DAY;
/** How long a payment page stays open (services/checkout.ts; a test compares them). */
export const CHECKOUT_SECONDS = 3600;
/**
 * An order is written down when Stripe tells us, not when it was placed. So after a change of address the account also keeps orders of the old one that arrive a
 * little later: started before the change (the hour above), and an hour for the message from Stripe. Not longer: somebody else may use the old address by then.
 */
const LATE_ORDER_SECONDS = CHECKOUT_SECONDS + 3600;
/** Changing the email address needs a sign-in at most this old. */
const FRESH_SECONDS = DAY;

// Guessing: 8 codes a day for one address, 5 tries each, is 40 tries in a million.
const PER_ADDRESS: RateRule[] = [{ bucket: "signin-mail-h", limit: 4, windowSeconds: 3600 }, { bucket: "signin-mail-d", limit: 8, windowSeconds: DAY }];
// One connection can use up at most a third of the store's day.
const perVisitor = (dailyEmails: number): RateRule[] => [{ bucket: "signin-ip", limit: 5, windowSeconds: 600 }, { bucket: "signin-ip-d", limit: Math.max(1, Math.min(8, Math.floor(dailyEmails / 3))), windowSeconds: DAY }];
const TRIES_PER_VISITOR: RateRule = { bucket: "signin-try", limit: 30, windowSeconds: 600 };

export type CodePurpose = "sign_in" | "change_email";
export interface CustomerAddress {
  line1: string;
  line2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  phone: string;
}
export interface CustomerSession {
  id: string;
  email: string;
  name: string;
  address: CustomerAddress | null;
  tokenHash: string;
  signedInAt: number;
  expiresAt: number;
}
export interface AccountDeps {
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

const seconds = (deps: AccountDeps): number => Math.floor((deps.nowMs ?? Date.now()) / 1000);
const sqlTime = (sec: number): string => new Date(sec * 1000).toISOString().slice(0, 19).replace("T", " ");

// ---------------------------------------------------------------------------------------------------------------------
// Tokens, codes, cookies

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 256 random bits, safe in a cookie. */
function newToken(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** Six digits, each code as likely as the next. */
function newCode(): string {
  const box = new Uint32Array(1);
  do crypto.getRandomValues(box); while (box[0]! >= 4_294_000_000); // the largest multiple of a million below 2^32
  return String(box[0]! % 1_000_000).padStart(6, "0");
}

const codeHash = (browser: string, email: string, code: string): Promise<string> => sha256Hex(`${browser}|${email}|${code}`);

/** Looks at every character, so the time it takes says nothing about where two hashes differ. */
function sameText(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i % (b.length || 1));
  return diff === 0;
}

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** This computer, without https. A visitor of a store on the internet never has such an address. */
export function isLocalRequest(request: Request): boolean {
  const url = new URL(request.url);
  return url.protocol === "http:" && LOCAL.has(url.hostname);
}

export type CookieName = "account" | "signin";
// __Host-: only this exact host can set it, only over https, for the whole site. Some browsers refuse that on http://localhost, so there it has a plain name.
const cookieName = (request: Request, name: CookieName): string => (isLocalRequest(request) ? `sf_${name}` : `__Host-sf_${name}`);

export function setCookie(request: Request, name: CookieName, value: string, maxAge: number): string {
  return `${cookieName(request, name)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${isLocalRequest(request) ? "" : "; Secure"}`;
}
export const clearCookie = (request: Request, name: CookieName): string => setCookie(request, name, "", 0);

function readCookie(request: Request, name: CookieName): string | null {
  const wanted = `${cookieName(request, name)}=`;
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const p = part.trim();
    if (p.startsWith(wanted)) return TOKEN.test(p.slice(wanted.length)) ? p.slice(wanted.length) : null;
  }
  return null;
}

/** Lower case, plain ASCII, as orders are matched by SQLite's lower(). Null when it is not an address we can write to. */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const parsed = z.email().max(254).safeParse(raw.trim());
  // eslint-disable-next-line no-control-regex
  return parsed.success && /^[\x21-\x7e]+$/.test(parsed.data) ? parsed.data.toLowerCase() : null;
}

/** One home or office line has a whole /64 of IPv6 addresses, so that is what is counted. */
export function visitorNetwork(request: Request): string {
  const ip = clientAddress(request).toLowerCase();
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const all = tail === undefined ? left : [...left, ...Array.from({ length: Math.max(0, 8 - left.length - right.length) }, () => "0"), ...right];
  return all.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

// ---------------------------------------------------------------------------------------------------------------------
// Asking for a code

/**
 * Codes go to the terminal only when all three are true: the Worker is marked as development (`.dev.vars`, never in wrangler.jsonc), the visitor is on this
 * computer without https, and there is no email service to use. A real store is never reached at http://localhost, whatever its settings say.
 */
export const codeToTerminal = (env: Env, request: Request): boolean => isDevelopment(env) && isLocalRequest(request) && !emailConfigured(env);

export type AskResult =
  /** The same for every address: also when it had too many codes already and nothing was sent. */
  | { kind: "asked"; cookie: string }
  | { kind: "bad_email" }
  | { kind: "slow_down"; retryAfterSeconds: number }
  /** Nobody gets a code now: today's share is used up, or the email service refused. */
  | { kind: "not_now" };

export async function askForCode(env: Env, request: Request, input: { email: unknown; purpose: CodePurpose; customerId?: string }, deps: AccountDeps = {}): Promise<AskResult> {
  const email = normalizeEmail(input.email);
  if (!email) return { kind: "bad_email" };
  const now = seconds(deps);
  const brandId = getBrandId(env);
  const terminal = codeToTerminal(env, request);
  const share = await dailyShare(env, now);
  // Stops at the first rule that refuses, so a refused request does not count for the day.
  for (const rule of perVisitor(share.cap).slice(0, terminal ? 1 : 2)) {
    const r = await hitRateLimit(env, rule, visitorNetwork(request), now * 1000);
    if (!r.allowed) return { kind: "slow_down", retryAfterSeconds: r.retryAfterSeconds };
  }
  // Before anything that depends on the address: when the store has nothing left, everybody hears the same.
  if (!terminal && (!emailConfigured(env) || share.used >= share.cap)) return { kind: "not_now" };
  let send = true;
  const mailbox = email.replace(/\+[^@]*@/, "@"); // name+1@ and name+2@ are one inbox
  for (const rule of PER_ADDRESS) {
    send = (await hitRateLimit(env, rule, mailbox, now * 1000)).allowed;
    if (!send) break;
  }

  // The browser keeps its cookie from one request to the next, so the answer looks the same whether a new code went out or not.
  const held = readCookie(request, "signin");
  const heldHash = held && (await sha256Hex(held));
  const row = heldHash ? await env.DB.prepare("SELECT purpose, email, customer_id, code_hash, tries, expires_at FROM customer_codes WHERE browser_hash = ? AND brand_id = ?").bind(heldHash, brandId).first<{ purpose: string; email: string; customer_id: string | null; code_hash: string | null; tries: number; expires_at: number }>() : null;
  const browser = held && row ? held : newToken();
  const code = newCode();
  if (send && terminal) console.log(`\n  Sign-in code for ${email}: ${code}\n  (Shown here because this store runs on your computer and has no email service.)\n`);
  // Sent first and written down after: when it cannot be sent, the code this browser had still works.
  if (send && !terminal && (!(await takeEmail(env, now, share.cap)) || !(await sendCode(env, email, code, input.purpose, deps)))) return { kind: "not_now" };
  const works = row !== null && row.code_hash !== null && row.expires_at > now && row.tries < CODE_TRIES && row.email === email && row.purpose === input.purpose && row.customer_id === (input.customerId ?? null);
  if (send || !works) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM customer_codes WHERE brand_id = ? AND expires_at <= ?").bind(brandId, now),
      env.DB.prepare("INSERT OR REPLACE INTO customer_codes (browser_hash, brand_id, purpose, email, customer_id, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(
        await sha256Hex(browser), brandId, input.purpose, email, input.customerId ?? null, send ? await codeHash(browser, email, code) : null, now, now + CODE_SECONDS,
      ),
    ]);
  }
  return { kind: "asked", cookie: setCookie(request, "signin", browser, CODE_SECONDS) };
}

/** How many sign-in emails the store may send today, and how many it did. The day is UTC, like the provider's. */
async function dailyShare(env: Env, now: number): Promise<{ cap: number; used: number }> {
  const row = await env.DB.prepare("SELECT (SELECT value_json FROM content_blocks WHERE brand_id = ?1 AND key = ?2) AS setting, (SELECT json_extract(value, '$.n') FROM addon_state WHERE brand_id = ?1 AND addon_id = 'core' AND key = 'sign_in_sent' AND json_extract(value, '$.day') = ?3) AS used")
    .bind(getBrandId(env), ACCOUNTS_KEY, sqlTime(now).slice(0, 10))
    .first<{ setting: string | null; used: number | null }>();
  return { cap: parseAccountSettings(row?.setting).dailyEmails, used: row?.used ?? 0 };
}

/** Takes one from today's share. Counted before it is sent, in one statement, so a rush cannot go over it. */
async function takeEmail(env: Env, now: number, cap: number): Promise<boolean> {
  const brandId = getBrandId(env);
  const taken = await env.DB.prepare(
    "INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (?1, 'core', 'sign_in_sent', json_object('day', ?2, 'n', 1)) ON CONFLICT (brand_id, addon_id, key) DO UPDATE SET updated_at = datetime('now'), " +
      "value = json_object('day', ?2, 'n', 1 + CASE WHEN json_extract(addon_state.value, '$.day') = ?2 THEN json_extract(addon_state.value, '$.n') ELSE 0 END) " +
      "WHERE json_extract(addon_state.value, '$.day') <> ?2 OR json_extract(addon_state.value, '$.n') < ?3 RETURNING value",
  )
    .bind(brandId, sqlTime(now).slice(0, 10), cap)
    .first();
  return taken !== null;
}

/** False only when the provider clearly did not take it. After an unclear answer it may arrive, so the shopper is asked for the code as usual. */
async function sendCode(env: Env, to: string, code: string, purpose: CodePurpose, deps: AccountDeps): Promise<boolean> {
  const text = (store: string): string =>
    `${code}\n\nThis is your code ${purpose === "sign_in" ? `to sign in to ${store}` : `to use this address for your account at ${store}`}. Type it on the page where you asked for it. It works for 10 minutes.\n\n` +
    `Never give this code to anyone. If you did not ask for it, ignore this email: nobody can get in without the code.\n\n${store}`;
  const brand = await env.DB.prepare("SELECT name, support_email FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ name: string; support_email: string }>();
  const store = oneLine(brand?.name ?? "the store");
  const body = text(store);
  const result = await sendViaResend(env, { to, subject: `Your code for ${store}`.slice(0, 200), text: body, html: textToHtml(body), replyTo: brand?.support_email || null, idempotencyKey: `sig_${crypto.randomUUID()}`, tags: [{ name: "kind", value: "sign_in" }] }, deps.fetchImpl ?? fetch);
  if (!result.ok) console.error("accounts: a code could not be sent:", result.error); // no address and no code in the log
  return result.ok || (result.retry && !result.wait);
}

/** The code this browser is waiting for, to draw its form. */
export async function pendingCode(env: Env, request: Request, deps: AccountDeps = {}): Promise<{ email: string; purpose: CodePurpose; customerId: string | null } | null> {
  const browser = readCookie(request, "signin");
  if (!browser) return null;
  const row = await env.DB.prepare("SELECT email, purpose, customer_id FROM customer_codes WHERE browser_hash = ? AND brand_id = ? AND expires_at > ? AND tries < ?")
    .bind(await sha256Hex(browser), getBrandId(env), seconds(deps), CODE_TRIES)
    .first<{ email: string; purpose: CodePurpose; customer_id: string | null }>();
  return row ? { email: row.email, purpose: row.purpose, customerId: row.customer_id } : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Using a code

export type TryResult =
  | { kind: "right"; purpose: CodePurpose; email: string; customerId: string | null }
  | { kind: "wrong"; triesLeft: number }
  /** Too old, used, tried too often, or asked for in another browser. */
  | { kind: "gone" }
  | { kind: "slow_down"; retryAfterSeconds: number };

export async function tryCode(env: Env, request: Request, typed: unknown, deps: AccountDeps = {}): Promise<TryResult> {
  const now = seconds(deps);
  const limit = await hitRateLimit(env, TRIES_PER_VISITOR, visitorNetwork(request), now * 1000);
  if (!limit.allowed) return { kind: "slow_down", retryAfterSeconds: limit.retryAfterSeconds };
  const browser = readCookie(request, "signin");
  if (!browser) return { kind: "gone" };
  const browserHash = await sha256Hex(browser);
  // The try is counted before the code is looked at, in one statement: a hundred at once are still five.
  const row = await env.DB.prepare("UPDATE customer_codes SET tries = tries + 1 WHERE browser_hash = ? AND brand_id = ? AND expires_at > ? AND tries < ? RETURNING purpose, email, customer_id, code_hash, tries")
    .bind(browserHash, getBrandId(env), now, CODE_TRIES)
    .first<{ purpose: CodePurpose; email: string; customer_id: string | null; code_hash: string | null; tries: number }>();
  if (!row) return { kind: "gone" };
  const code = typeof typed === "string" ? typed.replace(/[\s-]/g, "").slice(0, 20) : "";
  const right = sameText(await codeHash(browser, row.email, code), row.code_hash ?? "");
  if (!right) return row.tries >= CODE_TRIES ? { kind: "gone" } : { kind: "wrong", triesLeft: CODE_TRIES - row.tries };
  // Used once: whoever deletes it has it.
  const mine = await env.DB.prepare("DELETE FROM customer_codes WHERE browser_hash = ? RETURNING email").bind(browserHash).first();
  return mine ? { kind: "right", purpose: row.purpose, email: row.email, customerId: row.customer_id } : { kind: "gone" };
}

const sessionInsert = (env: Env, tokenHash: string, email: string, now: number): D1PreparedStatement =>
  env.DB.prepare("INSERT INTO customer_sessions (token_hash, brand_id, customer_id, created_at, expires_at) SELECT ?1, ?2, id, ?3, ?4 FROM customer_accounts WHERE brand_id = ?2 AND email = ?5").bind(tokenHash, getBrandId(env), now, now + SESSION_SECONDS, email);

/** After a right code. The browser always gets a new key and its old one stops working, so a key that was planted or seen before the sign-in opens nothing. Returns the cookies. */
export async function signIn(env: Env, request: Request, email: string, deps: AccountDeps = {}): Promise<string[]> {
  const now = seconds(deps);
  const brandId = getBrandId(env);
  const token = newToken();
  const old = readCookie(request, "account");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO customer_accounts (id, brand_id, email, created_at, last_sign_in_at) VALUES (?1, ?2, ?3, ?4, ?4) ON CONFLICT (brand_id, email) DO UPDATE SET last_sign_in_at = excluded.last_sign_in_at").bind(`cus_${crypto.randomUUID()}`, brandId, email, sqlTime(now)),
    env.DB.prepare("DELETE FROM customer_sessions WHERE brand_id = ? AND (expires_at <= ? OR token_hash = ?)").bind(brandId, now, old ? await sha256Hex(old) : ""),
    sessionInsert(env, await sha256Hex(token), email, now),
  ]);
  return [setCookie(request, "account", token, SESSION_SECONDS), clearCookie(request, "signin")];
}

// ---------------------------------------------------------------------------------------------------------------------
// Who is this?

/** The signed-in customer, or null. No cookie, no query: visitors without an account cost nothing. */
export async function readSession(env: Env, request: Request, deps: AccountDeps = {}): Promise<CustomerSession | null> {
  const token = readCookie(request, "account");
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    "SELECT c.id, c.email, c.name, c.address_json, s.created_at, s.expires_at, (SELECT value_json FROM content_blocks WHERE brand_id = s.brand_id AND key = ?4) AS setting " +
      "FROM customer_sessions s JOIN customer_accounts c ON c.id = s.customer_id AND c.brand_id = s.brand_id WHERE s.token_hash = ?1 AND s.brand_id = ?2 AND s.expires_at > ?3",
  )
    .bind(tokenHash, getBrandId(env), seconds(deps), ACCOUNTS_KEY)
    .first<{ id: string; email: string; name: string; address_json: string | null; created_at: number; expires_at: number; setting: string | null }>();
  if (!row || !accountsOn(env, row.setting)) return null;
  return { id: row.id, email: row.email, name: row.name, address: parseAddress(row.address_json), tokenHash, signedInAt: row.created_at, expiresAt: row.expires_at };
}

/**
 * For other parts of the engine: the account behind this request and its proven email address, or null (nobody signed in, accounts are off, or the
 * database did not answer). Never throws and never says why. Only for the store's own requests: check that a change comes from the store's own pages too.
 */
export async function customerFromRequest(env: Env, request: Request): Promise<{ id: string; email: string } | null> {
  const s = await checkoutCustomer(env, request);
  return s && { id: s.id, email: s.email };
}

/** The same, with what the payment form can be filled in with. */
export async function checkoutCustomer(env: Env, request: Request): Promise<Pick<CustomerSession, "id" | "email" | "name" | "address"> | null> {
  try {
    return await readSession(env, request);
  } catch (err) {
    console.error("accounts: could not read the session", err instanceof Error ? err.message : "unknown error");
    return null;
  }
}

/** Sixty days from the last visit to the account page. Written at most once a day. Returns the renewed cookie, or null when it is recent enough. */
export async function keepSession(env: Env, request: Request, s: CustomerSession, deps: AccountDeps = {}): Promise<string | null> {
  const until = Math.min(seconds(deps) + SESSION_SECONDS, s.signedInAt + SESSION_MAX_SECONDS);
  const token = readCookie(request, "account");
  if (!token || until - s.expiresAt < DAY) return null;
  await env.DB.prepare("UPDATE customer_sessions SET expires_at = ? WHERE token_hash = ?").bind(until, s.tokenHash).run();
  return setCookie(request, "account", token, until - seconds(deps));
}

export async function signOut(env: Env, s: CustomerSession, everywhere: boolean): Promise<void> {
  if (everywhere) await env.DB.prepare("DELETE FROM customer_sessions WHERE brand_id = ? AND customer_id = ?").bind(getBrandId(env), s.id).run();
  else await env.DB.prepare("DELETE FROM customer_sessions WHERE token_hash = ?").bind(s.tokenHash).run();
}

/** Every hour, also when accounts are off: what is over is deleted, and so are notices that are done, because they hold an address. One batch. Never throws. */
export async function clearOldAccountData(env: Env, deps: AccountDeps = {}): Promise<void> {
  const brandId = getBrandId(env);
  const now = seconds(deps);
  try {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM customer_codes WHERE brand_id = ? AND expires_at <= ?").bind(brandId, now),
      env.DB.prepare("DELETE FROM customer_sessions WHERE brand_id = ? AND expires_at <= ?").bind(brandId, now),
      env.DB.prepare("DELETE FROM email_outbox WHERE brand_id = ? AND kind = 'account_email_changed' AND status <> 'queued' AND created_at < ?").bind(brandId, sqlTime(now - DAY)),
    ]);
  } catch (err) {
    console.error("accounts: clearing old data failed", err instanceof Error ? err.message : "unknown error");
  }
}

/** The account, its sessions and its codes. Orders stay: the store has to keep them. */
export function deleteAccountStatements(env: Env, id: string): D1PreparedStatement[] {
  const brandId = getBrandId(env);
  return [
    env.DB.prepare("DELETE FROM customer_codes WHERE brand_id = ?1 AND (customer_id = ?2 OR email = (SELECT email FROM customer_accounts WHERE id = ?2 AND brand_id = ?1))").bind(brandId, id),
    // The notice about an earlier change holds an address. One that still waits goes out first: it may be the only thing the real owner hears.
    env.DB.prepare("DELETE FROM email_outbox WHERE brand_id = ? AND kind = 'account_email_changed' AND ref = ? AND status <> 'queued'").bind(brandId, id),
    env.DB.prepare("DELETE FROM customer_sessions WHERE brand_id = ? AND customer_id = ?").bind(brandId, id),
    env.DB.prepare("DELETE FROM customer_former_emails WHERE brand_id = ? AND customer_id = ?").bind(brandId, id),
    env.DB.prepare("DELETE FROM customer_accounts WHERE brand_id = ? AND id = ?").bind(brandId, id),
  ];
}

// ---------------------------------------------------------------------------------------------------------------------
// Details

const Line = (max: number) => z.string().max(max * 4).transform((s) => oneLine(s).slice(0, max)).default("");
const Details = z.object({ name: Line(80), line1: Line(120), line2: Line(120), city: Line(80), state: Line(80), postal_code: Line(20), country: Line(2), phone: Line(30) });

/** Name and delivery address. An empty address removes the saved one. False: the address is not complete, or we do not deliver to that country. */
export async function saveDetails(env: Env, s: CustomerSession, raw: Record<string, unknown>, countries: readonly string[]): Promise<boolean> {
  const parsed = Details.safeParse(raw);
  if (!parsed.success) return false;
  const d = parsed.data;
  const any = [d.line1, d.line2, d.city, d.state, d.postal_code, d.phone].some(Boolean);
  if (any && (!d.line1 || !d.city || !countries.includes(d.country))) return false;
  const address: CustomerAddress | null = any ? { line1: d.line1, line2: d.line2, city: d.city, state: d.state, postalCode: d.postal_code, country: d.country, phone: d.phone } : null;
  await env.DB.prepare("UPDATE customer_accounts SET name = ?, address_json = ? WHERE brand_id = ? AND id = ?").bind(d.name, address && JSON.stringify(address), getBrandId(env), s.id).run();
  return true;
}

function parseAddress(json: string | null): CustomerAddress | null {
  try {
    const a = json ? (JSON.parse(json) as CustomerAddress) : null;
    return a && typeof a.line1 === "string" && typeof a.country === "string" ? a : null;
  } catch {
    return null;
  }
}

export const isFresh = (s: CustomerSession, deps: AccountDeps = {}): boolean => seconds(deps) - s.signedInAt <= FRESH_SECONDS;

/**
 * After the code that went to the new address was typed in the account's own browser. The account keeps the orders of the old address up to about now. Other
 * devices are signed out, this one gets a new key, and the old address is told: that email is queued in the same batch, like an order's, so it is tried again and does
 * not depend on the share for codes. `notice` is its id in the queue, to send it at once.
 */
export async function changeEmail(env: Env, request: Request, s: CustomerSession, email: string, deps: AccountDeps = {}): Promise<{ cookies: string[]; notice: string | null } | "taken"> {
  const now = seconds(deps);
  const brandId = getBrandId(env);
  const other = await env.DB.prepare("SELECT 1 AS yes FROM customer_accounts WHERE brand_id = ? AND email = ? AND id <> ?").bind(brandId, email, s.id).first();
  if (other) return "taken";
  const token = newToken();
  const notice = emailConfigured(env) ? `eml_${crypto.randomUUID()}` : null;
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO customer_former_emails (brand_id, customer_id, email, until_at) VALUES (?, ?, ?, ?) ON CONFLICT (brand_id, customer_id, email) DO UPDATE SET until_at = excluded.until_at").bind(brandId, s.id, s.email, sqlTime(now + LATE_ORDER_SECONDS)),
      env.DB.prepare("UPDATE customer_accounts SET email = ? WHERE brand_id = ? AND id = ?").bind(email, brandId, s.id),
      env.DB.prepare("DELETE FROM customer_sessions WHERE brand_id = ? AND customer_id = ?").bind(brandId, s.id),
      sessionInsert(env, await sha256Hex(token), email, now),
      ...(notice ? [env.DB.prepare("INSERT INTO email_outbox (id, brand_id, kind, ref, to_email) VALUES (?, ?, 'account_email_changed', ?, ?)").bind(notice, brandId, s.id, s.email)] : []),
    ]);
  } catch (err) {
    // Somebody signed in with that address in the same moment: the unique address stops the whole batch.
    if (/UNIQUE/i.test(String(err))) return "taken";
    throw err;
  }
  return { cookies: [setCookie(request, "account", token, SESSION_SECONDS), clearCookie(request, "signin")], notice };
}

// ---------------------------------------------------------------------------------------------------------------------
// Orders of the account: everything placed with its address, and with an address it had before until that changed

export interface AccountOrder {
  number: number;
  created_at: string;
  currency: string;
  total_minor: number;
  payment_status: string;
  fulfillment_status: string;
  public_token: string | null;
}
export const ORDERS_ON_PAGE = 20;

/** UNION ALL, CROSS JOIN and the two pluses keep SQLite on the index of email addresses: without them it walks through every order of the store. A test looks at the plan. */
export const ACCOUNT_ORDERS_SQL =
  "SELECT number, created_at, currency, total_minor, payment_status, fulfillment_status, public_token FROM orders WHERE brand_id = ?1 AND number < ?4 AND number IN (" +
  "SELECT number FROM orders WHERE brand_id = ?1 AND lower(customer_email) = ?2 " +
  "UNION ALL SELECT o.number FROM customer_former_emails f CROSS JOIN orders o ON o.brand_id = f.brand_id AND lower(o.customer_email) = +f.email AND +o.created_at <= f.until_at WHERE f.brand_id = ?1 AND f.customer_id = ?3" +
  `) ORDER BY number DESC LIMIT ${ORDERS_ON_PAGE + 1}`;

export async function accountOrders(env: Env, s: Pick<CustomerSession, "id" | "email">, before: number | null): Promise<{ orders: AccountOrder[]; next: number | null }> {
  const rows = (
    await env.DB.prepare(ACCOUNT_ORDERS_SQL)
      .bind(getBrandId(env), s.email, s.id, before ?? Number.MAX_SAFE_INTEGER)
      .all<AccountOrder>()
  ).results;
  const orders = rows.slice(0, ORDERS_ON_PAGE);
  return { orders, next: rows.length > ORDERS_ON_PAGE ? orders[orders.length - 1]!.number : null };
}
