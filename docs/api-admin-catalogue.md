# Admin catalogue API (package B2)

Everything the catalogue screens (products, product editor, pricing and suppliers, media) call.
Implementation: routes in `packages/api/src/admin/routes/catalog.ts`, logic in `packages/api/src/services/` (`products-*.ts`,
`variants-admin.ts`, `pricing-admin.ts`, `collections-admin.ts`, `media-admin.ts`,
`suppliers-admin.ts`). Tests: `packages/api/test/catalog-admin-*.test.ts`.

## Conventions

- Base path `/api/admin`. Every request is authenticated by Cloudflare Access (see `admin/auth.ts`); the signed-in staff
  email is the actor in `audit_log`. A client-supplied `actor` is ignored.
- JSON in and out, camelCase keys. Mutations need `Content-Type: application/json` (max 64 KB body), except
  `POST /media` which takes a raw body and the header `X-Shopiflare: 1`.
- **Money** is an integer in minor units (cents) plus a currency code. Exchange rates are integer micro-units (units of the currency
  per 1 USD, times 1,000,000). Margins are integer basis points (`marginBp`, 2000 = 20%). Never floats.
- **Errors**: `{ "error": "<code>", "message": "...", ...extra }`. Validation failures are
  `400 { "error": "invalid_input", "issues": ["path: message"] }`. `403 { "error": "forbidden" }` for owner-only routes called by
  staff. `403 { "error": "owner_required" }` when staff send a field that only owners may change. `404 not_found`.
  `409` for conflicts (`sku_taken`, `slug_taken`, `in_use`, ...). `422` for guard failures with a `problems: string[]` array
  (`contains_unconfirmed_claims`, `publish_blocked`). `503 media_not_configured` when the R2 bucket is not bound.
- **Lists** are keyset-paginated: `?limit=` (default and maximum per route) and `?cursor=` (the previous response's
  `nextCursor`, opaque string). Response `{ "items": [...], "nextCursor": string | null }`. No route returns an unbounded list.
- **Owner-only** routes are marked `OWNER`. `OWNER*` means the route is open to staff but specific fields need an owner.
- Every write that can change what visitors see bumps `brands.content_version` (cache invalidation) and writes `audit_log`
  in the same D1 batch. Supplier, source (cost) and media-library-only writes write `audit_log` but do not bump the version.
- Public ids are text. Prefixes: `prd_` product, `var_` variant, `col_` collection, `pmd_` product media, `pct_` product
  content, `sup_` supplier, `src_` source, `ast_` media asset.
- HTML fields (`descriptionHtml`, `bodyHtml`) are sanitised on write (allow-list: `p br strong b em i u s ul ol li a h2 h3 h4
  blockquote code pre hr`; links only `http`, `https`, `mailto`, `/path`, `#anchor`; everything else is stripped).
- `[CONFIRM` / `[TODO` markers: allowed in drafts (the seed catalogue has them), refused with `422 contains_unconfirmed_claims`
  on anything that is live (an `active` product). `POST /products/:id/status` (existing, OWNER) stays
  the only way to activate a product and runs the publish guard.
- `url` fields on media are `<MEDIA_BASE_URL or /media>/<r2Key>` (the Worker serves `/media/` + key, so with the default base a key `media/2026/12/x.webp` is `/media/media/2026/12/x.webp`, the same URL the storefront builds).

---

## Products

### GET /products
Query: `status` (draft|active|archived), `collection` (collection id), `q` (title, slug, tag or SKU substring, 2 to 80 chars),
`attention=1` (see flags), `dsers=attention` (products with a variant that is not finished in DSers, see `dsers` below), `currency` (price/margin currency, default = store default; must be enabled), `limit` (1-50, default 25), `cursor` (opaque, from `nextCursor`; keyset on slug).
Response:
```json
{ "items": [{
    "id": "prd_x", "slug": "x", "title": "...", "subtitle": "...", "status": "draft", "featured": false, "sortOrder": 0,
    "collection": { "id": "col_a", "title": "Handhelds" } | null,
    "thumbnail": { "r2Key": "...", "externalUrl": null, "url": "/media/...", "altText": "..." } | null,
    "variantCount": 4,
    "price": { "currency": "USD", "minMinor": 9999, "maxMinor": 12999 } | null,
    "marginBp": 3100 | null,             // lowest margin across the variants, in `currency`; null when any variant has no cost
    "stock": "in_stock" | "partial" | "out_of_stock" | "none",
    "source": "Supplier name" | "Mixed" | null,   // primary sources
    "flags": ["unconfirmed_claims", "no_variants", "missing_source", "missing_price", "below_margin_floor"],
    "dsers": { "total": 7, "linked": 5, "unsent": 2, "changed": 1, "sent": 1, "mapped": 1, "incomplete": 1 },   // DsersCounts, see below
    "updatedAt": "2026-12-01 10:00:00" }],
  "nextCursor": "<opaque>" | null,
  "counts": { "all": 6, "active": 4, "draft": 2, "archived": 0, "attention": 2, "dsersAttention": 3 }   // only on the first page (no cursor)
}
```
`attention=1` filters to products with `unconfirmed_claims`, `no_variants`, `missing_source` or `missing_price` (`below_margin_floor` is informational only).

**`DsersCounts`** (`dsers` on every list item and on the editor payload; docs/notes/dsers-surfacing-plan.md): over the product's variants,
`total` = all variants, `linked` = variants whose primary DSers source exists (a source whose supplier has kind `dsers`; a variant with only a
non-DSers supplier, or no source, is unlinked), `unsent` / `changed` / `sent` / `mapped` = linked variants in that state, `incomplete` = linked variants
whose supplier link or supplier SKU is blank (overlaps the states). Same SQL as the DSers screen (`packages/api/src/dsers/products.ts`), so the numbers agree.
A product without variants is all zeros.
`dsers=attention` keeps products with at least one variant that is unlinked (no DSers source), unsent, changed, sent but not mapped, or incomplete
(archived products, products with no variants, and products where every variant is mapped and complete, are left out). It combines with the other filters.
`counts.dsersAttention` is the number of such products in the store (archived excluded), whatever the filters. Any other value for `dsers` is `400 invalid_input`.
Cost: the list adds one grouped query for the page (11 queries in total for a page of 50).

### POST /products
Body: `{ title (req), slug?, subtitle?, descriptionHtml?, collectionId?, ... }` (same fields as PATCH). Always created as `draft`.
Slug defaults to a slug of the title (`-2`, `-3`... on clash); an explicit slug that is taken is `409 slug_taken`.
Response `201`-style plain `200`: the full editor payload (see GET /products/:id).

### GET /products/:id
The editor payload:
```json
{ "product": { "id", "slug", "title", "subtitle", "descriptionHtml", "specs": [{"label","value"}], "highlights": ["..."],
               "deliveryNote", "seoTitle", "seoDescription", "tags": ["..."], "related": [{"id","slug","title"}],
               "status", "featured", "sortOrder", "collectionId", "createdAt", "updatedAt" },
  "collection": { "id", "title", "slug" } | null,
  "currencies": [{ "currency": "USD", "symbol": "$", "rateMicro": 1000000, "isBase": true }],   // enabled currencies
  "variants": [ <variant, see below> ],
  "media": [{ "id", "kind": "image|video_r2|video_youtube", "r2Key", "externalUrl", "url", "youtubeId", "posterR2Key", "posterUrl", "altText", "sortOrder", "variantId" }],
  "content": { "faq": [{ "id", "title", "bodyHtml", "sortOrder" }], "inBox": [...], "accordion": [...] },
  "publish": { "ready": false, "problems": ["product description still contains a [CONFIRM or [TODO marker"] },
  "flags": [...],
  "dsers": { "total": 7, "linked": 5, "unsent": 2, "changed": 1, "sent": 1, "mapped": 1, "incomplete": 1 } }   // DsersCounts, see GET /products
```
Each variant's `sources[]` carry `supplierKind`, `costSet`, `dsersProductId`, `dsersSentAt`, `dsersMappedAt` and `dsersState` (`unsent|changed|sent|mapped` for a `dsers` supplier, else `null`).
Create, update and duplicate return the same payload (with `dsers`).
`publish` is the "Ready to publish" bar (same check as the activation guard).

### PATCH /products/:id
Any subset of: `title, subtitle, descriptionHtml, specs[{label,value}], highlights[string], deliveryNote, seoTitle, seoDescription,
tags[string], related[productId] (max 8, same brand, not itself), collectionId (null to clear), featured, sortOrder, slug`.
Status is NOT editable here (use `POST /products/:id/status`). `slug` on a non-draft product is `OWNER*` (changes a live URL).
Editing a live (`active`) product so that any text contains `[CONFIRM`/`[TODO` is `422 contains_unconfirmed_claims`.
Response: the editor payload.

### POST /products/:id/duplicate  OWNER
Creates a draft copy (title `"<title> (copy)"`, slug `<slug>-copy[-n]`, SKUs `<sku>-COPY-<4 hex>`) with variants, prices (manual stay manual),
sources, media and content (a draft, so nothing goes live by accident). Always `featured: false`. One batch of 10 statements for any size. Response: the editor payload of the copy.

### POST /products/:id/archive  OWNER   /   POST /products/:id/restore  OWNER
Archive sets status `archived`; restore sets `draft` (never straight to `active`). Response `{ "from", "to" }`.

### DELETE /products/:id
Only `draft` products that no order has ever referenced (`409 not_draft`, `409 has_orders`). Removes variants, prices, price history, sources,
media links and content. Response `{ "ok": true }`.

---

## Variants, options, prices, sources

A **variant object** (used by `GET /products/:id/variants` and inside the editor payload):
```json
{ "id": "var_x", "productId": "prd_x", "sku": "SKU-1", "title": "White / 128 GB",
  "option1Name": "Colour", "option1Value": "White", "option2Name": "Storage", "option2Value": "128 GB",
  "baseUsdMinor": 9999, "inStock": true, "sortOrder": 0,
  "stockCount": 12 | null, "stockSeq": 41, "stockBackorder": false, "stockLowAt": null,   // see "Stock counts"
  "suggestedBaseUsdMinor": 11999 | null,           // cost x markup from the pricing rule, null without cost or markup
  "prices": { "USD": { "amountMinor": 9999, "mode": "auto", "autoMinor": 9999, "computedAt": "...",
                       "marginMinor": 2500, "marginBp": 2500 }, "EUR": null },   // one key per enabled currency; null = no price row yet
  "sources": [ <source> ] }
```
`autoMinor` is what the auto rule would give right now (compare with `amountMinor` for manual rows). `marginBp` is null without a source cost.

### GET /products/:id/variants
`{ "currencies": [...], "variants": [ <variant> ] }` — the price matrix (rows = variants, columns = enabled currencies).

### POST /products/:id/variants  OWNER
Body: `{ sku, title, baseUsdMinor, option1Name?, option1Value?, option2Name?, option2Value?, inStock? (default true), stockCount?, stockBackorder?, stockLowAt? }`.
SKU: 1-64 chars `A-Z a-z 0-9 . _ -`, unique per store (`409 sku_taken`). Option names and values come in pairs; option 2 needs option 1; the
option value combination must be unique within the product (`409 duplicate_options`). Writes `variant_prices` rows (auto) and `price_history`
for every enabled currency. A currency that cannot be priced is listed in `problems` of the response. Response: `{ "variant": <variant>, "problems": [] }`.

### PATCH /variants/:id  OWNER*
Any subset of `sku, title, option1Name, option1Value, option2Name, option2Value, inStock, baseUsdMinor, stockCount, stockSeq, stockBackorder, stockLowAt`. `baseUsdMinor` is OWNER*: it
reprices every auto row of this variant in the same batch (manual rows stay). Response `{ "variant": <variant>, "problems": [] }`.

### DELETE /variants/:id
`409 in_use` when any order item references it (mark it out of stock instead; this is the inventory toggle: `PATCH /variants/:id { inStock }`); `409 last_variant` for the last variant of an active product.
Removes its prices, price history and sources; media linked to it becomes product-wide. Response `{ "ok": true }`.

### POST /products/:id/variants/reorder
`{ "ids": ["var_a", "var_b", ...] }` must contain exactly this product's variants (max 40). Response `{ "ok": true }`.

### PUT /products/:id/option-names
`{ "option1Name"?: string, "option2Name"?: string }` renames the option on every variant of the product. Response `{ "ok": true }`.

### PUT /products/:id/prices  OWNER
Saves the matrix (max 12 variants per call, to stay inside the per-request query budget):
`{ "variants": [{ "variantId", "baseUsdMinor"?, "prices"?: [{ "currency": "EUR", "mode": "manual", "amountMinor": 12999 } | { "currency": "EUR", "mode": "auto" }] }] }`.
`mode: "auto"` resets to the computed price. The base currency price is the base price (change `baseUsdMinor`; a manual override of it is `400 base_currency_is_base_price`).
Every changed amount writes `price_history` (actor = staff email). Response `{ "variants": [ <variant> ], "problems": [] }`.

### GET /variants/:id/price-history
Query `currency?`, `limit` (1-100, default 50), `cursor`. `{ "items": [{ "id", "currency", "oldMinor", "newMinor", "actor", "changedAt" }], "nextCursor" }`, newest first.

### Sources (cost and supplier per variant)
A **source**: `{ "id", "variantId", "supplierId", "supplierName", "supplierUrl", "supplierSku", "unitCostUsdMinor", "shipCostUsdMinor", "priority", "notes", "updatedAt" }`.
Priority 1 = primary (used for margin), 2 = backup; at most one source per priority per variant (`409 priority_taken`).
- `GET /variants/:id/sources` -> `{ "items": [<source>] }`
- `POST /variants/:id/sources` body `{ supplierId, unitCostUsdMinor, shipCostUsdMinor? (0), supplierUrl? (https), supplierSku?, priority? (1), notes? }` -> `<source>`
- `PATCH /sources/:id` any subset of those fields (not `variantId`) -> `<source>`
- `DELETE /sources/:id` -> `{ "ok": true }`
Cost changes do not bump `content_version` (not public).

---

## Stock counts

Counting is per variant and off until a variant gets a count. `stockCount: null` = not counted, and `inStock` is a switch as before. With a count, `inStock` follows
it: true above 0, or always with `stockBackorder` (keep selling). It can be below zero: that many are owed. Digital products are never counted (`409 digital_not_counted`).
`stockLowAt` null = the store's own number.

**Two people at once.** Send the `stockSeq` you read with a new `stockCount`. What sold or came back since is then taken into account (read 10, one sold, set 12
gives 11). When another person set the count since, it is refused: `409 stock_changed` with `stockCount` and `stockSeq` as they are now. Without `stockSeq` the
count becomes exactly the number given, which is what an import wants. `inStock` that contradicts a count is `409 stock_is_counted`.

- `GET /inventory` query `q?`, `show?` (`all`, `counted`, `low`, `out`), `limit` (1-100, default 50), `cursor`. `{ items: [{ variantId, productId, productTitle,
  productStatus, variantTitle, sku, inStock, stockCount, stockSeq, stockBackorder, stockLowAt, low }], nextCursor, settings, counts }` (`counts` on the first page).
- `POST /inventory` `{ items: [{ variantId, stockCount? | add?, stockSeq?, stockBackorder?, stockLowAt?, inStock? }], reason?: "correction" | "import" }`, at most 50.
  `{ items: [{ variantId, status: "saved" | "unchanged" | "conflict", stockCount, inStock, stockSeq }] }`. A conflict leaves that count alone and saves the others.
  An `add` that would take a count below zero is `409 below_zero`. `stockCount: null` is also accepted for a digital product.
- `GET /variants/:id/stock-history` query `limit`, `cursor`. `{ items: [{ id, at, change, countAfter, reason, actor, order }], nextCursor }`, newest first. Kept for 400 days.
- `POST /orders/:id/restock` `{ items?: [{ itemId, quantity }] }` puts items of an order back; without `items`, all that can. Never more than the order took.
  `409 nothing_to_return`, `409 too_many`. Cancelling can do it in one step: `POST /orders/:id/transition { to: "cancelled", restock: true }`. Opening that order again takes them off again.
- `PUT /settings/stock` OWNER `{ lowAt, showLeft, showLeftAt }`: "Only 3 left" is off to start with.

**Nothing is held during checkout.** Two people can pay for the last one. Then the second order is held for review, says how many too many were sold, and the
owner gets an email. A refund made in the Stripe Dashboard changes no stock: use "Put back in stock" on the order.

---

## Collections

A **collection**: `{ "id", "slug", "title", "descriptionHtml", "imageR2Key", "imageUrl", "sortOrder", "active", "productCount" }`.
- `GET /collections` (limit 1-100, default 50, `cursor`) -> `{ items, nextCursor }` ordered by `sortOrder`.
- `POST /collections` `{ title, slug?, descriptionHtml?, imageR2Key?, active? }` -> `<collection>` (`409 slug_taken`; `imageR2Key` must be an image in the media library). Ordered last (`sortOrder` = max + 1).
- `GET /collections/:id` -> `<collection>`.
- `PATCH /collections/:id` any subset (`slug`, `imageR2Key` must be a library asset or null) -> `<collection>`.
- `DELETE /collections/:id` -> `409 in_use` while products belong to it; else `{ "ok": true }`.
- `POST /collections/reorder` `{ ids: [...] }` (all of the store's collections, max 100; sets `sortOrder` 1..n) -> `{ "ok": true }`.

---

## Product media (links between a product and library assets / YouTube)

- `POST /products/:id/media` body: one of `{ r2Key }` (a library asset: image or video), `{ externalUrl }` (https image), `{ youtube }` (URL or 11-char id),
  plus `altText` (required, 1-300), `variantId?`, `posterR2Key?` (thumbnail for an uploaded video: must be a library image; refused on images and YouTube links). `kind` is derived; if sent it must agree. Max 30 per product. Response: the media object (as in the editor payload).
  YouTube is stored as `https://www.youtube.com/watch?v=<id>` in `externalUrl`; `youtubeId` is returned.
- `PATCH /products/:id/media/:mediaId` `{ altText?, variantId? (null = all variants), posterR2Key? (uploaded videos only; null clears it) }`. The admin makes the thumbnail by grabbing a frame of the video in the browser and uploading it as an ordinary image; it can be replaced by any library image.
- `DELETE /products/:id/media/:mediaId` -> `{ "ok": true }` (the library asset is untouched).
- `POST /products/:id/media/reorder` `{ ids }` (exactly the product's media; first = main image).

## Files of digital products
`requiresShipping` (boolean, in GET/POST/PATCH products and the list) is false for a digital product. Changing it on a published product is OWNER.
Flag `missing_file`, and a publish problem, when a variant has nothing to download. A copy of a product does not get its files.

Files are private: they are in `env.FILES`, else `env.MEDIA`, under `files/`, which `/media/*` never serves. With `MEDIA_BASE_URL` set and no `FILES`
binding an upload answers 503 `files_bucket_public`. At most 2 GB a file and 20 files a product.

- `GET /products/:id/files` -> `{ files: [{ id, variantId, name, type, sizeBytes, sold, createdAt, updatedAt }], maxBytes, maxFiles, storage: { ready, message } }`
- `POST /products/:id/files` `{ name, sizeBytes, variantId?, replaces? }` -> `{ id, partBytes, parts }`. `replaces` (a file id) is OWNER on a published
  product: everybody who bought the old file gets the new one.
- `PUT /product-files/:id/parts/:n` raw bytes, `X-Shopiflare: 1`, exactly `partBytes` (the last part: what is left) -> `{ partNumber, etag }`. Safe to repeat.
- `POST /product-files/:id/complete` `{ parts: [{ partNumber, etag }] }` -> `{ file }`
- `PATCH /product-files/:id` `{ name?, variantId? }` -> `{ file }`
- `DELETE /product-files/:id` stops an upload, or removes the file (OWNER on a published product) -> `{ ok, kept }`. `kept`: somebody bought it, so it is
  off sale and stays for them. An unfinished upload is dropped after a day.

## Product content (FAQ, in the box, accordion)

`kind` is `faq | in_box | accordion`. A content item: `{ id, kind, title, bodyHtml, sortOrder }`.
- `POST /products/:id/content` `{ kind, title, bodyHtml }` (max 20 per kind) -> item.
- `PATCH /products/:id/content/:contentId` `{ title?, bodyHtml? }` -> item.
- `DELETE /products/:id/content/:contentId` -> `{ "ok": true }`.
- `POST /products/:id/content/reorder` `{ kind, ids }` (exactly that kind's items).

---

## Highlight cards (removed)

The per-product "Highlight cards" (coloured sets of 2 to 6 photo or video cards: tables `feature_blocks` and `feature_block_items`) were removed on 2026-12-08: the routes (`/products/:id/feature-blocks...`, `/feature-blocks/...`), the service, the admin screen, the storefront renderer and the `p_feature_block` page section no longer exist. The generic **Feature block** section (Home, product and category pages) replaces them. The two tables are still in the schema because migrations are additive only; a later migration can drop them (`DROP TABLE feature_block_items; DROP TABLE feature_blocks;`, after checking `packages/api/src/services/backup.ts`, which still lists them). Deleting a product still clears any leftover rows, because of the foreign keys.

---

## Page layouts (product pages and category pages)

The same idea as `home_sections`: an ordered list of sections the owner edits in Content > Product pages / Category pages. Stored per product in `products.page_layout_json` and per category in `collections.page_layout_json`. `NULL` means the built-in layout, so nothing changes until someone publishes one. Migration `0010_page_layouts.sql` (additive).

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/products/:id/page-layout`, `/collections/:id/page-layout` | `{ kind, id, slug, title, layout, effective, usingDefault, types }`. `layout` is what is stored (or `null`); `effective` is what the storefront uses (the built-in layout when none is stored). |
| PUT | same path | Body `{ "layout": { "sections": [ { "id", "type", "enabled", "data" } ] } }`. Validated with zod, refuses `[CONFIRM`/`[TODO` text, bumps the content version, writes an audit row (`product.page_layout` / `collection.page_layout`). Returns the same shape as GET. |
| DELETE | same path | Back to the built-in layout (`product.page_layout_reset` / `collection.page_layout_reset`). |

Section types (max 30 per page, unique ids):

- Both: `text`, `feature`, `email_signup`, `faq`, `delivery_steps` (same `data` as the homepage section of that name).
- Product only: `p_about` (`kicker`, `title`), `p_specs` (`kicker`, `title`, `display`: `table` | `accordion`, `open`), `p_questions` (`kicker`, `title`), `p_related` (`kicker`, `title`, `source`: `product` | `slugs`, `slugs` up to 4).
- Category only: `c_products` (the grid; exactly one is required): `kicker`, `emptyTitle`, `emptyText`, `showSignup`, `signupTitle`, `signupText`.

Headings may be empty strings (the line is hidden); a missing heading falls back to the original wording. The built-in product layout is About, Specifications, Questions, Pairs well with. The gallery and buy box (product) and the title and description (category) are fixed. Delivery text under Add to cart comes from `policy_copy` (`dispatch`, `deliveryFootnote`), edited in Content > Policy copy and also from the product page editor.

## Media library

An **asset**: `{ "id", "r2Key", "key", "url", "kind": "image|video", "contentType", "bytes", "width", "height", "altText", "originalName", "uploadedBy", "createdAt", "usedBy": 2 }`.
(`key` is the same as `r2Key`.)

- `POST /media` - raw body, headers `Content-Type: image/webp|image/jpeg|image/png|image/avif|video/mp4` and `X-Shopiflare: 1`.
  Query: `name` (original file name), `width`, `height`, `alt`, `group` (uuid shared by the width variants of one image). Caps: images 5 MB,
  video 50 MB (`413 too_large`; `Content-Length` is required). The magic bytes must match the content type (`415 unsupported_media_type` /
  `400 content_mismatch`). Key: `media/YYYY/MM/<uuid>.<ext>` (`<group>-<width>` instead of `<uuid>` when `group` and `width` are given).
  Writes R2 and `media_assets`. `503 media_not_configured` when `MEDIA` is unbound. Response: the asset.
- `GET /media` - query `kind` (image|video), `q` (file name or alt text substring, case-insensitive), `limit` (1-100, default 40), `cursor` -> `{ items: [<asset>], nextCursor }` newest first.
- `GET /media/:id/usage` -> `{ "items": [{ "type": "product|collection|brand|content|page", "id", "title" }] }`.
- `PATCH /media/:id` `{ alt }` (or `altText`) -> `<asset>`. Existing links keep their own alt text.
- `DELETE /media/:id` -> `409 in_use` with `{ "usage": [...] }` while anything references it; else removes the row and the R2 object. `{ "ok": true, "r2Deleted": true }` (`r2Deleted: false` when R2 failed: the row is gone, an unreferenced object may remain).

---

## Currencies and pricing rule (Pricing & suppliers screen)

A **currency**: `{ "currency": "EUR", "symbol", "rateMicro", "rateUpdatedAt", "rateStale": bool (older than 14 days), "roundStepMinor", "roundEndingMinor",
"stripeFeeBp", "stripeFeeFixedMinor", "fxFeeBp", "enabled", "countries": ["XX"], "isDefault", "isBase" }`.

- `GET /currencies` -> `{ "items": [<currency>] }` (all rows, enabled or not; at most 50).
- `PUT /currencies/:code`  OWNER - creates or updates. Any subset (`symbol, rateMicro, roundStepMinor, roundEndingMinor, stripeFeeBp,
  stripeFeeFixedMinor, fxFeeBp, enabled, countries`); a new currency needs `symbol` and `rateMicro`. **Does not reprice.** The base currency
  rate is fixed at 1,000,000 (`400 base_currency_rate_fixed`); the default currency cannot be disabled (`409 default_currency`). Changing `rateMicro` sets `rateUpdatedAt`.
  Response `{ "currency": <currency>, "repriceNeeded": bool }`.
  `409 currency_not_supported`: a currency that is not counted in hundredths (JPY, KWD) cannot be switched on, because prices are shown with two decimals. One that is on already can still be changed.
- `GET /pricing/preview` - "what would change". Query `currency` (required), optional what-if overrides `rateMicro`, `roundStepMinor`,
  `roundEndingMinor`, `limit` (1-40, default 25), `cursor` (SKU keyset). Read-only:
  `{ "currency", "settings": { "rateMicro", "roundStepMinor", "roundEndingMinor" }, "items": [{ "variantId", "sku", "productId", "productTitle", "variantTitle",
  "mode": "auto|manual|none", "nowMinor": 9749|null, "newMinor": 9899|null, "change": "changed|unchanged|manual_unchanged|new|error", "error"?,
  "marginNowBp", "marginNewBp" }], "summary": { "changed", "unchanged", "manualUnchanged", "new", "errors" }, "nextCursor" }`.
- `POST /pricing/apply-rate-change`  OWNER - `{ currency, rateMicro?, roundStepMinor?, roundEndingMinor?, cursor?, limit? }`. Without `cursor` it first saves
  the given settings (like `PUT /currencies/:code`, same guards), then reprices one page (15 variants) with the existing engine (manual prices are skipped,
  `price_history` is written). Loop while `nextCursor` is not null, passing it back as `cursor` (send no settings on later calls).
  Response: `{ "settingsApplied": bool, "processedVariants", "pricesWritten", "pricesUnchanged", "pricesSkippedManual", "problems": [], "nextCursor" }`.
  (`POST /prices/recompute` still exists and does the same page loop without saving settings.)
- `GET /pricing/rule` -> `{ "marginFloorBp": 2000, "markupBp": null | 17500 }` (defaults: floor 2000, no markup). `PUT /pricing/rule` OWNER, any subset (`markupBp` null clears).
  Stored in `content_blocks` key `pricing_rule`. `markupBp` only drives `suggestedBaseUsdMinor`; prices are never set from it automatically.

## Reports

- `GET /reports/margin` - query `currency?` (absent = every enabled currency, one row per variant and currency), `sort` (`margin` default | `price` | `sku` | `product`),
  `dir` (`asc` default | `desc`), `belowFloor=1`, `floorBp?` (default from the pricing rule), `limit` (1-100, default 50), `cursor`:
  `{ "floorBp", "items": [{ "variantId", "sku", "productId", "productTitle", "productStatus", "variantTitle", "currency", "amountMinor", "amountUsdMinor",
  "costUsdMinor", "stripeFeeMinor", "fxFeeMinor", "taxMinor", "marginMinor", "marginUsdMinor", "marginBp", "belowFloor", "supplierName" }], "nextCursor", "truncated": false }`.
  Formula (spec v2 4.4): `margin = amount - stripeFee - fxFee - tax - costInChargeCurrency`, where `costInChargeCurrency` is the primary source's unit + shipping cost (USD) converted at the
  stored rate, fees come from the currency row (`bp` fees rounded up, plus the fixed fee), and tax is `amount * rate / (10000 + rate)` when the store is tax-inclusive.
  `amountUsdMinor` converts the price back to USD with the stored rate. Rows without a source cost have `costUsdMinor: null`, `marginBp: null` and are never "below floor". The report reads
  the store's variants on every call (at most 1,000 variants; `truncated: true` beyond that), sorts in memory and pages with an opaque cursor.
- `GET /reports/variants-without-source` - query `limit` (1-100, default 50), `cursor` (variant id), `status?` (product status) ->
  `{ "items": [{ "variantId", "sku", "variantTitle", "productId", "productTitle", "productStatus" }], "nextCursor" }`.

## Suppliers

A **supplier**: `{ "id", "name", "kind", "notes", "active", "sourceCount", "productCount", "variantCount", "mappedCount", "attentionCount" }`.
The last three are for `kind: "dsers"` suppliers only (every other kind reads 0): `variantCount` = variants whose primary DSers source belongs to this supplier,
`mappedCount` = those in state `mapped`, `attentionCount` = those unsent, changed, sent-not-mapped or incomplete (supplier link or SKU blank). One grouped query per page. (`kind` is a free label such as `manual`, `pod`; letters, digits, `_`, 1-32 chars).
(The supplier export workflow is parked: no export routes here.)
- `GET /suppliers` (`limit` 1-100 default 50, `cursor`) -> `{ items, nextCursor }`
- `POST /suppliers` `{ name, kind?, notes?, active? }` -> `<supplier>`
- `PATCH /suppliers/:id` any subset -> `<supplier>`
- `DELETE /suppliers/:id` -> `409 in_use` while sources reference it; else `{ "ok": true }`

## Notes for the UI

- `GET /products/:id` is the one call the editor needs; after any write the UI can refetch it (about 28 D1 queries, cached nowhere: do not poll).
- Dependent state: after `PUT /currencies/:code` returns `repriceNeeded: true`, show the preview (`GET /pricing/preview`) and the "Apply" button (`POST /pricing/apply-rate-change`, loop on `nextCursor`).
- Activation is `POST /products/:id/status` (existing route, OWNER, 422 `publish_blocked` with `problems`). The editor payload's `publish` object shows the same problems in advance.
- The existing `POST /prices/recompute` (OWNER) is unchanged.

## Not built / deferred

- Supplier "handling time" column of the Pricing board: there is no column for it (use the product's `deliveryNote`, which is what customers see). A supplier-level field would need a migration.
- Import from supplier (DSers CSV/product import) and supplier order export: parked.
- Bulk product status change and bulk in-stock toggle from the list (use the per-product / per-variant routes; the status route is OWNER and runs the publish guard).
