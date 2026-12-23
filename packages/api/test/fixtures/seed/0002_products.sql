-- Frozen test fixture: three products used by engine tests (not a live seed).
--
-- Sample data. The costs and supplier links are made up. The [CONFIRM: ...] markers are on purpose, because tests check
-- that a product with one cannot be published. Every product is a draft. Money is integer minor units; the base currency is USD.
-- ON CONFLICT DO NOTHING: running this file again never overwrites edits.

INSERT INTO collections (id, brand_id, slug, title, sort_order) VALUES
  ('col_handhelds',   1, 'handhelds',   'Handhelds',   1),
  ('col_loot', 1, 'loot', 'Loot', 2)
ON CONFLICT (id) DO NOTHING;

INSERT INTO suppliers (id, brand_id, name, kind, notes) VALUES
  ('sup_dsers', 1, 'DSers (AliExpress)', 'dsers',
   'Orders are exported to DSers as CSV.')
ON CONFLICT (id) DO NOTHING;

-- Products ----------------------------------------------------------------------------------------------------
INSERT INTO products (id, brand_id, collection_id, slug, title, subtitle, description_html, specs_json, status) VALUES
  ('prd_go_max', 1, 'col_handhelds', 'go-max', 'Sample GO MAX',
   '4-inch square-screen retro handheld',
   '<p>A compact retro handheld with a 4-inch square IPS screen, dual analog sticks, shoulder triggers and built-in Wi-Fi, running Linux-based emulation firmware.</p><p>[CONFIRM: what is in the box, whether any games are preloaded, and which firmware it ships with]</p>',
   '[{"label":"Chipset","value":"Rockchip RK3326, quad-core Arm Cortex-A35 up to 1.5 GHz"},{"label":"GPU","value":"Arm Mali-G31 MP2"},{"label":"Memory","value":"1 GB RAM"},{"label":"Built-in storage","value":"2 GB eMMC"},{"label":"Card slot","value":"1 x microSD, with a 128 GB card included"},{"label":"Display","value":"4.0-inch IPS, 720 x 720 (square, 1:1)"},{"label":"Wi-Fi","value":"Built-in, 2.4 GHz. No Bluetooth."},{"label":"Ports","value":"2 x USB-C (charging and USB OTG), 3.5 mm headphone jack"},{"label":"Audio","value":"Mono speaker"},{"label":"Video out","value":"None (no HDMI)"},{"label":"Controls","value":"D-pad, A/B/X/Y, dual analog sticks with RGB lighting, L1/L2/R1/R2, Start/Select/Fn"},{"label":"Battery","value":"[CONFIRM: listing says 3,000 to 3,500 mAh]"},{"label":"Size and weight","value":"[CONFIRM: listing says about 145 x 85 x 30 mm and 200 to 220 g]"},{"label":"Software","value":"[CONFIRM: listing says typically EmuELEC or a custom firmware]"}]',
   'draft'),

  ('prd_go_ultra', 1, 'col_handhelds', 'go-ultra', 'Sample GO ULTRA',
   'About 5-inch retro handheld with a wide ergonomic grip',
   '<p>A horizontal retro handheld with a wide, ergonomic grip, an IPS screen of about 5 inches, dual clickable analog sticks, shoulder triggers and built-in Wi-Fi.</p><p>[CONFIRM: screen size and resolution of the units we ship, what is in the box, whether a memory card is included, whether any games are preloaded, and which firmware it ships with]</p>',
   '[{"label":"Chipset","value":"Rockchip RK3326, quad-core Arm Cortex-A35 up to 1.5 GHz"},{"label":"GPU","value":"Arm Mali-G31 MP2"},{"label":"Memory","value":"1 GB RAM"},{"label":"Card slots","value":"[CONFIRM: listing says 2 x microSD with 64 GB; is a card included?]"},{"label":"Display","value":"[CONFIRM: listing says 5.0 to 5.1-inch IPS; resolution varies between listings (1280 x 720, 960 x 720, 854 x 480 and 640 x 480 all appear)]"},{"label":"Wi-Fi","value":"[CONFIRM: built-in Wi-Fi; the band is not stated in the listing]"},{"label":"Battery","value":"3,500 mAh lithium polymer, USB-C charging"},{"label":"Ports","value":"2 x USB-C (charging and USB OTG), 3.5 mm headphone jack"},{"label":"Controls","value":"Soft D-pad, A/B/X/Y, dual clickable rubber-capped analog sticks, L1/R1 shoulder buttons, L2/R2 triggers, Start/Select/Volume/Reset and an extra function button"},{"label":"Software","value":"[CONFIRM: listing says typically ArkOS 2.0]"}]',
   'draft'),

  ('prd_go_max_case', 1, 'col_loot', 'go-max-carry-case', 'GO MAX Carry Case',
   'Carry case for the Sample GO MAX',
   '<p>A carry case for the Sample GO MAX.</p><p>[CONFIRM: that it fits the GO MAX, plus its material and dimensions]</p>',
   NULL,
   'draft')
ON CONFLICT (id) DO NOTHING;

-- Variants: one default variant each.
INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor, sort_order) VALUES
  ('var_go_max',      1, 'prd_go_max',      'RM-GO-MAX',      'Default', 13299, 1),
  ('var_go_ultra',    1, 'prd_go_ultra',    'RM-GO-ULTRA',    'Default', 16599, 1),
  ('var_go_max_case', 1, 'prd_go_max_case', 'RM-GO-MAX-CASE', 'Default',  1799, 1)
ON CONFLICT (id) DO NOTHING;

-- Supplier sources, with made-up costs. supplier_sku is empty until the product is mapped in DSers.
INSERT INTO variant_sources (id, brand_id, variant_id, supplier_id, supplier_url, unit_cost_usd_minor, ship_cost_usd_minor, priority, notes) VALUES
  ('src_go_max_1',      1, 'var_go_max',      'sup_dsers', 'https://www.aliexpress.com/item/1005000000000001.html', 8123, 0, 1,
   'Made-up cost for tests.'),
  ('src_go_ultra_1',    1, 'var_go_ultra',    'sup_dsers', 'https://www.aliexpress.com/item/1005000000000002.html', 9345, 0, 1,
   'Made-up cost for tests.'),
  ('src_go_max_case_1', 1, 'var_go_max_case', 'sup_dsers', 'https://www.aliexpress.com/item/1005000000000003.html',  512, 0, 1,
   'Made-up cost for tests.')
ON CONFLICT (id) DO NOTHING;

-- USD prices equal the base price. AUD prices are MANUAL, which the pricing service leaves alone.
INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES
  ('var_go_max',      1, 'USD', 13299, 'auto'),
  ('var_go_ultra',    1, 'USD', 16599, 'auto'),
  ('var_go_max_case', 1, 'USD',  1799, 'auto'),
  ('var_go_max',      1, 'AUD', 19999, 'manual'),
  ('var_go_ultra',    1, 'AUD', 24999, 'manual'),
  ('var_go_max_case', 1, 'AUD',  2599, 'manual')
ON CONFLICT (variant_id, currency) DO NOTHING;
