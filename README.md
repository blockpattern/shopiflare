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

Plan an hour, plus a wait of up to a day if your domain is not on Cloudflare yet. This is the short version. **[Getting your store
online](docs/getting-online.md)** has every click, what you should see, what each step costs and how to undo it.

**You need:** a [Cloudflare account](https://dash.cloudflare.com/sign-up), a domain name, and a [Stripe](https://stripe.com) account. Cloudflare asks for a
card or PayPal for two of its free services (picture storage and the lock on your admin). You are not charged while you stay within the free amounts.

1. **Put your domain on Cloudflare.** In the dashboard: **Domains**, then **Onboard a domain**. Copy the two nameservers to the company you bought the
   domain from. Wait until the domain says **Active**.
2. **Turn on R2**, Cloudflare's file storage, under **Storage & databases > R2 > Overview**. This is where your pictures go.
3. **Run this in your store's folder** (not in the `shopiflare` folder):
   ```bash
   pnpm go-live
   ```
   It signs you in to Cloudflare, asks for your web address, makes the database and the picture storage, and brings your products, pages, pictures and
   settings with it. You can stop at any point. Run it again and it carries on. It never asks for a secret key.
4. **Lock the admin.** `go-live` stops here and tells you what to click in **Zero Trust**. Paste back two values: the AUD tag and your team name. Until
   this is done the admin is closed to everybody, including you.
5. **Open your admin** at `https://admin.your-domain`. Sign in with the email address you gave when you made the store.
6. **Connect Stripe**, with test keys first. The publishable key goes in `wrangler.jsonc`. The two secret ones go straight to Cloudflare:
   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY
   npx wrangler secret put STRIPE_WEBHOOK_SECRET
   pnpm go-live
   ```
   The admin's setup guide lists the webhook address and the five events to choose.
7. **Place a test order** with card number `4242 4242 4242 4242`, any future date and any three digits. It should appear under **Orders**.
8. **Turn on emails** with a free [Resend](https://resend.com) account, so buyers get a confirmation.
9. **Go live.** Finish the launch checklist, write your policies, then replace the test keys with live ones.

Every setting and secret is described in [docs/configuration.md](docs/configuration.md).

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
