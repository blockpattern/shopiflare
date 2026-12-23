-- Stock counts for a few of the made-up products: one with plenty, one running low, one sold out. The rest are not counted.
UPDATE product_variants SET stock_count = 12 WHERE id = 'var_lamp';
UPDATE product_variants SET stock_count = 2 WHERE id = 'var_mat';
UPDATE product_variants SET stock_count = 8 WHERE id = 'var_nb_grey_a5';
UPDATE product_variants SET stock_count = 0, in_stock = 0 WHERE id = 'var_nb_green_a6';

INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, actor)
SELECT 1, id, 'demo', stock_count, stock_count, 'import', 'demo' FROM product_variants WHERE brand_id = 1 AND stock_count IS NOT NULL;
