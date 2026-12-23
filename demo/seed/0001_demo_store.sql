-- Sample store for the local demo. Every name, price and word here is made up. Nothing is a claim about a real product.
INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries, support_email, legal_name, abn, tax_mode, tax_rate_bp)
VALUES (1, 'Demo Store', 'localhost', 'DM-', 'USD', '["US","GB"]', 'help@demo.local', 'DEMO STORE', '00 000 000 000', 'none', 0)
ON CONFLICT (id) DO NOTHING;

INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro, round_step_minor, round_ending_minor, enabled)
VALUES (1, 'USD', '$', 1000000, 100, 1, 1)
ON CONFLICT (brand_id, currency) DO NOTHING;

INSERT INTO collections (id, brand_id, slug, title, sort_order) VALUES
  ('col_desk', 1, 'desk', 'Desk', 1),
  ('col_carry', 1, 'carry', 'Carry', 2);

INSERT INTO products (id, brand_id, collection_id, slug, title, subtitle, description_html, status, featured) VALUES
  ('prd_lamp', 1, 'col_desk', 'sample-desk-lamp', 'Sample desk lamp', 'A placeholder product', '<p>This is a sample product so you can see how a page looks. Replace it from the admin under Catalogue.</p>', 'active', 1),
  ('prd_mat', 1, 'col_desk', 'sample-desk-mat', 'Sample desk mat', 'A placeholder product', '<p>Another sample product. Prices and words here are made up.</p>', 'active', 0),
  ('prd_bag', 1, 'col_carry', 'sample-tote-bag', 'Sample tote bag', 'A placeholder product', '<p>A third sample product, in a second collection.</p>', 'active', 0),
  ('prd_bottle', 1, 'col_carry', 'sample-bottle', 'Sample bottle', 'A placeholder product', '<p>A fourth sample product.</p>', 'active', 0);

INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, sort_order) VALUES
  ('var_lamp', 1, 'prd_lamp', 'DM-LAMP', 'Default', 4900, 1),
  ('var_mat', 1, 'prd_mat', 'DM-MAT', 'Default', 2900, 1),
  ('var_bag', 1, 'prd_bag', 'DM-BAG', 'Default', 1900, 1),
  ('var_bottle', 1, 'prd_bottle', 'DM-BOTTLE', 'Default', 2400, 1);

INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES
  ('var_lamp', 1, 'USD', 4900, 'auto'),
  ('var_mat', 1, 'USD', 2900, 'auto'),
  ('var_bag', 1, 'USD', 1900, 'auto'),
  ('var_bottle', 1, 'USD', 2400, 'auto');

INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES
  (1, 'home_sections', '{"sections":[{"id":"hero","type":"hero","data":{"headline":"A demo store","body":"This store is made up. It runs on your computer so you can look around the admin and try the theme picker."}},{"id":"row","type":"product_row","data":{"title":"Everything","source":"collection","collectionSlug":"desk","limit":8}}]}', 'demo');

-- The local admin user. In a real store this is your own email, and Cloudflare Access proves who is signed in.
INSERT INTO staff (brand_id, email, role) VALUES (1, 'owner@demo.local', 'owner') ON CONFLICT DO NOTHING;
