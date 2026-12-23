-- The admin search box finds a SKU whatever its case (additive: one index).
CREATE INDEX IF NOT EXISTS idx_variants_brand_sku_lower ON product_variants (brand_id, lower(sku));
