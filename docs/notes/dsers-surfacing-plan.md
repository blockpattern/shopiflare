# DSers data everywhere + one UI language (2026-12-10)

The DSers details (supplier link, supplier SKU, DSers product id, sent/mapped state) are editable in the normal product editor and shown
wherever they help. Every place uses the same stored data and the same UI patterns. Patterns: `docs/admin-ui-patterns.md` (binding). Shared helpers: `packages/api/admin/public/js/lib/ui.js`
(`tabs` with counts, `statTile`, `codeChip`, `copyButton`, `extLink`, `safeUrl`) and `css-src/12-patterns.css`. DSers background: `docs/notes/dsers-plan.md`.

## Data contract (all fields additive)

Shared type `DsersCounts = { total: number; linked: number; unsent: number; changed: number; sent: number; mapped: number; incomplete: number }`
(per product: its variants; `linked` = variants with a DSers-kind source; `incomplete` = linked but supplier link or supplier SKU blank).
State words everywhere come from `dsers-model.js` `stateInfo(state)` (states: no_source, unsent, changed, sent, mapped).

1. `GET /api/admin/products` items gain `dsers: DsersCounts`. New query `dsers=attention` filters to products with any linked variant that is unsent, changed, sent-not-mapped or incomplete, or any unlinked variant (no source). `counts` (first page) gains `dsersAttention`.
2. `GET /api/admin/products/:id` gains `dsers: DsersCounts`; each source already carries `dsersProductId, dsersSentAt, dsersMappedAt, dsersState, supplierKind, costSet`. `PATCH /api/admin/sources/:id` already accepts `dsersProductId` (nullable) and `dsersMapped`. The editor will save these with its normal Save button.
3. `GET /api/admin/orders/:id` (order detail): every item gains `supplier: { sourceId, supplierName, supplierKind, supplierUrl, supplierSku, dsersProductId, dsersState } | null` (the variant's CURRENT primary source; `supplierSku` snapshot taken at purchase stays as `supplierSkuAtPurchase`). The order gains `exportBatch: { id, kind, fileName, createdAt } | null` (from `export_batch_id`).
4. `GET /api/admin/dashboard` (whatever the dashboard screen loads): gains `dsers: { variantsToSend: number, ordersToSend: number, ordersAwaitingOrder: number, productsNeedingAttention: number }` (variantsToSend = unsent + changed; ordersToSend = unfulfilled and not needs_review; ordersAwaitingOrder = exported).
5. `GET /api/admin/suppliers` items gain `variantCount`, `mappedCount`, `attentionCount` (kind dsers only; others 0).
