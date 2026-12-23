-- 0006: indexes for the admin catalogue screens. Additive only: indexes, no table changes. Written by the admin-catalogue work package.

-- "Has any order ever used this product / variant?" (delete guards) without scanning order_items.
CREATE INDEX IF NOT EXISTS idx_order_items_product ON order_items (brand_id, product_id);
CREATE INDEX IF NOT EXISTS idx_order_items_variant ON order_items (brand_id, variant_id);

-- Collection product counts and the "collection in use" guard.
CREATE INDEX IF NOT EXISTS idx_products_brand_collection ON products (brand_id, collection_id);
CREATE INDEX IF NOT EXISTS idx_collections_brand_order ON collections (brand_id, sort_order, id);

-- Supplier usage counts and the "supplier in use" guard.
CREATE INDEX IF NOT EXISTS idx_sources_supplier ON variant_sources (brand_id, supplier_id);

-- Media usage ("used by N") and delete-only-when-unused: which rows reference an R2 key.
CREATE INDEX IF NOT EXISTS idx_pmedia_r2 ON product_media (brand_id, r2_key) WHERE r2_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fitems_r2 ON feature_block_items (brand_id, r2_key) WHERE r2_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fitems_poster ON feature_block_items (brand_id, poster_r2_key) WHERE poster_r2_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_collections_image ON collections (brand_id, image_r2_key) WHERE image_r2_key IS NOT NULL;

-- Media library lookup by key and keyset paging by (created_at, id).
CREATE INDEX IF NOT EXISTS idx_media_brand_time_id ON media_assets (brand_id, created_at, id);

-- Margin report and variants-without-source: variants by brand and id (keyset), products by brand and slug already indexed (unique).
CREATE INDEX IF NOT EXISTS idx_variants_brand_id ON product_variants (brand_id, id);
CREATE INDEX IF NOT EXISTS idx_sources_brand_variant ON variant_sources (brand_id, variant_id, priority);
CREATE INDEX IF NOT EXISTS idx_vprices_brand ON variant_prices (brand_id, currency);
CREATE INDEX IF NOT EXISTS idx_fblocks_brand_product ON feature_blocks (brand_id, product_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_pcontent_brand_product ON product_content (brand_id, product_id, kind, sort_order);
CREATE INDEX IF NOT EXISTS idx_pmedia_brand_product ON product_media (brand_id, product_id, sort_order);
