# Analytics plan (written 2026-12-08)

First-party, cookieless analytics inside the admin: visitors, sessions, countries, devices, sources, pages, funnel, live view,
with filters, comparison, sorting, drill-down and CSV export. $0 fixed cost, inside the Workers Free and D1 Free limits.
`VERIFY` = not confirmed against a real deployment yet.

## 1. Decisions

| Question | Decision | Why |
|---|---|---|
| Where is the data? | D1 (system of record), not Workers Analytics Engine | Analytics Engine is available on Free (100,000 data points written and 10,000 read queries a day) but keeps data three months and is read through a separate SQL API with an account API token (Cloudflare docs, checked 2026-12-08). It cannot be run locally, so accuracy could not be tested. D1 can, and keeps history. |
| How are visits recognised? | No cookies, no localStorage, no IP stored. Visitor = SHA-256(per-install secret salt + store-local date + IP + user agent), truncated. | No consent banner needed for the tracker itself (not legal advice: check UK PECR / EU rules for your markets). Cost: a person is only recognisable within one day, so there is no "returning visitor" metric. Say so in the UI. |
| Collection | A ~1 KB script (`analytics.js`) sends `navigator.sendBeacon` to `POST /api/t`; the Worker derives country, device, browser, OS itself. | Humans only (bots mostly do not run JS), and screen width, engaged time and add-to-cart are known. |
| Writes | One `an_sessions` row per visit, updated in place per page view (pages kept in `pages_json`). | A page view costs one D1 row written, a new visit about five (row plus two indexes plus the budget row). A separate events table would triple that. |
| Reads | Completed days are rolled up into `an_daily_*` tables; the dashboard reads rollups, not raw sessions. Days not yet rolled up (today and yesterday) are computed live from `an_sessions`. | D1 Free allows 5 million rows read a day; scanning raw visits for every widget would burn it. |
| Day boundaries | `brands.timezone` (IANA name, Settings > Brand), stored per visit as `day` and `hour`. | The existing dashboard uses UTC days (bug found in review). Changing the time zone later does not re-bucket old data. |
| Sampling | Over `LIMITS.sessionsPerUtcDayBeforeSampling` visits per UTC day, only 1 in N visitors (chosen by their visitor hash, so a visitor is all in or all out) are stored with `weight = N`; every count is multiplied by weight; the UI shows a "Sampled" badge. | Protects the 100,000 rows-written-a-day D1 limit that orders also use. |
| Orders | The visit that started checkout is linked: `POST /api/checkout` computes the visitor hash, finds the live session, puts `an_sid` in the Checkout Session metadata; the webhook sets `orders.analytics_session_id` and the session's `order_id`, `revenue_minor`, `currency`. | Conversion and revenue by source/country/device without storing anything on the shopper's device. |
| Opt-out | `DNT: 1` and `Sec-GPC: 1` are honoured (nothing recorded). `/?analytics=ignore` on the storefront sets a flag in the owner's own browser so their visits are not counted (`?analytics=track` clears it). | |

## 2. Definitions (shown in the UI as tooltips)

- **Session**: a visit; a new one starts after 30 minutes with no activity or at the store's local midnight.
- **Visitors**: distinct visitors per day, summed over the range. Not additive across days for one person (by design).
- **Bounce rate**: sessions with one page view and no add to cart, checkout or order, divided by sessions.
- **Avg. time on site**: engaged (page visible) time per session. Pages report it when hidden or closed.
- **Conversion rate**: sessions with an attributed order / sessions. Orders whose visit cannot be linked are not counted here (the Dashboard shows all orders).
- **Revenue**: order totals attributed to visits, in one currency at a time.
- Channel rules: `utm_medium` (cpc, ppc, paid*) or `gclid`/`fbclid` = paid; email; social hosts (facebook, instagram, t.co/twitter/x, tiktok, youtube, pinterest, reddit, linkedin); search hosts (google, bing, duckduckgo, yahoo, ecosia, brave, baidu...) = organic_search; own host = not a new source; other host = referral; none = direct.

## 3. Privacy and honesty rules (non-negotiable)

- Never store IP, full user agent, query strings (except `utm_*` values, truncated), or page URLs with secrets. `/order/<token>` becomes `/order/*`; `/checkout/success` loses `session_id`.
- Only storefront paths are recorded (never `/api`, `/_admin`, `/media`).
- The privacy policy copy must say what is collected; check `site/content/0002_policy_pages.sql` and fix it to match (owner reviews).
- Numbers shown must match the stored data exactly; estimates (sampling) are labelled.
- **Privacy policy.** The live policy (`pg_privacy`, section 5) says nothing about analytics. Suggested paragraph to add to section 5 (edit in Content > Pages; owner to review, not legal advice): "**Site statistics.** We measure how the site is used with our own simple analytics, which runs on our own website and does not use cookies or store anything on your device. For each visit we record the page you view, the website that sent you here (if any), the country and region your connection appears to come from, your device type, browser and operating system, your screen width in a rough size band, your browser language, and how long the page was open and in view. If you arrive from a link with campaign tags (such as utm_source) we record those too. We do not store your IP address, name or email address in these statistics. The visit is matched using a one-way scrambled code that changes every day, so we cannot recognise you from one day to the next or link a visit to you personally. If you buy something, we link the visit that led to the order to that order so we can see which sources lead to sales. We use this to understand which pages and products are useful and to fix problems. If your browser sends a Do Not Track or Global Privacy Control signal, we respect it and record nothing." The cart is kept in `localStorage`, which the policy's "similar technologies" wording already covers; section 1's "IP address" line stays true for orders and security.

## 4. Free-tier budget (VERIFY the row counts with `meta.rows_written` on real D1)

- D1 Free: 100,000 rows written and 5 million rows read per UTC day; index entries count as rows written (Cloudflare D1 pricing page, checked 2026-12-08).
- Workers Free: 100,000 requests a day, 10 ms CPU, 50 subrequests (limits page, checked 2026-12-08). Static assets are free. The beacon is one extra Worker request per page view, so a store tops out near 45,000 page views a day on Free before the request limit (a Worker request is also spent on every page render).
- Per visit: ~5 rows written to start, 1 per further page view, 1 per engaged-time ping (pings are only sent once per page, on hide). Default cap 5,000 visits per UTC day before sampling.

## 5. API contract

Types: `packages/api/src/analytics/types.ts` (the source of truth). All admin routes are `GET`, staff-readable, answer JSON (except export), and take the shared query:
`from`, `to` (store-local dates, inclusive), `compare=none|previous|year`, `by=hour|day|week|month`, `currency`, and filters `country, region, device, browser, os, channel, source, campaign, landing`.

| Route | Returns |
|---|---|
| `GET /api/admin/analytics/summary` | `SummaryResponse`: totals, previous totals, time series (and previous series aligned by index), timezone, currencies, sampled flag |
| `GET /api/admin/analytics/breakdown?dim=&sort=&dir=&limit=&offset=&q=` | `BreakdownResponse` for a dimension (`country region device browser os channel source campaign landing page exit`) |
| `GET /api/admin/analytics/funnel` | `FunnelResponse`: sessions, viewed a product, added to cart, started checkout, ordered |
| `GET /api/admin/analytics/realtime` | `RealtimeResponse`, last 5 minutes (active) and 30 minutes (chart) |
| `GET /api/admin/analytics/sessions?limit=&cursor=` | filtered recent visits (raw data, last 180 days) for drill-down; keyset paged |
| `GET /api/admin/analytics/sessions/:id` | `SessionDetail` with the page journey |
| `GET /api/admin/analytics/export?report=summary\|breakdown\|pages\|sessions\|funnel&format=csv&dim=...` | CSV attachment (formula-safe via `exports/csv.ts`, UTF-8 BOM so Excel reads it, filename with range) |
| `POST /api/t` (public) | 204 always. Body `{e:"pv"\|"ping"\|"cart", p, r, q:{utm_source,utm_medium,utm_campaign,gclid,fbclid}, w, l, d}` |

Roll-ups run lazily: any summary request starts `rollupPending` with `waitUntil` for completed days older than `LIMITS.rollupAfterDays` (at most 7 days per call, idempotent through `an_rollups`); queries combine rolled-up days with live computation for the rest. Raw visits older than `LIMITS.rawRetentionDays` are deleted in chunks once rolled up.

## 6. Admin UI spec (Analytics, new nav item)

Tabs: **Overview**, **Acquisition** (channels, sources, campaigns), **Audience** (countries, regions), **Behaviour** (pages, landing, exit), **Technology** (device, browser, OS), **Funnel**, **Live**. Routes `#/analytics`, `#/analytics/<tab>`; all state in the hash (`screens/analytics-state.js`, already written).
- Top bar on every tab: date range (presets + two date inputs), comparison, granularity, currency, filter chips ("Country: Australia ×" plus Add filter), Export.
- Overview: six KPI cards (Visitors, Sessions, Bounce rate, Avg. time on site, Conversion rate, Revenue) with value, comparison delta (colour AND arrow AND sign), sparkline; one large chart for the selected metric with hover/focus crosshair tooltip, dashed comparison line, "View as table"; below it top channels, top countries, top pages, device split as ranked bar lists, each with "View all".
- Tables: sticky header, click-to-sort with `aria-sort`, search, row = drill-down (applies the row as a filter and opens the matching tab, or a side panel with that segment's trend plus its recent visits), Export CSV, "Show more".
- Visual quality bar (this is the point of the work): body and table text 14 to 15 px, nothing under 12 px, KPI values 28 to 32 px, generous row height (44 px), tabular numerals, one accent colour plus the semantic ok/danger tokens, chart colours from the `dataviz` skill palette, works in light and dark (tokens in `10-base.css`, no hex outside the token blocks except where the theme-token test allows), responsive down to 375 px, keyboard operable, charts have a text alternative, reduced-motion respected, empty/loading/error states designed (empty state explains how to confirm tracking works), a nudge while the time zone is still UTC and a "Sampled" badge.


## 8. Not in v1 (said plainly)
World map; returning-visitor and cohort metrics (need device storage); city level; device model (browsers rarely send it); heat maps and session replay; goals beyond the funnel; bot filtering beyond user-agent lists and "must run JS"; scheduled email reports.
