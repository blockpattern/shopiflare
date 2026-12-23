-- More made-up content for the local demo, so the themes have something to show: pictures, a product with options, a page, paging.
-- Every name, price and word is a placeholder. Nothing is a claim about a real product. Run after 0001 (see demo/run.mjs).


UPDATE collections SET description_html = '<p>Placeholder collection. Edit it in the admin under Catalogue.</p>', image_r2_key = 'media/demo/col-desk.svg' WHERE id = 'col_desk';

UPDATE collections SET description_html = '<p>A second placeholder collection.</p>', image_r2_key = 'media/demo/col-carry.svg' WHERE id = 'col_carry';

UPDATE products SET subtitle = 'A placeholder product', specs_json = '[{"label":"Height","value":"40 cm"},{"label":"Cable","value":"1.5 m"},{"label":"Material","value":"Made-up metal"}]', highlights_json = '["A placeholder product","Shown to demonstrate highlights and specifications"]' WHERE id = 'prd_lamp';

UPDATE products SET featured = 1 WHERE id IN ('prd_mat', 'prd_bag', 'prd_bottle');

INSERT INTO products (id, brand_id, collection_id, slug, title, subtitle, description_html, status, featured) VALUES
  ('prd_notebook', 1, 'col_desk', 'sample-notebook', 'Sample notebook', 'A placeholder with options', '<p>A product with two option groups, one combination sold out, to try the option picker.</p><p>Everything about it is made up.</p>', 'active', 1);

INSERT INTO product_variants (id, brand_id, product_id, sku, title, option1_name, option1_value, option2_name, option2_value, base_price_usd_minor, in_stock, sort_order) VALUES
  ('var_nb_grey_a5', 1, 'prd_notebook', 'DM-NB-GREY-A5', 'Grey / A5', 'Cover', 'Grey', 'Size', 'A5', 1800, 1, 1),
  ('var_nb_grey_a6', 1, 'prd_notebook', 'DM-NB-GREY-A6', 'Grey / A6', 'Cover', 'Grey', 'Size', 'A6', 1400, 1, 2),
  ('var_nb_green_a5', 1, 'prd_notebook', 'DM-NB-GREEN-A5', 'Green / A5', 'Cover', 'Green', 'Size', 'A5', 1800, 1, 3),
  ('var_nb_green_a6', 1, 'prd_notebook', 'DM-NB-GREEN-A6', 'Green / A6', 'Cover', 'Green', 'Size', 'A6', 1400, 0, 4);

INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES
  ('var_nb_grey_a5', 1, 'USD', 1800, 'auto'),
  ('var_nb_grey_a6', 1, 'USD', 1400, 'auto'),
  ('var_nb_green_a5', 1, 'USD', 1800, 'auto'),
  ('var_nb_green_a6', 1, 'USD', 1400, 'auto');

INSERT INTO product_media (id, brand_id, product_id, kind, r2_key, alt_text, sort_order, variant_id) VALUES
  ('pm_lamp1', 1, 'prd_lamp', 'image', 'media/demo/lamp-1.svg', 'Placeholder illustration of a desk lamp', 1, NULL),
  ('pm_lamp2', 1, 'prd_lamp', 'image', 'media/demo/lamp-2.svg', 'Second placeholder illustration of a desk lamp', 2, NULL),
  ('pm_mat1', 1, 'prd_mat', 'image', 'media/demo/mat-1.svg', 'Placeholder illustration of a desk mat', 1, NULL),
  ('pm_mat2', 1, 'prd_mat', 'image', 'media/demo/mat-2.svg', 'Second placeholder illustration of a desk mat', 2, NULL),
  ('pm_bag1', 1, 'prd_bag', 'image', 'media/demo/bag-1.svg', 'Placeholder illustration of a tote bag', 1, NULL),
  ('pm_bag2', 1, 'prd_bag', 'image', 'media/demo/bag-2.svg', 'Second placeholder illustration of a tote bag', 2, NULL),
  ('pm_bottle1', 1, 'prd_bottle', 'image', 'media/demo/bottle-1.svg', 'Placeholder illustration of a bottle', 1, NULL),
  ('pm_bottle2', 1, 'prd_bottle', 'image', 'media/demo/bottle-2.svg', 'Second placeholder illustration of a bottle', 2, NULL),
  ('pm_nb1', 1, 'prd_notebook', 'image', 'media/demo/notebook-1.svg', 'Placeholder illustration of a notebook with a grey cover', 1, 'var_nb_grey_a5'),
  ('pm_nb2', 1, 'prd_notebook', 'image', 'media/demo/notebook-2.svg', 'Placeholder illustration of a notebook with a green cover', 2, 'var_nb_green_a5');

INSERT INTO product_content (id, brand_id, product_id, kind, title, body_html, sort_order) VALUES
  ('lamp_f1', 1, 'prd_lamp', 'faq', 'Is this lamp real?', '<p>No. It is a placeholder product in a demo store.</p>', 1),
  ('lamp_f2', 1, 'prd_lamp', 'faq', 'Where do these questions come from?', '<p>From the product''s Questions list in the admin.</p>', 2),
  ('lamp_b1', 1, 'prd_lamp', 'in_box', 'One placeholder lamp', '<p>Made up.</p>', 1),
  ('lamp_b2', 1, 'prd_lamp', 'in_box', 'One placeholder cable', '<p>Also made up.</p>', 2),
  ('lamp_a1', 1, 'prd_lamp', 'accordion', 'About this section', '<p>Accordion items hold extra detail the owner chooses to add.</p>', 1);

-- Twenty plain filler products, so the 'All products' page has a second page (24 per page) to try Load more and sorting on.
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
INSERT INTO products (id, brand_id, collection_id, slug, title, subtitle, description_html, status, featured)
SELECT 'prd_fill' || printf('%02d', i), 1, CASE WHEN i % 2 = 0 THEN 'col_desk' ELSE 'col_carry' END, 'sample-item-' || printf('%02d', i), 'Sample item ' || printf('%02d', i), 'A filler product', '<p>A filler product that only exists to fill the grid.</p>', 'active', 0 FROM n;
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, sort_order)
SELECT 'var_fill' || printf('%02d', i), 1, 'prd_fill' || printf('%02d', i), 'DM-FILL-' || printf('%02d', i), 'Default', 1000 + i * 150, 1 FROM n;
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 20)
INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode)
SELECT 'var_fill' || printf('%02d', i), 1, 'USD', 1000 + i * 150, 'auto' FROM n;

INSERT INTO pages (id, brand_id, slug, title, kind, body_md) VALUES
  ('pg_about', 1, 'about', 'About this demo', 'page', 'This store is made up. It runs on your computer so you can try the storefront, the admin and the theme picker.

Nothing here is for sale, and nothing will ship.'),
  ('pg_demo_policy', 1, 'demo-notice', 'Demo notice', 'policy', 'This is a demo. The wording on this page is a placeholder. A real store replaces it with its own policies in the admin, under Content.');

INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'home_sections', '{"sections":[{"id":"hero","type":"hero","data":{"headline":"Quiet things for\na tidy desk","body":"A made-up catalogue for trying Shopiflare.","primaryCta":{"label":"Shop everything","url":"/collections/all"},"secondaryCta":{"label":"The desk collection","url":"/collections/desk"}}},{"id":"trust","type":"trust_strip","data":{}},{"id":"collections","type":"collections","data":{"title":"Shop by collection"}},{"id":"featured","type":"product_row","data":{"title":"Featured","source":"featured","limit":4,"cta":{"label":"View all products","url":"/collections/all"}}},{"id":"about","type":"feature","data":{"layout":"text","title":"Made up, on purpose","body":"Every product, price and sentence in this demo is a placeholder, so you can try the admin without anything real at stake.","cta":{"label":"Read the about page","url":"/pages/about"},"image":{"r2Key":"media/demo/feature.svg","alt":"Placeholder illustration of shapes on a table"},"tone":"cream"}},{"id":"steps","type":"delivery_steps","data":{"title":"How an order would work","steps":[{"title":"You choose","body":"Pick something and add it to the cart."},{"title":"You pay","body":"Checkout needs Stripe keys. This demo has none, so it stops here."},{"title":"You follow it","body":"A real store gives each order a page you can track."}]}},{"id":"faq","type":"faq","data":{"title":"Questions","items":[{"question":"Is this a real shop?","answer":"No. It is a demo that runs on your computer."},{"question":"Can I buy something?","answer":"No. Checkout needs Stripe keys, which the demo does not have."}]}},{"id":"signup","type":"email_signup","data":{"title":"Stay in the loop","body":"Sign-ups are stored in the demo database only.","buttonLabel":"Sign up"}}]}', 'demo')
  ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by;

INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'policy_copy', '{"dispatch":"Demo store: nothing is dispatched.","deliveryFootnote":"Placeholder wording for the demo. Replace it in the admin.","warranty":"Demo store: nothing is sold, so there is no warranty.","returns":"Demo store: nothing is sold, so there is nothing to return.","shipping":"Demo store: nothing ships"}', 'demo')
  ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by;

INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'trust_strip', '{"title":"About this demo","items":[{"icon":"star","label":"Made-up products"},{"icon":"secure","label":"Nothing is for sale"},{"icon":"document","label":"Runs on this computer"}]}', 'demo')
  ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by;

INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'footer', '{"tagline":"A demo store for trying Shopiflare.","columns":[],"disclaimer":"Everything in this store is made up."}', 'demo')
  ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by;

INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'marquee', '{"enabled":false,"items":[],"speedSeconds":38,"genuineSale":false}', 'demo')
  ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json, updated_by = excluded.updated_by;
