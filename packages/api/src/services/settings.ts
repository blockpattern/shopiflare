import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, assertNoMarkers, auditStatement, bumpVersionStatement, currentVersion, loadBrand, notFound, parseCountries, safeJson } from "./audit.ts";
import { forgetAnalyticsConfig } from "../analytics/salt.ts";
import { canonicalTimeZone } from "../analytics/time.ts";
import { emailConfigured } from "./email-config.ts";
import { STRIPE_WEBHOOK_EVENTS, stripeKeyMode } from "./dashboard.ts";

// Settings: brand fields, markets, tax, checkout limits, email templates, staff and integration status.
// Brand, markets and tax live on the `brands` row. Checkout limits and email templates have no table of their own, so they are
// stored as `content_blocks` rows under the `settings.*` keys (not part of the storefront content keys).

/** Must equal MAX_QUANTITY_PER_LINE in services/checkout.ts (a test asserts it): the cart schema cannot exceed that constant. */
export const CHECKOUT_QTY_CEILING = 10;
const CHECKOUT_KEY = "settings.checkout";
const EMAILS_KEY = "settings.emails";
const DOWNLOADS_KEY = "settings.downloads";

export const EMAIL_TEMPLATE_KEYS = ["order_confirmation", "shipping_notice", "refund_notice", "contact_reply"] as const;
export type EmailTemplateKey = (typeof EMAIL_TEMPLATE_KEYS)[number];
const TemplateSchema = z.object({ subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(5000) });
export type EmailTemplate = z.infer<typeof TemplateSchema>;

/** Neutral starting points: no delivery, warranty or returns claims (those come from the policy copy). Placeholders are `{{name}}`. */
export const DEFAULT_EMAIL_TEMPLATES: Record<EmailTemplateKey, EmailTemplate> = {
  order_confirmation: { subject: "Your order {{order_reference}}", body: "Hi {{customer_name}},\n\nThanks for your order {{order_reference}}.\n\n{{order_summary}}\nTotal: {{order_total}}\n\n{{downloads}}\n\nYou can follow your order any time here: {{order_url}}\n\nQuestions? Reply to this email or write to {{support_email}}.\n\n{{store_name}}" },
  shipping_notice: { subject: "Your order {{order_reference}} has shipped", body: "Hi {{customer_name}},\n\nYour order {{order_reference}} is on its way. Tracking number: {{tracking_number}}.\nFollow it here: {{order_url}}\n\n{{store_name}}" },
  refund_notice: { subject: "Your refund for order {{order_reference}}", body: "Hi {{customer_name}},\n\nWe have refunded {{refund_amount}} for order {{order_reference}}.\n\n{{store_name}}" },
  contact_reply: { subject: "Re: your message to {{store_name}}", body: "Hi {{customer_name}},\n\n\n\n{{store_name}} support" },
};

// ---------------------------------------------------------------------------------------------------------------------
// Checkout settings (also read by the checkout service)

export async function loadCheckoutSettings(env: Env): Promise<{ maxQtyPerLine: number }> {
  const row = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?").bind(getBrandId(env), CHECKOUT_KEY).first<{ value_json: string }>();
  const v = safeJson(row?.value_json) as { maxQtyPerLine?: unknown } | null;
  const n = typeof v?.maxQtyPerLine === "number" && Number.isInteger(v.maxQtyPerLine) ? v.maxQtyPerLine : CHECKOUT_QTY_CEILING;
  return { maxQtyPerLine: Math.min(CHECKOUT_QTY_CEILING, Math.max(1, n)) };
}

/** The per-line quantity limit the checkout enforces (cheap helper for the storefront cart). */
export async function loadMaxQtyPerLine(env: Env): Promise<number> {
  return (await loadCheckoutSettings(env)).maxQtyPerLine;
}

function upsertBlock(env: Env, key: string, value: unknown, actor: string): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO content_blocks (brand_id, key, value_json, updated_at, updated_by) VALUES (?, ?, ?, datetime('now'), ?) " +
      "ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
  ).bind(getBrandId(env), key, JSON.stringify(value), actor);
}

const CheckoutInput = z.object({ actor: Actor, maxQtyPerLine: z.number().int().min(1).max(CHECKOUT_QTY_CEILING) }).strict();

export async function updateCheckoutSettings(env: Env, rawInput: unknown) {
  const input = CheckoutInput.parse(rawInput);
  const before = await loadCheckoutSettings(env);
  await env.DB.batch([
    upsertBlock(env, CHECKOUT_KEY, { maxQtyPerLine: input.maxQtyPerLine }, input.actor),
    auditStatement(env, input.actor, "settings.checkout", "settings", "checkout", { before, after: { maxQtyPerLine: input.maxQtyPerLine } }),
    bumpVersionStatement(env), // the cart limit is rendered into storefront pages
  ]);
  return { checkout: { maxQtyPerLine: input.maxQtyPerLine, hardMaxQtyPerLine: CHECKOUT_QTY_CEILING } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Downloads of digital products: how often each file of a new order can be downloaded, and for how many days. Null = no limit.

export const DEFAULT_DOWNLOADS = { limit: 5, days: 30 } as const;
export interface DownloadSettings {
  limit: number | null;
  days: number | null;
}
const DownloadsValue = z.object({ limit: z.number().int().min(1).max(1000).nullable(), days: z.number().int().min(1).max(3650).nullable() });

export async function loadDownloadSettings(env: Env): Promise<DownloadSettings> {
  const row = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?").bind(getBrandId(env), DOWNLOADS_KEY).first<{ value_json: string }>();
  const parsed = DownloadsValue.safeParse(safeJson(row?.value_json));
  return parsed.success ? parsed.data : { ...DEFAULT_DOWNLOADS };
}

/** For new orders only: an order keeps what it was sold with. */
export async function updateDownloadSettings(env: Env, rawInput: unknown): Promise<{ downloads: DownloadSettings }> {
  const { actor, ...after } = DownloadsValue.extend({ actor: Actor }).strict().parse(rawInput);
  const before = await loadDownloadSettings(env);
  await env.DB.batch([upsertBlock(env, DOWNLOADS_KEY, after, actor), auditStatement(env, actor, "settings.downloads", "settings", "downloads", { before, after })]);
  return { downloads: after };
}

// ---------------------------------------------------------------------------------------------------------------------
// Email templates (sent through Resend, see services/email.ts)

export async function loadEmailTemplates(env: Env): Promise<Record<EmailTemplateKey, EmailTemplate>> {
  const row = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?").bind(getBrandId(env), EMAILS_KEY).first<{ value_json: string }>();
  const stored = (safeJson(row?.value_json) ?? {}) as Partial<Record<EmailTemplateKey, unknown>>;
  const out = { ...DEFAULT_EMAIL_TEMPLATES };
  for (const k of EMAIL_TEMPLATE_KEYS) {
    const parsed = TemplateSchema.safeParse(stored[k]);
    if (parsed.success) out[k] = parsed.data;
  }
  return out;
}

const EmailsInput = z
  .object({
    actor: Actor,
    templates: z.object({ order_confirmation: TemplateSchema, shipping_notice: TemplateSchema, refund_notice: TemplateSchema, contact_reply: TemplateSchema }).partial().strict(),
  })
  .strict();

export async function updateEmailTemplates(env: Env, rawInput: unknown) {
  const input = EmailsInput.parse(rawInput);
  assertNoMarkers(input.templates, "templates");
  const before = await loadEmailTemplates(env);
  const after = { ...before, ...input.templates } as Record<EmailTemplateKey, EmailTemplate>;
  await env.DB.batch([upsertBlock(env, EMAILS_KEY, after, input.actor), auditStatement(env, input.actor, "settings.emails", "settings", "emails", { changed: Object.keys(input.templates) })]);
  return { emails: { sendingConfigured: emailConfigured(env), templates: after }, note: emailConfigured(env) ? "Templates saved." : "Templates saved. Email sending is not set up yet (RESEND_API_KEY and EMAIL_FROM), so nothing is sent." };
}

// ---------------------------------------------------------------------------------------------------------------------
// Brand, markets, tax

const Optional = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((v) => (v === "" ? null : v))
    .nullable();

const BrandInput = z
  .object({
    actor: Actor,
    name: z.string().trim().min(1).max(80).optional(),
    legalName: Optional(120).optional(),
    abn: Optional(40).optional(),
    businessAddress: Optional(300).optional(),
    phone: Optional(40).optional(),
    supportEmail: z.email().max(254).optional(),
    logoR2Key: Optional(300).optional(),
    adminLogoR2Key: Optional(300).optional(),
    // IANA name (for example Australia/Sydney). Stored in its canonical spelling. Analytics only: changing it does not re-bucket old data.
    timezone: z
      .string()
      .trim()
      .refine((v) => canonicalTimeZone(v) !== null, "must be an IANA time zone such as Australia/Sydney")
      .transform((v) => canonicalTimeZone(v) as string)
      .optional(),
  })
  .strict();

function brandView(b: Awaited<ReturnType<typeof loadBrand>>) {
  return { name: b.name, legalName: b.legal_name, abn: b.abn, businessAddress: b.business_address, phone: b.phone, supportEmail: b.support_email, logoR2Key: b.logo_r2_key, adminLogoR2Key: b.admin_logo_r2_key, timezone: b.timezone, domain: b.domain, orderPrefix: b.order_prefix };
}

export async function updateBrandSettings(env: Env, rawInput: unknown) {
  const input = BrandInput.parse(rawInput);
  const before = await loadBrand(env);
  const sets: string[] = [];
  const params: (string | null)[] = [];
  const diff: Record<string, { from: unknown; to: unknown }> = {};
  const set = (col: string, key: string, from: unknown, to: string | null | undefined) => {
    if (to === undefined || to === from) return;
    sets.push(`${col} = ?`);
    params.push(to);
    diff[key] = { from, to };
  };
  set("name", "name", before.name, input.name);
  set("legal_name", "legalName", before.legal_name, input.legalName);
  set("abn", "abn", before.abn, input.abn);
  set("business_address", "businessAddress", before.business_address, input.businessAddress);
  set("phone", "phone", before.phone, input.phone);
  set("support_email", "supportEmail", before.support_email, input.supportEmail);
  set("logo_r2_key", "logoR2Key", before.logo_r2_key, input.logoR2Key);
  set("admin_logo_r2_key", "adminLogoR2Key", before.admin_logo_r2_key, input.adminLogoR2Key);
  set("timezone", "timezone", before.timezone, input.timezone);
  if (sets.length === 0) return { brand: brandView(before), contentVersion: before.content_version };
  assertNoMarkers(Object.fromEntries(Object.entries(diff).map(([k, v]) => [k, v.to])), "brand");
  // The admin logo and the analytics time zone are only used behind the admin and by the beacon, so changing them must not flush the storefront's edge cache.
  const publicChange = Object.keys(diff).some((k) => k !== "adminLogoR2Key" && k !== "timezone");
  await env.DB.batch([
    env.DB.prepare(`UPDATE brands SET ${sets.join(", ")} WHERE id = ?`).bind(...params, getBrandId(env)),
    auditStatement(env, input.actor, "settings.brand", "settings", "brand", diff),
    ...(publicChange ? [bumpVersionStatement(env)] : []),
  ]);
  forgetAnalyticsConfig(env); // this isolate's beacon handler picks up the new zone at once; others within a minute
  const after = await loadBrand(env);
  return { brand: brandView(after), contentVersion: after.content_version };
}

const MarketsInput = z
  .object({
    actor: Actor,
    allowedCountries: z
      .array(z.string().trim().regex(/^[A-Za-z]{2}$/).transform((c) => c.toUpperCase()))
      .min(1)
      .max(250), // every country there is: a store of files sells everywhere
    defaultCurrency: z.string().trim().regex(/^[A-Za-z]{3}$/).transform((c) => c.toUpperCase()),
  })
  .strict();

async function marketsView(env: Env) {
  const brand = await loadBrand(env);
  const currencies = (await env.DB.prepare("SELECT currency, symbol, enabled FROM brand_currencies WHERE brand_id = ? ORDER BY currency").bind(getBrandId(env)).all<{ currency: string; symbol: string; enabled: number }>()).results;
  return {
    allowedCountries: parseCountries(brand.allowed_countries),
    defaultCurrency: brand.default_currency,
    currencies: currencies.map((c) => ({ currency: c.currency, symbol: c.symbol, enabled: c.enabled === 1 })),
  };
}

export async function updateMarkets(env: Env, rawInput: unknown) {
  const input = MarketsInput.parse(rawInput);
  const brandId = getBrandId(env);
  const countries = [...new Set(input.allowedCountries)];
  const enabled = await env.DB.prepare("SELECT 1 AS ok FROM brand_currencies WHERE brand_id = ? AND currency = ? AND enabled = 1").bind(brandId, input.defaultCurrency).first();
  if (!enabled) throw new ServiceError("currency_not_enabled", `${input.defaultCurrency} is not an enabled currency`, 409);
  const before = await loadBrand(env);
  await env.DB.batch([
    env.DB.prepare("UPDATE brands SET allowed_countries = ?, default_currency = ? WHERE id = ?").bind(JSON.stringify(countries), input.defaultCurrency, brandId),
    auditStatement(env, input.actor, "settings.markets", "settings", "markets", {
      before: { allowedCountries: parseCountries(before.allowed_countries), defaultCurrency: before.default_currency },
      after: { allowedCountries: countries, defaultCurrency: input.defaultCurrency },
    }),
    bumpVersionStatement(env),
  ]);
  return { markets: await marketsView(env), contentVersion: await currentVersion(env) };
}

const TaxInput = z
  .object({ actor: Actor, mode: z.enum(["none", "gst_inclusive"]), rateBp: z.number().int().min(0).max(5000) })
  .strict()
  .refine((t) => t.mode === "none" || t.rateBp > 0, { message: "rateBp: a tax-inclusive mode needs a rate above 0", path: ["rateBp"] });

export async function updateTax(env: Env, rawInput: unknown) {
  const input = TaxInput.parse(rawInput);
  const before = await loadBrand(env);
  const rateBp = input.mode === "none" ? 0 : input.rateBp;
  await env.DB.batch([
    env.DB.prepare("UPDATE brands SET tax_mode = ?, tax_rate_bp = ? WHERE id = ?").bind(input.mode, rateBp, getBrandId(env)),
    auditStatement(env, input.actor, "settings.tax", "settings", "tax", { before: { mode: before.tax_mode, rateBp: before.tax_rate_bp }, after: { mode: input.mode, rateBp } }),
    bumpVersionStatement(env),
  ]);
  return { tax: { mode: input.mode, rateBp } };
}

const PreviewInput = z.object({ mode: z.enum(["none", "gst_inclusive"]).default("gst_inclusive"), rateBp: z.number().int().min(0).max(5000), priceMinor: z.number().int().min(0).max(99_999_999) });

/** Tax contained in a tax-inclusive price: price * rate / (10000 + rate), rounded half up (integer maths only). */
export function taxPreview(rawInput: unknown) {
  const i = PreviewInput.parse(rawInput);
  const taxMinor = i.mode === "none" ? 0 : Math.floor((i.priceMinor * i.rateBp * 2 + (10000 + i.rateBp)) / (2 * (10000 + i.rateBp)));
  return { priceMinor: i.priceMinor, taxMinor, netMinor: i.priceMinor - taxMinor };
}

// ---------------------------------------------------------------------------------------------------------------------
// Integrations and the settings screen

export async function integrationStatus(env: Env) {
  const brand = await loadBrand(env);
  const last = await env.DB.prepare("SELECT event_id, event_type, processed_at FROM webhook_events ORDER BY rowid DESC LIMIT 1").first<{ event_id: string; event_type: string; processed_at: string }>();
  return {
    stripe: {
      secretKey: env.STRIPE_SECRET_KEY ? "set" : "missing",
      mode: stripeKeyMode(env.STRIPE_SECRET_KEY),
      webhookSecret: env.STRIPE_WEBHOOK_SECRET ? "set" : "missing",
      webhookUrl: `https://${brand.domain}/api/stripe/webhook`,
      events: STRIPE_WEBHOOK_EVENTS,
      lastEvent: last ? { id: last.event_id, type: last.event_type, processedAt: last.processed_at } : null,
    },
    access: {
      configured: Boolean(env.ADMIN_HOSTNAME && env.CF_ACCESS_TEAM_DOMAIN && env.CF_ACCESS_AUD),
      hostname: env.ADMIN_HOSTNAME ?? null,
      devBypass: env.ENVIRONMENT === "development" && Boolean(env.DEV_ADMIN_EMAIL),
    },
    media: { bound: Boolean(env.MEDIA), baseUrl: env.MEDIA_BASE_URL ?? null },
    environment: env.ENVIRONMENT ?? null,
  };
}

export async function getSettings(env: Env) {
  const [brand, markets, checkout, downloads, templates, integrations, staff] = await Promise.all([
    loadBrand(env),
    marketsView(env),
    loadCheckoutSettings(env),
    loadDownloadSettings(env),
    loadEmailTemplates(env),
    integrationStatus(env),
    env.DB.prepare("SELECT COUNT(*) AS n FROM staff WHERE brand_id = ?").bind(getBrandId(env)).first<{ n: number }>(),
  ]);
  return {
    brand: brandView(brand),
    markets,
    tax: { mode: brand.tax_mode, rateBp: brand.tax_rate_bp },
    checkout: { ...checkout, hardMaxQtyPerLine: CHECKOUT_QTY_CEILING },
    downloads,
    emails: { sendingConfigured: emailConfigured(env), templates },
    integrations,
    staffCount: staff?.n ?? 0,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Staff. Roles: owner | staff. The last owner can never be removed or demoted (the guard is inside the SQL, so it also holds under races).

const EmailField = z.email().max(254).transform((e) => e.toLowerCase());
const RoleField = z.enum(["owner", "staff"]);
const StaffAdd = z.object({ actor: Actor, email: EmailField, role: RoleField }).strict();
const StaffRole = z.object({ actor: Actor, email: EmailField, role: RoleField }).strict();
const StaffRemove = z.object({ actor: Actor, email: EmailField }).strict();

export async function listStaff(env: Env) {
  const rows = (await env.DB.prepare("SELECT email, role FROM staff WHERE brand_id = ? ORDER BY role, email").bind(getBrandId(env)).all<{ email: string; role: string }>()).results;
  return { staff: rows };
}

async function findStaff(env: Env, email: string): Promise<{ email: string; role: string } | null> {
  return env.DB.prepare("SELECT email, role FROM staff WHERE brand_id = ? AND lower(email) = ?").bind(getBrandId(env), email).first<{ email: string; role: string }>();
}

export async function addStaff(env: Env, rawInput: unknown) {
  const input = StaffAdd.parse(rawInput);
  if (await findStaff(env, input.email)) throw new ServiceError("already_exists", "that email is already on the staff list", 409);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO staff (brand_id, email, role) VALUES (?, ?, ?)").bind(getBrandId(env), input.email, input.role),
    auditStatement(env, input.actor, "staff.add", "staff", input.email, { role: input.role }),
  ]);
  return { staff: { email: input.email, role: input.role } };
}

export async function setStaffRole(env: Env, rawInput: unknown) {
  const input = StaffRole.parse(rawInput);
  const brandId = getBrandId(env);
  const existing = await findStaff(env, input.email);
  if (!existing) throw notFound("staff member");
  if (existing.role === input.role) return { staff: existing };
  const lastOwnerGuard = input.role === "staff" && existing.role === "owner" ? " AND (SELECT COUNT(*) FROM staff WHERE brand_id = ? AND role = 'owner') > 1" : "";
  const params: (string | number)[] = [input.role, brandId, input.email];
  if (lastOwnerGuard) params.push(brandId);
  await env.DB.prepare(`UPDATE staff SET role = ? WHERE brand_id = ? AND lower(email) = ?${lastOwnerGuard}`).bind(...params).run();
  const after = await findStaff(env, input.email);
  if (after?.role !== input.role) throw new ServiceError("last_owner", "there must always be at least one owner", 409);
  await auditStatement(env, input.actor, "staff.role", "staff", input.email, { from: existing.role, to: input.role }).run();
  return { staff: after };
}

export async function removeStaff(env: Env, rawInput: unknown) {
  const input = StaffRemove.parse(rawInput);
  const brandId = getBrandId(env);
  const existing = await findStaff(env, input.email);
  if (!existing) throw notFound("staff member");
  await env.DB.prepare(
    "DELETE FROM staff WHERE brand_id = ? AND lower(email) = ? AND (role != 'owner' OR (SELECT COUNT(*) FROM staff WHERE brand_id = ? AND role = 'owner') > 1)",
  )
    .bind(brandId, input.email, brandId)
    .run();
  if (await findStaff(env, input.email)) throw new ServiceError("last_owner", "there must always be at least one owner", 409);
  await auditStatement(env, input.actor, "staff.remove", "staff", input.email, { role: existing.role }).run();
  return { ok: true };
}

/** What the admin shell shows in its sidebar and browser tab: the store name and the admin logo (falling back to the store logo). */
export async function adminBranding(env: Env) {
  const b = await loadBrand(env);
  // storeUrl: the public storefront (the admin runs on its own hostname, so a relative "/" link would reopen the admin).
  return { name: b.name, logoR2Key: b.admin_logo_r2_key ?? b.logo_r2_key, storeUrl: b.domain ? `https://${b.domain}` : null };
}
