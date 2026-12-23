-- 0003: which visitor countries default to which currency. Additive only: one nullable column.
-- JSON array of ISO 3166-1 alpha-2 codes, for example ["XX","YY"]. Used to suggest a currency from the edge country.
ALTER TABLE brand_currencies ADD COLUMN countries_json TEXT;
