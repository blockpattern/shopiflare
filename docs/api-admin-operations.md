# Admin operations API (work package B3)

Everything is under `/api/admin/*`, answers only on the admin hostname behind Cloudflare Access, and needs a row in `staff`.
Conventions (same as the rest of the admin API):

- JSON in and out, camelCase. Money is **integer minor units** plus a `currency` code (`totalMinor`, `currency`). Never floats.
- Mutations (`POST`, `PUT`, `PATCH`) need `Content-Type: application/json`. `DELETE` takes its input from the query string.
  Body limit is 64 KB, except the page routes (`POST /pages`, `PUT /pages/:id`, `POST /pages/import`) and `PUT /content/:key` (1 MB).
- Errors: `{ "error": "<code>", "message": "...", ...extra }`. Validation failures are `400 invalid_input` with `issues: ["path: message"]`.
  `404 not_found`, `403 forbidden` (owner-only route called by staff), `409` for state conflicts, `422` for compliance blocks.
- Lists are keyset paged: pass the `nextCursor` of the previous page back as `cursor`; `nextCursor: null` means the last page. `limit` defaults to 50 (max 100 unless noted).
- Timestamps are UTC text `YYYY-MM-DD HH:MM:SS` (SQLite `datetime('now')`). "Day" values are UTC days.
- Every write adds an `audit_log` row and, when public data changes, bumps `brands.content_version`.
- `owner` = owner-only (staff get `403 {"error":"forbidden"}`).

---------------------------------------------------------------------------------------------------------------------

## Dashboard and badges

### `GET /api/admin/dashboard`
Reads `daily_stats` (never scans `orders` for totals). Totals are gross order totals **before refunds**, in the order's own currency
(no conversion; show one row per currency). Days are UTC days.
```
{
  "today": "2026-12-01",
  "currencies": ["USD", "XXX"],                       // currencies with sales in the last 60 days plus enabled ones
  "periods": {                                        // each is an array, one entry per currency with sales
    "today":      [{ "currency": "USD", "orders": 3, "revenueMinor": 45000, "avgOrderMinor": 15000 }],
    "last7":      [...], "last30": [...], "previous30": [...]   // previous30 = the 30 days before last30 (for "vs previous")
  },
  "series": [{ "day": "2026-11-30", "currency": "USD", "orders": 2, "revenueMinor": 30000 }],   // last 30 days, only days with sales
  "needsReviewCount": 1, "unfulfilledCount": 6, "inboxNewCount": 2,
  "recentOrders": [{ "id", "number", "reference": "PFX-1007", "customerName", "shipCountry", "currency", "totalMinor", "paymentStatus", "fulfillmentStatus", "needsReview": true, "createdAt" }],   // 10, newest first
  "attention": [{ "key": "orders_to_fulfil", "label": "Orders to fulfil", "count": 6, "area": "orders" }],   // only entries with count > 0
  "webhook": { "secretConfigured": true, "lastEvent": { "id": "evt_..", "type": "checkout.session.completed", "processedAt": "..." } | null,
               "recent": { "windowSize": 50, "byType": { "checkout.session.completed": 12 } } },
  "setup": { "complete": false, "items": [{ "key": "stripe_keys", "label": "Stripe keys", "status": "ok" | "todo" | "warn", "detail": "...", "area": "settings" }] },
  "dsers": { "variantsToSend": 6, "ordersToSend": 1, "ordersAwaitingOrder": 1, "productsNeedingAttention": 4 }
}
```
`dsers` (to-do numbers, same rules as the DSers screen): `variantsToSend` = DSers variants never sent or changed since (unsent + changed),
`ordersToSend` = unfulfilled orders not flagged `needsReview`, `ordersAwaitingOrder` = orders sent to DSers (`exported`) and not yet marked ordered,
`productsNeedingAttention` = products with a variant that is unlinked, unsent, changed, sent-not-mapped or incomplete (equals `counts.dsersAttention` of `GET /products`).
`webhook.lastEvent` is the last event that was **processed** (failed deliveries are not stored; check the Stripe Dashboard for those).
Setup item keys: `stripe_keys`, `access`, `owner`, `media`, `rates`, `policy_copy`, `unconfirmed_products`, `markets`.
`attention` keys: `orders_to_fulfil`, `orders_need_review`, `rates_stale` (enabled non-base currency rate older than 14 days),
`unconfirmed_products`, `inbox_new`. `area` is one of `orders | pricing | products | content | settings | inbox`.
Not included (deferred): top products, sales by category, margin figures (they need `order_items` scans; use the Margin report in Pricing).

### `GET /api/admin/badges`
Cheap sidebar counts: `{ "reviewCount": 1, "inboxCount": 2 }` (orders needing review, new contact messages). Dispatch
`window.dispatchEvent(new CustomEvent("admin:badges", { detail }))` with it.

### `POST /api/admin/preview`
One storefront page with unsaved changes, as `{ html, path, found, sample }`. Read only, at most 16 D1 statements, body up to 1 MB. See "Previews in the admin" in `themes.md`.

### `GET /api/admin/find?q=`
Record lookup for the search box, safe to call while typing. Digits find that order number; text with `@` finds customers by the start of the email; other text (3+ characters) finds products by title or address and variants by the start of the SKU. At most 5 of each and at most 5 D1 queries. Returns `{ orders: [{ id, reference, customerName, status }], customers: [{ email, name }], products: [{ id, title, status, sku }], truncated }` (`truncated`: the store has more products than one lookup reads, so a title may be missed).

### `GET /api/admin/search?q=`
Global search (>= 2 characters). `{ "orders": [OrderRow x5], "customers": [CustomerRow x5], "pages": [{id, slug, title}] x5 }`. Products: use the catalogue list search.

---------------------------------------------------------------------------------------------------------------------

## Orders (extras; the base routes `GET /orders`, `GET /orders/:id`, `/transition`, `/resolve-review` live in routes/orders.ts)

### `GET /api/admin/orders/:id`
`{ "order": {...}, "items": [...], "events": [...] }`. `order` and each item are the raw rows (snake_case column names, unchanged) plus these camelCase additions:
```
order.exportBatch: { "id": "exb_..", "kind": "dsers_orders", "fileName": "dsers-orders-2026-12-10-1432" | null, "createdAt": "2026-12-10 14:32:00" } | null
                   // from order.export_batch_id; null when the order was never in a batch (or the batch is gone)
items[].supplierSkuAtPurchase: string | null            // the snapshot taken at purchase (same value as the raw item.supplier_sku)
items[].supplier: { "sourceId", "supplierName", "supplierKind": "dsers"|"pod"|"manual"|..., "supplierUrl": string|null, "supplierSku": string|null,
                    "dsersProductId": string|null, "dsersState": "unsent"|"changed"|"sent"|"mapped"|null } | null
                   // the variant's CURRENT primary source (lowest priority number, any supplier kind); dsersState is null unless supplierKind is "dsers";
                   // supplier is null when the variant has been deleted or has no source. Read live, so it can differ from the purchase snapshot.
```
Five queries at most (order, items, events, batch, sources; the sources of all items come from one query). Unknown order, or one of another brand: `404 not_found`.

### `GET /api/admin/order-search`
Query (all optional): `q` (order number `1007` or `PFX-1007` exact; text containing `@` = email prefix; otherwise name contains),
`status` (fulfilment: unfulfilled|exported|ordered|shipped|delivered|cancelled), `payment` (paid|partially_refunded|refunded|disputed),
`country` (2 letters), `from` / `to` (`YYYY-MM-DD`, UTC, inclusive), `needsReview` (`1`/`0`), `cursor` (an order number: returns lower numbers), `limit` (<=100).
```
{ "orders": [OrderRow], "nextCursor": 1003 | null }
OrderRow = { "id", "number", "reference", "customerName", "customerEmail", "shipCountry", "currency", "totalMinor", "refundedMinor",
             "paymentStatus", "fulfillmentStatus", "needsReview": bool, "itemCount": 2, "createdAt" }
```
### `GET /api/admin/order-counts`
For the tab badges: `{ "total": 128, "byFulfillment": { "unfulfilled": 6, ... }, "byPayment": { "paid": 120, "partially_refunded": 1, "refunded": 1, "disputed": 0 }, "needsReview": 1, "refunded": 2 }`
(`refunded` = refunded + partially refunded). Reads the brand's orders once; fine up to a few thousand orders.

### `GET /api/admin/order-export`
Same filters as `order-search` (no cursor). Responds with a **CSV file** (`text/csv`, `Content-Disposition: attachment`), newest first, at most 500 rows
(`X-Export-Truncated: 1` when more matched). Columns: Order, Date, Name, Email, Country, Currency, Total, Total (minor units), Refunded (minor units),
Payment, Fulfilment, Needs review, Tracking number, Tracking carrier, Subtotal (minor units), Discount code, Discount (minor units), Gift card (minor units), Put back on gift card (minor units). Cells are formula-injection safe. Use a normal link/`window.location` (GET).

### `GET /api/admin/orders/:id/notes` / `POST /api/admin/orders/:id/notes`
Internal notes (append-only; stored as `order_events` rows of type `note`, never shown to customers).
`POST { "note": "Customer asked to hold" }` (1-1000 chars) -> `{ "note": { "id", "message", "actor", "createdAt" } }`. `GET` -> `{ "notes": [same, newest first] }`. 404 `not_found`.

### `GET /api/admin/orders/:id/refunds`
`{ "orderId", "currency", "totalMinor", "refundedMinor", "refundableMinor", "canRefund": true, "cannotRefundReason": null | "no_payment_reference" | "fully_refunded" | "stripe_not_configured" | "nothing_paid" (nothing was paid by card),
   "giftCardMinor", "giftCardRefundedMinor", "giftCardRefundableMinor" (these three only when a gift card paid for part of the order),
   "refunds": [{ "id", "stripeRefundId", "amountMinor", "currency", "reason", "status": "pending"|"succeeded"|"failed", "inFlight": false, "actor", "createdAt" }] }`

### `POST /api/admin/orders/:id/refunds`  (owner)
`{ "amountMinor": 5000, "reason": "requested_by_customer" | "duplicate" | "fraudulent", "note": "optional text" }`; omit `amountMinor` to refund everything still refundable.
Calls Stripe `POST /v1/refunds` with `payment_intent`, `amount`, `reason`, `metadata[order_id]`, `metadata[refund_id]` and an `Idempotency-Key`.
-> `200 { "refund": { ...same shape as above }, "order": { "refundedMinor", "paymentStatus", "refundableMinor" } }`.
Errors: `404 not_found`; `400 invalid_input`; `409 no_payment_reference` (order has no Stripe payment intent: refund in the Stripe Dashboard), `409 fully_refunded`,
`409 amount_exceeds_refundable` (`refundableMinor` in the body), `409 refund_in_progress` (an identical request is still in flight; same amount + reason resumes it),
`409 disputed` (Stripe: charge disputed), `409 already_refunded` (Stripe says so; the order is re-synced on the next webhook), `503 stripe_not_configured`,
`502 stripe_error` (`stripeCode`, `stripeMessage`; the refund row is marked `failed`), `502 stripe_unreachable` (outcome unknown: retry the SAME request; it is idempotent).
Refunds are not rolled back by Stripe; `paymentStatus` becomes `partially_refunded` or `refunded`. The inventory/fulfilment state is NOT changed (cancel the order separately).

### `POST /api/admin/orders/:id/resend-confirmation`
Queues a new confirmation email for the order's customer email and sends it now (through Resend, see `docs/email.md`). `200 { "email": { "id", "status": "sent" | "queued" | "failed", "error"? } }`; `queued` means a transient failure that the next flush retries. `409 email_not_configured` until `RESEND_API_KEY` and `EMAIL_FROM` are set, `409 no_email` when the order has no customer email, `404` for an unknown order. Writes an `order.resend_confirmation` audit entry and, once sent, an `email` order event.

Webhook handlers added (events verified on docs.stripe.com/api/events/types): `charge.refunded` (syncs `refunded_minor` / `payment_status` from `amount_refunded`, covers refunds made in the Stripe
Dashboard), `charge.dispute.created` (sets `payment_status = 'disputed'`, flags `needs_review`), `refund.failed` (marks the refund row failed, re-syncs). Subscribe the endpoint to these too.

---------------------------------------------------------------------------------------------------------------------

### Discount codes
What a code does, and how the sums stay right: [discounts-and-gift-cards.md](discounts-and-gift-cards.md). Anybody on the staff can read; changes are the owner's.
- `GET /discounts?q=&cursor=&limit=` -> `{ "discounts": [Discount], "nextCursor": 12 | null }`, newest first. `q` is the start of a code.
- `GET /discounts/:id` -> `{ "discount": Discount, "products": [{ id, title }], "orders": [{ id, reference, currency, amountMinor, createdAt }] }` (its last 20 orders).
- `POST /discounts`, `PATCH /discounts/:id` (owner; any subset) -> the same as `GET /discounts/:id`. `409 code_taken`; `409 code_in_use` when a code that was used would get another name.
- `DELETE /discounts/:id` (owner) -> `{ "ok": true }`. `409 code_in_use` when it was used or is in an open checkout: switch it off instead.
```
Discount = { "id", "code": "WELCOME10", "kind": "percent"|"amount", "percentBp": 1000|null, "amounts": { "USD": 500 }, "minimums": { "USD": 5000 }, "scope": "all"|"chosen",
             "productIds": [], "collectionIds": [], "startsOn": "2026-12-01"|null, "endsOn": null, "maxUses": 100|null, "oncePerCustomer": false, "active": true,
             "state": "on"|"scheduled"|"ended"|"used_up"|"off", "uses": 3, "held": 1, "takenOff": [{ "currency", "orders", "amountMinor" }], "createdAt" }
```
Days are in the store's time zone. `state`, `uses`, `held` (in checkouts that are open now) and `takenOff` (paid orders) are read only. Raw order rows have `discount_minor` and `discount_code`.

### Gift cards
[discounts-and-gift-cards.md](discounts-and-gift-cards.md) says how they work. Anybody on the staff can read; changes are the owner's. Answers never have a whole code, except the one to the owner who makes a card.
- `GET /gift-cards?q=&state=usable|empty|off&cursor=&limit=` -> `{ "cards": [Card], "nextCursor", "outstanding": [{ "currency", "cards", "balanceMinor" }] }`. `q`: the last 4 characters, or the start of the recipient's email.
- `POST /gift-cards/find` `{ "code" }` -> `{ "id" }` or 404. A POST, so the code is in no address or log.
- `POST /gift-cards` (owner) `{ "currency", "amountMinor", "recipientEmail"?, "message"?, "reason"? }` -> `{ "card", "entries", "code": "ABCD-EFGH-JKMN-PQRS", "email": { "status", "error"? } | null }`. `409 email_not_configured`.
- `GET /gift-cards/:id` -> `{ "card": Card, "entries": [{ "kind", "amountMinor", "balanceMinor", "order", "reason", "actor", "createdAt" }] }`, newest first. `kind`: `issued`, `used`, `refund`, `adjust`, `off`, `on`, `sent`.
- `PATCH /gift-cards/:id` (owner) `{ "active", "reason"? }`. Switching off closes the checkouts that hold the card; the answer has `stillOpen: { paidMinor, unknownMinor }` when some of
  its money may still be spent (paid a moment ago, or Stripe could not say). Sending `active: false` again looks again. `POST /gift-cards/:id/send` (owner) `{ "email" }`.
- `POST /gift-cards/:id/adjust` (owner) `{ "amountMinor": -500, "reason" }`. `409 not_enough` (`availableMinor`): more than is on the card, or it is in an open checkout.
- `POST /orders/:id/gift-card-refund` (owner) `{ "amountMinor"?, "note"?, "confirm"? }` -> `{ "amountMinor", "order": { giftCardRefundedMinor, giftCardRefundableMinor, paymentStatus } }`. `409 fully_refunded`, `amount_exceeds_refundable`, `refund_in_progress`,
  or `needs_confirmation` (`last4`, `orderNumber`, `paymentStatus`) when the order that bought the card was refunded or is disputed: ask, then send `confirm: true`.
```
Card = { "id", "last4", "currency", "initialMinor", "balanceMinor", "heldMinor", "active", "recipientEmail", "message", "order": { "id", "reference" } | null, "createdBy", "createdAt" }
```
`GET /orders/:id` has `giftCards: { used: [{ id, last4, currency, active, amountMinor, refundedMinor }], sold: [{ id, last4, currency, initialMinor, balanceMinor, active, heldMinor, spentOn: [{ id, number }] }] }` when the order paid with one or bought one.
Staff get `public_token` and `stripe_session_id` as `null` on an order that sold gift cards, because they open the page with the codes.
Products take `giftCard: true` (also in `GET /products/:id`); it sets `requiresShipping` to false.

### Files of an order (digital products)
`GET /orders/:id` has `files: { files: [{ id, name, sizeBytes, used, limit, expiresAt, state }], missing: [titles] }` when the order has a digital item, and
only then. `state`: `open`, `refunded`, `disputed`, `cancelled`, `expired`, `used_up`. `order.requires_shipping` is 0 for an order of files: it is `delivered`
from the start and can only be cancelled or put back to delivered. Refunds, disputes and cancelling are read from the order at every download.

- `POST /api/admin/orders/:id/files/allow` -> the same `files` object. Fresh downloads and days for every file. While the payment is disputed: owner.
- `POST /api/admin/orders/:id/files/send` -> the same plus `email: { id, status, error? } | null`. Adds files that are on the product now, then sends the
  confirmation email again. `null`: email is not set up. 409 `order_refunded`, `order_cancelled`, `no_files`.

## Customers (derived from orders, grouped by lower(email); no table)

### `GET /api/admin/customers`
Query: `q` (email prefix or name contains), `cursor` (the last order number of the previous page's last customer), `limit` (<=100). Ordered by most recent order.
```
{ "customers": [{ "email": "kari@example.com", "name": "Kari Berg", "orderCount": 2, "firstOrderAt", "lastOrderAt", "lastOrderNumber": 1007, "lastOrderReference": "PFX-1007",
                  "shipCountry": "NO", "totals": [{ "currency": "USD", "orders": 2, "spentMinor": 30000, "refundedMinor": 0 }] }],
  "nextCursor": 1004 | null }
```
Reads all orders of the brand per page (aggregate); fine up to a few thousand orders.
### `GET /api/admin/customer?email=kari@example.com`
`{ "customer": { ...as above plus "phone", "address": { line1, line2, city, state, postalCode, country } (from the latest order) }, "orders": [OrderRow], "nextCursor" }` (`cursor`/`limit` page the orders). 404 `not_found`.
Both have `account` on a customer: `null`, or `{ id, email, name, createdAt, lastSignInAt, sessions, formerEmails: [] }`. Somebody with an account and no order has a customer page with `orderCount: 0` and null dates.
### `GET /api/admin/customer-accounts`
Query `q` (email prefix or name contains), `cursor`, `limit`. `{ "accounts": [{ ...as above, "orderCount": 2 }], "nextCursor": 12 | null }`, newest first.
### `POST /api/admin/customer-accounts/:id/sign-out` (owner) -> `{ "ok": true }`. Ends every session of this customer.
### `DELETE /api/admin/customer-accounts/:id` (owner) -> `{ "ok": true }`. Orders stay.

---------------------------------------------------------------------------------------------------------------------

## Content blocks (keys: `marquee`, `announcement`, `home_sections`, `footer`, `trust_strip`, `policy_copy`, `theme`)
Schemas are in `packages/api/src/content/schemas.ts` (defaults included). The storefront reads the live row; there is no separate draft store
(`?preview=draft` renders the same data), so "Publish" = `PUT`.
### `GET /api/admin/content`
`{ "blocks": [{ "key": "marquee", "isDefault": true, "updatedAt": null, "updatedBy": null }] }`
### `GET /api/admin/content/:key`
`{ "key", "value": {...}, "isDefault": bool, "invalidStored": bool, "updatedAt", "updatedBy", "defaultValue": {...} }`. A stored value that no longer validates is reported with `invalidStored: true` and the default as `value`.
### `PUT /api/admin/content/:key`
`{ "value": { ... } }` -> `{ "key", "value" (normalised, defaults filled), "warnings": ["home_sections: product slug \"x\" is not an active product"], "contentVersion": 12 }`.
Guards: schema validation (`400 invalid_input`); a marquee item containing SALE / % OFF / DISCOUNT / CLEARANCE needs `genuineSale: true` (`400 invalid_input`, issue on `value.items`);
any string containing `[CONFIRM` or `[TODO` is rejected `422 unconfirmed_claims` with `problems: ["value.items.0"]`. `theme` accepts a flat object of short strings/numbers/booleans (<= 20 keys).
### `DELETE /api/admin/content/:key`
Resets the block to its default (deletes the row). `{ "ok": true, "contentVersion" }`.

---------------------------------------------------------------------------------------------------------------------

## Pages (markdown)
`Page = { "id", "slug", "title", "kind": "page"|"policy", "bodyMd", "published": bool, "updatedAt" }`. Slug: `^[a-z0-9][a-z0-9-]{0,79}$`, unique per brand (`409 slug_taken`).
Body <= 200,000 characters. A page containing `[CONFIRM` / `[TODO` can be saved as unpublished but not published (`422 unconfirmed_claims`).
### `GET /api/admin/pages` -> `{ "pages": [Page without bodyMd + "bodyLength"], "nextCursor": "slug" | null }` (query `kind`, `published`, `q` (title/slug contains), `cursor`, `limit`)
### `GET /api/admin/pages/:id` -> `{ "page": Page }`
### `POST /api/admin/pages` `{ slug, title, kind?, bodyMd, published? }` -> `201`-style `{ "page": Page }` (status 200)
### `PUT /api/admin/pages/:id` any of `{ slug, title, kind, bodyMd, published }` -> `{ "page": Page, "changed": ["title","bodyMd"] }` (nothing changed: no audit row, `changed: []`)
### `DELETE /api/admin/pages/:id` -> `{ "ok": true }` (the last snapshot stays in the audit log and can be restored)
### `GET /api/admin/pages/:id/versions`
Last 10 versions (newest first), read from `audit_log` (works for deleted pages too):
`{ "versions": [{ "id": "aud_..", "action": "page.update", "actor", "createdAt", "changed": ["bodyMd"], "snapshot": { slug, title, kind, bodyMd, published }, "before"?: {...} }] }`
### `POST /api/admin/pages/:id/restore` `{ "versionId": "aud_..", "which": "after" | "before" }` (`which` defaults to `after` = the page as saved in that version; `before` = the copy kept on a page's first edit, listed as `before` in `versions`) -> `{ "page": Page }`. Re-creates the page if it was deleted; slug conflicts give `409 slug_taken`. Written as a new version (`page.restore`).
### `POST /api/admin/pages/import`
`{ "pages": [{ slug, title, kind?, bodyMd, published? }], "mode": "create_only" | "upsert" }` (default `create_only`; at most 25 pages per call).
All pages are validated first; any problem returns `400 invalid_input` with `issues: ["pages.3.slug: ..."]` and nothing is written. -> `{ "created": 2, "updated": 1, "skipped": ["slug-a"] }` (skipped = existing slug in create_only).

## Navigation
### `GET /api/admin/navigation` -> `{ "header": [{ "id", "label", "url" }], "footer": [...] }` (in display order)
### `PUT /api/admin/navigation` `{ "header": [{ "label", "url" }], "footer": [...] }`
Replaces the menu(s) given (omit one to leave it alone), order = array order. Max 12 header / 30 footer links; `url` = site path, `https://` URL or `mailto:`. -> same shape as GET plus `contentVersion`.

---------------------------------------------------------------------------------------------------------------------

## Settings
### `GET /api/admin/settings`
```
{ "brand": { "name", "legalName", "abn", "supportEmail", "logoR2Key", "domain", "orderPrefix" },
  "markets": { "allowedCountries": ["US", ...], "defaultCurrency": "USD", "currencies": [{ "currency", "symbol", "enabled": true }] },
  "tax": { "mode": "none" | "gst_inclusive", "rateBp": 1000 },
  "checkout": { "maxQtyPerLine": 10, "hardMaxQtyPerLine": 10 },
  "emails": { "sendingConfigured": false, "templates": { "order_confirmation": { "subject", "body" }, "shipping_notice": {...}, "refund_notice": {...}, "contact_reply": {...} } },
  "integrations": { ...same as GET /settings/status },
  "staffCount": 2 }
```
### `PUT /api/admin/settings/brand` `{ name?, legalName?, abn?, supportEmail?, logoR2Key? }` (null clears the optional ones) -> `{ "brand": {...}, "contentVersion" }`
Name and support email are required when present. `orderPrefix` and `domain` are not editable here (changing them breaks order references and links).
### `PUT /api/admin/settings/markets`  (owner) `{ "allowedCountries": ["US","GB"], "defaultCurrency": "USD" }`
Countries: 1-60 unique ISO 3166-1 alpha-2 codes (uppercased). `defaultCurrency` must be an enabled currency (`409 currency_not_enabled`). -> `{ "markets": {...}, "contentVersion" }`. Checkout and the order handler read `brands.allowed_countries`.
### `PUT /api/admin/settings/tax` (owner) `{ "mode": "gst_inclusive", "rateBp": 1000 }` (`rateBp` 0-5000; `gst_inclusive` needs `rateBp > 0`) -> `{ "tax": {...} }`.
Informational: prices stay tax-inclusive and no Stripe Tax is used; this drives the "price includes X" wording and the margin preview only.
### `GET /api/admin/settings/tax-preview?mode=gst_inclusive&rateBp=1000&priceMinor=14999` -> `{ "priceMinor", "taxMinor": 1364, "netMinor": 13635 }` (tax = price * rate / (10000 + rate), rounded half up; `none` gives 0)
### `PUT /api/admin/settings/checkout` `{ "maxQtyPerLine": 5 }` (1..10) -> `{ "checkout": {...} }`. `POST /api/checkout` enforces it. The storefront cart should read the same value (`loadCheckoutSettings` in services/settings.ts).
### `PUT /api/admin/settings/downloads` (owner) `{ "limit": 5, "days": 30 }` -> `{ "downloads": { limit, days } }`. Null = no limit. For new orders; also in `GET /settings` as `downloads`.
### `GET /api/admin/settings/accounts` -> `{ "accounts": { "enabled": false, "dailyEmails": 20, "missing": ["RESEND_API_KEY"], "terminal": false, "sentToday": 0, "maxDailyEmails": 2000, "safeDailyEmails": 70, "count": 0 } }` (`safeDailyEmails`: above it codes use emails that orders need; null when the add-on limit is above 70, so on a bigger plan)
### `PUT /api/admin/settings/accounts` (owner) `{ "enabled": true, "dailyEmails"?: 20 }` -> the same. `409 email_not_configured` with `missing` when it is turned on without email. See [accounts.md](accounts.md).
### `PUT /api/admin/settings/emails` `{ "templates": { "order_confirmation": { "subject": "...", "body": "..." } } }` (any subset; subject <= 200, body <= 5000; `[CONFIRM`/`[TODO` blocked)
-> `{ "emails": { "sendingConfigured": false, "templates": {...} }, "note": "Templates are stored; sending email is not implemented yet." }`
### `GET /api/admin/settings/status`
`{ "stripe": { "secretKey": "set" | "missing", "mode": "test" | "live" | "unknown", "webhookSecret": "set" | "missing", "webhookUrl": "https://<domain>/api/stripe/webhook",
   "events": ["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "charge.refunded", "charge.dispute.created", "refund.failed", "checkout.session.expired"], "lastEvent": {...} | null },
  "access": { "configured": true, "hostname": "admin.example.com", "devBypass": false },
  "media": { "bound": true, "baseUrl": null }, "environment": "production" | null }`. Secrets are never returned.

### Staff (owner-only to change; any staff may read)
- `GET /api/admin/staff` -> `{ "staff": [{ "email", "role" }], "me": { "email", "role" } }`
- `POST /api/admin/staff` (owner) `{ "email", "role": "staff" | "owner" }` -> `{ "staff": {...} }`; `409 already_exists`.
- `PATCH /api/admin/staff` (owner) `{ "email", "role" }`; demoting the last owner is `409 last_owner`.
- `DELETE /api/admin/staff?email=...` (owner); removing the last owner is `409 last_owner`; `404 not_found`.
Emails are lowercased. Staff also need access in Cloudflare Access (this only controls the in-app role).

---------------------------------------------------------------------------------------------------------------------

## Inbox
`Message = { "id", "name", "email", "topic", "orderRef", "message", "status": "new"|"read"|"replied"|"archived", "country", "createdAt" }`
(`read` is an addition to the three statuses in the migration comment; the column is free text.)
- `GET /api/admin/inbox/messages?status=new|read|replied|archived|open|all&cursor=&limit=` -> `{ "messages": [Message], "nextCursor": "2026-12-01 10:00:00|msg_x" | null, "counts": { "new": 2, "read": 1, "replied": 0, "archived": 4 } }`. `open` = new + read. Default `open`.
- `GET /api/admin/inbox/messages/:id` -> `{ "message": Message }` (does not change status)
- `POST /api/admin/inbox/messages/:id/status` `{ "status": "new"|"read"|"replied"|"archived" }` -> `{ "message": Message }`. No email is sent: "replied" records that you answered from your own mailbox.
- `DELETE /api/admin/inbox/messages/:id` (owner; privacy erasure) -> `{ "ok": true }`
- `GET /api/admin/inbox/signups?q=&cursor=&limit=` -> `{ "signups": [{ "id", "email", "source", "createdAt" }], "nextCursor", "total": null }`
- `GET /api/admin/inbox/signups/export?cursor=&limit=` -> CSV file (`Email,Source,Signed up`), up to 5000 rows per call, header `X-Next-Cursor` when more remain.
- `DELETE /api/admin/inbox/signups/:id` -> `{ "ok": true }`

## Audit log
- `GET /api/admin/audit?entity=&entityId=&actor=&action=&from=&to=&cursor=&limit=` -> `{ "entries": [{ "id", "actor", "action", "entity", "entityId", "createdAt", "diff": {...} | null, "diffBytes": 1234 }], "nextCursor": "2026-12-01 10:00:00|aud_x" | null }`.
  `diff` is omitted (`null`) when larger than 4 KB: fetch the entry. `from`/`to` are `YYYY-MM-DD` (UTC, inclusive).
- `GET /api/admin/audit/filters` -> `{ "entities": ["orders","pages"], "actors": ["owner@example.com"], "actions": ["page.update"] }` (from the latest 1000 rows).
- `GET /api/admin/audit/:id` -> `{ "entry": {...with full diff} }`

## Backup (owner only)
- `GET /api/admin/backup` -> `{ "tables": [{ "name": "orders", "rows": 120 }], "pageSize": 1000, "r2": true | false }` (`r2` = MEDIA bucket bound)
- `GET /api/admin/backup/export?table=orders&cursor=0&limit=1000&download=1&r2=1&stamp=20261201T101500Z`
  -> `{ "table", "rows": [{...every column..., "_rowid": 17}], "nextCursor": 17 | null, "r2Key": "backups/20261201T101500Z/orders-0.json" | null }`.
  Pages by rowid (`cursor` = last `_rowid` seen; start at 0). `download=1` adds `Content-Disposition: attachment; filename=orders-0.json`. `r2=1` also writes the same JSON to R2
  (`503 media_not_configured` when unbound; the object is **private data**: never serve the `backups/` prefix publicly). The admin makes backups in one piece now (next section); this
  stays for scripts, and what it writes can be restored.
  Tables: brands, brand_currencies, collections, products, product_media, product_content, feature_blocks, feature_block_items, product_variants, variant_prices, price_history,
  suppliers, variant_sources, orders, order_items, order_events, export_batches, export_profiles, pages, nav_items, content_blocks, staff, audit_log, daily_stats, refunds,
  contact_messages, email_signups, media_assets. (Not included: `webhook_events`, `rate_limits`.) Each call writes one `backup.export` audit row.

## Backups and restoring (owner only)
What the steps do is in [backups.md](backups.md). Every call can be sent again after a lost answer. All under `/api/admin/backup/`.

| Call | Answer |
|---|---|
| `GET stored` | `{ items: [{ id, createdAt, kind, complete, running?, bytes, rows, products, orders }], more, settings: { weekly, keep, lastAt, error }, restore, last }`. `restore`: the one being prepared (or the last one done); `last`: the one that can be undone |
| `POST stored` `{ kind?: "manual" \| "before" }` | `{ id, next }`. Then `POST stored/:id/step` `{ kind, at: next }` until `done` -> `{ done, next, table, progress }` |
| `GET stored/:id` | `{ manifest }` (its text, to be kept as it is) or `{ pages }` for a copy from an earlier version |
| `GET stored/:id/parts/:name` | a part, as it is |
| `DELETE stored/:id` | `{ ok }` |
| `PUT settings` `{ weekly, keep }` | the settings |
| `POST live`, `GET live/part?table&cursor` | without a private bucket: an empty manifest and the tables; then a part, with `x-rows` and `x-next` (empty at the end) |
| `POST restores` `{ backup: id }` or `{ header: "<first line>" }` | a restore: `{ id, status, missing: [part numbers], total, backup: { otherStore, older, made }, storeName, preview, groups, ... }`. `409 restore_open` when there is another |
| `POST restores/:id/parts/:n` | the part as text for a file; an empty body for a stored backup |
| `POST restores/:id/pictures` `{ after }` | `{ done, after }`, repeat until `done` |
| `POST restores/:id/check` | the restore with `preview`: per group and table `total`, `added`, `changed`, `later` (rows that did not exist then) and `writes`; also `backOnSale`, `backInStock`, `giftCards`, `differentOrders`, `stockSold` |
| `POST restores/:id/apply` `{ groups, confirm, before? }` | the restore plus `after: { noPrice, noFiles, countAgain }`. `confirm` is the store's name. Groups: `products`, `design`, `settings`, `orders`, `addons` |
| `POST restores/:id/undo` | `{ ok }` |
| `DELETE restores/:id` | cancels it, or drops the way back of one that is done |

Errors to show as they are: `not_a_backup`, `backup_newer`, `backup_damaged`, `backup_empty`, `restore_state`, `confirm_mismatch`, `daily_limit`, `restore_failed` (nothing was changed). `restore_unknown`, or no answer to `apply`: ask `GET stored` whether `last` is this restore before saying that nothing changed.

### Hero background (`home_sections`, hero `data`)
Optional fields, all nullable. Null keeps how a hero looked before they existed: the dark Arcade look when there is no `backgroundImage`, the image when there is one.

| Field | Values | Meaning |
|---|---|---|
| `backgroundMode` | `"arcade"` / `"image"` / null | `arcade` is the built-in look and ignores any saved image (the image is kept). `image` draws `backgroundImage` under the black overlay. Null: `image` when an image is set, else `arcade`. |
| `backgroundImage` | media ref / null | Decorative (alt text not required). |
| `backgroundOverlay` | integer 0 to 90 / null | Black overlay on the image, in percent. Null: 55. |
| `effects` | array of `hud`, `coins`, `sparkles`, `popups`, `scanlines`, `vignette`, `dots`, `gamify` / null | The animated overlays that are on. Null: `hud`, `coins`, `sparkles`, `popups`, `scanlines` (the original look). `[]` turns them all off. `gamify` replaces `coins`, `sparkles` and `popups`: coins and stars rise from the bottom of the hero and pop on click (coin +100, star +75, handled by `js/hero-game.js`, which loads only when it is on). Hidden for visitors who prefer reduced motion. |

`featuredProductSlug` also makes the hero art, the sticker and the price tag link to `/products/<slug>` (only when the product is active and priced in the visitor's currency).

### Home `feature` section: video band

With `youtubeId` (or a YouTube `videoUrl`) the section is a video band: the `poster` image, a play button and an optional `chip`. A click anywhere on the band plays the video in place (a `youtube-nocookie` iframe is added on click, nothing is requested from YouTube before that; `js/home-video.js`). `title`, `body` and `quote` are optional with a video, and the poster is decorative (no alt text). A non-YouTube `https` `videoUrl` stays a link that opens in a new tab.

| Field | Values | Notes |
|---|---|---|
| `height` | `short` / `standard` / `tall` / `screen` / null | Band height. Null and `standard`: 560 px desktop, 320 px mobile (the original). `short`: 320 / 220. `tall`: 720 / 440. `screen`: fills the visible window below the header. |
| `focus` | `center` / `top` / `bottom` / null | Which part of the poster stays in view when the band crops it. Null: `center`. |

## Onboarding (welcome and setup guide)
See [onboarding.md](onboarding.md). `GET /api/admin/onboarding[?full=1]` (any staff), `POST /api/admin/onboarding/dismiss` and `POST /api/admin/onboarding/reopen` (owner only, audited).
