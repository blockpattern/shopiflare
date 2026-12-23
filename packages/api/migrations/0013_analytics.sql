-- Analytics (additive only). First-party, cookieless: one row per visit ("session") plus daily roll-ups.
-- Design and limits: docs/notes/analytics-plan.md. Every table carries brand_id (rule: always from getBrandId(env)).

ALTER TABLE brands ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE orders ADD COLUMN analytics_session_id TEXT;
-- Random per-install secret that salts the daily visitor hash (created on first use by the Worker; never leaves D1).
ALTER TABLE brands ADD COLUMN analytics_salt TEXT;

-- One row per visit. Updated in place on each page view (one D1 row written per page view; the indexed columns never change,
-- so an update writes one row, not two). `visitor_hash` is a salted hash that rotates daily: it cannot be linked across days.
CREATE TABLE IF NOT EXISTS an_sessions (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  visitor_hash TEXT NOT NULL,
  day TEXT NOT NULL,                       -- store-local date (YYYY-MM-DD) the visit started, in brands.timezone
  hour INTEGER NOT NULL,                   -- store-local hour 0-23 the visit started
  started_at INTEGER NOT NULL,             -- unix ms
  last_seen_at INTEGER NOT NULL,           -- unix ms
  pageviews INTEGER NOT NULL DEFAULT 1,
  engaged_ms INTEGER NOT NULL DEFAULT 0,   -- visible time reported by the page, summed
  interacted INTEGER NOT NULL DEFAULT 0,   -- 1 after add to cart / checkout start / a second page view
  entry_path TEXT NOT NULL,
  exit_path TEXT NOT NULL,
  pages_json TEXT NOT NULL DEFAULT '[]',   -- [{"p":"/products/x","t":<unix ms>}, ...] capped at 50 entries
  referrer_host TEXT,
  channel TEXT NOT NULL DEFAULT 'direct',  -- direct | organic_search | paid | social | email | referral | other
  source TEXT,                             -- utm_source, else the referrer host
  medium TEXT,
  campaign TEXT,
  country TEXT,                            -- ISO 3166-1 alpha-2 from request.cf.country
  region TEXT,
  device TEXT NOT NULL DEFAULT 'desktop',  -- desktop | mobile | tablet
  browser TEXT,
  os TEXT,
  screen TEXT,                             -- width bucket: xs <480, sm <768, md <1024, lg <1440, xl
  language TEXT,
  weight INTEGER NOT NULL DEFAULT 1,       -- 1 normally; N when the visitor was admitted by 1-in-N sampling (every count is multiplied by it)
  product_viewed INTEGER NOT NULL DEFAULT 0,
  cart_added INTEGER NOT NULL DEFAULT 0,
  checkout_started INTEGER NOT NULL DEFAULT 0,
  order_id TEXT,
  currency TEXT,
  revenue_minor INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_an_sessions_day ON an_sessions (brand_id, day);
CREATE INDEX IF NOT EXISTS idx_an_sessions_visitor ON an_sessions (brand_id, visitor_hash);

-- Sessions started per UTC day: the write-budget guard (D1 Free allows 100,000 rows written per UTC day).
CREATE TABLE IF NOT EXISTS an_budget (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  utc_day TEXT NOT NULL,
  sessions INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (brand_id, utc_day)
);

-- Which days have been rolled up (idempotent; a day is rolled up once it is at least 2 store-local days old).
CREATE TABLE IF NOT EXISTS an_rollups (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  day TEXT NOT NULL,
  rolled_at INTEGER NOT NULL,
  -- 1 when any visit that day was admitted by sampling (the roll-up tables do not keep weights), so reports can keep saying "estimate" after raw visits are pruned.
  sampled INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (brand_id, day)
);

-- Sessions by every session-level dimension. Blank dimension = ''. Sums are weighted (weight column).
CREATE TABLE IF NOT EXISTS an_daily_sessions (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  day TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',
  campaign TEXT NOT NULL DEFAULT '',
  landing TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT '',
  sessions INTEGER NOT NULL DEFAULT 0,
  bounces INTEGER NOT NULL DEFAULT 0,
  pageviews INTEGER NOT NULL DEFAULT 0,
  engaged_ms INTEGER NOT NULL DEFAULT 0,
  product_sessions INTEGER NOT NULL DEFAULT 0,
  cart_sessions INTEGER NOT NULL DEFAULT 0,
  checkout_sessions INTEGER NOT NULL DEFAULT 0,
  orders INTEGER NOT NULL DEFAULT 0,
  revenue_minor INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (brand_id, day, country, region, device, browser, os, channel, source, campaign, landing, currency)
);

-- Distinct visitors per day by the dimensions that are fixed for a visitor (so totals add up exactly).
CREATE TABLE IF NOT EXISTS an_daily_visitors (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  day TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '',
  device TEXT NOT NULL DEFAULT '',
  browser TEXT NOT NULL DEFAULT '',
  os TEXT NOT NULL DEFAULT '',
  visitors INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (brand_id, day, country, device, browser, os)
);

-- Page level: views, sessions that saw the page, entrances and exits.
CREATE TABLE IF NOT EXISTS an_daily_pages (
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  sessions INTEGER NOT NULL DEFAULT 0,
  entrances INTEGER NOT NULL DEFAULT 0,
  exits INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (brand_id, day, path)
);
