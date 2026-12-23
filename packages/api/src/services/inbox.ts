import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import { toCsv } from "../exports/csv.ts";
import type { Env } from "../env.ts";
import { Actor, auditStatement, likeEscape, notFound, parseKeysetCursor } from "./audit.ts";

// Inbox: contact messages (written by the public contact form) and email signups. Statuses: new, read, replied, archived.
// "replied" only records that staff answered from their own mailbox: no email is sent from here.

export const MESSAGE_STATUSES = ["new", "read", "replied", "archived"] as const;

interface MessageRow {
  id: string;
  name: string;
  email: string;
  topic: string;
  order_ref: string | null;
  message: string;
  status: string;
  country: string | null;
  created_at: string;
}

const view = (r: MessageRow) => ({ id: r.id, name: r.name, email: r.email, topic: r.topic, orderRef: r.order_ref, message: r.message, status: r.status, country: r.country, createdAt: r.created_at });
const COLUMNS = "id, name, email, topic, order_ref, message, status, country, created_at";

const ListInput = z.object({
  status: z.enum([...MESSAGE_STATUSES, "open", "all"]).default("open"),
  cursor: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(100).default(50),
});

export async function listMessages(env: Env, rawInput: unknown) {
  const input = ListInput.parse(rawInput ?? {});
  const brandId = getBrandId(env);
  const where = ["brand_id = ?"];
  const params: (string | number)[] = [brandId];
  if (input.status === "open") where.push("status IN ('new', 'read')");
  else if (input.status !== "all") (where.push("status = ?"), params.push(input.status));
  const cur = parseKeysetCursor(input.cursor);
  if (cur) (where.push("(created_at < ? OR (created_at = ? AND id < ?))"), params.push(cur.at, cur.at, cur.id));
  const [rows, counts] = await Promise.all([
    env.DB.prepare(`SELECT ${COLUMNS} FROM contact_messages WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`).bind(...params, input.limit + 1).all<MessageRow>(),
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM contact_messages WHERE brand_id = ? GROUP BY status").bind(brandId).all<{ status: string; n: number }>(),
  ]);
  const page = rows.results.slice(0, input.limit);
  const last = page[page.length - 1];
  const countMap: Record<string, number> = { new: 0, read: 0, replied: 0, archived: 0 };
  for (const c of counts.results) countMap[c.status] = c.n;
  return { messages: page.map(view), nextCursor: rows.results.length > input.limit && last ? `${last.created_at}|${last.id}` : null, counts: countMap };
}

async function load(env: Env, id: string): Promise<MessageRow> {
  const row = await env.DB.prepare(`SELECT ${COLUMNS} FROM contact_messages WHERE brand_id = ? AND id = ?`).bind(getBrandId(env), id).first<MessageRow>();
  if (!row) throw notFound("message");
  return row;
}

export async function getMessage(env: Env, id: string) {
  return { message: view(await load(env, id)) };
}

const StatusInput = z.object({ actor: Actor, id: z.string().min(1).max(120), status: z.enum(MESSAGE_STATUSES) }).strict();

export async function setMessageStatus(env: Env, rawInput: unknown) {
  const input = StatusInput.parse(rawInput);
  const before = await load(env, input.id);
  if (before.status !== input.status) {
    await env.DB.batch([
      env.DB.prepare("UPDATE contact_messages SET status = ? WHERE brand_id = ? AND id = ?").bind(input.status, getBrandId(env), input.id),
      auditStatement(env, input.actor, "inbox.status", "contact_messages", input.id, { from: before.status, to: input.status }),
    ]);
  }
  return getMessage(env, input.id);
}

export async function deleteMessage(env: Env, actor: string, id: string) {
  const before = await load(env, id);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM contact_messages WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id),
    // The audit row records that a message was erased, not what it said (privacy).
    auditStatement(env, Actor.parse(actor), "inbox.delete", "contact_messages", id, { topic: before.topic, status: before.status }),
  ]);
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------------------------------

interface SignupRow {
  id: string;
  email: string;
  source: string | null;
  created_at: string;
}

const SignupList = z.object({ q: z.string().trim().max(120).optional(), cursor: z.string().max(200).optional(), limit: z.number().int().min(1).max(5000).default(50) });

async function pageSignups(env: Env, rawInput: unknown, maxLimit: number) {
  const input = SignupList.parse(rawInput ?? {});
  const limit = Math.min(input.limit, maxLimit);
  const where = ["brand_id = ?"];
  const params: (string | number)[] = [getBrandId(env)];
  if (input.q) (where.push("email LIKE ? ESCAPE '\\'"), params.push(`${likeEscape(input.q)}%`));
  const cur = parseKeysetCursor(input.cursor);
  if (cur) (where.push("(created_at < ? OR (created_at = ? AND id < ?))"), params.push(cur.at, cur.at, cur.id));
  const rows = (
    await env.DB.prepare(`SELECT id, email, source, created_at FROM email_signups WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(...params, limit + 1)
      .all<SignupRow>()
  ).results;
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { page, nextCursor: rows.length > limit && last ? `${last.created_at}|${last.id}` : null };
}

export async function listSignups(env: Env, rawInput: unknown) {
  const { page, nextCursor } = await pageSignups(env, rawInput, 100);
  return { signups: page.map((r) => ({ id: r.id, email: r.email, source: r.source, createdAt: r.created_at })), nextCursor, total: null };
}

export async function exportSignupsCsv(env: Env, rawInput: unknown, actor: string): Promise<{ csv: string; rows: number; nextCursor: string | null }> {
  const raw = { ...(rawInput as Record<string, unknown>) };
  if (raw["limit"] === undefined) raw["limit"] = 5000;
  const { page, nextCursor } = await pageSignups(env, raw, 5000);
  await auditStatement(env, Actor.parse(actor), "inbox.signups_export", "email_signups", null, { rows: page.length }).run();
  return { csv: toCsv(["Email", "Source", "Signed up"], page.map((r) => [r.email, r.source ?? "", r.created_at])), rows: page.length, nextCursor };
}

export async function deleteSignup(env: Env, actor: string, id: string) {
  const row = await env.DB.prepare("SELECT id FROM email_signups WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id).first();
  if (!row) throw notFound("signup");
  await env.DB.batch([
    env.DB.prepare("DELETE FROM email_signups WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id),
    auditStatement(env, Actor.parse(actor), "inbox.signup_delete", "email_signups", id, null),
  ]);
  return { ok: true };
}
