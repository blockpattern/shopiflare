-- 0002: fulfilment exports. Additive only (CLAUDE.md): one nullable column and two indexes.

-- Which export profile produced a batch, so a batch can be re-downloaded exactly as it was generated.
ALTER TABLE export_batches ADD COLUMN profile_id TEXT;

-- "Which orders are in this batch" (re-download, order screen).
CREATE INDEX IF NOT EXISTS idx_orders_export_batch ON orders (brand_id, export_batch_id);

-- Admin list filtered to orders needing review, newest first.
CREATE INDEX IF NOT EXISTS idx_orders_brand_review ON orders (brand_id, needs_review, number);
