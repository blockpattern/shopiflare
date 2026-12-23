import type { Env } from "../env.ts";
import { emailConfigured } from "./email-config.ts";

// Are customer accounts on? Kept apart from accounts.ts so the storefront's shared data and the add-ons' emails can ask without an import cycle.
// The setting is a `content_blocks` row like the other settings that have no table of their own.

export const ACCOUNTS_KEY = "settings.accounts";
/** Sign-in emails in one day (UTC, as the provider counts), unless the owner chose another number. */
export const SIGN_IN_EMAILS_A_DAY = 20;
export const MAX_SIGN_IN_EMAILS_A_DAY = 2_000;

export interface AccountSettings {
  enabled: boolean;
  dailyEmails: number;
}

function read(json: string | null | undefined): { enabled?: unknown; dailyEmails?: unknown } | null {
  try {
    return json ? (JSON.parse(json) as { enabled?: unknown; dailyEmails?: unknown } | null) : null;
  } catch {
    return null; // unreadable: off
  }
}

export function parseAccountSettings(json: string | null | undefined): AccountSettings {
  const v = read(json);
  const n = v?.dailyEmails;
  return { enabled: v?.enabled === true, dailyEmails: typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_SIGN_IN_EMAILS_A_DAY ? n : SIGN_IN_EMAILS_A_DAY };
}

/** The Worker runs on somebody's computer: codes may go to the terminal when there is no email service. The address is checked as well, see `codeToTerminal`. */
export const isDevelopment = (env: Env): boolean => env.ENVIRONMENT === "development";

/** What is missing before codes can be sent. */
export const missingForAccounts = (env: Env): ("RESEND_API_KEY" | "EMAIL_FROM")[] => (isDevelopment(env) ? [] : (["RESEND_API_KEY", "EMAIL_FROM"] as const).filter((k) => !env[k]));

/** On in Settings, and codes can go out. A store that loses its email service shows no accounts until it is back. */
export const accountsOn = (env: Env, json: string | null | undefined): boolean => parseAccountSettings(json).enabled && (emailConfigured(env) || isDevelopment(env));
