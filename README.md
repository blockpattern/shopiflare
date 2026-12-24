# Shopiflare

**A free, open-source online store that you own and run on your own Cloudflare account.**

Shopiflare gives a small shop what it needs to sell: a storefront, a cart, a Stripe checkout, and an admin for products, orders, customers, design and
analytics. There is no monthly fee to us and no cut of your sales. The code, the customer list and the web address are yours.

![The Shopiflare admin: the sections of the home page on the left, a live preview of the store on the right](docs/images/admin-design.png)

## Contents

- [Is it for you?](#is-it-for-you)
- [Try it on your computer](#try-it-on-your-computer)
- [What you get](#what-you-get)
- [Put it online](#put-it-online)
- [Use your store](#use-your-store)
- [What it costs](#what-it-costs)
- [Look after your store](#look-after-your-store)
- [Make it look like yours](#make-it-look-like-yours)
- [Add-ons](#add-ons)
- [How it works](#how-it-works)
- [What it does not do](#what-it-does-not-do)
- [When something goes wrong](#when-something-goes-wrong)
- [Questions](#questions)
- [Work on Shopiflare](#work-on-shopiflare)
- [Licence](#licence)

## Is it for you?

**A good fit** if you run one small or medium shop, sell things you post or files people download, take payment by card, and want low fixed costs. You need
to be willing to type about ten commands in a terminal. You do not need to write code.

**Not a good fit** if you need a shipping price worked out at checkout, sales tax calculated per address, subscriptions, a point of sale, or somebody to
phone when it breaks. Those are listed in [What it does not do](#what-it-does-not-do). Read that part before you decide.

**It is new.** One real store runs on it today. Version 0.1.0 has not been tagged yet, and some parts have been tested only on a computer, not against the
live service. [docs/verify.md](docs/verify.md) is the honest list.

## Try it on your computer

You need [Node](https://nodejs.org) 22 or newer, [Git](https://git-scm.com) and pnpm (`npm install -g pnpm`). No account, no card, no keys.

**Look around a made-up shop:**

```bash
git clone https://github.com/blockpattern/shopiflare.git
cd shopiflare
pnpm install
pnpm demo
```

Open http://localhost:8787 for the store and http://127.0.0.1:8787 for the admin. They are the same program at two addresses. `pnpm demo:reset` starts it
again from the beginning. Press Ctrl+C to stop.

**Or make your own store**, in the same `shopiflare` folder:

```bash
pnpm new-store
```

It asks for your store's name, your email address, an email address for customers, one of four looks, and a folder. Then it does this:

```
  1 of 4  Packing the engine and the themes
  2 of 4  Installing
  3 of 4  Building the files
  4 of 4  Making the database on this computer

  Your store is ready.

    Store   http://localhost:8787
    Admin   http://127.0.0.1:8787    the setup guide opens by itself
```

Your store is now in a folder of its own, next to `shopiflare`. Nobody else can see it. Add products and try designs for as long as you like: all of it
can come with you when you go online. To start it another day, run `pnpm dev` in the store's folder.

Checkout says "Checkout is not available yet" until you connect Stripe. That is correct.

## What you get

### Storefront

- Home, category, product, contact, order tracking and policy pages, plus any pages you write.
- Pages are made on Cloudflare's network and arrive as finished HTML. Browsing works without JavaScript. The cart and paying need it.
- **Prices in the visitor's currency.** You choose the currencies, their exchange rates and the rounding. The visitor's country picks one, and a switcher
  lets them change it.
- **You decide which countries can order**, up to 250. Checkout offers no others.
- A sign-up form for your email list, an announcement bar and a scrolling top line.

![A product page and the cart, in the Clean theme](docs/images/product-and-cart.png)

### Checkout and payments

- Stripe's payment form sits inside your own checkout page. Card numbers go to Stripe and never touch your store.
- Cards, and Apple Pay and Google Pay on devices that have them, once you register your web address with Stripe.
- The server looks up every price again before it asks Stripe for payment. The browser never sends an amount.
- Full and part refunds from the order page. Refunds made in Stripe show up in the admin as well.

### Products

- Up to two options (such as size and colour) and 40 variants for each product.
- Pictures (WebP, JPEG, PNG or AVIF, up to 5 MB) and MP4 video (up to 50 MB).
- Categories, a layout of its own for any product page, and drafts you can preview before anybody sees them.
- Supplier and cost for each variant, price rules, and a warning when a margin is below the floor you set.
- **Stock counts** for each variant, when you want them. Type a number and a sale takes it down; at zero the variant sells out. One page lists everything you
  count, what is low and what is sold out, and you can edit the numbers there. Variants without a number are in stock or sold out, as you set them.
  Nothing is held while somebody pays, so the last one can be sold twice: the second order then waits for you, and you get an email.

### Downloads

- Sell files of any kind, up to 2 GB each and 20 for a product.
- Buyers get them on the thank-you page, on their order page and in the confirmation email.
- You set how many times and for how many days a file can be downloaded. A refund or a dispute closes the link.

### Orders

- One path from paid to shipped: to send, sent to supplier, ordered, shipped, delivered.
- An order that looks wrong, such as one with an incomplete address, is still recorded and is held for you to check.
- Packing slips, private notes, tracking numbers, and a list you can export as CSV.
- Works with [DSers](https://www.dsers.com) files for dropshipping, or with any supplier you order from by hand.

![An order in the admin, with the next step at the top](docs/images/admin-order.png)

### Customers

- Every buyer with their orders and what they spent, and the messages from your contact form.
- Shoppers can check out as guests, and find an order with its number and their email address.
- **Customer accounts**, off until you turn them on. A customer signs in with a code sent by email, so there is no password to forget or leak. They see
  their orders in one place, also the ones from before the account. Buying without an account always works. This needs [email](docs/getting-online.md#8-turn-on-emails) to be set up.

### Marketing

- **Discount codes.** A percentage or an amount in each currency, with dates, a minimum spend, a limit, once per customer, and for the whole order or chosen
  products. You see how often each was used and what it took off.
- **Gift cards.** Sell them as a product, or make them yourself and send them by email. The balance stays on the card, and cards do not run out by date.
  Shoppers can pay with up to three, next to one discount code.
- **Google Shopping.** Products go to Google Merchant Center once an hour, and Google's approvals and problems come back into the admin.
  Not tried with a real Merchant Center account in our own tests yet. See [docs/merchant-center.md](docs/merchant-center.md).
- An email sign-up list you can export.

### Design and themes

- Edit every page beside a live preview, at desktop and phone width.
- Undo, redo, history, and an earlier version back in a click. Nothing is public until you press Publish.
- Four themes: Clean, Bold, Warm and Studio. Colours that would be hard to read are refused.
- Or a design of your own. See [Make it look like yours](#make-it-look-like-yours).

### Analytics

- Visitors, sales, sources, countries, devices, pages, and the steps to checkout, with a live view and CSV export.
- No cookies, no outside scripts and no stored IP addresses. Browsers that ask not to be tracked are left out.
- A person is recognised only within one day, so there is no "returning visitors" figure.

### Admin

- Works on a phone, by keyboard, in light and dark.
- Search (Ctrl+K or Cmd+K) finds any page or setting, and orders, products and customers.
- A setup guide for new owners that marks a step done from what is really in your store.
- Staff and owner roles. Refunds, staff and backups are for owners only. An activity log says who changed what.
- **Backups.** Make one with a click, or every week. To go back, choose products, design, settings or orders, and see what will change first. The store stays
  open, orders made since are kept, and you can undo it. Pictures and files for sale are not in a backup.

![The admin on a phone: home, the list of orders, and one order](docs/images/admin-phone.png)

### Search engines

- A sitemap, `robots.txt`, page titles and descriptions, canonical addresses, link previews, and product data that Google can read.
- Checkout, order and tracking pages are kept out of search results.

## Put it online

Plan about an hour and a half, plus a wait of up to a day if your domain is not on Cloudflare yet. Everything runs on **your** Cloudflare account. You can stop after any step
and carry on later. **[Getting your store online](docs/getting-online.md)** is the longer version, with how to check and undo each step.

**What you end up with**

| On your Cloudflare account | What it does | Who makes it |
|---|---|---|
| A Worker | Runs the shop, the checkout and the admin | `pnpm go-live` |
| A D1 database, with its tables | Products, orders, customers, pages, settings | `pnpm go-live` |
| An R2 bucket | Pictures, videos, files you sell, backups | `pnpm go-live` |
| `myshop.com` and `admin.myshop.com`, with certificates | The shop's address and the admin's address | `pnpm go-live` |
| A Cloudflare Access application | The sign-in page in front of the admin | You, in step 4 |

**You need** a store on your computer ([make one](#try-it-on-your-computer)), a domain name, a [Cloudflare account](https://dash.cloudflare.com/sign-up) and
a [Stripe](https://stripe.com) account. Sign up to Cloudflare with **the same email address you gave `pnpm new-store`**. It saves work in step 4.

### 1. Put your domain on Cloudflare

The domain stays with the company you bought it from. Only its DNS moves.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com) open **Domains**, then **Onboard a domain**. Type the name without `www` and choose the **Free** plan.
2. Look through the DNS records it found. If you use email at this domain, its MX and TXT records must all be there, or your mail stops.
3. If DNSSEC is on at the company you bought the domain from, turn it off there first.
4. Cloudflare shows two nameservers. Put them in at that company, in place of the old ones.
5. Wait until the domain says **Active**. That can take up to 24 hours.

A website that is already at that address is replaced by the shop. To keep it, give the shop a name of its own, such as `shop.myshop.com`.

### 2. Turn on R2 and Zero Trust

Both have a free amount, and both ask for a card or PayPal first.

1. **R2** (file storage): open **Storage & databases > R2 > Overview** and finish the checkout. The first 10 GB are free. You do not need to make a bucket.
2. **Zero Trust** (the lock on your admin): open **Zero Trust**, choose a short team name and the **Free** plan. Write the team name down.

D1, the database, needs nothing from you.

### 3. Run one command

In **your store's folder**, the one with `wrangler.jsonc` in it, not the `shopiflare` folder:

```bash
pnpm go-live
```

| It says | What happens | What you do |
|---|---|---|
| 1 of 6, your Cloudflare account | Your browser opens | Sign in and allow Wrangler, Cloudflare's own command line program |
| 2 of 6, your web address | It asks for the address | Type `myshop.com`. The admin will be at `admin.myshop.com`. Say yes to `www` if it asks |
| 3 of 6, database and picture storage | It makes the D1 database, its tables and the R2 bucket | Answer `y` to bring the products, pages, pictures and settings from your computer. It asks only once |
| 4 of 6, a lock on your admin | It waits | Do step 4 below, then paste two values |
| 5 of 6, going online | It uploads the code and connects both addresses | Nothing |
| 6 of 6, taking payments | It says whether the Stripe keys are set | Nothing yet |

It never deletes anything and never asks for a secret key. If it stops, fix what it says and run it again: it carries on from there.

**Check it worked:** `https://myshop.com/api/health` shows `"ok":true`. A new address can take a few minutes.

### 4. Lock the admin

Until this is done the admin lets nobody in, not even you.

1. In Cloudflare open **Zero Trust > Access controls > Applications**, then **Create new application**, then **Self-hosted and private**.
2. Choose **Add public hostname** and enter `admin.myshop.com`. Leave the path empty. Do not enter the shop's own address, or customers will meet a sign-in page.
3. Add a policy: action **Allow**, include **Emails**, and the email address you gave when you made the store. Create the application.
4. Open it again with **Edit**. Under **Additional settings**, copy the **Application Audience (AUD) Tag**.
5. Back in the terminal, paste the tag and type your team name.

If that email address is not the one you sign in to Cloudflare with, or other people need to get in, also turn on emailed codes: **Zero Trust > Integrations >
Identity providers > Add new identity provider > One-time PIN**.

**Check it worked:** `https://admin.myshop.com` in a private window shows Cloudflare's sign-in page. Sign in, and the setup guide opens.

### 5. Connect Stripe, with test keys

1. In Stripe, stay in the sandbox and open the [API keys page](https://dashboard.stripe.com/apikeys).
2. Put the **publishable** key (`pk_test_...`) in `wrangler.jsonc`, at `STRIPE_PUBLISHABLE_KEY`. This one is public.
3. Send the **secret** key (`sk_test_...`) straight to Cloudflare. Paste it when asked:
   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY
   ```
4. Open Stripe's [Webhooks page](https://dashboard.stripe.com/webhooks) and choose **Create an event destination**. Payload format: **Snapshot**. Address:
   `https://myshop.com/api/stripe/webhook`. API version: the one the admin's setup guide shows. Events:
   ```
   checkout.session.completed
   checkout.session.async_payment_succeeded
   checkout.session.async_payment_failed
   checkout.session.expired
   charge.refunded
   charge.dispute.created
   refund.failed
   ```
5. Copy that destination's signing secret (`whsec_...`) and store it too, then update the store:
   ```bash
   npx wrangler secret put STRIPE_WEBHOOK_SECRET
   pnpm go-live
   ```

**Check it worked:** buy something in your shop with the card `4242 4242 4242 4242`, any future date and any three digits. The order appears under **Orders**.

### 6. Turn on emails

Without this, buyers get no confirmation. Make a free [Resend](https://resend.com) account, add a domain such as `mail.myshop.com`, copy the DNS records it
shows into Cloudflare, and wait until it says verified. Then:

```bash
npx wrangler secret put RESEND_API_KEY
pnpm go-live
```

It asks which address your emails come from, such as `My Shop <orders@mail.myshop.com>`.

### 7. Take real orders

Write your policies, set your countries and currencies, and finish the setup checklist on **Home**. Then switch Stripe to live mode and do step 5 again: live mode has
its own publishable key, secret key, webhook and signing secret. Buy something small with your own card and refund it.

Every setting and secret is described in [docs/configuration.md](docs/configuration.md).

## Use your store

Everything you do day to day is in the admin. The setup guide stays in the account menu, and **Ctrl+K** (Cmd+K on a Mac) finds any page or setting.

| To | Go to |
|---|---|
| Add a product | **Products > All products**, then **Add product**. Give it a name, a picture and a price in US dollars. Prices in your other currencies are worked out for you. It is a draft until you set its status to active |
| Sell a file | The same page. Under **Digital product**, turn on "This is a file, not something you post" and add the files |
| Count your stock | **Products > Inventory**. Type how many you have |
| Group products | **Products > Categories** |
| Send an order | **Orders**, open it, and follow the next step at the top: mark it as ordered, add the tracking number, mark it as delivered |
| Give money back | Open the order, then **Refund**. Owners only |
| Read messages from customers | **Customers > Messages** |
| Change the home page | **Online store > Design**. Nothing is public until you press **Publish** |
| Change the look | **Online store > Themes** |
| Change the menu, footer or a page | **Online store > Menus and footer**, or **Pages** |
| Write delivery and returns text | **Online store > Policies** |
| Make a discount code or a gift card | **Marketing > Discounts**, or **Gift cards** |
| Choose countries and currencies | **Settings > Markets and currencies**. A new store sells to the United States in US dollars |
| Let customers have accounts | **Settings > Customer accounts** |
| Let somebody help you | Add them to your Cloudflare Access policy, then under **Settings > Staff** |
| Make a backup, or go back to one | **Settings > Backups** |

## What it costs

Shopiflare is free. This is what the companies under it charge, checked on 24 December 2026. Prices change, so follow the links.

| What | Free amount | After that |
|---|---|---|
| Domain name | None | Set by the seller, once a year |
| [Workers](https://developers.cloudflare.com/workers/platform/pricing/) (runs the store) | 100,000 requests a day, 10 ms of processing each | $5 a month: 10 million requests a month and far more processing time |
| [D1](https://developers.cloudflare.com/d1/platform/pricing/) (database) | 5 million rows read and 100,000 written a day, [500 MB a database](https://developers.cloudflare.com/d1/platform/limits/) | In the same $5 plan: 25 billion read and 50 million written a month, 10 GB a database |
| [R2](https://developers.cloudflare.com/r2/pricing/) (pictures and files) | 10 GB, 1 million writes and 10 million reads a month | $0.0185 a GB each month. Downloads are not charged |
| [Access](https://developers.cloudflare.com/cloudflare-one/setup/) (lock on the admin) | 50 people | Cloudflare's paid Zero Trust plans |
| [Stripe](https://stripe.com/payments/pricing) | No monthly fee | In the US 2.9% + $0.30 a sale, 1.5% more for foreign cards, 1% more to convert currency, $15 a dispute. Other countries differ |
| [Resend](https://resend.com/pricing) (emails) | 3,000 a month, 100 a day | $20 a month for 50,000 |

**When does a shop outgrow the free plan?** The number of requests is the limit you are most likely to meet. The page, its visit counter and each picture
from your media library count as one request each. Theme files do not count. If a page view makes eight requests, 100,000 a day is about 12,500 page views. When a
daily limit is reached the store stops answering until midnight UTC, so move to the $5 plan before a big campaign, not during it.

**Processing time.** On the first live store, half of all requests used about 2 ms. The slowest 1% went over 10 ms and were still answered (December 2026).
That is one small store, not a promise for yours. You can see your own numbers in the Cloudflare dashboard, under your Worker's metrics.

## Look after your store

The full instructions are in **[Update, back up and move](docs/updating.md)**.

- **Change products, words or settings:** in the admin. No command needed.
- **Change files in your store's folder:** run `pnpm go-live`.
- **Get a newer Shopiflare:** run `pnpm update-store`, look at your store, then run `pnpm go-live`. It says what is new, and puts
  everything back if a step fails.
- **Publish from GitHub:** connect your store's private repo to Cloudflare, and every push to `main` updates the shop.
- **Back up:** in the admin under **Settings > Backups**. Cloudflare also keeps the last 7 days of the database (30 on the paid plan), to the minute.
- **Leave:** export everything as JSON or SQL. It is a standard SQLite database, and you have the code.

## Make it look like yours

**Use a theme.** Preview your own shop in each one under **Online store > Themes**, change colours and type, and switch whenever you like. Your products
and pages stay as they are.

![The same shop in the four themes: Clean, Bold, Warm and Studio](docs/images/themes.png)

**Ask an AI assistant to code one.** In the admin, open **Online store > Custom code** and copy the prompt into an assistant that can work in your store's
folder, such as Claude Code, Codex or Cursor. Describe the look you want. The prompt holds the rules, a working starter theme and the checks to run. It
tells the assistant to stay out of the engine, never to ask for a secret key, and not to publish. Read it here: [custom-code.md](packages/api/admin/public/guides/custom-code.md).

**Write one by hand.** A theme is TypeScript functions that return HTML, and a stylesheet. The engine keeps doing prices, cart and checkout.
[docs/themes.md](docs/themes.md) is the full contract, and `checkTheme` tests your work against it.

## Add-ons

You can run a shop without buying anything. **Add-ons** are extras for a particular job, paid for once, and they are how this project is paid for. The shop
is not open yet. It will sell four: Shopify Migration, MCP Server, Reviews and Email Marketing.

You can also write your own. An add-on is a small package that can add a page to the admin, keep its own tables, hear about orders and send email. It cannot
change prices or payments. Install one with `pnpm addon add <file>`. The guide is [docs/addons.md](docs/addons.md).

## How it works

```mermaid
flowchart LR
  shopper([Shopper]) -->|your-domain| worker
  owner([You and staff]) --> access[Cloudflare Access<br/>sign-in] -->|admin.your-domain| worker
  subgraph cf [Your Cloudflare account]
    access
    worker[One Worker<br/>storefront, checkout, admin]
    worker --- d1[(D1<br/>database)]
    worker --- r2[(R2<br/>pictures, files)]
  end
  worker -->|starts a payment| stripe[Stripe]
  stripe -->|signed webhook: paid| worker
  worker -.->|if set up| resend[Resend emails]
  worker -.->|if set up| google[Google Merchant Center]
```

One store is one [Worker](https://developers.cloudflare.com/workers/), one [D1](https://developers.cloudflare.com/d1/) database and one
[R2](https://developers.cloudflare.com/r2/) bucket. There is no server to look after.

**An order is made by Stripe's webhook**, not by the shopper's browser. A buyer who closes the tab after paying still gets their order. Each event
is handled once, however often Stripe sends it.

**Your store lives in its own folder**, apart from this repo. The engine is a package inside it. What joins them is one small file:

```ts
// worker/index.ts
import { createWorker } from "@shopiflare/api";
import { bundledThemes } from "@shopiflare/themes";
import { addons } from "./addons.ts";

export default createWorker({ themes: bundledThemes, defaultThemeId: "clean", addons });
```

| In your store's folder | What it is |
|---|---|
| `wrangler.jsonc` | Names of the Worker, database and bucket, and settings that are not secret |
| `worker/` | The file above, and the list of add-ons |
| `site/` | The first database row, and themes of your own |
| `vendor/` | The engine and themes your store runs on. Keep it in Git |
| `public/` | Files made by `pnpm build:assets`. Do not edit them, but keep them in Git |
| `.dev.vars` | Settings for your computer only. Git ignores it |

| In this repo | What it is |
|---|---|
| `packages/api` | The engine: storefront, checkout, admin, database changes |
| `packages/themes` | The four themes, and the cart and checkout scripts they share |
| `packages/shared` | What the engine and a theme both use, with the theme contract |
| `demo` | The sample store |
| `docs` | The guides. Start at [docs/README.md](docs/README.md) |

**The data in brief.** `products` have `product_variants`, and each variant has a row in `variant_prices` for every currency. An order copies the product name, SKU
and price it was sold at, so later edits never change it. `pages`, `nav_items` and `content_blocks` hold your words. `audit_log` holds every change made in
the admin. Money is always a whole number of cents. The tables are created by the files in `packages/api/migrations`, which only ever add.

**Security.**
- The admin answers on its own address only. Every request needs a valid Cloudflare Access sign-in, and that email address must be on your staff list. If
  either is missing or set up wrongly, it stays closed.
- Secret keys live on Cloudflare. They are never in a file, in the database or on an admin page.
- Stripe's signature is checked on every webhook, and events older than five minutes are refused.
- Contact, sign-up, tracking and download addresses are rate limited.

Found a hole? [SECURITY.md](SECURITY.md) says how to report it in private.

## What it does not do

- **Shipping prices.** No amount is added at checkout. Put the cost in your prices, or offer free delivery.
- **Tax.** It can say "price includes tax" and show the tax inside a price. It does not work out or file tax for an address.
- **Subscriptions, bookings, point of sale or marketplaces.**
- **A base currency other than US dollars.** You type base prices in US dollars, and your other currencies are worked out from them. You can still set a
  price by hand in each currency. Exchange rates are typed in by you, not fetched.
- **Emails when an order ships or is refunded.** You can write the text now, but only the order confirmation is sent.
- **More than one shop in an install.** One install is one store.
- **Other hosts or payment companies.** It is made for Cloudflare and Stripe.
- **Translation.** Cart, checkout and admin wording is English.
- **Browsers other than Chrome** have not been tested thoroughly.

## When something goes wrong

**[Troubleshooting](docs/troubleshooting.md)** lists the common problems by what you see on the screen, with the cause and the fix. The ones people are
most likely to meet:

| You see | Look at |
|---|---|
| "One step left: the lock on your admin" | [Finish Cloudflare Access](docs/troubleshooting.md#one-step-left-the-lock-on-your-admin) |
| "This email is not on the staff list" | [Sign in with the right address](docs/troubleshooting.md#this-email-is-not-on-the-staff-list) |
| "Checkout is not available yet" | [Set the Stripe keys](docs/troubleshooting.md#checkout-is-not-available-yet) |
| A payment in Stripe, but no order | [Check the webhook](docs/troubleshooting.md#a-payment-in-stripe-but-no-order) |

## Questions

**Do I need to know how to code?** No. You need to copy commands into a terminal and follow the instructions on three websites.

**Is there a one-click install?** Not yet. One command, `pnpm go-live`, makes the database, the picture storage and the addresses for you. The domain, the lock on the admin and Stripe are steps only you can do.

**Can I move from Shopify?** Not with one click yet. A paid add-on for that is planned. By hand, you can add products in the admin.

**Does it work without Cloudflare?** On your computer, yes. Online, no.

**What if this project stops?** Your store keeps running. The engine is a copy in your own folder, on your own account, under a licence that lets you change it.

**Is it legal to run without a cookie banner?** The store's own analytics sets no cookies. Whether you need a notice depends on your country and what else you
add. Ask somebody who knows the law where you sell.

## Work on Shopiflare

```bash
pnpm install
pnpm check   # types, boundaries and tests
```

The tests run on your computer with no Cloudflare login. [CLAUDE.md](CLAUDE.md) has the rules this project is built under, for people and for coding
assistants. Changes by version, and what a store must do for each, are in [CHANGELOG.md](CHANGELOG.md).

**Bugs and ideas are welcome** as issues. We do not take code from outside for now. [CONTRIBUTING.md](CONTRIBUTING.md) says what helps.

## Licence

Copyright (C) 2026 Kola Brands Group.

[GNU AGPL v3.0](LICENSE). You may use, change and share Shopiflare, also for a business. If you run a changed version for others over a network, you must
offer them its source. A store's design is built into the same program, so assume the licence may cover it too, and ask a lawyer if you want to keep yours closed.
Add-ons have an [exception](LICENSE-EXCEPTION.md): they may be combined with Shopiflare under their own licence.

Shopiflare is not affiliated with Shopify, Cloudflare or Stripe.
