-- DSers hand-off (docs/notes/dsers-plan.md). Additive only.
-- Per supplier source (a variant's link to a supplier): what has been sent to DSers and whether the owner has finished mapping it there.
ALTER TABLE variant_sources ADD COLUMN dsers_product_id TEXT;
ALTER TABLE variant_sources ADD COLUMN dsers_sent_at TEXT;
ALTER TABLE variant_sources ADD COLUMN dsers_sent_sig TEXT;
ALTER TABLE variant_sources ADD COLUMN dsers_mapped_at TEXT;
-- A readable name for the file a batch produced (history list and re-download).
ALTER TABLE export_batches ADD COLUMN file_name TEXT;
-- History list: newest first, by kind.
CREATE INDEX IF NOT EXISTS idx_export_batches_kind ON export_batches (brand_id, kind, created_at);
-- "Shipped in the last 30 days" on the DSers overview.
CREATE INDEX IF NOT EXISTS idx_orders_shipped_at ON orders (brand_id, shipped_at);
