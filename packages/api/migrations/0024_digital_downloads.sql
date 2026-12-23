-- Digital downloads (additive). A product that is not posted, the files it hands over, and what each order may download.
-- An older engine version ignores all of this: every new column has a default, and nothing older reads the new tables. For the same reason the
-- new tables do not reference products or variants (an older version deletes those without knowing about files, and must not be refused).

-- 1 = posted, 0 = files only. `order_items` and `orders` keep a snapshot, so changing a product later never changes a past order.
ALTER TABLE products ADD COLUMN requires_shipping INTEGER NOT NULL DEFAULT 1;
ALTER TABLE order_items ADD COLUMN requires_shipping INTEGER NOT NULL DEFAULT 1;
ALTER TABLE orders ADD COLUMN requires_shipping INTEGER NOT NULL DEFAULT 1;
CREATE INDEX idx_products_digital ON products (brand_id) WHERE requires_shipping = 0;

-- The files of a product. `variant_id` null = every variant. A row is 'uploading' until every part has arrived; only 'ready' rows are sold.
-- `replaces_id`: this upload takes the place of that file when it is complete. `removed_at`: no longer sold, kept for the people who bought it.
CREATE TABLE product_files (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  product_id TEXT NOT NULL,
  variant_id TEXT,
  name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  etag TEXT,
  state TEXT NOT NULL DEFAULT 'uploading' CHECK (state IN ('uploading', 'ready')),
  upload_id TEXT,
  replaces_id TEXT,
  removed_at TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_product_files_product ON product_files (brand_id, product_id, state);
CREATE INDEX idx_product_files_uploading ON product_files (brand_id, created_at) WHERE state = 'uploading';

-- What one order may download. Name, size and key are a snapshot; while the product's file exists its current version is handed out.
-- Refunds, disputes and cancelled orders are not stored here: the order itself says so, and it is read on every download.
CREATE TABLE order_files (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  file_id TEXT NOT NULL,
  product_id TEXT NOT NULL,
  variant_id TEXT,
  name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  used INTEGER NOT NULL DEFAULT 0,
  max_downloads INTEGER,            -- null = no limit
  expires_at TEXT,                  -- UTC, null = never
  last_started_at INTEGER,          -- Unix seconds of the last download that was counted
  open_in_dispute INTEGER NOT NULL DEFAULT 0, -- the owner opened the files again while the payment is disputed
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (order_id, file_id)
);
CREATE INDEX idx_order_files_file ON order_files (brand_id, file_id);
