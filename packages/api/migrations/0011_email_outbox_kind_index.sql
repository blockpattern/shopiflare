CREATE INDEX IF NOT EXISTS idx_email_outbox_kind ON email_outbox (brand_id, kind, created_at);
