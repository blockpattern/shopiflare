# Discount codes

Shoppers type a code on the checkout page, above the payment form. The owner makes codes in **Marketing > Discounts**.

## What a code can do

- Take off a percentage, or an amount. An amount is typed for each currency; the code does not work in a currency without one.
- Start and end on a day, in the store's time zone. The last day counts in full.
- Ask for a minimum spend, for each currency. It is measured on the items in the cart, before the discount.
- Be for the whole order, or for chosen products and categories. Then only those items get cheaper.
- Have a limit on how often it can be used, and be once per customer.

One code per order. A percentage is rounded to the nearest cent, on the sum of the items it is for.

**Once per customer** goes by email address. A guest only types that while paying, so it cannot be checked before: when somebody used the code before, the
order still goes through at the lower price and is held for review. A signed-in customer is told at once.

**The smallest payment.** Card payments have a minimum (Stripe's list, by currency). A code that would leave less than that to pay, but not nothing, is refused
with the reason. A code that covers everything makes a free order: Stripe then asks for no card.

## How the sums stay right

1. The browser sends the words that were typed. The server reads prices and rules from the database and works out the amount, for the page and again for the payment.
2. Before the payment form is made, the code is held for that checkout (`discount_uses`, state `held`), in one statement that also checks the limit. So a limit of
   100 holds when 101 people pay at the same moment. Somebody who starts over replaces their own checkout first.
3. Stripe gets the reduction as a coupon made for this one payment (`amount_off`, one redemption), so its form shows it. Without a code, the request to Stripe is the
   same as before there were codes.
4. When Stripe says it was paid, the order, the use of the code and the figures are written together, once, however often Stripe repeats itself.
5. The order's total is compared with our own sum. Anything that does not add up is a reason to review the order. A paid order is never dropped.
6. A checkout that ends without a payment gives its use back: when Stripe reports `checkout.session.expired`, or, when that event is not switched on, within the hour
   after the store asked Stripe how it ended. The store never guesses: while Stripe cannot say, the use stays held.

A payment form lives for one hour, so the last use of a limited code can be out of reach for that long while somebody is paying with it.

## In the numbers

`subtotal_minor - discount_minor = total_minor` on every order. `total_minor` is, as before, the money taken through Stripe. Revenue on Home and in Analytics adds
up `total_minor`, so it is what people paid, after discounts. What each code took off is on its own page and in Marketing > Discounts, by currency, counted when an
order is paid; a later refund does not change it. The orders export has the code and the amount. Refunds go up to what Stripe took.

## For developers

- Tables: `discount_codes`, `discount_uses` (migration 0025). Orders have `discount_minor` and `discount_code`.
- `POST /api/cart/quote` and `POST /api/checkout` take optional `codes: ["WELCOME10"]` and `replaces: "<checkoutId>"`. The quote then has
  `codes: { applied, problems: [{ code, error, message }], discountMinor, totalMinor }`; the checkout answers with a `checkoutId`, or `409 code_problem`
  (`code`, `message`) or `409 already_paid` (`sessionId`). Requests with codes are limited to 40 in ten minutes from one address.
- A custom theme shows the field by printing one empty element: see "Codes at the checkout" in [themes.md](themes.md).
- Admin API: [api-admin-operations.md](api-admin-operations.md), "Discount codes".
