# Welcome and setup guide

A new owner meets Shopiflare in this order:

1. **`pnpm new-store`** (`scripts/new-store.mjs`): a few questions, then a store of their own runs on their computer.
2. **The Welcome and the Setup guide** in its admin: this document.
3. **`pnpm go-live`** (`packages/api/scripts/go-live.mjs`), which the guide's **Go online** step explains: Cloudflare account, web address, database, the lock on
   the admin, deploy. It carries the owner's products, pages, pictures and settings to the new database, and can be stopped and run again.
4. The guide again, online, for payments and the launch checklist.

If the lock (Cloudflare Access) is not finished, the admin's address shows what is missing and what to do (`closedPage` in `src/admin/shell.ts`) instead of
a bare error. Step 5 of the guide, Go online, exists only while the store runs on somebody's own computer.

A new owner's first visit opens a short **Welcome** over Home, which leads into a step-by-step **Setup guide**. Both are one dialog (full
screen on a phone), so the page under it keeps its place. It opens again from the **Setup** button in the top bar, the card on Home, the
account menu or search. Its address is `#/?setup=<step>`; old `#/setup` links still work.

## What the owner sees

1. **Welcome** (first visit in a browser): two sentences and two buttons, **Start setup** or **Look around first**.
2. **The guide**: one step at a time with the progress on top, and **Back**, **Skip**, **Save and continue** and **Finish later** below.
   - Esc, the X and Finish later all mean the same: close it, keep everything saved so far, and start at the same step next time. If something
     typed is not saved it asks first.
   - The first product is made as a draft; **Open the full editor** goes to it, and the Setup button returns to the same step.
   - **Finish setup** on the last step ends the reminders (`onboarding.dismiss`), after saying how many steps are not done.

| Step | Done when (real data, checked on every request) | Writes through |
|---|---|---|
| Store basics | store name set; support email set and **not** on a reserved example domain (RFC 2606: `example.com/.net/.org`, `.test`, `.example`, `.invalid`, `.localhost`); legal name set; at least one country; the default currency is enabled. Partial when some of the five hold. | `PUT /api/admin/settings/brand`, `PUT /api/admin/settings/markets` (owner) |
| Look | A theme was picked or its colours saved (`brands.theme_id` or `theme_settings_json` is not NULL). **Only a step when the install offers a picker** (`selectable`); otherwise it is left out. "Keep this theme" counts as a choice. | `PUT /api/admin/theme/active`, `PUT /api/admin/theme/settings` (owner) |
| First product | A product with status `active` exists. Partial when only a draft exists (customers cannot buy a draft). | `POST /api/admin/products`, then `POST /api/admin/products/:id/variants` (owner). The product is created as a draft and the full editor does the rest. |
| Payments | `STRIPE_PUBLISHABLE_KEY` (a wrangler variable, must look like `pk_test_`/`pk_live_`), `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are all present on the Worker. Partial when some are. | Nothing. Read only. |
| Policies | The owner saved the policy wording (`content_blocks.policy_copy` has an `updated_by`). The built-in wording does not count. | `PUT /api/admin/content/policy_copy` |
| Launch checklist | Every item of the Dashboard's Setup checklist is `ok`. Partial when some are. | Nothing. Read only. |

Skipped steps, the step where the owner stopped and "the welcome has been seen" are remembered in the browser only (`localStorage`, key
`shopiflare.onboarding.v1`). They are never sent to the server. A step that is done is shown as done even if it was skipped.

### Things the guide will not do

- **It never accepts, shows or stores a secret key.** The Payments step shows only set / missing, and numbered instructions that put
  secrets on the Worker with `wrangler secret put`.
- **It never pre-fills a claim.** The policy fields start empty when the store is still showing the built-in wording, and the screen says
  so. Delivery, returns and warranty are the owner's words.
- It does not invent product copy, prices, ratings or "free shipping".

## How the state is worked out

`GET /api/admin/onboarding` (any staff member) returns:

```
{ dismissed, dismissedAt,
  steps: [{ id, title, status: "done"|"partial"|"todo", done, summary, facts }] | null,
  progress: { done, total, next } | null }
```

- `facts` carries what the step screen needs (for Payments: which values are set, the mode, the webhook URL, the event names, the pinned
  API version; for Launch: the checklist items). It never contains a secret value.
- Only **one** thing is stored: `brands.onboarding_dismissed_at` (migration 0019). Done flags are never stored, so they cannot go stale and
  a step finished anywhere else (Settings, the product editor, `wrangler`) turns done by itself.
- **Cost.** When the guide is dismissed the state is one indexed row read, because the admin asks for it on every load. Opening the
  guide (or `?full=1`) runs about a dozen small queries (a test asserts it stays well under D1's 50 per invocation). The checklist
  queries are shared with the Dashboard (`loadSetupInputs` and `buildSetupItems` in `services/dashboard.ts`), so the two can never
  disagree about what "ok" means.
- `POST /api/admin/onboarding/dismiss` and `/reopen` are **owner only**, are idempotent, and write an `audit_log` row
  (`onboarding.dismiss`, `onboarding.reopen`) only when something changes. They return the new state.

## Migration 0019 and existing installs

`0019_onboarding.sql` adds `brands.onboarding_dismissed_at TEXT` (nullable) and then runs
`UPDATE brands SET onboarding_dismissed_at = datetime('now') WHERE onboarding_dismissed_at IS NULL`.

- A brand row that exists **when the migration runs** belongs to an install that is already set up: it is marked dismissed, so nothing
  appears after an upgrade. Its owner can still open **Setup guide** from the account menu.
- A brand row inserted **after** the migrations (a fresh install's seed) stays NULL, so the first visit shows the Welcome.
  Tests prove both (`packages/api/test/onboarding.test.ts`).
- A fresh install should therefore insert its brand row in its seed, after `wrangler d1 migrations apply`, as installs already do.

## Hiding or extending it

- **Hide it for a store:** insert the brand row with `onboarding_dismissed_at` set in the install's seed (for example `datetime('now')`),
  or let the owner press **Finish setup**. There is no engine option to remove the entry in the account menu.
- **Extend it:** there is no plug-in point yet. The steps are defined in `packages/api/src/services/onboarding.ts` (what "done" means) and
  `packages/api/admin/public/js/screens/onboarding-steps.js` (the screen), so a new step is a change to the engine, with a test. This
  keeps the guide honest: a step you cannot test against real data should not exist.

## Vendor facts used in the Payments step

Read on 2026-12-22. The guide shows these links next to each instruction.

- Stripe keys: <https://docs.stripe.com/keys> (API keys page; test keys `sk_test_`/`pk_test_`; live secret keys `sk_live_` or `rk_live_`, shown once).
- Stripe webhooks: <https://docs.stripe.com/webhooks> (Workbench, Webhooks, **Create an event destination**, **Your account**, payload
  format **Thin** or **Snapshot**, then **Webhook endpoint** and the URL; the `whsec_` secret under **Reveal secret**).
- Worker secrets: <https://developers.cloudflare.com/workers/configuration/secrets/> (`npx wrangler secret put <KEY>`; it deploys at once).
- Wrangler `vars`: <https://developers.cloudflare.com/workers/wrangler/configuration/> ("a map of environment variables to set when deploying").

`VERIFY` (not settled by those pages, shown as such in the UI):

- **Snapshot, not Thin.** The engine reads the classic event shape (`data.object`), so the guide says to choose Snapshot. That comes from
  the engine's code, not from a Stripe statement. Confirm with a real test-mode event (already an open item in `docs/verify.md`).
- **API version on the destination.** Stripe asks for one on snapshot destinations. The guide shows the version the engine pins
  (`STRIPE_API_VERSION`) and says to choose the same (see `docs/verify.md`).
- That a changed wrangler `vars` entry needs a redeploy: the Wrangler page ties `vars` to deploy time but does not say it in words.
- Dashboard menu names change over time. The guide says so and links the docs.

## Trying it

`pnpm demo:reset` then `pnpm demo`: the demo's seed inserts its brand after the migrations, so the first visit to the admin opens the
Welcome. (An existing `demo/.state` that was created before migration 0019 is backfilled like any upgraded install: reset it, or use
**Setup guide** in the account menu.)

## Checked

`packages/api/admin/test/setup-guide.test.ts` walks a new store through it. In headless Chrome it was walked with the keyboard alone at 390, 768
and 1440 px, light and dark: no axe WCAG 2.2 AA violations, no sideways scrolling. Not checked: Safari, Firefox and a real screen reader.
