-- Public contact details shown on the storefront contact page. Both optional; NULL = not shown.
ALTER TABLE brands ADD COLUMN business_address TEXT;
ALTER TABLE brands ADD COLUMN phone TEXT;
