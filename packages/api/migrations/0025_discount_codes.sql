-- Discount codes (additive). An older engine version ignores all of this: the new order columns have defaults and nothing older reads the tables.

-- `total_minor` keeps its meaning: the money taken through Stripe. subtotal_minor - discount_minor = total_minor.
ALTER TABLE orders ADD COLUMN discount_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN discount_code TEXT;

CREATE TABLE discount_codes (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  code TEXT NOT NULL,                       -- upper case; shoppers may type it in any case
  kind TEXT NOT NULL CHECK (kind IN ('percent', 'amount')),
  percent_bp INTEGER,                       -- basis points, 1000 = 10%
  amounts_json TEXT,                        -- {"USD":500}: minor units. No amount in a currency = not offered in it
  minimums_json TEXT,                       -- {"USD":5000}: minimum spend, minor units
  scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'chosen')),
  product_ids_json TEXT,
  collection_ids_json TEXT,
  starts_at TEXT,                           -- UTC, null = now
  ends_at TEXT,                             -- UTC, the first moment it no longer works, null = no end
  max_uses INTEGER,                         -- null = no limit
  once_per_customer INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  uses INTEGER NOT NULL DEFAULT 0,          -- paid orders, counted in the same batch as the order
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brand_id, code)
);
CREATE INDEX idx_discount_codes_active ON discount_codes (brand_id) WHERE active = 1;

-- One row per checkout that has a code. 'held' while Stripe's session is open (so a limit holds for people who pay at the same time),
-- 'used' once it is paid, 'released' when the session ended without a payment.
CREATE TABLE discount_uses (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  code_id TEXT NOT NULL,
  code TEXT NOT NULL,
  checkout_id TEXT NOT NULL,                -- ours, random; the shopper's browser keeps it to replace its own session
  stripe_session_id TEXT,
  state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held', 'used', 'released')),
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,              -- Unix seconds: when Stripe closes the session
  order_id TEXT,
  customer_email TEXT,                      -- lower case, once paid
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (checkout_id, code_id)
);
CREATE INDEX idx_discount_uses_code ON discount_uses (brand_id, code_id, state);
CREATE INDEX idx_discount_uses_session ON discount_uses (brand_id, stripe_session_id);
CREATE INDEX idx_discount_uses_held ON discount_uses (brand_id, expires_at) WHERE state = 'held';
CREATE INDEX idx_discount_uses_customer ON discount_uses (brand_id, code_id, customer_email) WHERE customer_email IS NOT NULL;
CREATE INDEX idx_discount_uses_order ON discount_uses (brand_id, order_id) WHERE order_id IS NOT NULL;
