-- One code to try at the checkout of the demo: 10% off everything. Marketing > Discounts.
INSERT INTO discount_codes (id, brand_id, code, kind, percent_bp, created_by) VALUES ('dsc_demo', 1, 'WELCOME10', 'percent', 1000, 'demo') ON CONFLICT DO NOTHING;
