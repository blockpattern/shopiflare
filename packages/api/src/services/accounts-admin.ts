import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { ACCOUNTS_KEY, MAX_SIGN_IN_EMAILS_A_DAY, isDevelopment, missingForAccounts, parseAccountSettings } from "./accounts-config.ts";
import { deleteAccountStatements } from "./accounts.ts";
import { Actor, auditStatement, bumpVersionStatement, likeEscape, notFound } from "./audit.ts";
import { DEFAULT_DAILY_LIMIT } from "../addons/emails.ts";
import { emailConfigured } from "./email-config.ts";

// Customer accounts in the admin: the switch, who has one, sign them out, delete one. The activity log gets the account's id and never the address:
// it is kept for good, and somebody who asked to be deleted must not live on in it.

export interface AccountView {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  lastSignInAt: string | null;
  /** Browsers that are signed in now. */
  sessions: number;
  formerEmails: string[];
}
interface Row {
  _rowid: number;
  id: string;
  email: string;
  name: string;
  created_at: string;
  last_sign_in_at: string | null;
  sessions: number;
  former: string;
}
const COLUMNS =
  "a.rowid AS _rowid, a.id, a.email, a.name, a.created_at, a.last_sign_in_at, " +
  "(SELECT COUNT(*) FROM customer_sessions s WHERE s.brand_id = a.brand_id AND s.customer_id = a.id AND s.expires_at > unixepoch()) AS sessions, " +
  "(SELECT json_group_array(f.email) FROM customer_former_emails f WHERE f.brand_id = a.brand_id AND f.customer_id = a.id) AS former";
const view = (r: Row): AccountView => ({ id: r.id, email: r.email, name: r.name, createdAt: r.created_at, lastSignInAt: r.last_sign_in_at, sessions: r.sessions, formerEmails: JSON.parse(r.former) as string[] });

/** Accounts of these addresses (lower case), in one query. */
export async function accountsByEmail(env: Env, emails: readonly string[]): Promise<Map<string, AccountView>> {
  if (!emails.length) return new Map();
  const rows = (await env.DB.prepare(`SELECT ${COLUMNS} FROM customer_accounts a WHERE a.brand_id = ? AND a.email IN (SELECT value FROM json_each(?))`).bind(getBrandId(env), JSON.stringify(emails)).all<Row>()).results;
  return new Map(rows.map((r) => [r.email, view(r)]));
}

const ListInput = z.object({ q: z.string().trim().max(120).optional(), cursor: z.number().int().positive().optional(), limit: z.number().int().min(1).max(100).default(50) });

/** Newest first, with the number of orders placed with the address they have now. */
export async function listAccounts(env: Env, rawInput: unknown): Promise<{ accounts: (AccountView & { orderCount: number })[]; nextCursor: number | null }> {
  const input = ListInput.parse(rawInput ?? {});
  const where = ["a.brand_id = ?"];
  const params: (string | number)[] = [getBrandId(env)];
  if (input.cursor !== undefined) (where.push("a.rowid < ?"), params.push(input.cursor));
  if (input.q) {
    where.push("(a.email LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\')");
    params.push(`${likeEscape(input.q.toLowerCase())}%`, `%${likeEscape(input.q)}%`);
  }
  const rows = (
    await env.DB.prepare(`SELECT ${COLUMNS}, (SELECT COUNT(*) FROM orders o WHERE o.brand_id = a.brand_id AND lower(o.customer_email) = +a.email) AS orders FROM customer_accounts a WHERE ${where.join(" AND ")} ORDER BY a.rowid DESC LIMIT ?`)
      .bind(...params, input.limit + 1)
      .all<Row & { orders: number }>()
  ).results;
  const page = rows.slice(0, input.limit);
  return { accounts: page.map((r) => ({ ...view(r), orderCount: r.orders })), nextCursor: rows.length > input.limit ? page[page.length - 1]!._rowid : null };
}

const One = z.object({ actor: Actor, id: z.string().min(1).max(120) }).strict();

async function mustExist(env: Env, id: string): Promise<void> {
  if (!(await env.DB.prepare("SELECT 1 AS yes FROM customer_accounts WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id).first())) throw notFound("account");
}

/** Every browser. They can sign in again with a new code. */
export async function signOutAccount(env: Env, rawInput: unknown): Promise<{ ok: true }> {
  const { actor, id } = One.parse(rawInput);
  await mustExist(env, id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM customer_sessions WHERE brand_id = ? AND customer_id = ?").bind(getBrandId(env), id),
    auditStatement(env, actor, "customer.sign_out", "customer_accounts", id, {}),
  ]);
  return { ok: true };
}

/** The account only. Orders stay, and the same person can make a new account at any time. */
export async function deleteAccount(env: Env, rawInput: unknown): Promise<{ ok: true }> {
  const { actor, id } = One.parse(rawInput);
  await mustExist(env, id);
  await env.DB.batch([...deleteAccountStatements(env, id), auditStatement(env, actor, "customer.delete_account", "customer_accounts", id, {})]);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------------
// The switch

export async function accountSettings(env: Env) {
  const brandId = getBrandId(env);
  const [setting, sent, count, addons] = await env.DB.batch([
    env.DB.prepare("SELECT value_json AS v FROM content_blocks WHERE brand_id = ? AND key = ?").bind(brandId, ACCOUNTS_KEY),
    env.DB.prepare("SELECT value AS v FROM addon_state WHERE brand_id = ? AND addon_id = 'core' AND key = 'sign_in_sent'").bind(brandId),
    env.DB.prepare("SELECT COUNT(*) AS v FROM customer_accounts WHERE brand_id = ?").bind(brandId),
    env.DB.prepare("SELECT CAST(value AS INTEGER) AS v FROM addon_state WHERE brand_id = ? AND addon_id = 'core' AND key = 'email_daily_limit'").bind(brandId),
  ]);
  const first = <T>(r: D1Result<unknown> | undefined): T | undefined => (r?.results[0] as { v: T } | undefined)?.v;
  const s = parseAccountSettings(first<string>(setting));
  const day = JSON.parse(first<string>(sent) ?? "null") as { day: string; n: number } | null;
  const missing = missingForAccounts(env);
  return {
    accounts: {
      ...s,
      /** What has to be set before accounts can be turned on, and while they are on before they work. */
      missing,
      /** Codes are printed in the terminal: this store runs on somebody's computer and has no email service. */
      terminal: isDevelopment(env) && !emailConfigured(env),
      sentToday: day?.day === new Date().toISOString().slice(0, 10) ? day.n : 0,
      maxDailyEmails: MAX_SIGN_IN_EMAILS_A_DAY,
      /** Above this, codes use emails that orders need. Null: the owner gave add-ons more than the free plan has, so this store has a bigger plan. */
      safeDailyEmails: (first<number>(addons) ?? DEFAULT_DAILY_LIMIT) > DEFAULT_DAILY_LIMIT ? null : DEFAULT_DAILY_LIMIT,
      count: first<number>(count) ?? 0,
    },
  };
}

const SettingsInput = z.object({ actor: Actor, enabled: z.boolean(), dailyEmails: z.number().int().min(1).max(MAX_SIGN_IN_EMAILS_A_DAY).optional() }).strict();

/** Turning it off hides everything and keeps the accounts. */
export async function updateAccountSettings(env: Env, rawInput: unknown) {
  const input = SettingsInput.parse(rawInput);
  const { accounts: before } = await accountSettings(env);
  if (input.enabled && !before.enabled && before.missing.length) {
    throw new ServiceError("email_not_configured", `customers sign in with a code by email, and this store cannot send email yet: ${before.missing.join(" and ")} ${before.missing.length > 1 ? "are" : "is"} missing`, 409, { missing: before.missing });
  }
  const after = { enabled: input.enabled, dailyEmails: input.dailyEmails ?? before.dailyEmails };
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO content_blocks (brand_id, key, value_json, updated_at, updated_by) VALUES (?, ?, ?, datetime('now'), ?) ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    ).bind(getBrandId(env), ACCOUNTS_KEY, JSON.stringify(after), input.actor),
    auditStatement(env, input.actor, "settings.accounts", "settings", "accounts", { before: { enabled: before.enabled, dailyEmails: before.dailyEmails }, after }),
    bumpVersionStatement(env), // the link in the header
  ]);
  return await accountSettings(env);
}
