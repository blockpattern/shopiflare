-- 0007: storefront. Additive only: one index.
-- The public form endpoints prune expired `rate_limits` rows (window_start older than a day) every time a new window row is
-- created. Without this index that DELETE reads the whole table; with it, only the expired rows.
CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits (window_start);
