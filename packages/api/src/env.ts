import type { BrandEnv } from "@shopiflare/shared";

export interface Env extends BrandEnv {
  DB: D1Database;
  /** Static assets binding (`assets.binding` in wrangler.jsonc): `public/` holds the storefront theme files and the admin app. */
  ASSETS: Fetcher;
  /** R2 bucket for product and content media. Optional until the bucket exists: media routes answer 503 without it. */
  MEDIA?: R2Bucket;
  /**
   * Private R2 bucket for files that are sold (digital products). Optional: without it they go in MEDIA, under a prefix the Worker never serves.
   * Required as soon as MEDIA_BASE_URL is set, because then everything in MEDIA has a public address.
   */
  FILES?: R2Bucket;
  /** Public base URL for media when served from a custom R2 domain (no trailing slash). Unset: media is served by the Worker at `/media`. */
  MEDIA_BASE_URL?: string;
  /** Stripe webhook endpoint signing secret (`whsec_...`). Set with `wrangler secret put`; never commit it. */
  STRIPE_WEBHOOK_SECRET?: string;
  /** Stripe publishable key (`pk_test_...` until launch, then `pk_live_...`). Public by design, so it can live in wrangler.jsonc vars. /checkout shows "not available yet" without it. */
  STRIPE_PUBLISHABLE_KEY?: string;
  /** Stripe secret API key (`sk_...`, use a test key until launch). Set with `wrangler secret put`; never commit it. */
  STRIPE_SECRET_KEY?: string;
  /** Resend API key (`re_...`). Set with `wrangler secret put RESEND_API_KEY`; never commit it. Without it (or EMAIL_FROM) no email is sent. */
  RESEND_API_KEY?: string;
  /** Sender, for example `Shop Name <orders@mail.example.com>`; the domain must be verified in Resend. Not a secret, so a wrangler var. */
  EMAIL_FROM?: string;
  /** Google service account key (the whole JSON file) for the Merchant API sync. Set with `wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON`; never commit it. Without it the sync stays off. */
  GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  /** Exact hostname the admin answers on (for example `admin.example.com`). Unset means the admin is disabled. */
  ADMIN_HOSTNAME?: string;
  /** `https://<team>.cloudflareaccess.com`. Wrangler var. */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** audience tag of the Access application protecting the admin hostname. Wrangler var (not a secret). */
  CF_ACCESS_AUD?: string;
  /** `development` enables DEV_ADMIN_EMAIL. Never set in production. */
  ENVIRONMENT?: string;
  /** Local development only: treated as the signed-in admin when ENVIRONMENT is `development`. */
  DEV_ADMIN_EMAIL?: string;
}
