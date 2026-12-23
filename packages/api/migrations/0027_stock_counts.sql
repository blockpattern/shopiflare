-- Stock counts (additive). Counting is off until a variant gets a count, so nothing changes for a store that does not count.
-- `in_stock` stays the one answer to "can it be bought": every statement that changes the count sets it too. An older engine version reads
-- only that column and keeps working; it takes nothing off the counts while it runs, so count again after going back to a newer one.

-- NULL = not counted. Can go below zero: -1 means one more was sold than there was. Screens show 0 and say how many are owed.
ALTER TABLE product_variants ADD COLUMN stock_count INTEGER;
-- 1 = keep selling when the count reaches zero (back orders).
ALTER TABLE product_variants ADD COLUMN stock_backorder INTEGER NOT NULL DEFAULT 0;
-- "Running low" from this number down. NULL = the store's own number.
ALTER TABLE product_variants ADD COLUMN stock_low_at INTEGER;
CREATE INDEX idx_variants_counted ON product_variants (brand_id, stock_count) WHERE stock_count IS NOT NULL;

-- How many units this line took off the count, and how many of those went back. Nothing goes back twice.
ALTER TABLE order_items ADD COLUMN stock_taken INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN stock_returned INTEGER NOT NULL DEFAULT 0;

-- Every change of a count. No reference to variants or orders: an older version deletes variants without knowing about this table.
-- `op` names the change (one sale, one save), so the count is worked out from its own row in the same transaction.
CREATE TABLE stock_changes (
  seq INTEGER PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  variant_id TEXT NOT NULL,
  op TEXT NOT NULL,
  delta INTEGER NOT NULL,
  count_after INTEGER,                 -- NULL = stopped counting
  reason TEXT NOT NULL CHECK (reason IN ('sale', 'returned', 'correction', 'import')),
  order_id TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (op, variant_id)
);
CREATE INDEX idx_stock_changes_variant ON stock_changes (brand_id, variant_id, seq);
