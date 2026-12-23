-- 0004: tables and columns for the storefront and admin build. Additive only.

-- Public, unguessable order token for /order/:token and tracking links (24 url-safe characters, set when the order is created).
ALTER TABLE orders ADD COLUMN public_token TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_public_token ON orders (public_token) WHERE public_token IS NOT NULL;
-- Running total refunded, in the order's currency minor units.
ALTER TABLE orders ADD COLUMN refunded_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  order_id TEXT NOT NULL REFERENCES orders(id),
  stripe_refund_id TEXT,
  amount_minor INTEGER NOT NULL,
  currency TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',       -- 'pending' | 'succeeded' | 'failed'
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds (order_id);

-- Messages from the Contact form (no outbound email provider yet: they are read in the admin inbox).
CREATE TABLE IF NOT EXISTS contact_messages (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  topic TEXT NOT NULL,
  order_ref TEXT,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new',           -- 'new' | 'replied' | 'archived'
  country TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_contact_brand_status ON contact_messages (brand_id, status, created_at);

CREATE TABLE IF NOT EXISTS email_signups (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  email TEXT NOT NULL,
  source TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brand_id, email)
);

-- Index of R2 objects the admin has uploaded, so the Media library never has to list the bucket.
CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  r2_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'image',           -- 'image' | 'video'
  content_type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  alt_text TEXT,
  original_name TEXT,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brand_id, r2_key)
);
CREATE INDEX IF NOT EXISTS idx_media_brand_time ON media_assets (brand_id, created_at);

-- Fixed-window counters for public form endpoints (contact, track, signup). Rows older than a day are pruned on write.
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (key, window_start)
);
