import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import type { ThemeRegistry } from "../storefront/themes.ts";
import { Actor, auditStatement, parseCountries } from "./audit.ts";
import { STRIPE_API_VERSION } from "./checkout.ts";
import { type SetupItem, buildSetupItems, loadSetupInputs } from "./dashboard.ts";
import { integrationStatus } from "./settings.ts";

// First-run onboarding: the welcome and the setup guide in the admin (docs/onboarding.md).
//
// The only thing stored is WHEN the owner dismissed the guide (`brands.onboarding_dismissed_at`, migration 0019). NULL = shown.
// Whether each step is done is never stored: it is worked out from the real data on every request, so the guide cannot disagree with the
// store (a step the owner completes by another route, in Settings or from the command line, turns done by itself).
//
// Cost: when the guide is dismissed (every install that existed before migration 0019, and every store whose owner closed it) the state
// is ONE indexed row read, because the admin asks for it on every load. The full state runs about a dozen small queries and is only
// computed while the guide is open or when the Setup guide screen asks for it (`full`).

export const STEP_IDS = ["basics", "look", "product", "payments", "policies", "online", "launch"] as const;
export type StepId = (typeof STEP_IDS)[number];
export type StepStatus = "done" | "partial" | "todo";

export interface OnboardingStep {
  id: StepId;
  title: string;
  status: StepStatus;
  done: boolean;
  /** One plain sentence saying what was found. */
  summary: string;
  /** What the step screen needs beyond the status. Never contains a secret value. */
  facts: Record<string, unknown>;
}

export interface OnboardingState {
  dismissed: boolean;
  dismissedAt: string | null;
  /** The store is older than the regrouped menu and its owner has not closed the note about it. */
  movedNote: boolean;
  /** Null when the guide is dismissed and the full state was not asked for. */
  steps: OnboardingStep[] | null;
  progress: { done: number; total: number; next: StepId | null } | null;
}

interface BrandOnboardingRow {
  onboarding_dismissed_at: string | null;
  moved_note: number;
  theme_id: string | null;
  theme_settings_json: string | null;
}

/** RFC 2606 reserves these names for documentation and testing: no real mailbox lives there, so an address on one is still a placeholder. */
const RESERVED_MAIL_DOMAIN = /(^|\.)(example\.(com|net|org)|test|example|invalid|localhost)$/i;
export function looksLikePlaceholderEmail(email: string): boolean {
  const at = email.lastIndexOf("@");
  return at < 1 || RESERVED_MAIL_DOMAIN.test(email.slice(at + 1).trim());
}

/** Same pattern the storefront uses before it hands the key to the checkout page. */
const PUBLISHABLE_KEY = /^pk_(test|live)_[A-Za-z0-9]{10,}$/;

const statusOf = (have: number, need: number): StepStatus => (have >= need ? "done" : have > 0 ? "partial" : "todo");
const step = (id: StepId, title: string, status: StepStatus, summary: string, facts: Record<string, unknown> = {}): OnboardingStep => ({ id, title, status, done: status === "done", summary, facts });
const list = (xs: string[]): string => xs.join(", ");

export async function getOnboardingState(env: Env, registry: ThemeRegistry, opts: { full?: boolean } = {}): Promise<OnboardingState> {
  const brandId = getBrandId(env);
  const row = await env.DB.prepare("SELECT onboarding_dismissed_at, moved_note, theme_id, theme_settings_json FROM brands WHERE id = ?").bind(brandId).first<BrandOnboardingRow>();
  const dismissedAt = row?.onboarding_dismissed_at ?? null;
  const dismissed = dismissedAt !== null;
  const movedNote = row?.moved_note === 1;
  if (dismissed && !opts.full) return { dismissed, dismissedAt, movedNote, steps: null, progress: null };

  const [inputs, products, integrations] = await Promise.all([
    loadSetupInputs(env),
    env.DB.prepare(
      "SELECT EXISTS (SELECT 1 FROM products WHERE brand_id = ? AND status = 'active') AS active, EXISTS (SELECT 1 FROM products WHERE brand_id = ? AND status = 'draft') AS draft",
    )
      .bind(brandId, brandId)
      .first<{ active: number; draft: number }>(),
    integrationStatus(env),
  ]);

  const steps: OnboardingStep[] = [];

  // 1. Store basics: the five things the storefront, emails and legal small print are built from.
  const brand = inputs.brand;
  const countries = parseCountries(brand.allowed_countries);
  const enabled = inputs.currencies.filter((c) => c.enabled === 1).map((c) => c.currency).sort();
  const missing: string[] = [];
  if (!brand.name.trim()) missing.push("store name");
  if (!brand.support_email.trim()) missing.push("support email");
  else if (looksLikePlaceholderEmail(brand.support_email)) missing.push("a real support email (the current one is on a reserved example domain)");
  if (!brand.legal_name || !brand.legal_name.trim()) missing.push("legal name");
  if (countries.length === 0) missing.push("countries you sell to");
  if (!enabled.includes(brand.default_currency)) missing.push("a default currency that is enabled");
  steps.push(
    step("basics", "Store basics", statusOf(5 - missing.length, 5), missing.length === 0 ? `${countries.length} countr${countries.length === 1 ? "y" : "ies"}, ${list(enabled)} enabled, default ${brand.default_currency}.` : `Still needed: ${list(missing)}.`, {
      missing, countries, defaultCurrency: brand.default_currency, enabledCurrencies: enabled,
    }),
  );

  // 2. Look: only when this install offers a theme picker. Done once the owner has made a choice (picked a theme or saved colours).
  if (registry.selectable) {
    const chosen = row?.theme_id != null || row?.theme_settings_json != null;
    steps.push(step("look", "Look", chosen ? "done" : "todo", chosen ? "You have chosen how the store looks." : "The store uses the default look. Pick a theme, or keep the default on purpose.", { selectable: true, chosen, defaultId: registry.defaultId }));
  }

  // 3. First product: a live product exists. A draft alone is "partial": customers cannot see or buy it.
  const live = products?.active === 1;
  const draft = products?.draft === 1;
  steps.push(
    step("product", "First product", live ? "done" : draft ? "partial" : "todo", live ? "At least one product is live." : draft ? "You have a draft product. Open it in the editor and publish it when it is ready." : "No products yet.", { live, draft }),
  );

  // 4. Payments: the two Worker secrets and the publishable key are present. Values never leave the Worker; only set / missing is reported.
  const stripe = integrations.stripe;
  const publishable = !env.STRIPE_PUBLISHABLE_KEY ? "missing" : PUBLISHABLE_KEY.test(env.STRIPE_PUBLISHABLE_KEY) ? "set" : "invalid";
  const have = [publishable === "set", stripe.secretKey === "set", stripe.webhookSecret === "set"].filter(Boolean).length;
  const payFacts = {
    publishableKey: publishable,
    secretKey: stripe.secretKey,
    webhookSecret: stripe.webhookSecret,
    mode: stripe.mode,
    webhookUrl: stripe.webhookUrl,
    events: stripe.events,
    apiVersion: STRIPE_API_VERSION,
    lastEvent: stripe.lastEvent,
  };
  const payMissing = [publishable !== "set" ? "STRIPE_PUBLISHABLE_KEY" : "", stripe.secretKey !== "set" ? "STRIPE_SECRET_KEY" : "", stripe.webhookSecret !== "set" ? "STRIPE_WEBHOOK_SECRET" : ""].filter(Boolean);
  steps.push(
    step("payments", "Payments", statusOf(have, 3), payMissing.length === 0 ? `Stripe keys are set (${stripe.mode === "unknown" ? "mode not detected" : `${stripe.mode} mode`}).` : `Not set yet: ${list(payMissing)}.`, payFacts),
  );

  // 5. Policies: done once the owner has saved delivery, returns and warranty wording. Until then the storefront shows the engine's built-in wording.
  const saved = Boolean(inputs.policyUpdatedBy);
  steps.push(step("policies", "Policies", saved ? "done" : "todo", saved ? `Your wording was last saved by ${inputs.policyUpdatedBy}.` : "Your own wording has not been saved yet, so the storefront still shows the built-in wording.", { saved }));

  // Only while the store runs on somebody's own computer: the step that puts it on the internet. A store that is online never sees it.
  if (env.ENVIRONMENT === "development" && (env.ADMIN_HOSTNAME === "127.0.0.1" || env.ADMIN_HOSTNAME === "localhost")) {
    steps.push(step("online", "Go online", "todo", "Your store runs only on this computer. Nobody else can see it yet."));
  }

  // 6. Launch checklist: the dashboard's own setup list. Done when every item on it is ok.
  const items: SetupItem[] = buildSetupItems(env, inputs);
  const okCount = items.filter((i) => i.status === "ok").length;
  steps.push(
    step("launch", "Launch checklist", okCount === items.length ? "done" : okCount > 0 ? "partial" : "todo", `${okCount} of ${items.length} checks pass.`, { items }),
  );

  const done = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done)?.id ?? null;
  return { dismissed, dismissedAt, movedNote, steps, progress: { done, total: steps.length, next } };
}

const Input = z.object({ actor: Actor }).strict();

async function currentDismissal(env: Env): Promise<string | null> {
  const row = await env.DB.prepare("SELECT onboarding_dismissed_at FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ onboarding_dismissed_at: string | null }>();
  return row?.onboarding_dismissed_at ?? null;
}

/** Closes the welcome and the guide. Safe to repeat: nothing is written (and nothing audited) when it is already closed. */
export async function dismissOnboarding(env: Env, registry: ThemeRegistry, rawInput: unknown): Promise<OnboardingState> {
  const input = Input.parse(rawInput);
  if ((await currentDismissal(env)) === null) {
    await env.DB.batch([
      env.DB.prepare("UPDATE brands SET onboarding_dismissed_at = datetime('now') WHERE id = ? AND onboarding_dismissed_at IS NULL").bind(getBrandId(env)),
      auditStatement(env, input.actor, "onboarding.dismiss", "brand", String(getBrandId(env)), null),
    ]);
  }
  return getOnboardingState(env, registry);
}

/** The owner has read what moved: the note goes away for everyone. Not audited, it changes nothing about the store. */
export async function closeMovedNote(env: Env): Promise<{ ok: true }> {
  await env.DB.prepare("UPDATE brands SET moved_note = 0 WHERE id = ? AND moved_note <> 0").bind(getBrandId(env)).run();
  return { ok: true };
}

/** Opens the guide again (from "Setup guide" in the admin). Returns the full state so the screen can draw at once. */
export async function reopenOnboarding(env: Env, registry: ThemeRegistry, rawInput: unknown): Promise<OnboardingState> {
  const input = Input.parse(rawInput);
  if ((await currentDismissal(env)) !== null) {
    await env.DB.batch([
      env.DB.prepare("UPDATE brands SET onboarding_dismissed_at = NULL WHERE id = ? AND onboarding_dismissed_at IS NOT NULL").bind(getBrandId(env)),
      auditStatement(env, input.actor, "onboarding.reopen", "brand", String(getBrandId(env)), null),
    ]);
  }
  return getOnboardingState(env, registry, { full: true });
}
