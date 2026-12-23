import { getBrandId } from "@shopiflare/shared";
import type { Addon, AddonEmail } from "../addon.ts";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { auditStatement } from "../services/audit.ts";
import { ACCOUNTS_KEY, SIGN_IN_EMAILS_A_DAY, parseAccountSettings } from "../services/accounts-config.ts";
import { emailConfigured } from "../services/email-config.ts";
import { oneLine, textToHtml } from "../services/email.ts";
import { runtime, type HostDeps } from "./runtime.ts";
import { setStateStatement } from "./state.ts";

// Emails from add-ons. They wait in the same `email_outbox` as the store's own (kind `addon:<id>`) but are sent here, after the store's own and
// inside a daily limit, so a newsletter can never use up the sending allowance that order confirmations need. On Resend's free plan (100 a day): 70 here and
// 15 contact notices (services/email.ts) leave 15 for orders. With customer accounts on, sign-in codes come out of the 70 (20 a day, or what the owner set; services/accounts.ts).
//
// Checked 2026-12-23 (https://resend.com/docs/api-reference/emails/send-batch-emails): POST /emails/batch takes an array of up to 100 emails with
// `from`, `to`, `subject`, `html`, `text`, `reply_to`, `headers`, `tags`; `Idempotency-Key` up to 256 characters, kept 24 hours; the answer is
// `{ data: [{ id }] }` in the same order. One bad email refuses the whole call, so a refused group is tried again in smaller groups.
// List-Unsubscribe and List-Unsubscribe-Post are RFC 8058: mail apps show their own unsubscribe button and POST to the address.

export const RESEND_BATCH_ENDPOINT = "https://api.resend.com/emails/batch";
export const DEFAULT_DAILY_LIMIT = 70;
export const MAX_DAILY_LIMIT = 2_000;
/** While customer accounts are on, their codes come out of the free plan's 70. A limit above 70 means a bigger plan, and stays as it is. */
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/;
const CORE = "core";

/** How a `consent` email is known in the outbox: its key starts with this word. No column, so no migration. */
const CONSENT = "consent:";
/** One in this many of the day's emails may be a `consent` email. */
const CONSENT_SHARE = 4;
const IS_CONSENT = `substr(COALESCE(dedupe_key, ''), length(kind) + 2, ${CONSENT.length}) = '${CONSENT}'`;

/** The `dedupe_key` of a queued email in `email_outbox`, for an add-on that wants to know what became of it. */
export const addonEmailKey = (input: { addonId: string; key: string; consent?: boolean }): string => `addon:${input.addonId}:${input.consent ? CONSENT : ""}${input.key}`;

/**
 * Queues one email. `ref` is whatever the add-on's `emails.render` needs to write it. `key` makes it happen at most once, ever.
 * `consent`: this email only asks the person to confirm that they want emails. It is the one kind that also reaches somebody who unsubscribed, because it is
 * their only way back. Never for anything else, never without a request, and the add-on limits how often. They stay on the list until they say yes.
 * Strangers can cause these, so an add-on gets a quarter of the daily limit for them (at least 1) in any 24 hours: past it nothing is queued. One that waited a day is dropped.
 */
export function queueAddonEmail(env: Env, input: { addonId: string; ref: string; to: string; key: string; consent?: boolean }): D1PreparedStatement {
  if (!input.consent && input.key.startsWith(CONSENT)) throw new Error(`the key of an email cannot start with "${CONSENT}"`);
  const room = input.consent
    ? ` WHERE (SELECT COUNT(*) FROM email_outbox WHERE brand_id = ?1 AND kind = ?3 AND created_at > datetime('now', '-1 day') AND ${IS_CONSENT}) < MAX(1, ${LIMIT} / ${CONSENT_SHARE})`
    : " WHERE true";
  return env.DB.prepare(`INSERT INTO email_outbox (id, brand_id, kind, ref, dedupe_key, to_email) SELECT ?2, ?1, ?3, ?4, ?5, ?6${room} ON CONFLICT (dedupe_key) DO NOTHING`).bind(
    getBrandId(env), `eml_${crypto.randomUUID()}`, `addon:${input.addonId}`, input.ref, addonEmailKey(input), input.to.trim().toLowerCase(),
  );
}

export async function emailAllowance(env: Env, nowMs = Date.now()): Promise<{ configured: boolean; dailyLimit: number; sentToday: number; /** How many `consent` emails one add-on may queue in 24 hours. */ consentADay: number }> {
  const day = new Date(nowMs).toISOString().slice(0, 10);
  // One query for both, because an add-on's hour has few to spend.
  const rows = (await env.DB.prepare("SELECT key, value FROM addon_state WHERE brand_id = ?1 AND addon_id = ?2 AND key IN ('email_daily_limit', 'email_sent') UNION ALL SELECT key, value_json FROM content_blocks WHERE brand_id = ?1 AND key = ?3").bind(getBrandId(env), CORE, ACCOUNTS_KEY).all<{ key: string; value: string }>()).results;
  const read = (k: string): any => { const r = rows.find((x) => x.key === k); return r ? JSON.parse(r.value) : null; };
  const sent = read("email_sent") as { day: string; n: number } | null;
  const saved = (read("email_daily_limit") as number | null) ?? DEFAULT_DAILY_LIMIT;
  const codes = parseAccountSettings(rows.find((x) => x.key === ACCOUNTS_KEY)?.value);
  const dailyLimit = saved <= DEFAULT_DAILY_LIMIT && codes.enabled ? Math.min(saved, Math.max(0, DEFAULT_DAILY_LIMIT - codes.dailyEmails)) : saved;
  return { configured: emailConfigured(env), dailyLimit, sentToday: sent?.day === day ? sent.n : 0, consentADay: Math.max(1, Math.floor(dailyLimit / CONSENT_SHARE)) };
}

export async function setEmailDailyLimit(env: Env, input: { actor: string; dailyLimit: unknown }): Promise<{ dailyLimit: number }> {
  const n = input.dailyLimit;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > MAX_DAILY_LIMIT) throw new ServiceError("invalid_input", `the daily limit is a whole number from 0 to ${MAX_DAILY_LIMIT}`, 400);
  await env.DB.batch([setStateStatement(env, CORE, "email_daily_limit", n), auditStatement(env, input.actor, "addon.email_limit", "settings", null, { dailyLimit: n })]);
  return { dailyLimit: n };
}

// ---- people who asked not to be written to

/** The date is the last time they said it, so an add-on can tell whether it was after its own email. */
export async function optOut(env: Env, email: string, source: string): Promise<void> {
  await env.DB.prepare("INSERT INTO email_optouts (brand_id, email, source) VALUES (?, ?, ?) ON CONFLICT (brand_id, email) DO UPDATE SET created_at = excluded.created_at").bind(getBrandId(env), email.trim().toLowerCase(), source.slice(0, 60)).run();
}

export async function isOptedOut(env: Env, email: string): Promise<boolean> {
  return (await env.DB.prepare("SELECT 1 AS yes FROM email_optouts WHERE brand_id = ? AND email = ?").bind(getBrandId(env), email.trim().toLowerCase()).first()) !== null;
}

/** When the person asked for it: they told the owner, or confirmed it from their own inbox. Typing an address into the sign-up form does not do this: anybody can type it. */
export async function removeOptOut(env: Env, input: { actor: string; email: string }): Promise<void> {
  await env.DB.batch(removeOptOutStatements(env, input));
}
/** The same as statements, for the batch that also writes down why: both happen or neither. */
export function removeOptOutStatements(env: Env, input: { actor: string; email: string }): D1PreparedStatement[] {
  return [
    env.DB.prepare("DELETE FROM email_optouts WHERE brand_id = ? AND email = ?").bind(getBrandId(env), input.email.trim().toLowerCase()),
    auditStatement(env, input.actor, "addon.email_optout_removed", "email_optouts", null, {}),
  ];
}

// ---- sending
//
// A group is written down (status `sending`, its name in `send_group`) and counted before the provider is asked, in one transaction. The name is the
// Idempotency-Key. When the answer is lost, exactly the same group is asked again under the same name, so nobody gets the email twice; the provider
// then answers with the first result, or with "invalid_idempotent_request" when the text changed in between, which also means it was sent.

interface Row {
  id: string;
  ref: string;
  to_email: string;
}
interface Group {
  name: string;
  addon: Addon;
  tries: number;
  rows: Row[];
  /** The provider was asked before, and the answer was lost. */
  askedBefore?: boolean;
}

export interface SendReport {
  sent: number;
  failed: number;
}

const GROUP_SIZES = [100, 10, 1];
const GROUPS_PER_RUN = 2;
/** After this a group whose answer never came is asked about again. */
const LOST_AFTER = "-10 minutes";
/** The provider keeps a key for 24 hours. A group older than this is not asked again: it was most likely sent. */
const KEY_LIVES = "-23 hours";
const SENT_TODAY = "COALESCE((SELECT CASE WHEN json_extract(value, '$.day') = ?3 THEN json_extract(value, '$.n') ELSE 0 END FROM addon_state WHERE brand_id = ?1 AND addon_id = 'core' AND key = 'email_sent'), 0)";
const SAVED_LIMIT = `COALESCE((SELECT CAST(value AS INTEGER) FROM addon_state WHERE brand_id = ?1 AND addon_id = 'core' AND key = 'email_daily_limit'), ${DEFAULT_DAILY_LIMIT})`;
const CODES = `(SELECT COALESCE(json_extract(value_json, '$.dailyEmails'), ${SIGN_IN_EMAILS_A_DAY}) FROM content_blocks WHERE brand_id = ?1 AND key = '${ACCOUNTS_KEY}' AND json_extract(value_json, '$.enabled') = 1)`;
const LIMIT = `(SELECT CASE WHEN n <= ${DEFAULT_DAILY_LIMIT} THEN MIN(n, MAX(0, ${DEFAULT_DAILY_LIMIT} - COALESCE(${CODES}, 0))) ELSE n END FROM (SELECT ${SAVED_LIMIT} AS n))`;
/** For a test: what is sent must follow the number that `emailAllowance` shows. */
export const ADDON_LIMIT_SQL = `SELECT ${LIMIT} AS n`;

/** Sends what is waiting, up to the daily limit. Never throws. */
export async function sendAddonEmails(env: Env, addons: readonly Addon[], deps: HostDeps): Promise<SendReport> {
  const report: SendReport = { sent: 0, failed: 0 };
  const senders = addons.filter((a) => a.emails);
  if (!senders.length || !emailConfigured(env)) return report;
  try {
    for (let i = 0; i < GROUPS_PER_RUN; i++) if (!(await sendGroup(env, senders, deps, report))) break;
  } catch (err) {
    console.error("add-on emails: sending failed", err);
  }
  return report;
}

/** One group. False when there is nothing (more) to do now. */
async function sendGroup(env: Env, senders: readonly Addon[], deps: HostDeps, report: SendReport): Promise<boolean> {
  const nowMs = deps.nowMs ?? Date.now();
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const group = await claim(env, senders, day, new Date(nowMs - 86_400_000).toISOString().slice(0, 19).replace("T", " "));
  if (!group) return false;
  const brand = await env.DB.prepare("SELECT domain, support_email FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ domain: string; support_email: string }>();
  if (!brand) return false;
  const people = group.rows.filter((r) => EMAIL.test(r.to_email));
  let written: Map<string, AddonEmail>;
  try {
    written = people.length ? await group.addon.emails!.render(people.map((r) => ({ id: r.id, ref: r.ref, to: r.to_email, unsubscribeUrl: unsubscribeUrl(brand.domain, r.id), ...(group.askedBefore ? { askedBefore: true } : {}) })), runtime(env, group.addon, deps)) : new Map();
  } catch (err) {
    // Not the provider's doing: these wait in smaller groups, and the other add-ons go on.
    console.error(`add-on ${group.addon.id}: its emails could not be written`, err);
    await settle(env, group, day, { again: group.rows, error: `could not be written: ${err instanceof Error ? err.message : "unknown"}`.slice(0, 300), counts: true }, report);
    return true;
  }
  const ready = people.flatMap((r) => { const m = written.get(r.id); return m ? [{ r, m }] : []; });
  const skip = group.rows.filter((r) => !written.has(r.id));
  if (!ready.length) { await settle(env, group, day, { skip }, report); return true; }
  const result = await post(env, ready.map(({ r, m }) => payload(env, brand, group.addon.id, r, m)), group.name, deps.fetchImpl ?? fetch);
  if (result.kind === "sent") {
    await settle(env, group, day, { skip, sent: ready.map(({ r, m }, i) => ({ id: r.id, p: result.ids[i] ?? null, s: oneLine(m.subject).slice(0, 200) })) }, report);
    return true;
  }
  if (result.kind === "unknown") {
    // Stays as it is; asked again under the same name in a later run.
    await env.DB.prepare("UPDATE email_outbox SET error = ? WHERE brand_id = ? AND send_group = ?").bind(result.error, getBrandId(env), group.name).run();
    return false;
  }
  await settle(env, group, day, { skip, again: ready.map(({ r }) => r), error: result.error, counts: result.kind === "refused" }, report);
  // Busy, out of allowance or not set up right: that is not the emails' fault, and asking again now will not help.
  return result.kind === "refused";
}

async function claim(env: Env, senders: readonly Addon[], day: string, yesterday: string): Promise<Group | null> {
  const brandId = getBrandId(env);
  const kinds = JSON.stringify(senders.map((a) => `addon:${a.id}`));
  const [, , , lost, next] = await env.DB.batch([
    // Nobody expects a question from yesterday, and old ones must not hold up everything behind them.
    env.DB.prepare(`UPDATE email_outbox SET status = 'skipped', error = 'it waited for more than a day' WHERE brand_id = ?1 AND status = 'queued' AND kind LIKE 'addon:%' AND created_at < ?2 AND ${IS_CONSENT}`).bind(brandId, yesterday),
    // Also in a group whose answer was lost: without them it either goes out for the first time, or the provider says it had it already.
    env.DB.prepare("UPDATE email_outbox SET status = 'skipped', error = 'this person asked not to get these emails' WHERE brand_id = ?1 AND status IN ('queued', 'sending') AND (status = 'queued' OR claimed_at < datetime('now', ?3)) AND kind IN (SELECT value FROM json_each(?2)) AND lower(to_email) IN (SELECT email FROM email_optouts WHERE brand_id = ?1) AND NOT " + IS_CONSENT).bind(brandId, kinds, LOST_AFTER),
    env.DB.prepare("UPDATE email_outbox SET status = 'failed', error = 'the email provider never answered; not sent again, so nobody gets it twice' WHERE brand_id = ?1 AND status = 'sending' AND claimed_at < datetime('now', ?2)").bind(brandId, KEY_LIVES),
    env.DB.prepare("SELECT send_group AS name, kind, attempts FROM email_outbox WHERE brand_id = ?1 AND status = 'sending' AND kind IN (SELECT value FROM json_each(?2)) AND claimed_at < datetime('now', ?3) ORDER BY claimed_at LIMIT 1").bind(brandId, kinds, LOST_AFTER),
    // The ones that never failed go first, so a few bad addresses hold up nobody.
    env.DB.prepare("SELECT kind, attempts FROM email_outbox WHERE brand_id = ?1 AND status = 'queued' AND kind IN (SELECT value FROM json_each(?2)) ORDER BY attempts, created_at LIMIT 1").bind(brandId, kinds),
    // Left by an add-on that was removed: nobody can write them any more, they would count as waiting for ever, and they would be old news when it comes back.
    env.DB.prepare("UPDATE email_outbox SET status = 'skipped', error = 'its add-on was removed' WHERE brand_id = ?1 AND status = 'queued' AND kind LIKE 'addon:%' AND kind NOT IN (SELECT value FROM json_each(?2)) AND created_at < datetime('now', '-1 day')").bind(brandId, kinds),
  ]);
  const of = (kind: string) => senders.find((a) => `addon:${a.id}` === kind)!;
  const old = lost!.results[0] as { name: string; kind: string; attempts: number } | undefined;
  if (old) {
    const rows = (await env.DB.prepare("SELECT id, ref, to_email FROM email_outbox WHERE brand_id = ? AND send_group = ? AND status = 'sending' ORDER BY id").bind(brandId, old.name).all<Row>()).results;
    return { name: old.name, addon: of(old.kind), tries: old.attempts, rows, askedBefore: true };
  }
  const first = next!.results[0] as { kind: string; attempts: number } | undefined;
  if (!first) return null;
  const name = `grp_${crypto.randomUUID()}`;
  const [claimed] = await env.DB.batch([
    env.DB.prepare(
      "UPDATE email_outbox SET status = 'sending', send_group = ?2, claimed_at = datetime('now') WHERE id IN (SELECT id FROM email_outbox WHERE brand_id = ?1 AND status = 'queued' AND kind = ?4 AND attempts = ?5 ORDER BY created_at " +
        `LIMIT MAX(0, MIN(?6, ${LIMIT} - ${SENT_TODAY}))) RETURNING id, ref, to_email`,
    ).bind(brandId, name, day, first.kind, first.attempts, GROUP_SIZES[Math.min(first.attempts, GROUP_SIZES.length - 1)]!),
    count(env, day, "(SELECT COUNT(*) FROM email_outbox WHERE brand_id = ?1 AND send_group = ?3)", name),
  ]);
  const rows = (claimed!.results as Row[]).sort((a, b) => (a.id < b.id ? -1 : 1));
  return rows.length ? { name, addon: of(first.kind), tries: first.attempts, rows } : null;
}

/** Adds to the number of emails sent today. `amount` is SQL. */
const count = (env: Env, day: string, amount: string, arg: string | number): D1PreparedStatement =>
  env.DB.prepare(
    `INSERT INTO addon_state (brand_id, addon_id, key, value) VALUES (?1, 'core', 'email_sent', json_object('day', ?2, 'n', MAX(0, ${amount}))) ON CONFLICT (brand_id, addon_id, key) DO UPDATE SET updated_at = datetime('now'), ` +
      `value = json_object('day', ?2, 'n', MAX(0, ${amount} + CASE WHEN json_extract(addon_state.value, '$.day') = ?2 THEN json_extract(addon_state.value, '$.n') ELSE 0 END))`,
  ).bind(getBrandId(env), day, arg);

/** Writes down how a group ended. What was not sent no longer counts for today. */
async function settle(env: Env, group: Pick<Group, "tries">, day: string, end: { sent?: { id: string; p: string | null; s: string }[]; skip?: Row[]; again?: Row[]; error?: string; counts?: boolean }, report: SendReport): Promise<void> {
  const brandId = getBrandId(env);
  const ids = (l: Row[]) => JSON.stringify(l.map((r) => r.id));
  const list: D1PreparedStatement[] = [];
  const back = (end.skip?.length ?? 0) + (end.again?.length ?? 0);
  if (end.sent?.length) {
    const j = JSON.stringify(end.sent);
    list.push(env.DB.prepare(
      "UPDATE email_outbox SET status = 'sent', attempts = attempts + 1, error = NULL, sent_at = datetime('now'), provider_id = (SELECT json_extract(value, '$.p') FROM json_each(?1) WHERE json_extract(value, '$.id') = email_outbox.id), " +
        "subject = (SELECT json_extract(value, '$.s') FROM json_each(?1) WHERE json_extract(value, '$.id') = email_outbox.id) WHERE brand_id = ?2 AND id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))",
    ).bind(j, brandId));
    report.sent += end.sent.length;
  }
  if (end.skip?.length) list.push(env.DB.prepare("UPDATE email_outbox SET status = 'skipped', error = 'no longer needed, or not an email address' WHERE brand_id = ? AND id IN (SELECT value FROM json_each(?))").bind(brandId, ids(end.skip)));
  if (end.again?.length) {
    const last = Boolean(end.counts) && end.again.length === 1 && group.tries >= GROUP_SIZES.length - 1;
    if (last) report.failed++;
    list.push(env.DB.prepare("UPDATE email_outbox SET status = ?, attempts = attempts + ?, error = ?, send_group = NULL, claimed_at = NULL WHERE brand_id = ? AND id IN (SELECT value FROM json_each(?))").bind(last ? "failed" : "queued", end.counts ? 1 : 0, end.error ?? null, brandId, ids(end.again)));
  }
  if (back) list.push(count(env, day, "?3", -back));
  if (list.length) await env.DB.batch(list);
}

/**
 * Sends one email now, for "send a test to me" in an add-on's admin page. The same sender, daily limit, unsubscribe list and unsubscribe link as every
 * other add-on email. Only for an address the signed-in person owns: everything for customers goes through `queueAddonEmail`.
 * When the answer is lost it is asked about again in a later run like any group; the add-on's `render` need not know the `ref`, and then it ends there.
 */
export async function sendAddonEmailNow(env: Env, input: { addonId: string; ref: string; to: string; write(unsubscribeUrl: string): AddonEmail }, deps: { fetchImpl?: typeof fetch; nowMs?: number } = {}): Promise<void> {
  const to = input.to.trim().toLowerCase();
  if (!EMAIL.test(to)) throw new ServiceError("invalid_input", "that is not an email address", 400);
  if (!emailConfigured(env)) throw new ServiceError("email_not_configured", "email sending is not set up: RESEND_API_KEY and EMAIL_FROM are missing", 409);
  if (await isOptedOut(env, to)) throw new ServiceError("opted_out", `${to} is unsubscribed from this store's emails`, 409);
  const brandId = getBrandId(env);
  const day = new Date(deps.nowMs ?? Date.now()).toISOString().slice(0, 10);
  const brand = await env.DB.prepare("SELECT domain, support_email FROM brands WHERE id = ?").bind(brandId).first<{ domain: string; support_email: string }>();
  if (!brand) throw new ServiceError("brand_not_found", "brand not found", 500);
  const row: Row = { id: `eml_${crypto.randomUUID()}`, ref: input.ref, to_email: to };
  const m = input.write(unsubscribeUrl(brand.domain, row.id));
  const name = `grp_${crypto.randomUUID()}`;
  // Claimed and counted in one transaction, like every group, so two people pressing at once stay inside the limit.
  const [claimed] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO email_outbox (id, brand_id, kind, ref, to_email, status, send_group, claimed_at) SELECT ?2, ?1, ?4, ?5, ?6, 'sending', ?7, datetime('now') WHERE ${LIMIT} - ${SENT_TODAY} > 0 RETURNING id`).bind(brandId, row.id, day, `addon:${input.addonId}`, row.ref, to, name),
    count(env, day, "(SELECT COUNT(*) FROM email_outbox WHERE brand_id = ?1 AND send_group = ?3)", name),
  ]);
  if (!claimed!.results.length) throw new ServiceError("email_limit", "today's limit of emails is used up", 409);
  const result = await post(env, [payload(env, brand, input.addonId, row, m)], name, deps.fetchImpl ?? fetch);
  if (result.kind === "unknown") {
    await env.DB.prepare("UPDATE email_outbox SET error = ? WHERE brand_id = ? AND id = ?").bind(result.error, brandId, row.id).run();
    throw new ServiceError("email_unknown", "the email service did not answer: look in your inbox before you try again", 502);
  }
  // Never back to `queued`: a test that failed is tried again by the person, not by the hourly run.
  await settle(env, { tries: GROUP_SIZES.length }, day, result.kind === "sent" ? { sent: [{ id: row.id, p: result.ids[0] ?? null, s: oneLine(m.subject).slice(0, 200) }] } : { again: [row], error: result.error, counts: true }, { sent: 0, failed: 0 });
  if (result.kind !== "sent") throw new ServiceError("email_failed", `the email service did not accept it: ${result.error}`, 502);
}

export const unsubscribeUrl = (domain: string, outboxId: string): string => `https://${domain}/x/unsubscribe/${outboxId}`;

function payload(env: Env, brand: { support_email: string; domain: string }, addonId: string, r: Row, m: AddonEmail): Record<string, unknown> {
  const url = unsubscribeUrl(brand.domain, r.id);
  // Every one of these emails says how to stop them, also when the add-on forgot.
  const text = m.text.includes(url) ? m.text : `${m.text}\n\nUnsubscribe: ${url}`;
  const html = m.html === undefined ? textToHtml(text) : m.html.includes(url) ? m.html : `${m.html}<p style="font-size:13px"><a href="${url}">Unsubscribe</a></p>`;
  return {
    from: env.EMAIL_FROM,
    to: [r.to_email],
    subject: oneLine(m.subject).slice(0, 200),
    text,
    html,
    reply_to: m.replyTo ?? brand.support_email,
    headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    tags: [{ name: "kind", value: `addon_${addonId}` }],
  };
}

type Answer = { kind: "sent"; ids: string[] } | { kind: "refused" | "wait" | "unknown"; error: string };

/** Errors read 2026-12-23 at https://resend.com/docs/api-reference/errors. */
async function post(env: Env, emails: Record<string, unknown>[], key: string, doFetch: typeof fetch): Promise<Answer> {
  let res: Response;
  try {
    res = await doFetch(RESEND_BATCH_ENDPOINT, { method: "POST", headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json", "idempotency-key": key }, body: JSON.stringify(emails) });
  } catch (err) {
    return { kind: "unknown", error: `network error: ${err instanceof Error ? err.message : "unknown"}`.slice(0, 300) };
  }
  const text = await res.text().catch(() => "");
  if (res.ok) {
    try {
      return { kind: "sent", ids: ((JSON.parse(text) as { data?: { id?: unknown }[] }).data ?? []).map((d) => String(d.id ?? "")) };
    } catch {
      return { kind: "sent", ids: [] };
    }
  }
  const error = `HTTP ${res.status}: ${text}`.slice(0, 300);
  if (res.status === 409 && text.includes("invalid_idempotent_request")) return { kind: "sent", ids: [] }; // asked before under this name, and taken
  if (res.status === 409 || res.status >= 500) return { kind: "unknown", error };
  // 401 and 403: the key or the sending domain is not right. 429: too fast, or today's or this month's allowance is used up.
  return { kind: [401, 403, 429].includes(res.status) ? "wait" : "refused", error };
}

/** An add-on's own numbers for its page: what is waiting, sent and failed. */
export async function addonEmailCounts(env: Env, addonId: string): Promise<Record<"queued" | "sent" | "failed" | "skipped", number>> {
  const out = { queued: 0, sent: 0, failed: 0, skipped: 0 };
  const rows = (await env.DB.prepare("SELECT status, COUNT(*) AS n FROM email_outbox WHERE brand_id = ? AND kind = ? GROUP BY status").bind(getBrandId(env), `addon:${addonId}`).all<{ status: keyof typeof out | "sending"; n: number }>()).results;
  for (const r of rows) out[r.status === "sending" ? "queued" : r.status] += r.n;
  return out;
}

