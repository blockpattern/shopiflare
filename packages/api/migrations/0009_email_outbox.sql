CREATE TABLE IF NOT EXISTS email_outbox (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  dedupe_key TEXT UNIQUE,
  to_email TEXT NOT NULL,
  reply_to TEXT,
  subject TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  provider_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_email_outbox_status ON email_outbox (brand_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_email_outbox_ref ON email_outbox (brand_id, ref);
