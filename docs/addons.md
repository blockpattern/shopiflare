# Add-ons

An add-on is a package a store installs beside the engine. It can add to the **admin**, to the places a theme offers on **public pages**, keep tables of
its own, hear about orders and sign-ups, work once an hour, and send email through the store's own account. It cannot change prices, checkout or payments,
or anybody else's tables. A page is complete without its add-ons: one that fails is left out, and removing one never breaks the store.

## For a store owner
```bash
pnpm addon add ~/Downloads/shopiflare-addon-name-1.0.0.tgz
pnpm addon list
pnpm addon remove name
```
`add` copies the file into `vendor/`, writes `worker/addons.ts`, installs it and builds the admin files. Look at it with `pnpm dev`, then put it online with
`pnpm go-live` or your usual push. Installed add-ons are under **Settings > Add-ons**. A newer file replaces the older one.

## For somebody writing one
```
package.json        "name", "version", "shopiflare": { "addon": "<id>" }, peerDependencies on @shopiflare/api
src/index.ts        export const addon: Addon = { id, name, version, description, routes, endpoint, page }
admin/index.js      export async function mount(host, kit) { ... }      only with page: true
admin/css-src/*.css joined into addon.css
```
The contract, with a comment on every part, is `packages/api/src/addon.ts`. In short:

- **`routes`**: admin API calls under `/api/admin/addons/<id>/`. The engine has already checked the sign-in, the staff list and cross-site requests.
  `role: "owner"` keeps staff out.
- **`endpoint`**: one address on the admin hostname, such as `/mcp`, for a tool that is not the admin. The same sign-in applies.
- **`page`**: a page in the admin. `kit` holds what it may use: `api`, `h`, `ui`, `uploadFile` and so on (`admin/public/js/screens/addons.js`). Plain
  JavaScript modules, no build step. Files are served from `/_admin/addons/<id>/` **without a sign-in**, so nothing secret may be in them.
- **`tables`**: its own tables, `addon_<id>_*`. The engine makes them the first time they are needed; there is nothing for the owner to run. Only new tables,
  indexes and columns, each table with a `brand_id`, and no reference to the store's tables. Removing the add-on keeps its data. They are in the owner's backup.
  `tables.restore` names the ones whose missing rows may be added when the owner restores a backup. Leave out queues, "sent" marks and tokens: old rows would do their
  work again. The rows can come from an uploaded file, so treat them as input.
- **`events`**: order paid, shipped, delivered, cancelled, refunded, and subscriber added. Read from the store's own order history afterwards, so an add-on
  can never delay or break an order. It may be told twice; a unique key on the order makes that harmless. After six failures in a row an event is passed over, and
  Settings > Add-ons shows why.
- **`signup`**: told about every accepted sign-up, also for an address that is on the list already, and may replace the thanks the shopper reads with a
  `message`. The message is the same for everybody. `allow()` counts the visitor who sent the form, together with those on the add-on's own addresses.
- **`hourly`**: a turn at 47 minutes past, with a share of the free plan's limits (`calls`). `pnpm addon add` adds that run to `wrangler.jsonc`.
- **`places`**: safe HTML under the product title, under the add to cart button, after the product's sections, on product cards, at checkout and on the
  thank-you page, plus its own files from the package's `public/` folder (served from `/s/addons/<id>/`). Pages are kept for up to a minute: put
  `bumpVersionStatement` in the batch that changes what they show.
- **`visit`**: public addresses under `/x/<id>/`. `page()` answers in the store's own look, `allow()` limits how often somebody may try,
  `sendSoon()` sends what was just queued without waiting for the hour.
- **`emails`**: queue with `queueAddonEmail`; the add-on writes the text when it is sent, one for each person by `id`. The engine keeps a daily limit (70 to start
  with, which leaves room for order confirmations on the email provider's free plan), adds the one-click unsubscribe headers, and leaves out everybody who unsubscribed. One list for every add-on.
  One exception, `queueAddonEmail({ ..., consent: true })`: an email that only asks somebody to confirm, which also reaches a person who unsubscribed. They stay
  on the list until they say yes; the add-on limits how often it asks and stops when the answer is another unsubscribe. An add-on gets a quarter of the daily limit for these, and one that
  waited a day is dropped (`addonEmailKey` finds it, to ask later).
  What still waits a day after its add-on was removed is not sent.
  `sendAddonEmailNow` sends one at once, for "send a test to me".
- **Stock**: `in_stock` on a variant is the one answer to "can it be bought", also when the owner counts. It is set in the same transaction as every change of
  the count, and `content_version` goes up when a variant sells out or comes back, so what looked at `in_stock` before keeps working.
- Read through the services `@shopiflare/api/addon` exports. If one you need is missing, ask for it to be added: do not reach past that file.
- The free-tier limits hold for add-ons too: 10 ms of processing and 50 database queries for one request. Do heavy work in the browser.

The engine refuses to start with an add-on that uses an address outside its own (`checkAddons`). Only add to the contract, never change it: stores update the
engine and their add-ons at different times.
