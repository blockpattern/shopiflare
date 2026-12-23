// Prints SQL that adds made-up orders and one customer message to the demo store, for journeys.mjs. Usage, from demo/ with the demo stopped:
//   node ../scripts/browser/orders.mjs > .state/orders.sql && npx wrangler d1 execute DB --local --persist-to .state --file .state/orders.sql
const out = [];
for (let i = 0; i < 24; i++) {
  const n = 9001 + i, held = i < 8;
  out.push(`INSERT INTO orders (id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor, needs_review, note)
VALUES ('jrn_${n}', ${n}, 'cs_jrn_${n}', 'kari@example.net', 'Kari Sample', '1 Test St', 'Testville', '2000', 'US', 'USD', 2400, 2400, ${held ? 1 : 0}, ${held ? "'Needs review: the total does not match'" : "NULL"});
INSERT INTO order_items (id, order_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES ('jri_${n}', 'jrn_${n}', 'p_x', 'v_x', 'X-1', 'Sample item', 'Default', 1, 2400);`);
}
out.push("INSERT INTO contact_messages (id, name, email, topic, message) VALUES ('jrn_msg', 'Kari Sample', 'kari@example.net', 'Order', 'Where is my parcel?');");
console.log(out.join("\n"));
