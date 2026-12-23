-- Customer accounts are on in the sample store, with one made-up order to find: sign in at /account as shopper@demo.local. The code is printed in the
-- terminal, because this store runs on your computer and has no email service (services/accounts.ts, `codeToTerminal`).
INSERT INTO content_blocks (brand_id, key, value_json, updated_by) VALUES (1, 'settings.accounts', '{"enabled":true,"dailyEmails":20}', 'demo') ON CONFLICT DO NOTHING;
INSERT INTO orders (id, brand_id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor, payment_status, fulfillment_status, public_token, created_at)
VALUES ('ord_demo', 1, 1000, 'cs_demo_sample_order', 'shopper@demo.local', 'Sam Shopper', '1 Sample Street', 'Sampleton', '00000', 'US', 'USD', 7800, 7800, 'paid', 'shipped', 'demo_sample_order_token_01', datetime('now', '-9 days'))
ON CONFLICT DO NOTHING;
INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES
  ('oit_demo_1', 'ord_demo', 1, 'prd_lamp', 'var_lamp', 'DM-LAMP', 'Sample desk lamp', 'Default', 1, 4900),
  ('oit_demo_2', 'ord_demo', 1, 'prd_mat', 'var_mat', 'DM-MAT', 'Sample desk mat', 'Default', 1, 2900)
ON CONFLICT DO NOTHING;
INSERT INTO order_events (id, order_id, brand_id, type, message, actor, created_at) VALUES ('oev_demo_1', 'ord_demo', 1, 'created', 'Sample order.', 'demo', datetime('now', '-9 days')), ('oev_demo_2', 'ord_demo', 1, 'shipped', 'Sample order.', 'demo', datetime('now', '-6 days')) ON CONFLICT DO NOTHING;
