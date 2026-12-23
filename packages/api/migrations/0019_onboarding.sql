-- First-run onboarding (additive): when the owner dismissed the welcome and setup guide. NULL means "not dismissed", so the guide is shown.
ALTER TABLE brands ADD COLUMN onboarding_dismissed_at TEXT;

-- Every brand row that exists when this migration runs belongs to an install that is already set up (or is being set up by hand), so it must
-- not suddenly show a welcome after an upgrade. Only a brand row inserted AFTER the migrations (a fresh install's seed) stays NULL and shows
-- the guide. The owner can reopen it any time from "Setup guide" in the admin.
UPDATE brands SET onboarding_dismissed_at = datetime('now') WHERE onboarding_dismissed_at IS NULL;
