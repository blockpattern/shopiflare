# Open VERIFY items

Anything here has not been checked against current vendor documentation or a real run. Tick it off (with the date and
the source) when it has. Keep `VERIFY` comments in the code until then.

## Stripe (before Phase 3 goes live)
Checked on 2026-11-30 against docs.stripe.com (webhooks, Checkout Session create and object reference, fulfillment guide).
- [x] Webhook header `Stripe-Signature` (`t`, one or more `v1`, optional sandbox-only `v0`, unsigned debug entries), signed
      payload `<t>.<raw body>`, HMAC-SHA256 with the endpoint secret, constant-time compare, default tolerance 300 s.
- [ ] Confirm the signature code once against a real event from the Stripe CLI (`stripe listen`, `stripe trigger`).
- [x] Delivery: live-mode retries for up to 3 days with exponential backoff; manual resend 15 days in the Dashboard, 30 days by CLI;
      List Events API covers the last 30 days; event order is not guaranteed; duplicate event ids and distinct events for the same
      object are possible (so we dedupe on event id AND on `orders.stripe_session_id`).
- [x] Event names `checkout.session.completed` and `checkout.session.async_payment_succeeded` (fulfillment guide). The guide
      recommends fulfilling on both and checking `payment_status != 'unpaid'`; the handler does this.
- [x] Event name `checkout.session.async_payment_failed` (docs.stripe.com/checkout/fulfillment, copy of 2026-12-13, read 2026-12-24).
- [ ] Event names `charge.refunded`, `charge.dispute.created` (the event types page was not read).
- [x] Checkout Session create parameters used (`mode`, `line_items[].price_data`, `quantity`, `shipping_address_collection`,
      `return_url` with `{CHECKOUT_SESSION_ID}` (embedded form; was `success_url`/`cancel_url` for the hosted page), `ui_mode=form`, `client_reference_id`, `expires_at`, `metadata`, `adaptive_pricing.enabled`).
      Metadata limits: 50 keys, 40-char keys, 500-char values, no square brackets in keys. At most 100 line items in payment mode.
- [x] Checkout Session object fields the order handler reads (`payment_status`, `amount_subtotal`, `amount_total`, `currency`,
      `payment_intent`, `customer_details.*`, `collected_information.shipping_details.*`).
- [ ] With a real test-mode event: which shipping location is populated (`collected_information.shipping_details` vs top-level
      `shipping_details`; the code reads the first and falls back to the second), and the exact `payment_status` values at our API version.
- [ ] The API version pinned in `services/checkout.ts` (`2026-11-18.endive`, copied from a docs example) versus the version set on the
      webhook endpoint in the Dashboard. Keep them the same.
- [x] `phone_number_collection[enabled]` and `allowed_payment_method_types[]` exist on Checkout Session create (checked 2026-12-01). Stripe's Express
      Checkout docs say `card` automatically enables Apple Pay and Google Pay.
- [ ] With a real test-mode session: only Card, Apple Pay and Google Pay are offered (no Link, Klarna, Zip); Google Pay may also need to be
      enabled in the Stripe Dashboard payment method settings; Apple Pay needs the domain registered. The phone arrives in `customer_details.phone`.
- [ ] Stripe's IP allowlist for webhooks as optional defence in depth (signature verification is the real control).
- [ ] Runbook: after a restore, replay missed events from the Dashboard (15 days) or CLI (30 days), or list events / retrieve Sessions via the API (30 days).

## Cloudflare (Phase 1, needs the account)
- [x] Access JWT validation rules (header `Cf-Access-Jwt-Assertion`, certs at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`
      with a `keys` JWK array, RS256, check `iss`, `aud`, `exp`, `nbf`; keys rotate about every 6 weeks with a 7 day overlap). Checked 2026-11-30
      on Cloudflare's "Validate JWTs" page. Implemented in `packages/api/src/admin/access.ts`.
- [ ] With a real token: user logins carry an `email` claim, and `aud` is an array (the code accepts a string too).
- [ ] `ctx.access` is mentioned on that page as an alternative; not used. Revisit if it works with our hostname setup.
- [ ] D1 `batch` rolls back every statement when one fails (the webhook relies on it; the local test shim assumes it).
- [ ] Access on `admin.example.com` only leaves `example.com` public.
- [ ] Cache API behaviour with Access on one of two hostnames; Workers Cache and `ctx.cache.purge()`.
- [x] `request.cf.country` is populated on the live custom domain (2026-12-01: `/api/store` suggested AUD for an Australian visitor).
- [ ] Public catalogue cache (`packages/api/src/public/cache.ts`): the Cache API stores and returns entries on our custom domain, and a hit
      costs no D1 reads (check D1 rows read in the dashboard before and after repeated requests).
- [ ] `wrangler rollback` flags; rollback after a migration; behaviour with D1 "modified" and with secrets.
- [ ] Workers Builds deploy command with `wrangler d1 migrations apply <DB> --remote` before `wrangler deploy`.
- [ ] Free-plan rate limiting options for the checkout route.

## D1 limits the pricing service assumes (Phase 1)
- [x] A `db.batch()` call counts as one query toward the 50 queries per invocation on Workers Free, not one per statement (developers.cloudflare.com/d1/platform/limits, "Batch limits", read 2026-12-23).
- [ ] Maximum bound parameters per statement (believed to be 100; the service stays under it).

## Stripe fees used for margin maths (`brand_currencies.stripe_fee_*`)
- [x] Australia standard card fees: domestic 1.65% + A$0.30 from 1 Oct 2026 (was 1.70%); international 3.50% + A$0.30, falling to 2.80% + A$0.30 on 1 Apr 2027 (Stripe support page, checked 2026-11-27).
- [ ] Currency conversion 2% (stated by third parties and Stripe's Connect page, not confirmed on the standard pricing page).
- [ ] Fixed fee in USD, NZD and GBP, and whether settling in those currencies avoids the conversion fee.
- [x] Stripe does not return its fees on refunds (Stripe support, checked 2026-11-27).

## Stock counts (2026-12-24)
- [ ] On a deployed Worker with real D1: two test payments for the last one at the same moment give one normal order and one held for review, and the count ends at -1.
      Checked on local D1 only (`UPDATE ... FROM`, `json_each`, `HAVING` without `GROUP BY` and `NOT INDEXED` all ran there).
- [ ] The "Not enough stock for order" email arrives at the support address.

## Storefront and admin build (2026-12-02), all unchecked until tried on the deployed Worker
- [ ] Stripe test session shows only Card, Apple Pay and Google Pay. Google Pay may need enabling in the dashboard; Apple Pay needs the domain registered.
- [ ] Add `charge.refunded`, `charge.dispute.created` and `refund.failed` to the Stripe webhook endpoint (handlers exist; names checked on docs.stripe.com/api/events/types).
- [ ] A real test-mode refund from the admin: `payment_intent` accepted for Checkout payments, exact over-refund error body, the three webhook payloads. Refund `Idempotency-Key` is retained at least 24 h per the docs; in-flight refunds are only resumed for 1 h.
- [ ] Workers Assets `run_worker_first` negative patterns (`!/s/*`, `!/_admin/*`, ...) behave as documented on first deploy.
- [ ] Cache API with `Vary` and `Set-Cookie` added after the cache lookup; cache key keeps `?variant=` and `?sort=`/`?cursor=`.
- [ ] R2 `get` with `range` / `onlyIf` headers and the shape of a partial read. R2 `put` with `httpMetadata`.
- [ ] Media upload of a 50 MB video: the handler reads the whole body (128 MB Worker memory, request body limit). Lower the video cap if it fails.
- [ ] D1: bound-parameter limit of 100; `rowid` keyset ordering on price-history and media lists; the 28-table `UNION ALL` in the backup overview; `RETURNING` via `first()`.
- [ ] Carrier tracking URL templates: only an Australia Post PDF from 2019 supports `auspost.com.au/track/{n}`. `VERIFIED_CARRIER_TEMPLATES` is empty until checked on official pages.
- [ ] schema.org / Google shipping markup (`OfferShippingDetails`, `DefinedRegion`) before it is added to product JSON-LD.
- [ ] `cf-connecting-ip` present on the custom domain (rate limiting hashes it); `Intl.DisplayNames` in workerd.
- [ ] Stripe Checkout session id shape (`cs_...`, 8 to 250 characters) accepted by `/api/order-status`.
- [ ] Browser check of Apple Pay on the product and cart pages after the domain is registered with Stripe.
- [ ] Video thumbnails: add an MP4 to a product, a frame should appear as its thumbnail within a few seconds (and on the product page before play). Check "Use a frame from the video" on an existing video, and "Upload or choose an image" to replace it. A video the browser cannot decode (for example HEVC) should show a plain message, not hang. VERIFY on Safari and Firefox as well as Chrome.
- [ ] Embedded checkout (one-page /checkout, `ui_mode=form`; docs read 2026-12-07 at docs.stripe.com/checkout/form/quickstart). Needs a test-mode run
      with STRIPE_PUBLISHABLE_KEY set: (1) the pinned API version accepts `ui_mode=form`; (2) `https://js.stripe.com/endive/stripe.js`
      is the right script path and `initCheckoutFormSdk` / `createForm` / `loadActions` / `confirm` behave as the docs show; (3) shipping
      countries, phone and card-only (`allowed_payment_method_types`) still apply, and Apple Pay / Google Pay show once the domain is
      registered in Stripe's payment method domains (test and live); (4) the form does not show a second order summary that disagrees
      with ours; (5) the look: the Appearance `variables` in js/checkout.js (the form ignores `rules`) and the system font stack
      (custom fonts are not documented for the form); (6) 4242 4242 4242 4242 lands on /checkout/success and the webhook makes the order;
      4000 0000 0000 9995 (declined) shows Stripe's inline error and a retry works; 4000 0025 0000 3155 (3D Secure) completes; (7) an
      expired session (1 hour) gives the "could not be completed" message and a reload works; (8) mobile Safari and Chrome.
- [ ] Analytics (docs/notes/analytics-plan.md): (1) real D1 `meta.rows_written` per new visit (plan assumes about 5) and per further page view (1); (2) D1 accepts `json_array_length`, `json_insert(..., '$[n]', json(?))`, scalar `MIN`/`MAX` in `UPDATE`, and `INSERT ... RETURNING` through `.first()` for the budget upsert; (3) a D1 batch is atomic and serialised, so two concurrent roll-ups of one day cannot double count; (4) `RETURNING` on `INSERT OR IGNORE ... SELECT` and on `DELETE` inside a batch; (5) `Intl.DisplayNames` cost for country names on a cold isolate stays inside 10 ms CPU; (6) `request.cf.country` / `region` are present on the custom domain; (7) the beacon (`sendBeacon`, text/plain) and engaged time on page close in real Safari, Chrome and Firefox; (8) Chrome prerender: the page view is counted once when shown; (9) no new-visitor cost surprises: one beacon per page view is one Worker request (100,000 a day on Free); (10) whether cookieless first-party analytics needs consent in your markets (UK PECR, EU ePrivacy): not legal advice, check; (11) iPad Pro landscape and narrow desktop Safari windows are misclassified as desktop/tablet (the Mac-UA heuristic uses viewport width).
- [x] D1 allows at most 5 SELECT terms in one compound statement (UNION ALL), 100 bound parameters and 100 KB of SQL per query (developers.cloudflare.com/d1/platform/limits, read 2026-12-10). The Backups overview used a 28-table UNION ALL and returned `internal_error` on D1 while passing every Node SQLite test; fixed with a batch of counts (2026-12-10). `packages/api/test/d1-shim.ts` now enforces these limits so the same mistake fails in tests.
- [ ] DSers hand-off (docs/notes/dsers-plan.md). Everything below is unconfirmed until one real upload to DSers and a read of DSers' error report: (1) CSV Upload accepts `.xlsx` as well as `.csv` (the templates are .xlsx); (2) Country column: header says "Short Name of Country", help says full name; we send the English short name (e.g. United States, United Kingdom); (3) Province and City must match the supplier's list spelling: we expand AU, US and CA state codes to full names; other countries are sent as stored; blank province for NZ/FR/GB is sent blank; (4) Address2 is required by DSers: we send `-` when empty; (5) Date format `YYYY-MM-DD` (UTC date of the order); (6) a two-item order is two rows with the same Order_number; (7) phone: we keep digits and a leading + and never guess a country code, so a local AU number `0412...` is sent as typed; check whether DSers wants +61; (8) special characters: we fold accents and drop symbols and apostrophes (`l'Eglise` becomes `lEglise`); check what DSers actually rejects; (9) DSers tracking export (steps, file type, columns): not documented by DSers; the import screen detects columns and the owner confirms them; (10) free-plan eligibility for CSV Upload; (11) whether re-uploading `import_products` after edits overwrites or duplicates; (12) on real D1: `INSERT ... SELECT ... FROM json_each(?)` and `WITH ... UPDATE`, and the size limit of one JSON bound parameter (we chunk to about 60 KB).
- [ ] Digital downloads (docs read 2026-12-23, tried only on local R2): (1) a 16 MiB part and a 2 GB download stay inside 10 ms of CPU on a deployed Free Worker;
      (2) real R2 `httpEtag` of a multipart object works with `If-Range`; (3) a test-mode Checkout Session with `ui_mode=form` and no `shipping_address_collection`
      or phone completes, and whether `customer_details.address.country` is filled for a card payment (the country rule for files depends on it).
- [ ] Customer accounts (docs read 2026-12-24). With a test-mode purchase while signed in: (1) `customer_email` together with `customer_creation=always` and `ui_mode=form` is accepted, and the form
      shows the address without letting the shopper change it; (2) `contacts` in `createForm` fills in the delivery address, with a state written as a shopper types it ("NSW", "New South Wales"), and does
      no harm when it does not fit (the script then starts the form without it; a form that stays empty without an error is not noticed); (3) `customer_details.email` in the webhook is that address. With a real email service: the code arrives within a minute and is not in spam.
      In Safari: the cookies work on the live store and on localhost.

- [ ] Backups and restore (docs read 2026-12-24, tried on local D1 and R2 only): (1) on a deployed Free Worker a step of a backup and a part of a restore stay inside 10 ms of CPU
      (checking 250 KB of product HTML took about 12 ms on a small computer, so parts are 120 KB); (2) the final batch on real D1: about 120 statements with `PRAGMA defer_foreign_keys`,
      `json_each` and window functions in one `batch()`, well under its 30 seconds (0.4 s locally for 16,000 changed rows); (3) that a batch which runs into the daily write limit is undone as
      a whole, and the text of that error; (4) `meta.rows_written` of a restore against the page's estimate; (5) R2 `list` with `delimiter` and `include: ["customMetadata"]` on more than
      1,000 objects; (6) the weekly backup after the other jobs of a cron run, with its queries and CPU.
- [ ] Codes at the checkout (docs read 2026-12-24, sources in `services/checkout-codes.ts` and `services/stripe-sessions.ts`), with test keys: (1) a session with `ui_mode=form` and
      `discounts[0][coupon]` shows the coupon's name and the lower total, and `amount_subtotal` stays the sum before it; (2) a coupon equal to the total finishes without a card, still asks for
      the delivery address, and sends `checkout.session.completed` (note its `payment_status`; the code takes any status when the total is 0); (3) `max_redemptions=1` counts when the session is
      paid, not when it is made, and `redeem_by` a day after the session does no harm; (4) expiring a session while its card payment is being confirmed is refused; the form of an expired session
      says so; (5) `checkout.session.expired` arrives; (6) the smallest payment in a currency that is not the payout currency; (7) used coupons pile up under Product catalogue > Coupons.
- [ ] Gift cards: (1) a real order that buys one and one that pays with one, by card and with nothing left to pay; (2) on real D1, `CHECK (balance_minor >= 0)` failing inside a batch undoes the
      whole batch (the webhook then answers 500 and Stripe tries again); (3) Google's rules for gift card products, before anybody sends them to Merchant Center
      (support.google.com/merchants/answer/6150006, read 2026-12-24: bank-branded prepaid cards are not allowed, some others are; not clear for a store's own card, so they are left out).
