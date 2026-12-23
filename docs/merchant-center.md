# Google Merchant Center sync (Merchant API v1)

Sends active products to Google Merchant Center and reads Google's approval status and issues back into
Settings > Google Shopping. Replaces the Content API for Shopping, which Google shut down on 18 August 2026
(developers.google.com/shopping-content/guides/sunset, read 2026-12-15).

**Not tested with a real Google account yet.** It was written from Google's documentation and is covered by tests with made-up answers. The open points are at the end of
this page.

## What it does
- One **offer** per variant per country. Countries come from the enabled currencies' `countries_json`, limited to `brands.allowed_countries`
  (we never advertise where we do not ship). Feed label = country code, language = the saved language.
- Landing page is `/products/<slug>?variant=<id>&currency=<CUR>`, so the price Google crawls is the price in the feed.
- Price is `variant_prices` (what checkout charges), as micros. Availability from `in_stock`, which follows the stock count. A variant on back order is sent as out of stock, because Google asks for a date with "backorder" and the store has none. Condition and brand are Settings values.
- Held back (never sent, reason shown): `[CONFIRM`/`[TODO` text, no description, no image, no price for that currency, SKU with a space, `/`, `%` or `~`.
- Unpublished products, removed variants and countries we stop shipping to are deleted from Google using the `name` Google returned on insert.
- Hourly Cron Trigger (`17 * * * *`) plus an owner-only "Sync now". Only changed offers are sent (SHA-256 of what was sent).
- Not sent (set in Merchant Center): shipping, returns, tax. GTIN/MPN (we send `identifierExists: false`).

## Free-plan budget (measured in tests, 12 offers)
First run: 20 D1 statements, 14 fetches. Idle hourly run: 7 D1 statements, 0 fetches. Caps: 15 Google calls per run (20 max),
12 status writes per run, token cached per isolate. Limits: 50 subrequests, 50 D1 queries, 10 ms CPU per invocation.

## One-time setup
1. Google Cloud: create/pick a project, enable the Merchant API, create a service account and a JSON key.
2. Merchant Center > Settings > Access and services > Add person: the service account email, role Admin.
3. `npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON` (paste the whole key file). Never commit it.
4. Settings > Google Shopping: enter the Merchant Center ID, Save, Register with Google, then Create data source (Google refuses data source and product calls until the project is registered).
5. Set shipping and returns in Merchant Center. Turn syncing on, Sync now.

## VERIFY on the first real run
- `dataSource` query parameter takes the full name `accounts/{id}/dataSources/{id}` (assumed from the samples).
- `destinationStatuses[].approvedCountries` etc. hold ISO country codes.
- CPU time of the RSA signature and a 100+ offer run on Workers Free (Workers observability). Lower `DEFAULT_OPS_PER_RUN` if it is near 10 ms.
- Title 150 / description 5,000 character limits (product data specification).
- Whether Google accepts one data source with no feed label for all four markets (documented as supported).
