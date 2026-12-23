# Changelog

Installs pin an exact version. Each entry says what an install must do when it bumps (new secret, binding, migration).

## 0.1.0 (unreleased)
First extraction from the original single-store repo (`core/` at its commit 1f70ca0). Migrations 0001 to 0017. Nothing to do for an
install that already runs this code from `core/`: the schema and behaviour are identical.

### Stock counts (added before the first tagged release)
- A variant can have a count. Sales take it down, it sells out at zero, and the cart and checkout refuse more than there is. Off until you type a number in Products >
  Inventory or in the product: a store that does not count works exactly as before.
- Low stock on Home, "Keep selling" for back orders, a history for each variant, and items back in stock when you cancel or refund. "Only 3 left" on product pages is off
  until you switch it on. Nothing is held during checkout: if the last one is sold twice, the second order waits for your review and you get an email.
- **Migration 0027** adds three columns to `product_variants`, two to `order_items` and the table `stock_changes`. Run it before deploying, as always. An older version keeps
  working on it but does not take sales off the counts, so check them after going back to a newer one.
- `POST /api/checkout` can answer `not_enough_stock`, and a cart line can have the reason `not_enough` with `left`. Themes that use the shared scripts need no change;
  `docs/themes.md` says what a theme of your own can add to show how many are left.

### Customer accounts (added before the first tagged release)
- Customers can sign in with a code by email, without a password, and see their orders. Off until the owner turns it on in Settings > Customer accounts; needs email. Buying without an
  account works as before. See `docs/accounts.md`, which has text for your privacy page.
- **Migration 0028** adds four empty tables. Run it before deploying, as always. No new secret or binding.
- With accounts on, sign-in emails (20 a day) come out of the 70 add-ons may send, unless you set a limit above 70.
- Themes: new optional `ctx.account` (a link for the header) and `Theme.account`. A theme of your own keeps working; add the link to show accounts.

### Restoring a backup (added before the first tagged release)
- Settings > Backups makes a backup in one click, keeps it in your private bucket, and restores it: products, design, settings and orders, each by choice. The store changes in one
  go, stays open, and the restore can be undone. Files made by earlier versions work too. See `docs/backups.md`.
- Weekly backups by the hourly cron. Off until the owner turns them on.
- **Migration 0029** adds two empty tables (`restore_jobs`, `restore_chunks`). Run it before deploying, as always.
- Add-ons: `tables.restore` names the tables whose missing rows may be added back. Without it nothing of an add-on is restored.

### Getting started (added before the first tagged release)
- `pnpm new-store` works with pnpm 11 and newer. It stopped at "Installing", because those versions do not read the `pnpm` part of `package.json`. A new store now names its
  pnpm version (`packageManager`), which a newer pnpm then uses by itself (tried with pnpm 12). A store made before this gets that line from the update below.
- **`pnpm update-store`** brings a store to a newer Shopiflare on your computer, checks it, says what is new, and puts everything back if a step fails. A store made before
  this runs, once, in its own folder: `git -C ../shopiflare pull && node ../shopiflare/packages/api/scripts/update-store.mjs ../shopiflare`. See `docs/updating.md`.
- `pnpm go-live` builds the store's files first (with the store's own `build:assets` command), asks which account when a Cloudflare sign-in has several, offers `www`, and asks for
  the sender of emails (`EMAIL_FROM`) once the Resend key is there. It names Cloudflare Access's menus as they are now, says which email address must be able to sign in, and
  says that two free services ask for a way to pay.

### Gift cards (added before the first tagged release)
- Sell them (a product with "This is a gift card" on; each variant is an amount) or make them by hand in Marketing > Gift cards. Shoppers pay with up to three of them, next to one
  discount code. Refunds put the gift card part back on the card. See `docs/discounts-and-gift-cards.md`.
- **Migration 0026** adds `gift_cards`, `gift_card_entries`, `gift_card_holds`, and defaulted columns on products, orders and order items. Run it before deploying.
- `orders.total_minor` is still only what Stripe took. An add-on that adds up an order must also take off `discount_minor` and `gift_card_minor`.
- `payment_status` is `refunded` when both the card payment and the gift card part went back.
- Backups now contain gift card codes, which are as good as money. Keep them where nobody else can read them.
- Themes of your own: print `OrderPublicView.giftCards` before you sell gift cards. See "Gift cards" in `docs/themes.md`.

- Switching a card off closes the checkouts that hold it. Refund windows and notes say when money of a sold card may still be spent, and what it already paid for. Putting money back on a card
  whose own purchase was refunded or disputed needs a yes (`409 needs_confirmation`, then `confirm: true`).
- Admin API: for staff, `GET /orders/:id` has `public_token` and `stripe_session_id` as `null` on an order that sold gift cards. Those open the page with the codes. The owner still gets both.

### Discount codes (added before the first tagged release)
- Marketing > Discounts: a percentage or an amount for each currency, first and last day, minimum spend, a limit, once per customer, the whole order or chosen products and
  categories. Shoppers type the code on the checkout page. See `docs/discounts-and-gift-cards.md`.
- **Migration 0025** adds `discount_codes`, `discount_uses`, and `discount_minor` and `discount_code` on orders. Run it before deploying. A store without codes shows the
  same pages and sends Stripe the same request as before.
- Recommended: add the events `checkout.session.expired` and `checkout.session.async_payment_failed` to the store's Stripe webhook. Then a code held by an abandoned checkout is free right away; without it, the
  store asks Stripe within the hour (it needs the cron that new stores have).
- One visitor can try 40 wrong codes in ten minutes, counted for a whole IPv6 network (/64). The forms that had a limit already (contact, tracking, sign-up) now count IPv6 the same way.
- A currency that is not counted in hundredths (yen, for one) can no longer be switched on: prices are shown with two decimals. One that is on already is left alone.
- An order whose total at Stripe is not its subtotal minus its discount is now held for review.
- Themes of your own: print `data-sf-checkout-codes` and `OrderPublicView.adjustments` to show codes. See "Codes at the checkout" in `docs/themes.md`.

### What add-ons can do (added before the first tagged release)
- Add-ons can now keep their own tables, hear about orders and sign-ups, work once an hour, add to public pages, answer addresses under `/x/<id>/` and send
  email with one shared unsubscribe list and a daily limit. See `docs/addons.md`. A store without add-ons serves the same pages as before.
- Themes: new optional fields `ctx.addonHead` (printed by `headTags`), `ProductPageData.addons`, `ProductCardView.addonHtml`, `CheckoutPageData.addonHtml`,
  `ConfirmationData.addonHtml`. A theme of your own keeps working without them; print them to let add-ons show on your pages.
- **Migration 0023** adds four empty tables (`addon_migrations`, `addon_state`, `email_optouts`, `store_events`) and two columns to `email_outbox`. Run it
  before deploying, as always: the sign-up form writes to the last table.
- Add-ons can ask people to confirm their address: `signup` (told about every sign-up, and what the shopper reads after it), `sendSoon()` for public addresses, and
  `consent` emails, the only kind that reaches somebody who unsubscribed. `POST /api/signup` answers with a `message` when an add-on sets one, and the shared
  sign-up script shows it. Unsubscribing again renews its date. No migration. A store without add-ons answers as before.
- **Order emails.** When the email provider's day is used up (a 429), an order confirmation now waits and goes out later instead of failing after five tries: the hourly
  cron sends what is waiting. Add-ons start with 70 emails a day (was 80; a limit you saved stays) and contact notices stop at 15 a day (was 25), so Resend's free 100
  leave at least 15 for orders. An email that was sent stays marked as sent when two runs meet, and one that may have arrived is not sent again a day later. A store needs a cron (`"17 * * * *"` or `"17,47 * * * *"`), which new stores have.
- A cron of `"17,47 * * * *"` gives add-ons a run of their own. New stores have it, `pnpm addon add` sets it, and a store without add-ons need not change.

### A theme's own sections (added before the first tagged release)
- A theme can bring sections of its own (`manifest.sections`) and colours for products (`manifest.productColours`). The admin builds the forms. No migration, and nothing
  to do: a theme without them works as before. See `docs/themes.md`.
- `pnpm go-live` also takes files for sale from your computer to the online store, and connects extra hostnames listed in `package.json` (`shopiflare.alsoAt`).
- A file counts once in the cart and at the checkout, whatever quantity was asked for: the order hands it out once.
- `pnpm go-live` works after a test purchase of a file on your computer, sends files and pictures before the rows that name them, and stops when the online store would be empty.
- A store can sell in up to 250 countries (was 60).

### Theme pictures, and the first store's leftovers (added before the first tagged release)
- Every bundled theme brings its own opening picture (`manifest.picture`). It shows in a new store, in Themes, in previews and after switching, until the owner chooses one.
  A saved home page without a picture shows it too; the hero's form can turn it off.
- The admin no longer shows options only the first store's game-like design could draw (arcade background, score bar, stickers, animated overlays, borders, small labels). A store
  whose theme has no manifest keeps all of them, with their wording. No data is changed or removed.
- DSers pages and wording show only in a store with a supplier of that type.
- History lists versions published in the same second in the right order.
- DSers wording and tools appear only in a store that has a supplier of type DSers (Products, Suppliers, Add supplier). `GET /api/admin/me` has a new field, `dsers`.

### Digital downloads (added before the first tagged release)
- A product can be a file. Buyers get it on the thank-you page, on their order page and in the confirmation email. Limits are in Settings > Checkout. A refund or a
  dispute closes the link. An order of files only has no delivery address and nothing to send.
- **Migration 0024** adds `product_files` and `order_files`, a defaulted `requires_shipping` on products, orders and order items, and what goes with them. Run it before
  deploying. Existing products and orders stay as they are.
- Files are kept private in the `MEDIA` bucket. **An install with `MEDIA_BASE_URL` set has a public bucket, so it needs a second, private one bound as `FILES`** before
  it can sell files; uploads are refused until then. Other installs do nothing.
- Backups to R2 no longer go to a bucket with a public address. **With `MEDIA_BASE_URL` set they need the `FILES` bucket too**; downloading a backup works as before.
  If such an install has made R2 backups, delete `backups/` from the public bucket.
- A refund or dispute that Stripe reports before its order arrives is now applied to the order when it is made.
- Themes: new optional fields `ProductPageData.digital`, `OrderPublicView.downloads` and `digitalOnly`, `CheckoutPageData.digital`. See `docs/themes.md`.

### Studio, a fourth theme (added before the first tagged release)
- `studio` ships with the other themes: photographs edge to edge, very large type, deep green and cream. Choose it in Online store > Themes. No migration.
- Bold: a long store name no longer pushes the cart button off a small phone.

### Neutral built-in wording (added before the first tagged release)
- The engine's built-in policy copy, footer disclaimer, trust strip, ticker and home page no longer promise anything (they carried one store's
  warranty length, delivery days and "shipping included"). A new store says nothing about delivery, returns or warranty until its owner writes it.
- **Migration 0020** keeps existing stores as they are: for every brand row that exists when it runs, the old words it was showing without having
  saved them are saved as its own content. Verified on a copy of an existing store: 25 pages and their headers byte-identical before and after.
  An install that loads its content with SQL files **after** the migrations (a rebuild from scratch) must set `policy_copy` and `trust_strip` itself.

### New stores and add-ons (added before the first tagged release)
- `pnpm new-store` makes a store of your own on your computer. In its folder, `pnpm go-live` puts it online and takes what was made with it.
- The setup guide starts with a plan, and has a Go online step while the store runs on a computer. Policies now come before payments. The admin's address
  explains what is missing while Cloudflare Access is not set up.
- Add-ons: `createWorker({ ..., addons })`, the contract `@shopiflare/api/addon`, `pnpm addon add|remove|list`, and Settings > Add-ons. New read-only route
  `GET /api/admin/addons`. `build-assets.mjs` copies the admin pages of installed add-ons. No migration, secret or binding: an install does nothing.
- `LICENSE-EXCEPTION.md`: add-ons may have their own licence.

### Custom code (added before the first tagged release)
- New admin page, Online store > Custom code, in every store: it says that a store's design can be coded from scratch, how that goes, and gives the
  owner a prompt for a coding assistant to copy or download. The prompt is `admin/public/guides/custom-code.md` with a tested starter theme inside.
- Fixed: `build-assets.mjs` did not find `@shopiflare/themes` in a store installed with pnpm, so ready-made themes had no files there. A store with
  one theme of its own and no themes package gets the same `public/s` as before. An install rebuilds its assets; no migration, secret or binding.

### Admin: a new menu and page structure (added before the first tagged release)
- The admin's flat menu is now eight areas: Home, Orders, Products, Customers, Analytics, Online store, Marketing and Settings. Every old address
  (`#/content?tab=pages`, `#/settings?tab=theme`, `#/dsers` ...) redirects. No API, migration, secret or binding changes: nothing for an install to do.
- Screens load when they are opened, so the first visit fetches fewer files. Admin colour mode moved to the account menu and keeps its setting.
- Fixed: product Preview opened the admin instead of the store; one Esc closed two stacked dialogs; the phone menu ignored Esc and the keyboard focus.
- New search box (Cmd/Ctrl+K or `/`): finds pages, settings, fields and actions by name or synonym and goes to the exact field, and looks up orders,
  products and customers. New read-only route `GET /api/admin/find`. **Migration 0021** adds one index (SKU lookup whatever its case).
- See `docs/admin-information-architecture.md`.

### Fulfilment, wording and daily work (added before the first tagged release)
- Fulfilment is one page: To send, Sent to supplier, Ordered, Shipped. The check-and-send lists for a supplier that takes DSers files are two of
  its tabs; a store that orders by hand gets a next step per order. `#/orders/fulfilment/send` and every older address redirect.
- "Sent to DSers" reads "Sent to supplier" (the stored status is unchanged). "Collection" reads "Category", "Handle" reads "Web address".
- Home no longer lists DSers to-dos in a store without such a supplier (`dashboard.dsers.supplierName`, a new field).
- New: saved views for orders and products (kept in the browser), a list of keyboard shortcuts (`?`), one note about what moved for people who
  used the old menu, the policy pages next to the policy lines, and how to go back in time with D1 Time Travel on the Backups page.
- The title and Save stay in view on every page that saves; on a small screen they sit at the bottom.
- A product that is ready has a Publish button at the top of its page. The order page offers the same next step as Fulfilment (a supplier
  file, or by hand). The list of countries is one Tab stop with arrow keys. `scripts/browser/journeys.mjs` runs the ten main jobs in Chrome.
- **Migration 0022** adds `brands.moved_note` (defaulted), set to 1 for stores that exist when it runs: they get the note about what moved.
- API additions: `builtIn` in `GET .../page-layout`, `before` in the `theme.settings` log entry, `movedNote` in `GET /api/admin/onboarding`,
  `POST /api/admin/onboarding/moved-note-seen` (owner).

### Design workspace (added before the first tagged release)
- Design, Menus and footer, and Policies share one workspace: the fields on the left, the store with the unpublished changes on the right.
  Edits are kept in the browser until they are published (nothing on the server), with undo, redo, discard, a list of everything unpublished to
  publish together, a report of what failed, and a question before one person's version replaces another's.
- History lists earlier published versions from the activity log and puts one back as an unpublished change. Works for content blocks, menus and
  theme settings saved before this version; product and category page layouts from now on: `*.page_layout` log entries now also hold the full
  `layout` and the one `before` (additive). No migration.
- Theme colours and options moved from Themes to Design, Style; the trust strip from the footer tab to Design, On every page. Old links redirect.
- Fixed: a preview no longer touches the store data a visitor's request has in memory.

### Previews before anything is published (added before the first tagged release)
- Online store, Themes shows every installed theme with the store's own pages in it, at desktop or phone width, a large preview, and colour and
  option changes live beside the fields before they are saved. Hard-to-read colours are explained next to the field and cannot be saved. Using a
  theme asks first. Draft products have a Preview.
- New route `POST /api/admin/preview` (read only, nothing is written or cached): one storefront page drawn by the storefront's own code with
  unsaved changes. Staff may preview content; themes and colours stay the owner's. No migration, secret or binding.
- The storefront's page rendering was split into a shared function. Verified byte-identical for an existing store with `render-guard.sh`'s method.

### Setup guide as a dialog (added before the first tagged release)
- The welcome and the setup guide open as one dialog over the page the owner is on, with Back, Skip, Save and continue and Finish later. It
  resumes where the owner stopped, from the top bar, Home, the account menu or search. `#/setup` links redirect. No API or migration changes.

### Welcome and setup guide (added before the first tagged release)
- **Migration 0019** adds one nullable column, `brands.onboarding_dismissed_at`, and **backfills it for every brand row that exists when it
  runs** (`UPDATE brands SET onboarding_dismissed_at = datetime('now') WHERE onboarding_dismissed_at IS NULL`). **An existing install is
  therefore unchanged after the upgrade: no welcome, no wizard, no sidebar count.** Only a brand row inserted after the migrations (a fresh
  install's seed) shows the Welcome on the owner's first visit. Run migrations before deploying, as always. No new secret or binding.
- New admin screen **Setup guide** (`#/setup`, last item in the sidebar, always listed so the owner can reopen it): a skippable Welcome and a
  six-step guide (store basics, look, first product, payments, policies, launch checklist). Each step is marked done from real data, never
  by a tick. It never accepts or stores a secret key and never pre-fills policy wording. See `docs/onboarding.md`.
- New admin routes: `GET /api/admin/onboarding` (`?full=1` for the steps), `POST /api/admin/onboarding/dismiss` and `/reopen` (owner only,
  audited). While the guide is dismissed the state costs one row read.
- The Dashboard's setup checklist now comes from shared functions (`buildSetupItems`, `loadSetupInputs`, `getSetupChecklist`); its output is unchanged.

### Themes (added before the first tagged release)
- **Migration 0018** adds two nullable columns to `brands`: `theme_id` and `theme_settings_json`. Run migrations before deploying, as always.
  It changes nothing until an install opts in.
- `createWorker` still takes `{ theme }` and behaves exactly as before (verified with `scripts/render-guard.sh`: every page and header
  of the first store identical). It now also takes `{ themes, defaultThemeId }`, which turns on the theme picker in Settings > Theme.
- New package `@shopiflare/themes` (the themes that ship with Shopiflare) and, in `@shopiflare/shared`, the theme manifest and
  settings types, `themeStyleTag`, and `checkTheme` (conformance checks for any theme). See `docs/themes.md`.
- `build-assets.mjs` also copies bundled themes (`THEMES_DIR`, `THEME_IDS`) and the install's own `site/themes/<id>/public`.
- New admin routes: `GET /api/admin/theme`, `PUT /api/admin/theme/active`, `PUT /api/admin/theme/settings` (owner only to change).

### Storefront scripts and the Clean theme (added before the first tagged release)
- `@shopiflare/themes` ships **Clean**, a minimal storefront theme (registered in `bundledThemes`), and the shared storefront scripts
  (`packages/themes/shared/public/js`, served at `/s/themes/_shared/js/`): cart drawer, checkout (Stripe's embedded form), product options,
  collection load-more and sort, contact, track and sign-up forms, currency switcher and the analytics beacon. Themes use them through a
  documented DOM contract (`docs/themes.md`). Nothing to do for an install that does not use bundled themes: no migration, secret or binding.
- `@shopiflare/themes` also ships **Bold** (`bold`): poster-scale type, thick outlines with hard shadows, colour-blocked sections, with settings for colours, typeface, heading case, shadows, corners and photo fit. Registered after Clean; Clean stays the default.
- `checkTheme(theme, { storefrontScripts: true })` also checks the DOM contract. It is off by default, so existing themes are unaffected.
- jsdom is a new dev dependency of the repository (tests only).
- `@shopiflare/themes` also ships **Warm** (`warm`): a friendly oat-and-clay look with serif headings, arched photo frames and soft panels; settings for colours, typeface, corners, photo frames and coloured panels. No migration, secret or binding.
