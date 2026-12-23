import type { Env } from "../env.ts";

/** True when both the Resend API key and the sender address are set. Kept apart from email.ts so settings.ts can use it without an import cycle. */
export function emailConfigured(env: Env): boolean {
  return Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);
}
