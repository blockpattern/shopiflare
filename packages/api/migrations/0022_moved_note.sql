-- The admin's menu was regrouped (additive: one defaulted column). Stores that exist when this migration runs get one note on Home that says what
-- moved; a store created later never does. 1 = still to tell, 0 = nothing to tell (or the owner closed the note).
ALTER TABLE brands ADD COLUMN moved_note INTEGER NOT NULL DEFAULT 0;
UPDATE brands SET moved_note = 1;
