import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { CONTACT_EMAIL_DAILY_CAP, flushOutbox, queueEmailStatement } from "./email.ts";

// Contact form and email signup. Stored in `contact_messages` / `email_signups` and read in the admin inbox; a contact message also
// queues one notification email to the brand support address (Reply-To is the customer; no auto-reply goes to the sender, so the form
// cannot be used to email strangers). Both endpoints use a honeypot field (`website`): a bot that fills it gets a normal "ok" and nothing is stored.
// A signup answers the same whether the address is new or already on the list (no way to probe who is subscribed).

export const CONTACT_TOPICS = [
  { value: "order", label: "Question about an order" },
  { value: "faulty", label: "Faulty item or warranty" },
  { value: "product", label: "Question about a product" },
  { value: "other", label: "Something else" },
] as const;

export class FormError extends Error {
  constructor(
    readonly code: "invalid_input",
    message: string,
    readonly fields: string[] = [],
  ) {
    super(message);
  }
}

const Email = z.string().trim().max(254).regex(/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/, "invalid email");
const Honeypot = z.string().max(500).optional();

const ContactSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: Email,
  topic: z.enum(CONTACT_TOPICS.map((t) => t.value) as [string, ...string[]]),
  /** Optional order number the customer typed ("#1001"). Free text, never used as a lookup key. */
  orderRef: z.string().trim().max(40).optional(),
  message: z.string().trim().min(10).max(5000),
  website: Honeypot,
});

const SignupSchema = z.object({
  email: Email,
  source: z.string().trim().max(40).regex(/^[a-z0-9_ -]*$/i).optional(),
  website: Honeypot,
});

/** Strips control characters (except newline/tab in messages) so stored text is safe to show in the admin. */
function clean(text: string, multiline = false): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, "").trim();
}

function pick(raw: unknown, ...keys: string[]): unknown {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  for (const k of keys) if (typeof o[k] === "string" && (o[k] as string) !== "") return o[k];
  return typeof o[keys[0]!] === "string" ? o[keys[0]!] : undefined;
}

function issueFields(err: z.ZodError): string[] {
  return [...new Set(err.issues.map((i) => String(i.path[0] ?? "")).filter(Boolean))];
}

export interface FormResult {
  /** True when the honeypot was filled: nothing was stored, but the caller must answer as if it worked. */
  bot: boolean;
  /** A sign-up that was accepted, new or not, for add-ons (addons/signup.ts). Never tell the visitor which. */
  signup?: { email: string; source: string | null };
}

export async function submitContact(env: Env, rawInput: unknown, ctx: { country: string | null; waitUntil?: (p: Promise<unknown>) => void }): Promise<FormResult> {
  const parsed = ContactSchema.safeParse({
    name: pick(rawInput, "name"),
    email: pick(rawInput, "email"),
    topic: pick(rawInput, "topic"),
    orderRef: pick(rawInput, "orderRef", "orderNumber", "order", "order_ref"),
    message: pick(rawInput, "message"),
    website: pick(rawInput, "website"),
  });
  if (!parsed.success) throw new FormError("invalid_input", "invalid input", issueFields(parsed.error));
  const v = parsed.data;
  if (v.website && v.website.trim() !== "") return { bot: true };
  const country = ctx.country && /^[A-Za-z]{2}$/.test(ctx.country) ? ctx.country.toUpperCase() : null;
  const id = `msg_${crypto.randomUUID()}`;
  const email = v.email.toLowerCase();
  const statements = [
    env.DB.prepare("INSERT INTO contact_messages (id, brand_id, name, email, topic, order_ref, message, country) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(
      id,
      getBrandId(env),
      clean(v.name),
      email,
      v.topic,
      v.orderRef ? clean(v.orderRef) || null : null,
      clean(v.message, true),
      country,
    ),
  ];
  const brand = await env.DB.prepare("SELECT support_email FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ support_email: string }>();
  if (brand?.support_email) statements.push(queueEmailStatement(env, { kind: "contact_notification", ref: id, to: brand.support_email, replyTo: email, dedupeKey: `contact_notification:${id}`, dailyCap: CONTACT_EMAIL_DAILY_CAP }));
  await env.DB.batch(statements);
  ctx.waitUntil?.(flushOutbox(env));
  return { bot: false };
}

export async function submitSignup(env: Env, rawInput: unknown): Promise<FormResult> {
  const parsed = SignupSchema.safeParse({ email: pick(rawInput, "email"), source: pick(rawInput, "source"), website: pick(rawInput, "website") });
  if (!parsed.success) throw new FormError("invalid_input", "invalid input", issueFields(parsed.error));
  const v = parsed.data;
  if (v.website && v.website.trim() !== "") return { bot: true };
  const email = v.email.toLowerCase();
  const id = `sub_${crypto.randomUUID()}`;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO email_signups (id, brand_id, email, source) VALUES (?, ?, ?, ?) ON CONFLICT (brand_id, email) DO NOTHING").bind(id, getBrandId(env), email, v.source || null),
    // For add-ons (addons/events.ts). Only when the address is new: then the row above is there under this id.
    env.DB.prepare("INSERT INTO store_events (brand_id, type, ref) SELECT brand_id, 'subscriber.added', id FROM email_signups WHERE brand_id = ? AND id = ?").bind(getBrandId(env), id),
  ]);
  return { bot: false, signup: { email, source: v.source || null } };
}
