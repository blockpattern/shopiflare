-- Google Merchant Center sync through the Merchant API v1 (docs/merchant-center.md). Additive only.

-- One row per brand: how the sync is configured and how the last run went. Secrets are NOT stored here: the service
-- account key is the GOOGLE_SERVICE_ACCOUNT_JSON Worker secret.
CREATE TABLE IF NOT EXISTS merchant_center (
  brand_id INTEGER PRIMARY KEY NOT NULL DEFAULT 1 REFERENCES brands(id),
  enabled INTEGER NOT NULL DEFAULT 0,
  merchant_id TEXT,                              -- numeric Merchant Center account id
  data_source TEXT,                              -- accounts/{id}/dataSources/{id}, an API primary data source
  content_language TEXT NOT NULL DEFAULT 'en',   -- two-letter ISO 639-1
  item_condition TEXT NOT NULL DEFAULT 'NEW',    -- NEW | USED | REFURBISHED, applied to every offer (be accurate)
  feed_brand TEXT,                               -- optional brand attribute sent with every offer
  developer_registered_at TEXT,
  last_run_at TEXT,
  last_run_status TEXT,                          -- ok | partial | error
  last_run_message TEXT,
  last_status_pull_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per variant per target country (a Merchant Center "offer"). `input_name` is the ProductInput name Google returned on insert:
-- deletes use it, so we never rebuild an identifier by hand.
CREATE TABLE IF NOT EXISTS merchant_offers (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  variant_id TEXT NOT NULL,                      -- deliberately no foreign key: deleting a variant must never be blocked by this table
  country TEXT NOT NULL,                         -- ISO 3166-1 alpha-2, also the Merchant Center feed label
  offer_id TEXT NOT NULL,
  content_hash TEXT,                             -- SHA-256 of what we sent (or tried to send)
  input_name TEXT,                               -- set once Google has the offer
  state TEXT NOT NULL DEFAULT 'pending',         -- pending | synced | blocked | error
  last_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT,
  approval TEXT NOT NULL DEFAULT 'unknown',      -- unknown | pending | approved | disapproved (from Google, per country)
  issues_json TEXT,                              -- trimmed item-level issues from Google
  UNIQUE (brand_id, variant_id, country)
);
CREATE INDEX IF NOT EXISTS idx_merchant_offers_state ON merchant_offers (brand_id, state, approval);
