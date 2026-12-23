-- Customer accounts (additive: new, empty tables; nothing reads them until the owner turns accounts on in Settings).
-- An account is an email address that somebody proved is theirs. Orders are not linked by a column: they are matched by that address, so orders made
-- before the account show too, and deleting an account changes no order.
CREATE TABLE IF NOT EXISTS customer_accounts (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  email TEXT NOT NULL,                               -- lower case
  name TEXT NOT NULL DEFAULT '',
  address_json TEXT,                                 -- the delivery address the customer saved, to fill in at checkout
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_sign_in_at TEXT,
  UNIQUE (brand_id, email)
);
-- Addresses an account had before. It keeps the orders made with one until the day it changed, and none after that.
CREATE TABLE IF NOT EXISTS customer_former_emails (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  customer_id TEXT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  until_at TEXT NOT NULL,
  PRIMARY KEY (brand_id, customer_id, email)
);
-- Not in the backup: a session is a key to somebody's account. Only the SHA-256 of the key is here. Times are unix seconds.
CREATE TABLE IF NOT EXISTS customer_sessions (
  token_hash TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  customer_id TEXT NOT NULL REFERENCES customer_accounts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customer_sessions_customer ON customer_sessions (brand_id, customer_id);
CREATE INDEX IF NOT EXISTS idx_customer_sessions_expires ON customer_sessions (brand_id, expires_at);
-- Not in the backup: they live for ten minutes. A row belongs to the browser that asked (`browser_hash`: the SHA-256 of its cookie).
CREATE TABLE IF NOT EXISTS customer_codes (
  browser_hash TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  purpose TEXT NOT NULL,                             -- 'sign_in' or 'change_email'
  email TEXT NOT NULL,
  customer_id TEXT REFERENCES customer_accounts(id) ON DELETE CASCADE, -- change_email: whose address changes
  code_hash TEXT,                                    -- null: no email was sent (too many codes for this address), so nothing fits
  tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_customer_codes_email ON customer_codes (brand_id, email);
CREATE INDEX IF NOT EXISTS idx_customer_codes_expires ON customer_codes (brand_id, expires_at);
