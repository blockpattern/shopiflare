-- Theme selection (additive): which bundled theme this store uses, and that theme's customisation values.
-- Both are nullable. NULL means "the install's default theme" and "the theme's own defaults", so an install that never
-- picks a theme (for example one that passes a single `theme` to createWorker) behaves exactly as before.
ALTER TABLE brands ADD COLUMN theme_id TEXT;
ALTER TABLE brands ADD COLUMN theme_settings_json TEXT;
