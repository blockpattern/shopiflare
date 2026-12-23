# Demo store

A small made-up store that runs on your computer, so you can look at the storefront, the admin and the theme picker. It does not
use a Cloudflare account, a login or the internet. Nothing in it is real: the products, prices and words are placeholders.

## Run it

You need Node 22 or newer and pnpm (`npm install -g pnpm`, or `corepack enable`). From the repo root:

```
pnpm install
pnpm demo
```

After every `git pull`, run `pnpm install` again before `pnpm demo`: updates can add packages, and the demo stops with a message if one is not linked.

Then open:

- **Storefront:** http://localhost:8787
- **Admin:** http://127.0.0.1:8787 (you are signed in as `owner@demo.local`; locally this replaces Cloudflare Access)

The admin is on a different address from the storefront on purpose: the engine answers the admin only on its own hostname.

On the first visit the admin opens the **Welcome** and the **Setup guide** (the demo's sample store is brand new, so the guide is open). Follow the steps, skip them, close the guide, and reopen it from **Setup guide** in the account menu. The steps are marked done from what is really in the demo store, so some start done. Payments will show as not set: the demo has no Stripe keys, and the guide never asks for one to be typed in. A demo made before the guide existed has it closed; run `pnpm demo:reset` to see the Welcome again.

Things to try: **Online store > Custom code** (a prompt to have a design of your own coded), **Online store > Themes** (the store starts on **Clean**; switch to the plain **Light** and **Dark** reference themes, change
Clean's colours, typeface and corners, try a colour pair that is hard to read), **Products** (edit or add a product), **Online store > Design** (the
home page sections). The storefront can take up to a minute to show a change.

`pnpm demo:reset` throws the sample store away and starts again. Your changes live in `demo/.state/`, which git ignores.

## What works here, and what does not

The storefront has a working cart. Without any keys you can:

- browse the home page, the collections (with sort and "load more", the **All products** collection has more than one page), product
  pages with options (the notebook has two option groups and one sold-out combination), and the sample pages;
- add to the cart, change quantities, remove lines, and watch the prices come from the server (`POST /api/cart/quote`). The cart is
  kept in your browser;
- type the code **WELCOME10** at the checkout and see 10% come off (make more in **Marketing > Discounts**, or a gift card in **Marketing > Gift cards**);
- send a message from `/contact`, join the email list, and look at `/track` (there are no orders to find);
- have the page send the engine's cookieless analytics beacon (nothing is sent when your browser has Do Not Track or Global Privacy Control on).

**Checkout needs Stripe.** The demo has no Stripe keys, so `/checkout` shows the cart and then says "Checkout is not available yet".
That is the engine answering `checkout_not_configured`, and it is the honest state, not a bug. To try the payment form, put your own
Stripe **test** keys in `demo/.dev.vars` (`STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` and `STRIPE_WEBHOOK_SECRET`) and forward Stripe's test webhooks to
`/api/stripe/webhook` with the Stripe CLI. The payment form
loads from `js.stripe.com`, so that part needs the internet. That flow has not been run end to end against the demo yet.

The sample content is made up and claim-free: the policy wording says nothing ships and nothing is sold, and the pictures are plain
placeholder drawings (`demo/seed/media/`). The `.sql` files in `demo/seed/` run once each, in order;
`pnpm demo:reset` runs them again. The admin is the real one.
