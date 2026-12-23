-- Optional small logo for the admin sidebar. NULL = use the store logo (logo_r2_key), then a plain icon.
ALTER TABLE brands ADD COLUMN admin_logo_r2_key TEXT;
