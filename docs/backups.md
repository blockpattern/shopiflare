# Backups and restoring

Two ways back:

| What happened | Use |
|---|---|
| Products, prices, pages, menus or settings went wrong. Orders should stay as they are | **Settings > Backups** in the admin |
| The database itself is broken, a few minutes or days ago it was fine | **Time Travel** at Cloudflare (below) |

## In the admin

**Back up now** makes one backup of the database. With a private R2 bucket it is kept there and can be downloaded, restored or deleted from the list. Without
one it is a file that downloads. **Every week** makes one by itself (off until you turn it on) and keeps the last few. It needs the store's hourly cron, which new
stores have. It is made in parts, one each hour, and shows as "In progress" until it is done. After three failures, or a day without getting further, it starts again.

**What is in it:** products, prices, design, pages, menus, settings, orders, customers' messages and sign-ups, staff and the activity log, and the tables of add-ons.
**What is not:** pictures, videos and files you sell. They stay in R2. So are secrets, which are in Cloudflare. A restore names the pictures that are gone.

A backup holds customers' names and addresses. Only an owner can make, see or restore one. They are kept in the `FILES` bucket, or in `MEDIA` when that has no
public address, under `backups/`, which the store never serves.

### Restoring

1. Choose **Restore** at a backup, or **Restore from a file**. The backup is read and compared with the store. Nothing changes yet.
2. Choose what to bring back. Each group says what will change.
3. Type the store's name. A backup of the store as it is now is made first, when there is a bucket for it.
4. The store changes in one go. **Undo this restore** is on the Backups page for 30 days, or until the next restore.

| Group | What happens |
|---|---|
| Products and prices | As it was. Products added since are archived, not deleted: orders can point at them. A newer variant is removed, or sold out if it was ordered. **Stock counts stay as they are now.** Discount codes come back as they were, but one that is off now stays off, and how often each was used stays |
| Design, pages and menus | As it was. Pages added since are unpublished |
| Settings | As it was: store details, currencies, countries, tax, checkout and download limits, email texts. Currencies added since are switched off |
| Orders and customers | Only what is missing is added. Orders, refunds, messages and sign-ups that are there are never changed. An order whose number is taken gets the next free one, and a note with its old number. A gift card that is missing comes back with what was on it |

Never brought back: the stock counts you have now (a variant that was deleted does come back with its count), staff, the store's web address and order prefix, the Google connection, the activity log, files you sell, and what add-ons keep, unless the
add-on says it is safe. A digital product that was deleted comes back as a draft, because its files are gone. No emails are sent for orders that come back.
Messages and sign-ups you deleted since the backup do come back with that group. Unsubscribed people stay unsubscribed.

**Good to know**
- The checkout stays open. The change is one database transaction, so a shopper sees the old price or the new one, never something in between. A payment that was
  already started keeps its price.
- A closed tab or a lost connection does no harm. Before the change nothing has happened, and the page offers to go on. The change itself happens completely or not at all.
- **Orders that come back bring their money with them.** What such an order paid with a gift card that you still have comes off that card again, and its discount code counts as
  used. When less is left on the card, the card goes to zero and the order is marked for review.
- **Stock is not touched by them.** The counts stay, and the result lists what was sold on those orders: count those again. Cancelling such an order puts nothing back by itself.
- An order that is there and of which the backup knows more (a refund, a parcel) is named and not changed. Check it before you send or refund.
- A product that becomes a digital one is no longer counted.
- Undo goes back to the moment before the restore for the groups that were restored. Edits made there since are lost. Orders that came back are taken out again, except
  the ones that were worked on since. A gift card that came back stays when it was used since, or is in use at a checkout. Discount codes you switched off since stay off.
- Cloudflare's free plan allows 100,000 written rows a day. A changed row counts about one, a new row one more for each index. The page warns when a restore comes close.
  Putting every price right in a store with 3,000 variants and 15,000 prices, a third of them deleted, took about 33,000 (measured on local D1).
- A backup from an older version works: what it does not know stays as it is. One from a newer version is refused: update first.
- A file is checked like anything typed in the admin: HTML is cleaned, bad links and records are left out. A file that this store made, that is unchanged and still in
  its bucket, is brought back as it is.

## Time Travel: "I broke everything a minute ago"

D1 keeps the history of every minute, always on and at no cost: **7 days on Workers Free, 30 days on Workers Paid**
([Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/), [limits](https://developers.cloudflare.com/d1/platform/limits/), read 2026-12-24). In
your store's folder:

```
npx wrangler d1 time-travel info <database name>                                     # where you are now: note the bookmark
npx wrangler d1 time-travel info <database name> --timestamp="2026-12-24T09:30:00+11:00"   # is that moment there?
npx wrangler d1 time-travel restore <database name> --timestamp="2026-12-24T09:30:00+11:00"
```

A timestamp is Unix seconds or a date like the one above, with its time zone. The restore asks first, and prints the bookmark of the state it replaced. To undo it:
`npx wrangler d1 time-travel restore <database name> --bookmark=<that bookmark>`.

**It takes the whole database back, orders too.** Orders, refunds and messages since that moment disappear from the store, while the payments stay in Stripe. Anything
running at that moment is cut off. So:

1. If the admin still works, make a backup first (**Back up now**) and download it.
2. Go back in time.
3. In the admin, restore that backup and choose only **Orders and customers**. The missing orders come back, with what they took from gift cards. Then count the stock it
   names, and look at the orders it says are different: refunds and parcels since that moment are only in Stripe and with your courier.

Without such a backup, find the payments in the Stripe Dashboard. Stripe can send the events of the last days again (docs/verify.md, "Runbook").

## How it works

`services/backup-store.ts` makes backups, `services/restore.ts` is the steps, `restore-sql.ts` the statements, `restore-clean.ts` the checks on files, and
`restore-tables.ts` says what happens to each table.

- **A backup** is a manifest and parts of about 120 KB: `backups/<id>/manifest.json`, `p00000.json`, ... As a file: the manifest on the first line, one part on each line
  after it. The manifest has the format, schema (the newest migration's number), engine version, store, rows of each table and the SHA-256 of each part. The database
  makes the JSON, so the Worker only passes it on.
- **A restore** puts the parts in `restore_chunks` (migration 0029), a JSON array for each part, and SQLite unpacks them in the final batch. That batch also copies the
  tables it changes into `restore_chunks`: that copy is what Undo uses, so it is exactly what was replaced. `restore_jobs` keeps one restore at a time.
- Names of tables and columns come from the database's own schema, never from a file. The brand is always this store's.
- What was prepared and left alone is cleared after two days, the copy for Undo after 30.
- Copies made by earlier versions (one JSON file of tables, or pages in R2) are turned into parts by the browser, and work.

### A new table

TypeScript and `test/restore.test.ts` stop until a table in `BACKUP_TABLES` is also in `RESTORE` (`restore-tables.ts`), in writing order, parents first:

```ts
// As it was. Two rows can have traded slugs; newer rows are hidden; a counter stays as it is now.
gifts: [exact("products", { unique: ["slug"], keep: ["times_used"], later: { set: "active = 0" } })],
// Goes with something else: its parent must exist, and a newer row goes only when its parent is in the backup.
gift_lines: [exact("products", { later: "delete", within: { col: "gift_id", table: "gifts" }, parents: [{ col: "gift_id", table: "gifts" }] })],
// Money, orders, anything a customer did: only missing rows are added, a child only with its parent.
gift_payments: [add("orders", { parent: { col: "order_id", table: "orders" } })],
// Not brought back.
gift_holds: { never: "payments that were open at that moment" },
```

- A **column** that must stay as it is now goes in `keep` (a stock count, a number of uses). What follows from it can be put right in `after`, and
  `merge` decides a column from both values (a code that is off stays off).
- A balance: `add`, with its entries as a child, so a card that exists keeps both. `staysIf` keeps it when a restore is undone and it was used since.
- Sessions, codes, tokens, queues, "sent" marks and anything about who may sign in: `never`.
- HTML, links, picture keys, JSON or amounts: add a rule to `restore-clean.ts`, the same as the admin's own when somebody saves it. The test asks for it.
- A new `settings.*` content block goes in `SETTINGS_BLOCKS`, or in `SKIPPED_BLOCKS` with the reason. A new column of `brands` goes in one of the `BRAND_` lists.
- Raise `SCHEMA_VERSION` with every migration.

An add-on lists the tables that may be added back in `tables.restore` (docs/addons.md).
