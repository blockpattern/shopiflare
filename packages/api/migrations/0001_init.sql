-- Shopiflare 1.0 initial schema (spec v2 section 3, with the 1.0 brand rules, doc section 4).
-- Rules: money is integer minor units; timestamps are ISO-8601 UTC text; every table except
-- `brands` and `webhook_events` carries `brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id)`.
-- Migrations are additive only: never drop or rename in the same release as the code that stops using it.

-- 3.1 Brands. One row in 1.0 (application-enforced, no CHECK so v2 can add rows without a migration).
CREATE TABLE IF NOT EXISTS brands (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  domain TEXT NOT NULL UNIQUE,
  order_prefix TEXT NOT NULL,
  content_version INTEGER NOT NULL DEFAULT 1,   -- bumped on every public-data write (cache invalidation)
  default_currency TEXT NOT NULL,
  allowed_countries TEXT NOT NULL,              -- JSON array of ISO country codes
  support_email TEXT NOT NULL,
  legal_name TEXT,
  abn TEXT,                                     -- display only
  tax_mode TEXT NOT NULL DEFAULT 'none',        -- 'none' | 'gst_inclusive'
  tax_rate_bp INTEGER NOT NULL DEFAULT 0,       -- basis points, 1000 = 10%
  logo_r2_key TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3.2 Currencies enabled for the brand, with its pricing rule
CREATE TABLE IF NOT EXISTS brand_currencies (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  currency TEXT NOT NULL,
  symbol TEXT NOT NULL,
  rate_micro INTEGER NOT NULL,                  -- units of this currency per 1 USD, x1,000,000
  rate_updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  round_step_minor INTEGER NOT NULL DEFAULT 1000,
  round_ending_minor INTEGER NOT NULL DEFAULT 1,
  stripe_fee_bp INTEGER,                        -- estimate for margin calc (VERIFY against your Stripe pricing)
  stripe_fee_fixed_minor INTEGER,
  fx_fee_bp INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (brand_id, currency)
);

-- 3.3 Catalog
CREATE TABLE IF NOT EXISTS collections (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  description_html TEXT,
  image_r2_key TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (brand_id, slug)
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  collection_id TEXT REFERENCES collections(id),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  subtitle TEXT,
  description_html TEXT NOT NULL,
  specs_json TEXT,
  highlights_json TEXT,
  delivery_note TEXT,
  seo_title TEXT,
  seo_description TEXT,
  tags TEXT,
  related_json TEXT,
  status TEXT NOT NULL DEFAULT 'draft',         -- 'draft' | 'active' | 'archived'
  featured INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brand_id, slug)
);
CREATE INDEX IF NOT EXISTS idx_products_brand_status ON products (brand_id, status, collection_id);

CREATE TABLE IF NOT EXISTS product_media (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  kind TEXT NOT NULL,                           -- 'image' | 'video_r2' | 'video_youtube'
  r2_key TEXT,
  external_url TEXT,
  alt_text TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  variant_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_media_product ON product_media (product_id, sort_order);

CREATE TABLE IF NOT EXISTS product_content (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  kind TEXT NOT NULL,                           -- 'faq' | 'in_box' | 'accordion' | 'feature'
  title TEXT NOT NULL,
  body_html TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_pcontent_product ON product_content (product_id, kind, sort_order);

CREATE TABLE IF NOT EXISTS feature_blocks (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  tagline TEXT,
  title TEXT,
  layout TEXT NOT NULL DEFAULT 'cards',         -- 'cards' | 'rows'
  bg_color TEXT NOT NULL DEFAULT 'yellow',      -- palette token, never a free hex in v1
  mobile_format TEXT NOT NULL DEFAULT 'stack',  -- 'stack' | 'grid2' | 'swipe'
  sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_fblocks_product ON feature_blocks (product_id, sort_order);

CREATE TABLE IF NOT EXISTS feature_block_items (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  block_id TEXT NOT NULL REFERENCES feature_blocks(id),
  media_kind TEXT NOT NULL,                     -- 'image' | 'video_r2' | 'video_youtube'
  r2_key TEXT,
  external_url TEXT,
  poster_r2_key TEXT,                           -- required for videos
  alt_text TEXT NOT NULL,
  tagline TEXT,
  title TEXT NOT NULL,
  body_html TEXT NOT NULL,
  cta_label TEXT,
  cta_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_fitems_block ON feature_block_items (block_id, sort_order);

CREATE TABLE IF NOT EXISTS product_variants (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  sku TEXT NOT NULL,
  title TEXT NOT NULL,
  option1_name TEXT,
  option1_value TEXT,
  option2_name TEXT,
  option2_value TEXT,
  base_price_usd_minor INTEGER NOT NULL,        -- canonical price; per-currency prices derive from it
  in_stock INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (brand_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_variants_product ON product_variants (product_id);

-- Resolved price per variant per currency. Checkout reads THIS table, never recomputes at pay time.
CREATE TABLE IF NOT EXISTS variant_prices (
  variant_id TEXT NOT NULL REFERENCES product_variants(id),
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  mode TEXT NOT NULL DEFAULT 'auto',            -- 'auto' | 'manual' (manual survives rate changes)
  computed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (variant_id, currency)
);

CREATE TABLE IF NOT EXISTS price_history (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  variant_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  old_minor INTEGER,
  new_minor INTEGER NOT NULL,
  actor TEXT NOT NULL,
  changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_price_history_variant ON price_history (variant_id, changed_at);

-- 3.4 Suppliers and sourcing
CREATE TABLE IF NOT EXISTS suppliers (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                           -- 'dsers' | 'pod' | 'manual'
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS variant_sources (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  variant_id TEXT NOT NULL REFERENCES product_variants(id),
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  supplier_url TEXT,
  supplier_sku TEXT,                            -- the SKU the supplier tool needs for mapping
  unit_cost_usd_minor INTEGER NOT NULL,
  ship_cost_usd_minor INTEGER NOT NULL DEFAULT 0,
  priority INTEGER NOT NULL DEFAULT 1,          -- 1 = primary, 2 = backup
  notes TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sources_variant ON variant_sources (variant_id, priority);

-- 3.5 Orders
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  number INTEGER NOT NULL,                      -- per brand, starts 1001; shown with brands.order_prefix
  stripe_session_id TEXT UNIQUE NOT NULL,
  stripe_payment_intent_id TEXT,
  customer_email TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_phone TEXT,
  ship_line1 TEXT NOT NULL,
  ship_line2 TEXT,
  ship_city TEXT NOT NULL,
  ship_state TEXT,
  ship_postal_code TEXT NOT NULL,
  ship_country TEXT NOT NULL,
  currency TEXT NOT NULL,
  subtotal_minor INTEGER NOT NULL,
  total_minor INTEGER NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'paid',            -- 'paid' | 'partially_refunded' | 'refunded' | 'disputed'
  fulfillment_status TEXT NOT NULL DEFAULT 'unfulfilled', -- 'unfulfilled' | 'exported' | 'ordered' | 'shipped' | 'delivered' | 'cancelled'
  needs_review INTEGER NOT NULL DEFAULT 0,
  tracking_number TEXT,
  tracking_carrier TEXT,
  shipped_at TEXT,
  export_batch_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brand_id, number)
);
CREATE INDEX IF NOT EXISTS idx_orders_brand_fulfil ON orders (brand_id, fulfillment_status, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_brand_email ON orders (brand_id, customer_email);

CREATE TABLE IF NOT EXISTS order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  product_id TEXT NOT NULL,
  variant_id TEXT NOT NULL,
  sku TEXT NOT NULL,
  product_title TEXT NOT NULL,
  variant_title TEXT NOT NULL,
  supplier_sku TEXT,                            -- snapshot of the primary source at purchase time
  quantity INTEGER NOT NULL,
  unit_price_minor INTEGER NOT NULL,
  unit_cost_usd_minor INTEGER                   -- snapshot for real margin reporting
);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items (order_id);

CREATE TABLE IF NOT EXISTS order_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  type TEXT NOT NULL,
  message TEXT NOT NULL,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events (order_id, created_at);

CREATE TABLE IF NOT EXISTS export_batches (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  supplier_id TEXT,
  kind TEXT NOT NULL,                           -- 'dsers_orders' | 'dsers_products'
  order_count INTEGER,
  r2_key TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- 3.6 Content and site configuration
CREATE TABLE IF NOT EXISTS pages (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'page',            -- 'policy' | 'page'
  body_md TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brand_id, slug)
);

CREATE TABLE IF NOT EXISTS nav_items (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  menu TEXT NOT NULL,                           -- 'header' | 'footer'
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

-- Key/value JSON blocks: 'marquee', 'announcement', 'home_sections', 'footer', 'trust_strip', 'theme'
CREATE TABLE IF NOT EXISTS content_blocks (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by TEXT,
  PRIMARY KEY (brand_id, key)
);

-- 3.7 Ops
CREATE TABLE IF NOT EXISTS export_profiles (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  supplier_id TEXT,
  kind TEXT NOT NULL,
  columns_json TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS staff (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL,                           -- 'owner' | 'staff'
  PRIMARY KEY (brand_id, email)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  diff_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_audit_brand_time ON audit_log (brand_id, created_at);

CREATE TABLE IF NOT EXISTS daily_stats (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  day TEXT NOT NULL,
  currency TEXT NOT NULL,
  orders INTEGER NOT NULL DEFAULT 0,
  revenue_minor INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (brand_id, day, currency)
);

-- Provider event ids are globally unique, so no brand_id here.
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
