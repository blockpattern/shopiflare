# DSers hand-off plan (written 2026-12-10)

How a store gets products into DSers and orders out to it, with no DSers API. DSers cannot push to a custom store, so it uses
DSers' **CSV Upload** (help.dsers.com: "Use CSV Upload", "Place CSV orders", "Import products via CSV", dsers.com/integration/csv, read 2026-12-10).
Templates are the two files DSers offers for download: `packages/api/test/fixtures/dsers-import_products.xlsx` (4 columns) and `dsers-import_orders.xlsx` (24 columns).
`VERIFY` = not confirmed against a real DSers account yet; the first real upload plus DSers' error report settles it.

## 1. The flow (what the owner does)

1. **Products.** Add/edit a product in Admin > Products. Per variant, "Options and supplier" holds supplier, supplier link (AliExpress URL), supplier SKU, cost, and a DSers block (product id sent to DSers, sent / mapped state).
2. **DSers > Products > "Send products to DSers"** writes `import_products` (product_id, SKU, Supplier_url, Supplier SKU) for variants not yet sent or changed since. Upload it in DSers (CSV Upload > Product), then in DSers My Products click Map per product. Back in Admin tick **Mapped in DSers** (we cannot know).
3. **Import (reverse).** DSers > Products > "Import a file": choose an `import_products` style .xlsx/.csv (or any file whose columns you map). Each row is matched to an existing variant by SKU; near matches are offered as suggestions; the owner confirms; supplier link, supplier SKU and DSers product id are filled in. Nothing is created from the file (it has no title or price).
4. **Orders.** DSers > Orders: pick paid, unfulfilled orders; the checker shows what DSers will receive and what needs fixing (phone, province, special characters, variants not yet in DSers); fix in place; **Send** builds `import_orders` (.xlsx or .csv), moves the orders to **Exported** (batch recorded), and downloads the file. Upload in DSers (CSV Upload > Order), then Open Orders > place order, and pay in DSers.
5. **Ordered.** After placing in DSers: Mark as ordered (bulk).
6. **Tracking.** Tracking is NOT sent to us automatically: CSV is a manual connection (DSers: "you upload data and export tracking numbers yourself"). Export tracking from DSers (bulk export exists; DSers does not document the steps or columns: VERIFY), then DSers > Tracking > "Import tracking": we detect the order number and tracking columns (or you pick them), preview which orders will become Shipped, apply. Or type it per order as before.

## 2. Decisions

| Question | Decision |
|---|---|
| Statuses | No new status. `unfulfilled` (to send) > `exported` (UI: "Sent to DSers") > `ordered` (placed in DSers) > `shipped` (tracking) > `delivered`. The DB value stays `exported`. |
| `product_id` sent | The product **slug**, frozen at first send in `variant_sources.dsers_product_id` (a later slug edit does not change what DSers holds). Imported files can overwrite it. Slug beats a random id because DSers' CSV mode shows only ids and SKUs. |
| SKU sent | `product_variants.sku`. Editing a SKU after it was sent breaks the DSers mapping: warn in the editor. |
| One row per | Order **line item** (order fields repeated; `Order_number` is the same on each row). VERIFY with a two-item order. |
| Date | `YYYY-MM-DD` of the paid order. VERIFY. |
| Country | English short name (Intl.DisplayNames): DSers rejects codes. The header says "Short Name of Country"; DSers help says full name. VERIFY for markets beyond US, AU, NZ, UK, CA. |
| Province | Full name for AU, US, CA states/provinces (stored value is usually the code); other countries as stored. DSers needs the supplier's province list spelling. VERIFY. If a province is blank we block. |
| Address2 | DSers lists it as required; empty becomes `-` (`ADDRESS2_FALLBACK`). VERIFY. |
| Special characters | DSers: "no special characters" in phone, address. We remove symbols and fold accents (a-with-acute to a) in Address/Address2/City/Contact person and keep the original in our data; the checker lists every change ("text_cleaned"). Phone: digits and a leading + only. |
| Files | The browser writes `.xlsx` (text cells, like the template) or `.csv` (UTF-8 with BOM) from rows the API returns; the Worker never builds a spreadsheet (10 ms CPU). Reading `.xlsx` is also done in the browser (own zip + XML reader using DecompressionStream; no library). `.xls` is refused with a plain message. |
| Re-download | Batches are rebuilt from current data (`GET /batches/:id/file`), so a corrected address appears in a re-download. Batch history lists them. |
| Un-send | `release`: exported orders (not yet ordered) go back to `unfulfilled` and out of the batch. |
| Bulk limits | 90 ids per request (D1: 100 bound parameters; 50 queries per invocation on Free). Bulk SQL, not a loop of single transitions. |
| Boundary | DSers is a platform integration: `core/` may name it (the boundary check forbids store names, order prefix, AUD, AU only). No hard-coded store text. |

## 3. API (types: `packages/api/src/dsers/types.ts`; client: `packages/api/admin/public/js/screens/dsers-api.js`)

Products: `GET /api/admin/dsers/summary`; `GET /variants?state=&q=&limit=&cursor=`; `PATCH /variants/:variantId {supplierUrl?, supplierSku?, dsersProductId?, mapped?}`; `POST /products/export {variantIds?|scope}`; `POST /products/import/preview {rows}`; `POST /products/import/apply {decisions}`.
Orders: `POST /orders/check {orderIds}`; `PATCH /api/admin/orders/:id/shipping`; `POST /orders/export {orderIds}`; `POST /orders/release`; `POST /orders/mark-ordered`.
Tracking: `POST /tracking/preview {rows}`; `POST /tracking/apply {items}`. History: `GET /batches`, `GET /batches/:id/file`.
Every write is audited (`audit_log`) and orders get `order_events`.

## 5. What is not automatic (said plainly)
- No live sync: supplier price or stock changes on AliExpress, and tracking, need a file or hand entry.
- DSers payment is separate: uploading an order does not pay the supplier.
- Refund or cancel after Exported: nothing tells DSers; the order screen warns and you cancel in DSers.
- The first real upload is the test: expect DSers' error report to teach us about province lists, date format, address2 and multi-item rows. Fix by changing `packages/api/src/dsers/normalize.ts` constants, not the flow.

## 6. Where the data also shows (added 2026-12-10, docs/notes/dsers-surfacing-plan.md)
Same stored fields everywhere (variant_sources), edited in the DSers tab or the Product editor (card "Supplier and DSers", saved with Save changes). Also shown: Products list (DSers state badge + "Needs DSers action" filter), order detail (supplier link, supplier SKU, DSers product id and state per item, and the file the order went out in), Dashboard "Needs attention", Pricing > Suppliers (linked/mapped counts), Fulfilment (same tabs and labels as the DSers screen). UI patterns are in docs/admin-ui-patterns.md.
