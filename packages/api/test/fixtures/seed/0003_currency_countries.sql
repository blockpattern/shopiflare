-- Visitor country -> suggested currency (shop.example). Idempotent: plain UPDATEs.
-- Visitors from anywhere else get the brand's default currency (brands.default_currency).
UPDATE brand_currencies SET countries_json = '["US"]' WHERE brand_id = 1 AND currency = 'USD';
UPDATE brand_currencies SET countries_json = '["AU"]' WHERE brand_id = 1 AND currency = 'AUD';
UPDATE brand_currencies SET countries_json = '["NZ"]' WHERE brand_id = 1 AND currency = 'NZD';
UPDATE brand_currencies SET countries_json = '["GB"]' WHERE brand_id = 1 AND currency = 'GBP';
