# Discount codes and gift cards

Shoppers type both in one field on the checkout page, above the payment form. The field shows only while the store has a code or a card that works. The
owner makes them in **Marketing > Discounts** and **Marketing > Gift cards**.

An order can use one discount code and up to three gift cards. The discount comes off first; gift cards pay for what is left. Neither can be used to buy a gift card.

## Discount codes

- Take off a percentage, or an amount. An amount is typed for each currency; the code does not work in a currency without one.
- Start and end on a day, in the store's time zone. The last day counts in full.
- Ask for a minimum spend, for each currency. It is measured on the items in the cart, before the discount.
- Be for the whole order, or for chosen products and categories. Then only those items get cheaper.
- Have a limit on how often it can be used, and be once per customer.

A percentage is rounded to the nearest cent, on the sum of the items it is for.

**Once per customer** goes by email address. A guest only types that while paying, so it cannot be checked before: when somebody used the code before, the
order still goes through at the lower price and is held for review. A signed-in customer is told at once.

**The smallest payment.** Card payments have a minimum (Stripe's list, by currency). A code that would leave less than that to pay, but not nothing, is refused
with the reason. When it is a gift card that would do so, the discount stays and the card is left out or used for a little less. A code that covers everything makes a free order: Stripe then asks for no card.

## Gift cards

A card has a code of 16 characters (without 0, O, 1, I and L), a currency and a balance. It works for prices in its currency only, can be spent bit by bit, and
has no end date: many countries limit or forbid one. Whoever has the code can spend the card.

**Selling them.** Add a product, switch on "This is a gift card" and make each variant an amount. Each unit sold becomes a card worth exactly what the buyer paid
for it, so type round prices yourself in every currency instead of letting them follow the exchange rate. The buyer gets the codes on the thank-you page, on
their order page and in the confirmation email. Nothing is posted and no address is asked for. Someone who only knows an order number and an email address (the
"Track your order" form) does not see the codes. Gift card products are never sent to Google Shopping: its rules on gift cards are not clear enough to rely on.

**Making one by hand.** For a gift, a prize or an apology. The store can email the code, or the owner copies it: the whole code is shown once and never again in the admin,
which only shows the last four characters. To find a customer's card, type the code they read out.

**Switching one off.** Nobody can pay with it any more. A checkout that is open with it is closed at Stripe. If that checkout was paid a moment before, or Stripe cannot say, the
owner is told, and an order that was still paid with the card is held for review. What is on the card stays on it.

**Changing one.** The owner can send its code again, or change the balance with a reason. Every change stays in the card's own list.

**Refunds.** What was paid by card goes back through Stripe, never more than Stripe took. What a gift card paid goes back on that card; with several cards, the one used first gets
its money back first. The refund window has a field for each. An order counts as refunded when both parts are back.

**Refunding an order that sold a gift card.** The refund window says how much is left on the card and offers to switch it off, also when that money is in a checkout that is open. If some of it may still be spent, it asks before the refund goes out. What was spent already is gone. A dispute,
and a refund made in the Stripe Dashboard, hold such an order for review and name the cards that can still be spent and the orders they already paid for. Before money goes back on a card
whose own purchase was refunded or is disputed, the owner is asked.

**What staff see.** The last four characters. For an order that sold gift cards, only the owner gets the link to the customer's order page, which shows the codes.

**A small rest to pay.** If a gift card would leave less than the smallest card payment, a little stays on the card so that the payment works, and the shopper is told.

## How the sums stay right

1. The browser sends the words that were typed. The server reads prices and rules from the database and works out the amount, for the page and again for the payment.
2. Before the payment form is made, the code is held for that checkout (`discount_uses` and `gift_card_holds`, state `held`), in one statement that also checks the limit
   or the balance. So a limit of 100 holds when 101 people pay at the same moment, and money on a card cannot be spent in two tabs. Somebody who starts over replaces
   their own checkout first. When two checkouts want the same money on a card, the newest wins, because both have its code: the older one is closed at Stripe before
   its part is free. If Stripe says that one was paid, it keeps its money.
3. Stripe gets the reduction as a coupon made for this one payment (`amount_off`, one redemption), so its form shows it. Without a code, the request to Stripe is the
   same as before there were codes.
4. When Stripe says it was paid, the order, the use of the code, the new balance of a card, the cards that were bought and the figures are written together, once, however often Stripe repeats itself.
5. The order's total is compared with our own sum. Anything that does not add up is a reason to review the order. A paid order is never dropped.
6. A checkout that ends without a payment gives its use back: when Stripe reports `checkout.session.expired` or `checkout.session.async_payment_failed`, or, when that event is not switched on, within the hour
   after the store asked Stripe how it ended. The store never guesses: while Stripe cannot say, the use stays held.

If a card turns out to have less on it than the payment counted on (it should not happen, except after a restored backup), the order is made, what is there is taken, and
the order is held for review with the amount that is missing.

A payment form lives for one hour, so the last use of a limited code can be out of reach for that long while somebody is paying with it.

## In the numbers

On every order `subtotal_minor - discount_minor - gift_card_minor = total_minor`. `total_minor` is, as before, the money taken through Stripe, and nothing else.

- **Revenue** on Home, in Analytics and for a customer adds up `total_minor`: the money that came in. A gift card therefore counts **when it is sold**, and not again when it
  is spent. An order paid wholly with a gift card counts as an order with a revenue of 0.
- **Discounts** never were revenue. What each code took off is in Marketing > Discounts, by currency, counted when an order is paid; a later refund does not change it.
- **What customers can still spend** is at the top of Marketing > Gift cards, by currency. That money is owed in goods. How to book it is a question for your
  accountant: in many places a gift card is not income until it is spent.
- The orders export has the subtotal, the code, the discount, the gift card part and what was put back on it.

## For developers

- Tables: `discount_codes`, `discount_uses` (migration 0025); `gift_cards`, `gift_card_entries` (every change; they add up to the balance), `gift_card_holds` (migration 0026).
  Orders have `discount_minor`, `discount_code`, `gift_card_minor` and `gift_card_refunded_minor`; products and order items have `gift_card`.
- Gift card codes are in the database and in its backups as they are, because the buyer's page and email must be able to show them. Treat a backup like cash.
- `POST /api/cart/quote` and `POST /api/checkout` take optional `codes: ["WELCOME10", "ABCD-EFGH-JKMN-PQRS"]` and `replaces: "<checkoutId>"`. The quote then has
  `codes: { applied: [{ kind, code, label, amountMinor }], problems: [{ code, error, message }], discountMinor, giftCardMinor, totalMinor, note? }`; the checkout answers with a `checkoutId`, or `409 code_problem`
  (`code`, `message`) or `409 already_paid` (`sessionId`). One address (for IPv6: one /64 network) can try 40 wrong codes in ten minutes; codes that work are not counted. After that the answer is `429 rate_limited`, and the shared scripts go on without codes.
- A custom theme shows the field by printing one empty element: see "Codes at the checkout" in [themes.md](themes.md).
- Admin API: [api-admin-operations.md](api-admin-operations.md), "Discount codes" and "Gift cards".
