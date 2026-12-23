-- What add-ons need from the engine (additive: small tables, nearly empty in a store without add-ons).
-- Which of an add-on's own tables exist. Add-ons bring their tables with them; the engine makes them the first time the add-on is used.
CREATE TABLE IF NOT EXISTS addon_migrations (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  addon_id TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Small facts the engine and add-ons keep: how far an add-on has read the store's events, its settings, emails sent today.
CREATE TABLE IF NOT EXISTS addon_state (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  addon_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (brand_id, addon_id, key)
);
-- One list of people who asked not to be written to. Every add-on's emails respect it. Order emails are not marketing and are not affected.
CREATE TABLE IF NOT EXISTS email_optouts (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  email TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (brand_id, email)
);
-- Things that happen outside an order and that add-ons can hear about (today: a new sign-up). The number only ever goes up, also after a delete.
CREATE TABLE IF NOT EXISTS store_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  type TEXT NOT NULL,
  ref TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Emails that go out together share a group. It is written down before the provider is asked, so the same group is asked again after a lost answer.
ALTER TABLE email_outbox ADD COLUMN send_group TEXT;
ALTER TABLE email_outbox ADD COLUMN claimed_at TEXT;
