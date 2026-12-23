# Themes

A theme is the look of the storefront: the HTML for each page type and its stylesheet. The engine fetches the data, validates it and
calls the theme; the theme returns a full HTML document. Products, prices, pages, policy wording and the admin are the same whatever
theme is active, so switching theme never touches your content.

## How an install uses themes

`createWorker` takes one of two options:

```ts
// 1. One fixed theme, served from /s. This is how an install with its own theme already works. Nothing changes for it.
createWorker({ theme });

// 2. Several themes. The owner picks one in the admin (Online store > Themes). Files are served from /s/themes/<id>/.
createWorker({ themes: [clean, bold, warm, studio], defaultThemeId: "clean" });
```

With option 2 the choice is stored on the brand row (`brands.theme_id`, migration 0018), so reading it costs no extra database query.
If the stored id is not in the list (a theme was removed from the install) the store uses `defaultThemeId`. Removing a theme can
therefore never take a store down. Each theme keeps its own saved customisation, so switching back restores it.

Every theme change bumps `content_version`, so the page cache is replaced within about a minute and visitors never see a mix.

## What a theme is made of

```
packages/themes/themes/<id>/
  index.ts        the Theme: id, manifest, and the ten page functions
  public/         css-src/*.css (joined into theme.css), images, fonts
```

Interactive behaviour is not written per theme: see "Storefront scripts and the DOM contract" below.

- Imports: only `@shopiflare/shared` (enforced by `pnpm check:boundaries`).
- Pure: same input gives the same output. No clock, no randomness, no network.
- Escape every dynamic value with `esc()`. Render SEO tags with `headTags(ctx, meta)`.
- Prices: `formatMoney(minor, ctx.currencySymbol)`, only in `ctx.currency`.
- Claims about delivery, warranty and returns come only from `ctx.policy`. A theme never writes its own.
- Asset paths start with `ctx.assetBase` (`/s/themes/<id>` for a bundled theme). Shared storefront scripts live in `/s/themes/_shared/`.
- Put `themeStyleTag(manifest, ctx.themeSettings)` in `<head>`, after the theme stylesheet.

## Customisation

The manifest lists the settings the owner can change. There are two kinds, so every value can be checked and written to CSS safely:

- `color`: a `#rrggbb` value.
- `choice`: one of the listed options, each with an optional CSS value (for example a font stack).

Each setting becomes a CSS variable, `--set-<key>` (`headerBg` becomes `--set-header-bg`). The theme's CSS uses them with a fallback.
A manifest can declare text and background pairs in `contrast`; the engine refuses to save a combination below 4.5:1 (or the
pair's own minimum), so no customisation can make the store unreadable.

### The theme's own opening picture

`manifest.picture` (`{ file, alt, width, height }`, a file in the theme's `public/` folder) is what the hero shows while the owner has not chosen a picture. The theme gets it as
the hero's `image` and draws it like any other; `mediaUrl` knows its address. So a new store, the cards in Themes, a preview and the store after "Use this theme" all look
finished, each theme with its own. The owner's picture replaces it, a featured product shows its own photograph instead, and "Show the picture that comes with the theme" in the
hero's form turns it off (`themePicture: false`). Use only a picture you may give away with the theme.

### Sections and product colours of a theme's own

`manifest.sections` lists sections only this theme has: an id, a name and its fields (`text`, `rich`, `link`, `image`, `choice`, `switch`, and `list` for repeated
groups). The admin offers them first in "Add section" on the home page and on product, category and designed pages, and builds the form from the fields.

- On a page they are stored next to the built-in ones, as `{ id, type: "x_<id>", enabled, data }`. A save checks the shape (known value types, safe links, sizes), not the theme.
- The theme gets them already read through its own definition: every field present and of its type, unknown fields left out, `rich` text cleaned.
- With another theme in use they are not shown, and the admin says so. The words stay and come back with the theme. A theme may add fields later; removing one hides its old value.
- Never put a claim or a price in the code of a section. They are the owner's words.

`manifest.productColours` lists colours the owner can give a product ("Colour in this theme" in the product editor). It is kept as the tag `colour:<value>` and arrives as
`ProductCardView.colour` and `product.colour`. A theme without the list ignores it.

Beyond settings, owners edit sections and content in the admin as before. A deeper change is a theme of the store's own.
The admin explains this on **Online store > Custom code** and hands out a prompt for a coding assistant,
`packages/api/admin/public/guides/custom-code.md`. It is one file on purpose: a store's repo holds the packages but not these docs. The
starter theme inside it is run by `packages/api/test/custom-code-guide.test.ts`, so **when the contract changes, update the guide too**.

## Bundled themes

| Id | Look | Settings |
| --- | --- | --- |
| `clean` | Quiet and spacious: white page, plain type, one accent colour, ruled lists. The default. | colours, typeface, corners, photo fit |
| `bold` | Loud and confident: poster-scale heavy headlines, thick outlines and hard offset shadows, full-bleed accent hero, blocks of colour that change section to section, boxed product cards with a price sticker, a mosaic of oversized pictures beside a boxed buying panel. System fonts only. | colours (accent, text on accent, text and outline, secondary text, page, panel), typeface, headings (all caps or normal), hard shadows (on or off), corners, photo fit |
| `warm` | Friendly and homely: oat page, serif headings with a soft sans-serif interface, soft rounded panels inset from the page edge, arched photo frames, matted product cards with a round add button, cocoa footer. A look only: it writes no story or promise of its own, and all delivery, warranty and returns wording comes from `ctx.policy`. | colours (plus a second panel colour, `tint`), typeface, corners, photo frames (soft or plain), coloured panels (on or off) |
| `studio` | Photographs from edge to edge with very large words on them: deep green page, cream text, orange accent, product pictures that touch in a wall, prices as tags pinned to the pictures. Forms, receipts, long texts and the cart are cream sheets. | colours (plus `paper`, the colour behind product photos), headline typeface and weight, buttons and fields, shade on pictures, main subject and price tag position of the first picture, product photo background (blend or natural), photo fit |

Every text and background pair Warm draws, including muted text on its oat and sage panels, is in its `contrast` list.

Bold's accent is drawn as blocks, never as text on the page background (a punchy accent rarely reaches 4.5:1 on a light page), so its
`contrast` rules are text/background, muted/background, on-accent/accent, background/text (the dark blocks) and accent/text (accent
numerals and footer headings on the dark blocks). A dark palette therefore needs an accent that also reads against the light text colour.

Studio notes:

- **Words on photographs.** They always sit on a veil of the page colour at 88%. Text on the page colour has to reach 7:1 instead of 4.5:1, so the
  words still reach 4.5:1 when the photograph under the veil is pure white or pure black. The `shade` setting darkens the rest of the picture; it is
  not what keeps the words readable.
- **The price tag on the first picture** is the hero section's featured product and its live price. The engine does not store where a product is in a
  photograph, so the owner points the tag with two settings (`focus` and `tagHeight`). On a phone the picture slides so that point stays in view.
- **Photos on white.** `photoTone` multiplies product photos into the `paper` colour. That gives a white background the panel's colour and warms the photo
  slightly. "Leave photos as they are" turns it off.
- **Font.** Funnel Display (SIL Open Font License 1.1, `public/funnel-display-OFL.txt`), one variable woff2 of 17.7 KB, from
  `@fontsource-variable/funnel-display` 5.3.1, unchanged. It is not downloaded when the owner picks a device typeface.
- **Light or dark.** The page adds `class="is-light"` to `<html>` when the page colour is light, which picks the red used for errors.

## Adding, removing, writing a theme

Add a bundled theme: create the folder, add one import and one entry to `packages/themes/src/index.ts`. The test in
`packages/themes/test/bundled.test.ts` fails if a folder is not registered or a registered theme breaks the contract.

Remove one: delete its entry (and the folder if no install needs it).

Write one for an install: put it in `site/themes/<id>/`, give it a manifest, register it beside the bundled ones, and run the checks:

```ts
import { checkTheme } from "@shopiflare/shared";
expect(checkTheme(myTheme)).toEqual([]);
```

`checkTheme` renders all ten page types from fixtures and reports: full document shape (doctype, lang, viewport, one h1, main landmark,
alt text), SEO and noindex tags, unescaped values, prices outside the page currency, promises the policy did not make ("free shipping",
"30-day", "% off", "sale", "guarantee"), third-party requests (only the store, Stripe and the privacy-enhanced YouTube player),
hard-coded asset paths, customisation not applied, output that differs between renders, and pages over 150 KB. It is a lint for the
mechanical rules, not a substitute for reading the theme's text.

## Building files

`build-assets.mjs` copies, into `public/s/themes/<id>/`: bundled themes from the themes package (limit with `THEME_IDS=a,b`),
shared scripts to `_shared`, and the install's own `site/themes/<id>/public`. An install with a single theme and no themes package
produces the same files it always did.

## Proving an upgrade does not change an existing store

`scripts/render-guard.sh` renders every page of an install on a fresh local database. Run it with the old engine and the new one on
the same seed and compare the output. Before the theme system was merged this showed all 25 pages and their headers byte-identical
for the first store, apart from the `Date` header and a key read from the machine's `.dev.vars`.

## Storefront scripts and the DOM contract

Interactive behaviour (cart, checkout, product options, collection paging, forms, currency, analytics) is shared by every bundled theme.
It lives in `packages/themes/shared/public/js/` and is served from `/s/themes/_shared/js/`, with its functional styles in
`/s/themes/_shared/shared.css`. A theme does not write any of this. It writes markup with `data-sf-*` attributes, and the scripts attach
to them. The attribute names are the contract. They are constants in `contract.js` (`ATTR`), and `STOREFRONT_HOOKS` in
`@shopiflare/shared` lists the ones each page must carry; a test fails if the two drift apart.

Properties of the scripts:

- Plain ES modules for the browser. No build step, no framework, no third-party request. The one external script is Stripe.js
  (`js.stripe.com`), loaded only on `/checkout`.
- Progressive enhancement. Every page works as plain links and forms without them, except adding to the cart and paying, which need
  JavaScript (a `<noscript>` note says so).
- Text from the API is always set as text, never as HTML. The cart stores only variant ids and quantities in `localStorage`; the browser
  never stores or sends a price. Prices on screen come from the server (`POST /api/cart/quote`), and `POST /api/checkout` reads prices again itself.
- The strings the scripts write (button labels, error messages) are in `TEXT` in `contract.js`. They are mechanical: they never
  promise anything about delivery, returns, warranty or price. Shipping and delivery wording in the cart comes from `ctx.policy`,
  passed in by the theme (`data-sf-shipping`, `data-sf-note`).

### Every page

```html
<body data-sf-page="product" data-sf-currency="USD" data-sf-symbol="$" data-sf-media-base="/media">
  <a href="/checkout" data-sf-cart-open aria-haspopup="dialog">Cart <span data-sf-cart-count>0</span></a>
  <main id="main"> ... </main>
  <div data-sf-live role="status" aria-live="polite" aria-atomic="true" class="sf-sr-only"></div>
  <div data-sf-cart-root data-sf-shipping="{ctx.policy.shipping}" data-sf-note="{ctx.policy.deliveryFootnote}"></div>
  <noscript>Adding to the cart and paying need JavaScript.</noscript>
  <script type="module" src="/s/themes/_shared/js/storefront.js?v={ctx.contentVersion}"></script>
</body>
```

| Hook | Meaning |
| --- | --- |
| `data-sf-currency`, `data-sf-symbol` on `<body>` | The page currency from the engine (`ctx.currency`, `ctx.currencySymbol`). The cart adopts it; a stored cart in another currency is re-priced in this one. |
| `data-sf-cart-open` | Opens the cart drawer. Keep `href="/checkout"` so it still goes somewhere without JavaScript. |
| `data-sf-cart-count` | Receives the item count. |
| `data-sf-cart-root` | Empty element. The script builds the drawer in it (`.sf-cart__*` classes, styled by `shared.css`). |
| `data-sf-live` | A polite live region used for announcements ("Added to your cart"). |
| `data-sf-add-variant="<variantId>"` | Quick add: any button on a product card that sets this adds one of that variant. The engine gives `quickAddVariantId` only for single-variant, in-stock products. |

Events on `document`: `sf:cart-add` (in, `{variantId, quantity?, open?}`), `sf:cart-added` (out, `{variantId, status, count, message}`, status
`added|capped|full|invalid`), `sf:cart-changed` (out, `{count}`), `sf:cart-sync` (in, re-read storage).

The cart drawer is a modal dialog: the page behind it is made `inert`, Tab is trapped, Escape closes it and focus returns to the control
that opened it. Quantity controls act on the stored cart, then ask for a fresh quote (debounced 250 ms). "Checkout" is disabled
(`aria-disabled`) until a quote for exactly these lines has come back with every line available and priced.

### Product page

```html
<div data-sf-product>
  <div data-sf-gallery tabindex="0"><figure data-sf-media>...</figure><figure data-sf-media>...</figure></div>
  <p data-sf-price>$19.00</p>
  <fieldset><legend>Size</legend>
    <label><input type="radio" name="opt-0" value="Small" data-sf-option="0" checked> Small</label>
    <label><input type="radio" name="opt-0" value="Large" data-sf-option="0"> Large</label>
  </fieldset>
  <button type="button" data-sf-qty-step="-1">-</button><input type="number" data-sf-qty value="1"><button type="button" data-sf-qty-step="1">+</button>
  <button type="button" data-sf-add data-sf-variant-id="var_1" data-label-add="Add to cart" data-label-soldout="Sold out">Add to cart</button>
  <span data-sf-availability data-state="in">In stock</span> <span data-sf-sku-wrap>SKU <span data-sf-sku>A-1</span></span>
  <p data-sf-status role="status" class="sf-sr-only"></p>
  <script type="application/json" data-sf-product-data>
    {"variants":[{"id":"var_1","sku":"A-1","options":["Small"],"inStock":true,"price":"$19.00","media":0}],"maxQty":10}
  </script>
</div>
```

For a store that counts its stock a variant can also have `max` (no more than this can be bought), `left` ("Only 3 left", only when the owner
switched that on) and `backorder: true`. A theme of your own keeps working without them: the cart and checkout refuse what is not there. To show them, use
the three helpers from `@shopiflare/shared`: `...stockData(v)` in each variant of the JSON, `stockText(v)` for the first text of `data-sf-availability`, and
`max="${maxQuantity(v)}"` on the quantity field. They give the same output as before for a variant that is not counted.

`options` is one value per option group, in group order (`data-sf-option="<group index>"`; a `<select data-sf-option="0">` works too).
`price` is already formatted by the theme with `formatMoney`; the script does no money arithmetic. `media` is the index of that
variant's picture among the `data-sf-media` items, or `-1`. Choosing an option shows the matching variant or, when that exact
combination does not exist, the closest in-stock one; options that lead nowhere in stock get `data-out` on their `<label>` for the theme to
style. The URL gets `?variant=<id>` (and opens on it). A `data-sf-embed` box containing `<a data-sf-youtube="<11-char id>">` loads the
privacy-enhanced YouTube player only after a click.

### Collection page

```html
<div data-sf-collection>
  <form method="get" action="/collections/desk" data-sf-sort-form>
    <select name="sort" data-sf-autosubmit> <!-- featured | price_asc | price_desc | title --> </select>
    <noscript><button>Apply</button></noscript>
  </form>
  <ul data-sf-grid> <li>product card</li> ... </ul>
  <div data-sf-more><a rel="next" href="/collections/desk?sort=featured&cursor=..." data-sf-load-more>Load more</a></div>
</div>
```

The engine pages collections on the server (`GET /collections/<slug>?sort=&cursor=`, 24 per page, an opaque `cursor`). The script fetches the
`data-sf-load-more` link, takes the new page's `[data-sf-grid]` children and appends them, then replaces the `[data-sf-more]`
contents with the new page's (or removes it on the last page). No separate JSON endpoint is involved, so sorting and paging stay in one
place. If the fetch fails it says so and the same link then works as a normal link.

### Checkout and confirmation

```html
<div data-sf-checkout data-sf-pk="{stripePublishableKey or empty}" data-sf-support="{ctx.store.supportEmail}">
  <div data-sf-checkout-lines></div>
  <div data-sf-checkout-totals hidden><strong data-sf-checkout-subtotal></strong></div>
  <div data-sf-checkout-codes></div>   <!-- only when data.codes is true: see "Codes at the checkout" -->
  <p data-sf-checkout-status role="status" class="sf-sr-only"></p>
  <div data-sf-checkout-error role="alert" hidden></div>
  <div data-sf-checkout-embed data-state="idle"><p data-sf-checkout-note></p><div id="sf-checkout-mount" data-sf-checkout-mount></div></div>
</div>
<!-- /checkout/success -->
<main data-sf-confirmation="paid|pending|not_found" data-sf-clear-cart>   <!-- clear-cart only on "paid" -->
  <h1>...</h1><p data-sf-confirmation-message>...</p><div data-sf-confirmation-timeout hidden>...</div>
</main>
```

`data-sf-checkout-embed` gets `data-state`: `idle` (waiting), `off` (no publishable key), `loading`, `mounting`, `ready`. Style them; do not
change them.

### Forms

Track, contact and sign-up are real HTML forms. A field is an input with `data-sf-field="<name>"`; its error text goes in an element
with `data-sf-error="<name>"` (hidden until needed). Validation uses the input's own `required`, `type="email"` and `minlength`.

```html
<form method="post" action="/contact" data-sf-contact-form novalidate>
  <div data-sf-form-error role="alert" hidden></div>
  <input name="name" required data-sf-field="name"><p data-sf-error="name" hidden></p>
  <input name="email" type="email" required data-sf-field="email"><p data-sf-error="email" hidden></p>
  <select name="topic" required data-sf-field="topic">...</select>
  <input name="order" data-sf-field="order"><p data-sf-error="order" hidden></p>   <!-- sent as orderRef -->
  <textarea name="message" required minlength="10" data-sf-field="message"></textarea><p data-sf-error="message" hidden></p>
  <input name="website" tabindex="-1" autocomplete="off" data-sf-field="website">  <!-- honeypot, keep it hidden with CSS -->
  <p data-sf-form-status role="status"></p><button type="submit" data-sf-submit>Send</button>
</form>
<div data-sf-contact-sent hidden>Thanks, your message was sent.</div>
```

`data-sf-track-form` (post to `/track`: validation and a busy state only, the server answers the post) and `data-sf-signup-form`
(JSON to `/api/signup`; optional `data-sf-ok` / `data-sf-err` replace the default messages) work the same way. When the sign-up answer has a `message`
(an add-on asks people to confirm first), show that instead of your own thanks.

### Currency

The engine chooses the page currency from the visitor's country (`request.cf.country`); `?currency=XXX` overrides it for that one
request. It has no cookie and no stored choice, so a link alone would be forgotten on the next page. The script therefore remembers the
shopper's pick in `localStorage` (`sf:currency`), sends them to `?currency=` when they arrive on a page in another currency, and adds
`?currency=` to internal links and GET forms. Markup: a container `data-sf-currency-switch` holding links
`<a href="?currency=GBP" data-sf-currency-option="GBP">`. Only currencies the page offers are ever stored or requested. Without the
script the same links still work page by page.

### Analytics beacon

`storefront.js` sends `POST /api/t` (`{e: "pv"|"ping"|"cart", p, r, q, w, l, d}`): the page path only (no query string), the referrer,
campaign parameters (`utm_*`; `gclid`/`fbclid` only as the flag `1`), width and language. No cookie, nothing stored on the device apart from
the owner's opt-out flag. It sends nothing when the browser sends Do Not Track or Global Privacy Control, which is also what the engine
honours server-side. Visit any storefront URL with `?analytics=ignore` to exclude your own browser, `?analytics=track` to undo it. The
admin's draft preview (`?preview=draft`) is never counted.

### How checkout works

1. `/checkout` shows the cart: `POST /api/cart/quote` returns server prices and availability for the stored variant ids.
2. When every line is available the script `POST`s `/api/checkout` with `{currency, items:[{variantId, quantity}]}`. The engine
   re-prices from its own database and creates a Stripe Checkout Session with `ui_mode=form`, an **embedded payment form on your own
   page, not a redirect**, and answers `{clientSecret}` or `{error}`. Error codes: `invalid_cart`, `currency_not_available`,
   `unavailable_item`, `price_missing`, `store_unavailable`, `checkout_not_configured`, `stripe_error`, `internal_error`. Each one has a
   plain message, and a failed start is never retried in a loop.
3. The script loads Stripe.js (`https://js.stripe.com/endive/stripe.js`) and mounts the form with that secret, using the theme's colours
   and font for Stripe's Appearance (`--sf-accent`, `--sf-bg`, `--sf-fg`, `--sf-danger`, `--sf-font`, set by `shared.css` from the theme's `--set-*` values).
4. After payment Stripe returns the shopper to `/checkout/success?session_id=cs_...`. The order is created by Stripe's webhook, which may
   arrive after the shopper does, so a `pending` page polls `GET /api/order-status?session_id=` every 2 s for up to 30 s, then reloads when
   it says `paid` or explains honestly that confirmation is slow. A `paid` page empties the cart.

Without `STRIPE_SECRET_KEY` the engine answers `checkout_not_configured`; without a publishable key the page shows "Checkout is not
available yet" and no Stripe code runs.

**VERIFY.** Written against Stripe's docs (`docs.stripe.com/checkout/form/quickstart` and `/js/initializing`, read 2026-12-22):
`Stripe(key, {developerTools})`, `stripe.initCheckoutFormSdk({clientSecret, appearance})`, `checkout.createForm({layout})`,
`form.mount`, `checkout.loadActions()`, `form.on("confirm")`, `actions.confirm({formConfirmEvent})`. The whole flow has not been run against
a real test-mode session (no Stripe keys were available), so: run one test payment before launch; check that `form.mount` accepts the
selector string used here; check how the Appearance variables look. The Stripe.js path (`/endive/`) must match the API version the
engine pins (`2026-11-18.endive`).

### What Clean (and any bundled theme) does with engine defaults

The engine began with one store and its game-like design. Its default words and options (small labels, stickers, animated overlays, borders, band heights) are still in
the data for that store's theme, which has no manifest. A theme **with** a manifest never gets those words, and the admin leaves those options out of its forms:
draw `title`, text, pictures, buttons and `tone`, and give your theme sections of its own for anything more.

### Checking a theme against the contract

```ts
expect(checkTheme(myTheme, { storefrontScripts: true })).toEqual([]);
```

The option is off by default, because a theme may bring its own scripts. When on, `checkTheme` requires the `storefront.js` module tag on
every page, the hooks in "Every page", and each page's own hooks (`STOREFRONT_HOOKS`), and for the product page parses
`data-sf-product-data` and checks it lists every variant. Bundled themes are checked with it on. The scripts themselves are tested with
jsdom in `packages/themes/test/scripts/` (cart maths, corrupt storage, checkout requests and errors, DOM bindings).

## Previews in the admin

`POST /api/admin/preview` draws one storefront page with changes that are not saved, by calling the same `renderPage` a visitor's request uses
(`packages/api/src/storefront/routes.ts`, `services/preview.ts`). The admin shows the HTML in an `<iframe srcdoc>` with `sandbox="allow-same-origin"`:
no scripts, forms or pop-ups. What that means for a theme:

- A page must be readable with scripts off (the conformance check already asks for this). Anything only a script reveals stays hidden in a preview.
- Colours and options must come from the `--set-*` variables (`themeStyleTag`). The admin changes those variables at once while the owner drags a
  colour, then asks for the page again.
- `ctx.preview` is true and the checkout gets no Stripe key.
- While a store has no live product, sample products without pictures stand in, labelled as samples in the admin. A visitor never sees them.

Request: `{ path? | pick?: "product"|"category", themeId?, settings?, blocks?, menus?, layout?, draft? }`. Answer: `{ html, path, found, sample }`.
`themeId` and `settings` are owner only (403 for staff). Every draft goes through the same schema as a save; hard-to-read colours are the one
thing a save refuses and a preview shows. Order and confirmation pages cannot be previewed: they hold customer data.

## Digital products
All optional, and absent in a store that sells no files, so a theme without them keeps working.
- `ProductPageData.digital?: { files: { type: string; sizeBytes: number; variantId: string | null }[] }`. Show "Digital download" with
  `digitalSummary(data)` from `@shopiflare/shared` ("PDF, 2.4 MB"; empty when there is no file yet). Leave out `policy.dispatch`, `policy.shipping`,
  `policy.deliveryFootnote` and `product.deliveryNote`.
- `OrderPublicView.downloads` and `digitalOnly`. List the files under "Your files" with `formatBytes(sizeBytes)` (0 = leave the size out), `note`, and a
  link when `url` is not null. Do not put a `download` attribute on it: a refusal is a page. With `digitalOnly`, `shipTo` is empty and `timeline` is `[]`.
- `CheckoutPageData.digital?: true`. Put `data-sf-posted` on every line about delivery or shipping, only when it is true. `checkout.js` hides them while
  the cart holds only files.

## Customer accounts
Optional. While the owner has accounts on, `ctx.account` is `{ label, url }`: draw it as a link in the header, on phones too. It is absent when accounts are off or the
header menu already has the link. Pages are cached and the same for everybody, so never show a name or "Sign out" there.

`/account` works in every theme: the engine writes the forms and the theme's `page` function draws them. To style them, use the classes `form`, `frow`, `field`, `btn`, `btn--quiet`, `alert`,
`small`, `muted`, and `.sf-acc` around them all. A theme that wants its own page adds `account(ctx, data)`; print `data.bodyHtml` raw and give the page one `h1`, `data.title`.
A checkout script of your own can pass `contact` from the answer of `/api/checkout` to `createForm({ contacts: [contact] })`.

## Codes at the checkout
Both optional and absent in a store that uses no codes, so a theme without them keeps working: shoppers then have no field for a code.
- `CheckoutPageData.codes?: true`. Print an empty `<div data-sf-checkout-codes></div>` after the totals, only when it is true. `checkout.js` draws the
  field, what came off with a button to remove it, and "To pay". Its parts have the classes `.sf-ck__codebox`, `.sf-ck__codein`, `.sf-ck__codebtn` and
  `.sf-ck__sum`; the shared stylesheet makes them follow your `--sf-*` colours.
- `OrderPublicView.adjustments?: { label: string; amountMinor: number }[]`. On the confirmation and order pages, one line for each between the subtotal and
  the total. The amounts are negative. Without these lines, the subtotal and the total of such an order do not add up on your page.

## Gift cards
Optional too. A store that sells none has none of these.
- `ProductPageData.digital.giftCard?: true`. Say "Gift card" and that the code appears after the payment, instead of "Digital download".
- `OrderPublicView.giftCards?: { code: string | null; amountMinor: number; note: string | null }[]`. On the confirmation and order pages, show each code in plain text that is
  easy to select, with its amount, and `note` when there is one. **A theme without this hides from buyers what they paid for** (they still get it by email), so add it
  before you sell gift cards.
