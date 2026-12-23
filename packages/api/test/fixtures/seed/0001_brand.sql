-- Frozen test fixture: a store brand row used by engine tests (not a live seed).
INSERT INTO brands (id, name, domain, order_prefix, default_currency, allowed_countries,
                    support_email, legal_name, abn, tax_mode, tax_rate_bp)
VALUES (1, 'Example Shop', 'shop.example', 'RM-', 'USD', '["US","AU","NZ","GB"]',
        'hello@shop.example', 'EXAMPLE SHOP', '00 000 000 000', 'none', 0)
ON CONFLICT (id) DO NOTHING;

-- Exchange rates are micro-units of the currency per 1 USD.
--   AUD: 1.509500 = Trustnet, 25 Nov 2026 (approximate mid-market; replace with a real rate before launch).
--   NZD, GBP: PLACEHOLDERS, no rate was found. They are DISABLED (enabled = 0) so nothing is priced or shown in them
--   until real rates are entered and the currencies are enabled in the admin.
-- Rounding: prices round UP to the next 1.00 and end in .99 (step 100, ending 1). The engine default is a 10.00 step,
-- which pushes cheap accessories far above the exchange-rate price (for example a US$25.99 case becomes 29.99 in GBP
-- when the exchange-rate price is 20.79), so this site overrides it. USD is the base currency and is never rounded.
-- Stripe fee estimates for margin maths (Stripe Australia standard pricing; VERIFY against your own Stripe fee schedule):
--   AUD: domestic cards 1.65% + A$0.30 (Stripe, from 1 Oct 2026; was 1.70%).
--   USD, NZD, GBP: customers are overseas, so international cards 3.50% (falls to 2.80% on 1 Apr 2027) plus a 2.00%
--   currency-conversion fee when the charge currency differs from the settlement currency. Fixed fee in those
--   currencies is not confirmed, so it is left NULL.
--   Stripe does not return its fees when a payment is refunded.
INSERT INTO brand_currencies (brand_id, currency, symbol, rate_micro, round_step_minor, round_ending_minor,
                              stripe_fee_bp, stripe_fee_fixed_minor, fx_fee_bp, enabled) VALUES
  (1, 'USD', '$',   1000000, 100, 1, 350, NULL, 200, 1),
  (1, 'AUD', 'A$',  1509500, 100, 1, 165,   30,   0, 1),
  (1, 'NZD', 'NZ$', 1700000, 100, 1, 350, NULL, 200, 0),
  (1, 'GBP', '£',    800000, 100, 1, 350, NULL, 200, 0)
ON CONFLICT (brand_id, currency) DO NOTHING;
