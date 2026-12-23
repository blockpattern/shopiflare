-- Restoring a backup from the admin (services/restore.ts). Two empty tables; nothing else reads them, so an older engine version runs as before.
-- Neither is in BACKUP_TABLES: they hold a restore that is being prepared, and the copy that undoes the last one.
CREATE TABLE IF NOT EXISTS restore_jobs (
  id TEXT PRIMARY KEY,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  status TEXT NOT NULL,                 -- loading | ready | done | undone | closed
  source TEXT NOT NULL,                 -- stored (a backup kept in R2) | file (from a computer)
  header TEXT NOT NULL,                 -- the backup's first line: what it holds, and the checksum of every part
  info_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  applied_at TEXT
);
-- One restore at a time.
CREATE UNIQUE INDEX IF NOT EXISTS idx_restore_jobs_open ON restore_jobs (brand_id) WHERE status IN ('loading', 'ready');
CREATE INDEX IF NOT EXISTS idx_restore_jobs_status ON restore_jobs (brand_id, status, updated_at);

-- Rows in groups, as one JSON array each: a store of thousands of rows is a few dozen rows here, which the free plan's daily writes can carry.
CREATE TABLE IF NOT EXISTS restore_chunks (
  job_id TEXT NOT NULL,
  brand_id INTEGER NOT NULL DEFAULT 1 REFERENCES brands(id),
  kind TEXT NOT NULL,                   -- in (from the backup) | undo (as it was before) | added (keys the restore added) | pics | missing
  tbl TEXT NOT NULL,
  n INTEGER NOT NULL,
  cols TEXT,
  rows TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (job_id, kind, tbl, n)
);
