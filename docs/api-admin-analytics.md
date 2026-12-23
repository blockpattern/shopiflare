# Admin analytics API (read side)

Plan and decisions: `docs/notes/analytics-plan.md`. Response types: `packages/api/src/analytics/types.ts` (source of truth for field names).
Code: SQL in `packages/api/src/analytics/{query,rollup,export}.ts`, services in `packages/api/src/services/analytics.ts`, routes in
`packages/api/src/admin/routes/analytics.ts`. Examples below use the test fixture (`packages/api/test/analytics-query-fixture.ts`).
`VERIFY` = not confirmed against a real D1 yet.

## Access and errors

- All routes are `GET`, under `/api/admin/analytics/`, answer on the admin hostname only, and need the Cloudflare Access sign-in like every
  admin route. **Staff and owners can read everything** (no `role: "owner"` route here). Not in the staff list: 403. Other methods: 405.
- Validation errors are `400 {"error":"invalid_input","issues":["from: must be a valid date as YYYY-MM-DD"]}` (zod) or
  `{"error":"invalid_input","message":"...","issues":["..."]}` (rules such as `from must not be after to`). Bad cursor:
  `400 invalid_cursor`. Unknown visit: `404 not_found`. A page report with a session filter: `400 filters_not_supported` with `unsupported: [...]`.
- Unknown query parameters are ignored; empty values count as absent (`?country=` is no filter).

## Shared query parameters

| Param | Meaning |
|---|---|
| `from`, `to` | Store-local dates `YYYY-MM-DD`, inclusive. Default: last 30 days ending today (store-local). Must be real dates, `from <= to`, at most **800 days**. |
| `compare` | `none` (default), `previous` (the equally long period right before), `year` (same dates one year earlier, 29 Feb -> 28 Feb, **same number of days as the range**). |
| `by` | `hour`, `day`, `week`, `month`. Omitted: `hour` for ranges of 1-2 days within the last 180 days, `day` up to 92 days, `week` up to 365, else `month`. `hour` is refused (400) for more than 3 days or a range starting before the last 180 days (raw visits are kept that long). Summary only. |
| `currency` | 3 letters (`usd` is accepted). Revenue is reported in this one currency; default is the store's default currency. |
| `country region device browser os channel source campaign landing` | Equality filters (max 300 chars). The literal `(none)` filters on a blank value (the UI drops empty values, so `''` cannot be sent: send `region=(none)` to filter on a blank region; this also works for the sessions list and exports). `landing` is the entry path. |

## Metric definitions

- **Session**: a visit; a new one starts after 30 minutes without activity or at the store's local midnight. Counts are **weighted**: a visit admitted by 1-in-N sampling counts N times (sessions, page views, time, funnel steps, orders and revenue). `sampled: true` then, and the UI labels the numbers as estimates.
- **Visitors**: distinct visitors per store-local day, **summed over the range** (a visitor is a daily hash: one person on two days counts twice; there is no returning-visitor metric). Two visits by the same visitor on one day are one visitor.
- **Bounce rate**: sessions with exactly one page view, no interaction (add to cart, checkout start, second page view) and no order, divided by sessions.
- **Avg. time on site** (`avgDurationMs`): engaged (page visible) time per session, ms, rounded to a whole ms.
- **Pages per session**: page views / sessions. **Add to cart rate / checkout rate**: sessions with that step / sessions.
- **Conversion rate**: sessions with an attributed order / sessions. An order whose buyer's visit could not be linked is not in these numbers (the Dashboard shows all orders).
- **Orders**: attributed orders in every currency. **Revenue** (`revenueMinor`): integer minor units, only of visits whose order currency equals the report `currency`.
- All rates are fractions `0..1` (not percent) and are `null` when the denominator is 0. Durations are milliseconds.

### The `visitors` rule (read this before building a table)

Visitors can only be added up exactly for dimensions that are fixed for a visitor and stored per visitor: **country, device, browser, os** (and the
unfiltered total). Therefore `visitors` is:

| Where | Value |
|---|---|
| `totals.visitors`, `series[].visitors` | a number when there is no filter, or every active filter is one of country/device/browser/os; **`null`** as soon as a filter on channel, source, campaign, landing or region is active. The UI shows a dash. (`Totals.visitors` and `SeriesPoint.visitors` are typed `number | null` in `types.ts`.) |
| `breakdown.rows[].visitors` | a number for dim country/device/browser/os when the filters allow it; `null` for region, channel, source, campaign, landing, page, exit, and for any dimension under a non-visitor filter. |
| `breakdown.totals.visitors` | same rule as `totals` (so it is a number for a channel breakdown without filters). |

Region is not in `an_daily_visitors`, so its visitors are `null` although a visitor has one region.

## GET /summary

`SummaryResponse`. Totals are the sum of the per-day figures, so `sum(series[].sessions) == totals.sessions` always.

- **Series buckets**: `day` -> `YYYY-MM-DD`; `week` -> the **Monday** (`2026-10-26` holds Sat 31 Oct and Sun 1 Nov); `month` -> the 1st; `hour` -> `YYYY-MM-DDTHH` (store-local). The bucket `t` of a partial first/last week or month is still the Monday / 1st, even before `from`. Every bucket in the range is present (zero-filled; rates `null`). Visitors of a week or month bucket = sum of the days. Hourly visitors = distinct visitors whose visit **started** in that hour (so hours add up to more than the day). On a daylight-saving fall-back day the repeated local hour is one bucket.
- **previous / previousSeries**: `previous` is `Totals` of the comparison range. `previousSeries` has exactly as many points as `series`; point *i* covers the comparison days that sit at the same offsets as the days of bucket *i* (so a one-day Monday bucket is compared with one day, not a week). Each point's `t` is the first of those comparison days (`YYYY-MM-DD`, or `YYYY-MM-DDTHH`). `previousSeries` is `null` without a comparison and for `by=hour` when the comparison starts before the last 180 days (no raw visits to draw it from; `previous` totals are still returned).
- `currencies`: sorted union of currencies with revenue in the range, the store's enabled currencies and its default.
- `timezoneIsDefault`: the store is still on `UTC`.
- Starts the lazy roll-up in the background (`waitUntil`); a failure there is logged, never returned.

```
GET /api/admin/analytics/summary?from=2026-10-31&to=2026-11-02&by=day&compare=none
{ "range":{"from":"2026-10-31","to":"2026-11-02","days":3}, "compare":null, "timezone":"Australia/Sydney", "timezoneIsDefault":false,
  "currency":"USD", "currencies":["AUD","USD"], "granularity":"day", "sampled":true,
  "totals":{"visitors":14,"sessions":15,"pageviews":24,"bounceRate":0.6,"avgDurationMs":28333,"pagesPerSession":1.6,"cartRate":0.2667,
            "checkoutRate":0.1333,"conversionRate":0.0667,"orders":1,"revenueMinor":12000},
  "previous":null, "previousSeries":null,
  "series":[{"t":"2026-10-31","visitors":4,"sessions":4,"pageviews":7,"bounceRate":0.5,"avgDurationMs":26250,"pagesPerSession":1.75,
             "cartRate":0.5,"checkoutRate":0.25,"conversionRate":0.25,"orders":1,"revenueMinor":12000}, ...] }
```
(rates are shown rounded here; the API returns full precision.)

## GET /breakdown

`dim` (required): `country region device browser os channel source campaign landing page exit`. Extra params: `sort`, `dir` (`asc|desc`), `limit` (1-100, default 25), `offset` (0-100000), `q` (search, max 100), `page` (path prefix, page/exit only).

- Response `BreakdownResponse`: `rows`, `total` (distinct rows before paging and after `q`), `totals` (same filters, so the sum of `rows[].sessions` over **all** rows equals `totals.sessions` for the session dimensions), `currency`, `sampled`, and the effective `sort`/`dir`.
- Row: `key` is the raw value (`''` for blank), `label` the display text (`"(none)"` for blank, country names such as `"United States"`, `"Organic search"`, `"Desktop"`), `share = sessions / totals.sessions`, `previous = {sessions, conversionRate, revenueMinor}` (zeros when the key had no sessions before) or `null` without a comparison.
- **Sort** (whitelisted, else 400): session dims `label sessions share visitors pageviews bounceRate avgDurationMs conversionRate orders revenueMinor`; page/exit `label views sessions entrances exits exitRate share`. Default `sessions desc` (page: `views desc`, exit: `exits desc`); `label` sorts by display name case-insensitively (default asc). Ties and nulls: rows are tie-broken by `key` ascending, so offset paging is stable. Asking for `visitors` where it is `null` falls back to `sessions` (check the echoed `sort`).
- **`q`** matches the label or the key, case-insensitive, literally (`%` and `_` are not wildcards): `q=austr` finds Australia. Country names are resolved with `Intl.DisplayNames` only for codes that are in the result (cached per isolate); a country name search or label sort costs one extra query for the distinct codes of the range, and no other case does any name work beyond the returned rows.
- **Page dimension** (`page`, `exit`): from the page roll-up. `views` = page views (every entry of the stored journey, capped at 50 per visit), `sessions` = visits that saw the page, `entrances` = visits that started there, `exits` = visits that ended there, `exitRate = exits / views` (capped at 1). Row `pageviews` = `views`; `bounceRate`, `avgDurationMs`, `conversionRate` are `null`, `orders` and `revenueMinor` are `0`, `visitors` is `null`. `share` = `sessions / totals.sessions` (page) or `exits / totals.sessions` (exit). Sum of `entrances` over all pages and sum of `exits` equal `totals.sessions`. The `exit` report lists only pages with exits. `previous.sessions` = the page's `sessions` in the comparison period.
- **Page reports cannot be filtered** by session dimensions (the page roll-up has none): `400 filters_not_supported` instead of silently ignoring the filter. The UI should hide or disable the filter chips on those reports and say so.

```
GET /api/admin/analytics/breakdown?dim=country&from=2026-10-31&to=2026-11-02
{ "dim":"country","sort":"sessions","dir":"desc","total":2,"currency":"USD","sampled":true,"totals":{...},
  "rows":[{"key":"US","label":"United States","sessions":8,"visitors":8,"pageviews":12,"bounceRate":0.75,"avgDurationMs":29375,
           "conversionRate":0.125,"orders":1,"revenueMinor":12000,"share":0.5333,"previous":null}, ...] }
```

## GET /funnel

`FunnelResponse`: steps `sessions -> product -> cart -> checkout -> order`, each with `count`, `rate` (count / previous step; `1` for the first step when there are sessions), `overall` (count / sessions), `previousCount` (comparison period or `null`). Rates are `null` when the denominator is 0. The steps are **independent flags**, not forced to nest, so a `rate` can exceed 1 (for example an order on a visit that never recorded an add to cart). Filters apply.

## GET /realtime

No parameters. `RealtimeResponse` from raw visits of the last 30 minutes. `activeVisitors`: distinct visitors seen in the last 5 minutes, weighted. `activeSessions`: up to 25 stored visits, newest first (`path` = current page, `secondsAgo`). `perMinute`: always 30 entries **oldest first** (`minutesAgo` 29 down to 0), page views per minute. `topPages` / `topCountries`: up to 10, by active visitors (weighted), page = each visitor's current page.
Cost: no index covers `last_seen_at`, so a poll reads today's visits so far. The UI must poll no faster than every 30 s and only while the tab is visible.

## GET /sessions and /sessions/:id

`GET /sessions?from&to&filters&limit&cursor` -> **`{ "sessions": SessionListItem[], "nextCursor": string | null }`** (not a bare array; `nextCursor` is `null` on the last page). Raw visits (kept 180 days), newest first, `limit` 1-50 (default 25). The cursor is opaque (it holds day, start time and id; pass it back unchanged). Blank values are `''`; `orderId`/`currency` are `null` without an order; `durationMs` = engaged time.
`GET /sessions/:id` -> `SessionDetail` with `pages: [{path, t}]` in visit order (`t` unix ms; `[]` if the stored journey is unreadable). 404 once the raw visit is deleted.

## GET /export

`report=summary|breakdown|pages|sessions|funnel`, `format=csv` (only value), plus the shared params; `breakdown` needs `dim`; `pages` takes `dim=page` (default) or `dim=exit`; `sort`, `dir`, `q`, `page` as for the breakdown. `compare` is ignored for breakdown/pages/sessions, and summary adds "Previous ..." columns when set.

- Body: UTF-8 **with BOM**, CRLF lines, no header comment (first line = column names). Every cell goes through `exports/csv.ts` (quoting, formula-injection prefix `'`).
- Percentages: numbers `0.00`-`100.00`, header ends in `(%)`. Durations: seconds, 1 decimal (`(s)`). Money: plain decimal in the report currency (`Revenue (USD)`), no symbol. Blank cell = not available (rate with no sessions, visitors under a non-visitor filter). Sessions report: `Revenue` is in the visit's own `Revenue currency`.
- Headers: `Content-Disposition: attachment; filename="analytics-countries-2026-10-31_to_2026-11-02.csv"` (ASCII; `summary funnel sessions pages exit-pages countries regions devices browsers operating-systems channels sources campaigns landing-pages`), `Cache-Control: no-store`, `X-Analytics-Sampled: 1` when sampled.
- **Cap: 50,000 rows.** When more exist the file holds the first 50,000 and `X-Export-Truncated: 50000` is present (absent otherwise).
- Audited: `audit_log` action `analytics.export` with report, dimension, range, filters, row count.

```
Period,Visitors,Sessions,Page views,Bounce rate (%),Avg. time on site (s),Pages per session,Add to cart rate (%),Checkout rate (%),Conversion rate (%),Orders,Revenue (USD)
2026-10-31,4,4,7,50.00,26.3,1.75,50.00,25.00,25.00,1,120.00
```

## Roll-ups (how the numbers stay identical)

Completed days (store-local day `<= today - 2`) are rolled up into `an_daily_sessions / _visitors / _pages` with `INSERT ... SELECT ... GROUP BY`
(weighted). Reads take each day from the roll-up if it is in `an_rollups`, else compute it **live** with the same SELECT text, so a figure does not
depend on whether its day was rolled up (the tests run every report before and after, and after deleting the raw visits).

- `rollupPending(env, {today, timezone})`: oldest first, at most 7 days per call, one D1 batch of 4 statements per day, then deletes up to 500 raw visits older than 180 days **whose day is rolled up**.
- Safe to run concurrently: each day's inserts and its `an_rollups` row are in one batch, every insert is guarded by "no `an_rollups` row for this day", and the row is inserted last, so the second batch writes nothing (D1 batches are transactions and a D1 database runs one write at a time; VERIFY on a real D1). A failed batch rolls back whole.
- `an_rollups.rolled_at` is the run time in unix ms and `an_rollups.sampled` is 1 when the day contains a sampled visit (weight > 1). The roll-up tables do not keep weights, so this column keeps the `sampled` flag exact after the raw visits are deleted.
- Per summary request about 7-11 D1 queries, plus at most 30 for the roll-up; the other reports use 2-6. All far below the 50 per invocation.

## Known limits (said plainly)

- **Orders paid after their visit's day has been rolled up** update only the raw visit, not the roll-up, so that day's orders and revenue in reports miss them. This should be rare: ingest/checkout only links a visit within a 60-minute lookback, so a visit's order is normally paid long before its day is rolled up (2+ days). Slow payment methods that settle days later are the exception. VERIFY the lookback rule against ingest.
- A page's views come from the stored journey, capped at 50 entries per visit; entrances and exits are exact.
- Roll-up row count grows with the number of distinct (country, region, device, browser, os, channel, source, campaign, landing) combinations per day; for a very busy store a wide range reads many roll-up rows (D1 Free: 5 million rows read a day).
- Hourly buckets use the visit's start hour; sessions crossing midnight do not exist (a visit ends at local midnight).
