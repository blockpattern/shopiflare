import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { auditStatement } from "./audit.ts";
import { emailConfigured } from "./email-config.ts";
import { giftCardEmail, giftCardsText } from "./gift-cards.ts";
import { downloadsText } from "./order-files.ts";
import { loadEmailTemplates } from "./settings.ts";
import { renderOversold } from "./stock-email.ts";
import { orderAdjustments, referenceFor } from "./tracking.ts";

// Outbound email through Resend, using `fetch` only (no SDK).
//
// Checked 2026-12-08 against https://resend.com/docs/api-reference/emails/send-email and /errors:
//   POST https://api.resend.com/emails, `Authorization: Bearer re_...`, JSON body with `from`, `to`, `subject` (required) and
//   `html` / `text`, `reply_to`, `tags`; optional `Idempotency-Key` header (1-256 chars, kept 24 hours); success is `{ "id": "..." }`.
//   Errors: 400/401/403/404/422 are not retryable (including 403 "from domain is not verified" and the testing-mode "can only send to
//   your own address"); 409 concurrent_idempotent_requests, 429 (rate_limit_exceeded, and daily/monthly quota which clear later),
//   500 and 503 are worth retrying. Free plan: 3,000 emails a month and 100 a day (https://resend.com/pricing).
// VERIFY with a real send: the exact JSON error body shape (we store the first 300 characters of it), and that a reused Idempotency-Key
// with the same body is answered with the original result.
//
// Every email is a row in `email_outbox`, written in the same D1 batch as the thing that caused it (the order, the contact message).
// `flushOutbox` then sends queued rows. A row is sent at most once per attempt, the outbox row id is the Idempotency-Key, and a
// transient failure leaves the row queued for the next flush: the next webhook or contact message, the hourly cron, or the admin's Resend button.
//
// Read again 2026-12-23 (https://resend.com/docs/api-reference/errors and /docs/knowledge-base/account-quotas-and-limits): every 429 (rate_limit_exceeded,
// daily_quota_exceeded, monthly_quota_exceeded) means "not now", nothing was sent, and the daily quota starts again at midnight UTC. So a 429 is not one of the
// MAX_ATTEMPTS: an order confirmation waits for the next day instead of failing.
//
// Any other lost or unclear answer (no answer, 409, 5xx, or a Worker that was stopped) may mean that it was sent. Asking again is safe while the provider knows the
// Idempotency-Key, which is 24 hours. `claimed_at` holds when the first such request began; after KEY_LIVES the row is not asked again, so nobody gets it twice.

export const RESEND_ENDPOINT = "https://api.resend.com/emails";
export const MAX_ATTEMPTS = 5;
const KEY_LIVES = "-23 hours";
const FLUSH_LIMIT = 5;
/** Contact-form notification emails queued per 24 hours (see `queueEmailStatement`). */
export const CONTACT_EMAIL_DAILY_CAP = 15;
/** The free plan's day. What add-ons (DEFAULT_DAILY_LIMIT in addons/emails.ts) and contact notices may use leaves at least 15 of it for orders. */
export const FREE_PLAN_DAY = 100;

export type EmailKind = "order_confirmation" | "contact_notification" | "oversold" | "account_email_changed" | "gift_card";

export { emailConfigured };

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
  html: string;
  replyTo?: string | null;
  idempotencyKey: string;
  tags?: { name: string; value: string }[];
}

export type SendResult = { ok: true; id: string } | { ok: false; retry: boolean; /** Refused for now (429): it does not count as a try. */ wait?: boolean; error: string };

/** Sends one email. Never throws. */
export async function sendViaResend(env: Env, msg: OutgoingEmail, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  if (!emailConfigured(env)) return { ok: false, retry: false, error: "email is not configured" };
  const body: Record<string, unknown> = { from: env.EMAIL_FROM, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html };
  if (msg.replyTo) body["reply_to"] = msg.replyTo;
  if (msg.tags?.length) body["tags"] = msg.tags;
  let res: Response;
  try {
    res = await fetchImpl(RESEND_ENDPOINT, {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json", "idempotency-key": msg.idempotencyKey },
      body: JSON.stringify(body),
    });
  } catch (err) {
    return { ok: false, retry: true, error: `network error: ${err instanceof Error ? err.message : "unknown"}`.slice(0, 300) };
  }
  const text = await res.text().catch(() => "");
  if (res.ok) {
    let id = "";
    try {
      id = String((JSON.parse(text) as { id?: unknown }).id ?? "");
    } catch {
      /* the id is only for our records */
    }
    return { ok: true, id };
  }
  const retry = res.status === 409 || res.status === 429 || res.status >= 500;
  return { ok: false, retry, wait: res.status === 429, error: `HTTP ${res.status}: ${text}`.slice(0, 300) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Rendering

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ESC[c]!);
}

/** Replaces `{{name}}` with the value; unknown names become empty. Values are single-line safe for subjects (see `oneLine`). */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_m, k: string) => vars[k] ?? "");
}

export function oneLine(s: string): string {
  return s.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").trim();
}

/** Plain text to a minimal HTML email: escaped, line breaks kept, our own https links made clickable. */
export function textToHtml(text: string): string {
  const body = escapeHtml(text).replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#111;white-space:pre-wrap">${body}</div>`;
}

/** Integer minor units to "USD 199.99" without floats. All four launch currencies have two decimals. */
export function formatMinor(minor: number, currency: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${currency} ${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

interface Rendered {
  to: string;
  replyTo: string | null;
  subject: string;
  text: string;
  tags: { name: string; value: string }[];
}

interface OutboxRow {
  id: string;
  kind: string;
  ref: string;
  to_email: string;
  reply_to: string | null;
  attempts: number;
  /** A request that may have gone through began longer ago than the provider remembers. */
  stale: number;
}
const ROW = `SELECT id, kind, ref, to_email, reply_to, attempts, COALESCE(claimed_at < datetime('now', '${KEY_LIVES}'), 0) AS stale FROM email_outbox`;

const DOWNLOADS = /\{\{\s*downloads\s*\}\}/;
/** The links are always in the email of an order with files, also when the owner's own wording has no place for them. Without files the place closes up. */
function withDownloads(body: string, has: boolean): string {
  if (has) return DOWNLOADS.test(body) ? body : `${body}\n\n{{downloads}}`;
  return body.replace(/\n*\{\{\s*downloads\s*\}\}/g, "");
}

async function renderOrderConfirmation(env: Env, row: OutboxRow): Promise<Rendered | null> {
  const brandId = getBrandId(env);
  const order = await env.DB.prepare(
    "SELECT o.id, o.number, o.public_token, o.customer_name, o.currency, o.subtotal_minor, o.total_minor, o.discount_minor, o.discount_code, o.gift_card_minor, o.tracking_number, o.payment_status, o.fulfillment_status, b.name AS store_name, b.order_prefix, b.domain, b.support_email " +
      "FROM orders o JOIN brands b ON b.id = o.brand_id WHERE o.brand_id = ? AND o.id = ?",
  )
    .bind(brandId, row.ref)
    .first<{ id: string; number: number; public_token: string | null; customer_name: string; currency: string; subtotal_minor: number; total_minor: number; discount_minor: number; discount_code: string | null; gift_card_minor: number; tracking_number: string | null; payment_status: string; fulfillment_status: string; store_name: string; order_prefix: string; domain: string; support_email: string }>();
  if (!order) return null;
  const items = (
    await env.DB.prepare("SELECT product_title, variant_title, quantity, unit_price_minor, requires_shipping, gift_card FROM order_items WHERE brand_id = ? AND order_id = ? ORDER BY rowid LIMIT 100")
      .bind(brandId, order.id)
      .all<{ product_title: string; variant_title: string; quantity: number; unit_price_minor: number; requires_shipping: number; gift_card: number }>()
  ).results;
  // Files and gift cards: what the customer came for, in the same place of the owner's wording.
  const downloads = [
    items.some((i) => i.requires_shipping === 0 && i.gift_card !== 1) ? await downloadsText(env, order, `https://${order.domain}`) : "",
    items.some((i) => i.gift_card === 1) ? await giftCardsText(env, order.id) : "",
  ].filter(Boolean).join("\n\n");
  // Part of the summary, so an owner's own wording shows it too.
  const off = orderAdjustments(order);
  const summary = [
    ...items.map((i) => `${i.quantity} x ${i.product_title}${i.variant_title && i.variant_title !== "Default" ? ` (${i.variant_title})` : ""} - ${formatMinor(i.quantity * i.unit_price_minor, order.currency)}`),
    ...(off.length > 0 ? ["", `Subtotal: ${formatMinor(order.subtotal_minor, order.currency)}`, ...off.map((a) => `${a.label}: ${formatMinor(a.amountMinor, order.currency)}`)] : []),
  ].join("\n");
  const templates = await loadEmailTemplates(env);
  const t = templates.order_confirmation;
  const vars: Record<string, string> = {
    customer_name: oneLine(order.customer_name) || "there",
    order_reference: referenceFor(order.order_prefix, order.number),
    order_url: order.public_token ? `https://${order.domain}/order/${order.public_token}` : `https://${order.domain}/track`,
    order_summary: summary,
    order_total: formatMinor(order.total_minor, order.currency),
    tracking_number: order.tracking_number ?? "",
    store_name: order.store_name,
    support_email: order.support_email,
    downloads,
  };
  return {
    to: row.to_email,
    replyTo: order.support_email,
    subject: oneLine(fillTemplate(t.subject, { ...vars, downloads: "" })).slice(0, 200),
    text: fillTemplate(withDownloads(t.body, downloads !== ""), vars),
    tags: [{ name: "kind", value: "order_confirmation" }],
  };
}

async function renderContactNotification(env: Env, row: OutboxRow): Promise<Rendered | null> {
  const m = await env.DB.prepare("SELECT name, email, topic, order_ref, message, country FROM contact_messages WHERE brand_id = ? AND id = ?")
    .bind(getBrandId(env), row.ref)
    .first<{ name: string; email: string; topic: string; order_ref: string | null; message: string; country: string | null }>();
  if (!m) return null;
  const text = [
    `From: ${oneLine(m.name)} <${m.email}>`,
    `Topic: ${m.topic}`,
    m.order_ref ? `Order: ${oneLine(m.order_ref)}` : null,
    m.country ? `Country: ${m.country}` : null,
    "",
    m.message,
    "",
    "Reply to this email to answer the customer. The message is also in the admin inbox.",
  ]
    .filter((l) => l !== null)
    .join("\n");
  return { to: row.to_email, replyTo: row.reply_to, subject: `Contact form: ${oneLine(m.name)} (${m.topic})`.slice(0, 200), text, tags: [{ name: "kind", value: "contact_notification" }] };
}

/** To the address a customer account had before (services/accounts.ts). It never says the new one. */
async function renderAccountEmailChanged(env: Env, row: OutboxRow): Promise<Rendered | null> {
  const brand = await env.DB.prepare("SELECT name, support_email FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ name: string; support_email: string }>();
  if (!brand) return null;
  const store = oneLine(brand.name);
  const text = `Your account at ${store} now uses another email address, so this one no longer signs in to it.\n\nIf that was not you, reply to this email.\n\n${store}`;
  return { to: row.to_email, replyTo: brand.support_email, subject: `Your email address at ${store} was changed`.slice(0, 200), text, tags: [{ name: "kind", value: "account_email_changed" }] };
}

async function renderGiftCard(env: Env, row: OutboxRow): Promise<Rendered | null> {
  const mail = await giftCardEmail(env, row.ref);
  return mail && { to: row.to_email, replyTo: mail.replyTo, subject: oneLine(mail.subject).slice(0, 200), text: mail.text, tags: [{ name: "kind", value: "gift_card" }] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Queueing (statements, so callers can put them in the same D1 batch as the thing that caused the email)

/**
 * `dailyCap` limits how many emails of this kind may be queued in 24 hours. Used for the contact-form notification: the form is open to
 * the internet, and Resend's free plan allows only 100 emails a day, so a flood of messages must not use up the quota that order
 * confirmations need. Past the cap the message is still stored (and shown in the admin inbox); only the notification email is skipped.
 */
export function queueEmailStatement(env: Env, input: { kind: EmailKind; ref: string; to: string; replyTo?: string | null; dedupeKey?: string | null; dailyCap?: number }): D1PreparedStatement {
  const brandId = getBrandId(env);
  const id = `eml_${crypto.randomUUID()}`;
  if (input.dailyCap === undefined) {
    return env.DB.prepare(
      "INSERT INTO email_outbox (id, brand_id, kind, ref, dedupe_key, to_email, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (dedupe_key) DO NOTHING",
    ).bind(id, brandId, input.kind, input.ref, input.dedupeKey ?? null, input.to, input.replyTo ?? null);
  }
  return env.DB.prepare(
    "INSERT INTO email_outbox (id, brand_id, kind, ref, dedupe_key, to_email, reply_to) " +
      "SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM email_outbox WHERE brand_id = ? AND kind = ? AND created_at > datetime('now', '-1 day')) < ? " +
      "ON CONFLICT (dedupe_key) DO NOTHING",
  ).bind(id, brandId, input.kind, input.ref, input.dedupeKey ?? null, input.to, input.replyTo ?? null, brandId, input.kind, input.dailyCap);
}

// ---------------------------------------------------------------------------------------------------------------------
// Sending queued rows

export interface FlushOutcome {
  id: string;
  status: "sent" | "queued" | "failed" | "skipped";
  error?: string;
}

/**
 * Writes down how it ended, but only while the row is still waiting: another run may have finished it since, and what was sent stays sent. `unclaim`: this run
 * began the request and the provider clearly refused it, so nothing can have gone through.
 */
async function finish(env: Env, row: OutboxRow, status: FlushOutcome["status"], fields: { subject?: string; providerId?: string; error?: string; noTry?: boolean; unclaim?: boolean; unclear?: boolean }): Promise<void> {
  const brandId = getBrandId(env);
  const statements: D1PreparedStatement[] = [];
  const update = env.DB.prepare(
    "UPDATE email_outbox SET status = ?, claimed_at = CASE WHEN ? AND attempts = ? THEN NULL WHEN ? THEN COALESCE(claimed_at, datetime('now')) ELSE claimed_at END, attempts = attempts + ?, subject = COALESCE(?, subject), provider_id = ?, error = ?, sent_at = CASE WHEN ? = 'sent' THEN datetime('now') ELSE sent_at END WHERE brand_id = ? AND id = ? AND status = 'queued'",
  ).bind(status, fields.unclaim ? 1 : 0, row.attempts, fields.unclear ? 1 : 0, status === "skipped" || fields.noTry ? 0 : 1, fields.subject ?? null, fields.providerId ?? null, fields.error ?? null, status, brandId, row.id);
  if (row.kind === "order_confirmation" && (status === "sent" || status === "failed")) {
    const message = status === "sent" ? `Confirmation email sent to ${row.to_email}.` : `Confirmation email to ${row.to_email} failed: ${fields.error ?? "unknown error"}`;
    statements.push(
      // Before the update, in the same transaction: it is written exactly when the update will change the row.
      env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM email_outbox WHERE brand_id = ? AND id = ? AND status = 'queued')").bind(`oev_${crypto.randomUUID()}`, row.ref, brandId, "email", message.slice(0, 500), "system", brandId, row.id),
    );
  }
  statements.push(update);
  await env.DB.batch(statements);
}

async function sendRow(env: Env, row: OutboxRow, fetchImpl: typeof fetch): Promise<FlushOutcome & { wait?: boolean }> {
  if (!emailConfigured(env)) {
    await finish(env, row, "skipped", { error: "email is not configured (RESEND_API_KEY / EMAIL_FROM)" });
    return { id: row.id, status: "skipped", error: "email is not configured" };
  }
  if (row.stale) {
    const error = "The email service did not answer clearly, so it may have arrived. It is not sent again by itself.";
    await finish(env, row, "failed", { error, noTry: true });
    return { id: row.id, status: "failed", error };
  }
  const rendered = row.kind === "order_confirmation" ? await renderOrderConfirmation(env, row) : row.kind === "contact_notification" ? await renderContactNotification(env, row) : row.kind === "oversold" ? await renderOversold(env, row) : row.kind === "account_email_changed" ? await renderAccountEmailChanged(env, row) : row.kind === "gift_card" ? await renderGiftCard(env, row) : null;
  if (!rendered) {
    await finish(env, row, "failed", { error: "nothing to send: the order, message or gift card is no longer there" });
    return { id: row.id, status: "failed", error: "source record not found" };
  }
  // Written down first, so a run that is stopped half way leaves a trace.
  const first = (await env.DB.prepare("UPDATE email_outbox SET claimed_at = datetime('now') WHERE brand_id = ? AND id = ? AND status = 'queued' AND claimed_at IS NULL RETURNING id").bind(getBrandId(env), row.id).first()) !== null;
  const result = await sendViaResend(env, { to: rendered.to, subject: rendered.subject, text: rendered.text, html: textToHtml(rendered.text), replyTo: rendered.replyTo, idempotencyKey: row.id, tags: rendered.tags }, fetchImpl);
  if (result.ok) {
    await finish(env, row, "sent", { subject: rendered.subject, providerId: result.id });
    return { id: row.id, status: "sent" };
  }
  if (result.wait) {
    await finish(env, row, "queued", { subject: rendered.subject, error: result.error, noTry: true, unclaim: first });
    return { id: row.id, status: "queued", error: result.error, wait: true };
  }
  const giveUp = !result.retry || row.attempts + 1 >= MAX_ATTEMPTS;
  await finish(env, row, giveUp ? "failed" : "queued", { subject: rendered.subject, error: result.error, unclear: result.retry });
  return { id: row.id, status: giveUp ? "failed" : "queued", error: result.error };
}

/** Sends up to a handful of queued rows (or just `onlyId`). Never throws: email must not break the request that triggered it. */
export async function flushOutbox(env: Env, opts: { onlyId?: string; limit?: number; fetchImpl?: typeof fetch } = {}): Promise<FlushOutcome[]> {
  try {
    const brandId = getBrandId(env);
    const rows = opts.onlyId
      ? (await env.DB.prepare(`${ROW} WHERE brand_id = ? AND id = ? AND status = 'queued'`).bind(brandId, opts.onlyId).all<OutboxRow>()).results
      : (
          await env.DB.prepare(`${ROW} WHERE brand_id = ? AND status = 'queued' AND kind NOT LIKE 'addon:%' AND attempts < ? ORDER BY CASE kind WHEN 'order_confirmation' THEN 0 ELSE 1 END, created_at LIMIT ?`)
            .bind(brandId, MAX_ATTEMPTS, opts.limit ?? FLUSH_LIMIT)
            .all<OutboxRow>()
        ).results;
    const out: FlushOutcome[] = [];
    for (const row of rows) {
      const { wait, ...outcome } = await sendRow(env, row, opts.fetchImpl ?? fetch);
      out.push(outcome);
      if (wait) break; // the provider takes nothing now, so the others need not ask
    }
    return out;
  } catch (err) {
    console.error("email: flush failed", err);
    return [];
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Admin: resend an order confirmation

export async function resendOrderConfirmation(env: Env, input: { actor: string; orderId: string; fetchImpl?: typeof fetch }) {
  const brandId = getBrandId(env);
  const order = await env.DB.prepare("SELECT id, customer_email FROM orders WHERE brand_id = ? AND id = ?").bind(brandId, input.orderId).first<{ id: string; customer_email: string }>();
  if (!order) throw new ServiceError("not_found", "order not found", 404);
  if (!order.customer_email) throw new ServiceError("no_email", "this order has no customer email", 409);
  if (!emailConfigured(env)) throw new ServiceError("email_not_configured", "email sending is not set up: RESEND_API_KEY and EMAIL_FROM are missing", 409);
  const id = `eml_${crypto.randomUUID()}`;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO email_outbox (id, brand_id, kind, ref, to_email) VALUES (?, ?, 'order_confirmation', ?, ?)").bind(id, brandId, order.id, order.customer_email),
    auditStatement(env, input.actor, "order.resend_confirmation", "order", order.id, { outboxId: id }),
  ]);
  const [outcome] = await flushOutbox(env, { onlyId: id, ...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}) });
  return { email: { id, status: outcome?.status ?? "queued", ...(outcome?.error ? { error: outcome.error } : {}) } };
}
