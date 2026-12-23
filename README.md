# Shopiflare

**A free, open-source online store you own and run on your own Cloudflare account.**

Shopiflare is everything a small shop needs, without a monthly platform bill: a storefront, a cart, a Stripe checkout and a full admin for products,
orders, customers, design and analytics. You keep the code, the data and the domain. Pick a ready-made theme, or have a design coded that nobody else has.

![The Shopiflare admin: editing the home page beside a live preview](docs/images/admin-design.png)

It runs a real store today. [What is missing](#what-it-does-not-do-yet) is listed plainly below.

## Make your store

You need [Node](https://nodejs.org) 22 or newer and pnpm (`npm install -g pnpm`). No account, no card, no keys.

```bash
git clone https://github.com/blockpattern/shopiflare.git
cd shopiflare
pnpm new-store
```

It asks your store's name, your email and which look to start with. About a minute later your own store is open on your computer:

- **Store:** http://localhost:8787
- **Admin:** http://127.0.0.1:8787, where a setup guide takes you from the first product to payments

**When you are ready to go online,** run `pnpm go-live` in your store's folder. You need a free Cloudflare account and a domain name on it. It makes the database,
brings your products, pictures and settings with you, and walks you through locking the admin so only you get in. Stop whenever you like: running it again
carries on from there.

**Only want a look?** `pnpm install && pnpm demo` opens a made-up shop to click around in. `pnpm demo:reset` starts it again.

## What you get

| | |
|---|---|
| **Storefront** | Fast pages made on Cloudflare's network, with a cart, categories, order tracking, a contact form and your own pages. Prices follow the visitor's country, in the currencies you choose. You decide which countries can order. |
| **Checkout** | Stripe's payment form on your own page. Refunds from the admin. |
| **Products** | Options and variants, pictures and video, files to download, categories, supplier costs, price rules, and a warning when a margin is too thin. |
| **Orders** | One page from paid to shipped. Orders that look wrong are held for you to check. Supplier files for DSers, or a plain list for any other supplier, and tracking numbers read back in. |
| **Design** | Edit every page beside a live preview, on desktop and phone. Undo, history, and earlier versions back in a click. Nothing is public until you publish. |
| **Marketing** | Google Shopping through Merchant Center, and an email sign-up list. |
| **Analytics** | Visitors, sales and the steps to checkout, without cookies or outside scripts. |
| **Admin** | Works on a phone, by keyboard, in light and dark. Search finds any setting. A setup guide for new stores, staff accounts, an activity log and data export. |

## Make it look like yours

**Use a theme.** Clean, Bold, Warm and Studio come with it. Preview your own shop in each one, change the colours and type, and switch whenever you like. Your
products and pages stay as they are.

![The same shop in three of the themes: Clean, Bold and Warm](docs/images/themes.png)

**Or have it coded.** A Shopiflare store can look like anything: the design is plain TypeScript and CSS that you own, and the engine keeps looking after
prices, cart and checkout. You do not have to write it yourself. In the admin, open **Online store > Custom code**, describe the look you want and copy the
prompt into a coding assistant such as Claude Code, Codex or Cursor. The same prompt is here as a file:
**[custom-code.md](packages/api/admin/public/guides/custom-code.md)**. It explains the rules, holds a small working theme to start from, and has the checks
that tell you it is right.

Writing a theme by hand? The full contract is in [docs/themes.md](docs/themes.md).

## What it costs

Shopiflare is free, and it is built to fit Cloudflare's free plan. You pay Stripe's fee on each sale, your suppliers, and your domain name.

The free plan has limits. The tightest is 10 ms of processing time for each page. On the first live store half of all requests used about 2 ms, and the
slowest 1% went over 10 ms and were still answered (December 2026). A busy shop may need Cloudflare's paid plan, so check
[Cloudflare's current limits](https://developers.cloudflare.com/workers/platform/limits/) and your own numbers.

## How it fits together

One store is one Cloudflare Worker, one D1 database and one R2 bucket for pictures. The admin has its own address, protected by Cloudflare Access.

Your store lives in **its own repo**: its design, content and settings. The engine is a package it uses, so you can update one without touching the other.
Joining them is one small file:

```ts
// worker/index.ts
import { createWorker } from "@shopiflare/api";
import { bundledThemes } from "@shopiflare/themes"; // or your own design

export default createWorker({ themes: bundledThemes, defaultThemeId: "clean" });
```

| Folder here | What it is |
|---|---|
| `packages/api` | The engine: storefront, checkout, admin, database changes |
| `packages/themes` | The ready-made themes, and the cart and checkout scripts they share |
| `packages/shared` | What the engine and a theme both use, with the theme contract and its checks |
| `demo` | The sample store |
| `docs` | How each part works |

## Add-ons

Shopiflare is free and complete: you can run a shop on it without buying anything. **Add-ons** are extras for a particular job, paid for once, with no
subscription. They are how this project is paid for. The shop is not open yet. It will sell four: **Shopify Migration**, **MCP Server** (a coding assistant can see your
real store while it designs it), **Reviews** and **Email Marketing**.

You can write your own as well: an add-on is a small package that plugs into the admin. See [docs/addons.md](docs/addons.md).

## What it does not do yet

- **Discount codes, gift cards and customer accounts.** Customers check out as guests and track an order with its number and email.
- **Stock counts.** A product is in stock or sold out.
- **Restoring a backup from the admin.** You can export everything, and Cloudflare can take the database back in time.
- **Several shops in one install.** One install is one store.
- **Other hosts or payment companies.** It is made for Cloudflare and Stripe.
- **Browsers other than Chrome** have not been tested thoroughly yet.

## Work on Shopiflare

```bash
pnpm install
pnpm check   # types, boundaries and tests
```

The tests run on your computer against the real database changes, with no Cloudflare login. Start with [CLAUDE.md](CLAUDE.md) for the rules this project is
built under (they apply to people too), then [docs/themes.md](docs/themes.md), [docs/admin-information-architecture.md](docs/admin-information-architecture.md)
and [docs/admin-ui-patterns.md](docs/admin-ui-patterns.md). Changes by version, and what a store must do for each, are in [CHANGELOG.md](CHANGELOG.md).

Found a bug or have an idea? See [CONTRIBUTING.md](CONTRIBUTING.md). Found a security problem? [SECURITY.md](SECURITY.md) says how to report it in private.

## Licence

Copyright (C) 2026 Kola Brands Group.

[GNU AGPL v3.0](LICENSE). You may use, change and share Shopiflare, also for a business. If you run a changed version for others over a network, you must
offer them its source. A store's design is built into the same program, so assume the licence may cover it too, and ask a lawyer if you want to keep yours closed.
Add-ons have an [exception](LICENSE-EXCEPTION.md): they may be combined with Shopiflare under their own licence.

Shopiflare is not affiliated with Shopify, Cloudflare or Stripe.
