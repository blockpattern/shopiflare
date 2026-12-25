# shopiflare (the engine)

The reusable store engine: one Cloudflare Worker + one D1 database + one R2 bucket per install, one site per install.
This repo holds only the engine. A store (theme, seed, content, `wrangler.jsonc`, secrets) lives in its own repo and
depends on `@shopiflare/api` by version. Installs live in their own repos. Paid add-ons live in a private repo that pulls from this one; an `addons/` or
`shop/` folder never belongs here, and `pnpm check:boundaries` stops if there is one.

## Standards (non-negotiable)
- **Zero-bluff accuracy.** Never guess an API endpoint, webhook header, payload schema, config key or platform limit.
  Check current vendor docs, and mark anything unchecked `VERIFY`.
- **$0 fixed cost.** Workers Free: 100k requests/day, 10 ms CPU per request, 50 subrequests. D1 Free: 5M rows read and
  100k rows written a day, 50 queries per invocation. No Stripe SDK (use `fetch` + `crypto.subtle`); no image work in the
  Worker; paginate everything; index every query; webhooks must verify the signature and be idempotent.
- **Money** is integer minor units. Exchange rates are integer micro-units. Never floats for money.
- **Honest claims.** Nothing in the engine may default to marketing claims (compare-at prices, fake ratings, "SALE").

## Architecture rules
- **brand_id is kept.** Every table except `brands` and `webhook_events` has `brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id)`.
  Take the value from `getBrandId(env)` (`@shopiflare/shared`); never write the literal. Every repository query includes `brand_id`.
- **No store specifics in the engine** (`pnpm check:boundaries`): no store name, `RM-`, `AUD`, `AU`, supplier names in logic (tests may).
- **Service functions.** Admin logic lives in `packages/api/src/services/*` (zod-validated, writes `audit_log`); HTTP routes and the
  future MCP server are thin wrappers.
- **Migrations are additive only** (new tables, new nullable or defaulted columns). Never drop or rename in the same release as the
  code that stops using it, so an install can roll back a version against the new schema. An install runs migrations before deploying.
- **Admin routes** answer only on the admin hostname and validate the Cloudflare Access JWT on every request.
- **Releases are versions.** An install pins an exact `@shopiflare/api` version and bumps it deliberately. Any change an install
  must act on (new secret, new binding, new migration) is called out in `CHANGELOG.md`.

## Layout
- `packages/shared`  pure code shared by the engine and by themes (pricing, brand scoping, the Theme contract).
- `packages/themes`  themes that ship with Shopiflare (`themes/<id>/`, a registry in `src/index.ts`). Imports only `@shopiflare/shared`.
- `packages/api`     the engine. Ships `src/` (TypeScript source, bundled by the install's Wrangler), `migrations/`, `admin/public/`
  (the admin app), `scripts/` (`build-assets.mjs`, `seed-bundle.mjs`). Tests: `test/`, `admin/test/`.

## Commands
`pnpm install`, then `pnpm check` (typecheck + boundaries + tests). `pnpm demo` runs the sample store, `pnpm new-store` makes a store.

## Themes
`docs/themes.md`. `createWorker({ theme })` must keep working exactly as it does for existing installs; run `scripts/render-guard.sh` on an
install before and after any change to the storefront path and require identical output. Every bundled theme must pass `checkTheme`.

## Wiki
The GitHub wiki is made from the README and `docs/` by `scripts/wiki.mjs` after every push to `main`. Change the words there, never in the wiki. A new README section or
guide needs a line in `GROUPS`.

## Secrets
Never commit secrets. The engine reads secrets from the Worker env; an install sets them.
