-- Gift cards (additive). An older engine version ignores all of this: every new column has a default and nothing older reads the new tables.
-- It sells a gift card product as a file that is missing, so that order is held for review and no card is made.

-- 1 = every variant is an amount, and each unit sold becomes a gift card. Such a product is never posted (requires_shipping = 0).
ALTER TABLE products ADD COLUMN gift_card INTEGER NOT NULL DEFAULT 0;
ALTER TABLE order_items ADD COLUMN gift_card INTEGER NOT NULL DEFAULT 0;

-- `total_minor` is still only what Stripe took: subtotal_minor - discount_minor - gift_card_minor = total_minor.
ALTER TABLE orders ADD COLUMN gift_card_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN gift_card_refunded_minor INTEGER NOT NULL DEFAULT 0;

-- A card works in its own currency only and has no end date. `code` is money: only the buyer's own pages and emails show it, and the owner once, when making it.
CREATE TABLE gift_cards (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  code TEXT NOT NULL,                       -- 16 characters, stored without the dashes
  last4 TEXT NOT NULL,
  currency TEXT NOT NULL,
  initial_minor INTEGER NOT NULL,
  balance_minor INTEGER NOT NULL CHECK (balance_minor >= 0), -- the sum of its entries
  active INTEGER NOT NULL DEFAULT 1,
  order_id TEXT,                            -- the order that bought it, null when the owner made it
  recipient_email TEXT,
  message TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brand_id, code)
);
CREATE INDEX idx_gift_cards_last4 ON gift_cards (brand_id, last4);
CREATE INDEX idx_gift_cards_order ON gift_cards (brand_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX idx_gift_cards_recipient ON gift_cards (brand_id, recipient_email) WHERE recipient_email IS NOT NULL;
CREATE INDEX idx_gift_cards_usable ON gift_cards (brand_id, currency) WHERE active = 1 AND balance_minor > 0;

-- Every change of a card, never edited. Positive: money on the card. Negative: money off it.
CREATE TABLE gift_card_entries (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  card_id TEXT NOT NULL,
  kind TEXT NOT NULL,                       -- 'issued' | 'used' | 'refund' | 'adjust' | 'off' | 'on' | 'sent'
  amount_minor INTEGER NOT NULL DEFAULT 0,
  balance_minor INTEGER NOT NULL,           -- on the card after this
  order_id TEXT,
  reason TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_gift_card_entries_card ON gift_card_entries (brand_id, card_id);
CREATE INDEX idx_gift_card_entries_order ON gift_card_entries (brand_id, order_id) WHERE order_id IS NOT NULL;

-- What open checkouts hold, as in discount_uses. The balance itself only changes when an order is paid.
CREATE TABLE gift_card_holds (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  card_id TEXT NOT NULL,
  checkout_id TEXT NOT NULL,
  stripe_session_id TEXT,
  state TEXT NOT NULL DEFAULT 'held' CHECK (state IN ('held', 'used', 'released')),
  currency TEXT NOT NULL,
  amount_minor INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  order_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (checkout_id, card_id)
);
CREATE INDEX idx_gift_card_holds_card ON gift_card_holds (brand_id, card_id, state);
CREATE INDEX idx_gift_card_holds_session ON gift_card_holds (brand_id, stripe_session_id);
CREATE INDEX idx_gift_card_holds_held ON gift_card_holds (brand_id, expires_at) WHERE state = 'held';
