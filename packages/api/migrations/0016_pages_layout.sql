-- Designed pages: a page of kind 'page' can carry its own section list (same blocks as the homepage). NULL = the page shows its Markdown text.
ALTER TABLE pages ADD COLUMN page_layout_json TEXT;
