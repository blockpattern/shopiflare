-- 0005: indexes for the admin operations screens (order search by date, customers, audit filters, navigation, signups).
-- Additive only: indexes, no table changes. Written by the admin-operations work package.

-- Orders filtered by date range, newest first (order search and CSV export).
CREATE INDEX IF NOT EXISTS idx_orders_brand_created ON orders (brand_id, created_at);
-- Customers are derived from orders grouped by lower(email): an expression index lets the GROUP BY and the lookup use an index.
CREATE INDEX IF NOT EXISTS idx_orders_brand_email_lower ON orders (brand_id, lower(customer_email));
-- Webhook `charge.refunded` / `charge.dispute.created` find the order by the PaymentIntent id.
CREATE INDEX IF NOT EXISTS idx_orders_payment_intent ON orders (stripe_payment_intent_id) WHERE stripe_payment_intent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_refunds_stripe ON refunds (stripe_refund_id) WHERE stripe_refund_id IS NOT NULL;

-- Audit log viewer: filter by entity (and entity id: page versions) or by actor, newest first.
CREATE INDEX IF NOT EXISTS idx_audit_brand_entity ON audit_log (brand_id, entity, entity_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_brand_actor ON audit_log (brand_id, actor, created_at);

CREATE INDEX IF NOT EXISTS idx_nav_brand_menu ON nav_items (brand_id, menu, sort_order);
CREATE INDEX IF NOT EXISTS idx_signups_brand_time ON email_signups (brand_id, created_at);
