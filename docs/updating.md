# Update, back up and move

Run these commands in your store's folder unless a step says otherwise.

## Change something in the store

| You changed | Do this |
|---|---|
| Products, words, pictures, colours, settings | Nothing. The admin saves to the online store. The shop can take up to a minute to show it |
| A theme file in `site/themes` | `pnpm build:assets`, then `pnpm go-live` |
| `wrangler.jsonc` or a file in `worker/` | `pnpm go-live` |
| A secret | Nothing. `npx wrangler secret put NAME` is live at once |

`pnpm go-live` runs new database changes and then uploads the code. It does not rebuild `public/`, so do not forget `pnpm build:assets` after a theme
change. When nothing needs an answer it asks nothing.

## Get a newer Shopiflare

There is no single command for this yet. It takes about five minutes.

1. Read [CHANGELOG.md](../CHANGELOG.md). It says when a store must do something extra.
2. Make a backup (see below).
3. In the **`shopiflare` folder**, get the new version and pack it into your store. Change the last part to the full path of your store's folder:
   ```bash
   git pull
   pnpm install
   pnpm --filter "./packages/*" exec pnpm pack --pack-destination /full/path/to/my-shop/vendor
   ```
4. If the version number in the file names changed, delete the old three files from `vendor/` and correct the names in your store's `package.json`. They
   are there four times: three under `dependencies` and one under `overrides`.
5. In **your store's folder**, install it and try it on your computer:
   ```bash
   pnpm install
   pnpm build:assets
   pnpm db:local
   pnpm dev
   ```
6. Put it online:
   ```bash
   pnpm go-live
   ```

**Go back.** `npx wrangler rollback` puts the previous version of the program online *(not tested here)*. Database changes only ever add, so the older
program works with the newer database. Then put the old files back in `vendor/`. With Git, that is one checkout.

A store made with `pnpm new-store` before December 24, 2026 needs one more line in its `package.json`, or a newer pnpm cannot install it:
`"packageManager": "pnpm@10.28.0",`

## Publish from GitHub

With this, every push to `main` updates the live store. The steps come from Cloudflare's documentation and *were not run for this guide*.

1. Run `pnpm go-live` once from your computer first. The database, addresses and lock come from there.
2. Put your store's folder in a **private** GitHub repo. Include `vendor/`, `public/` and `pnpm-lock.yaml`: the build needs them.
3. In Cloudflare: **Workers & Pages**, your store, **Settings > Builds > Connect**. Choose the repo and the branch `main`.
4. Leave the build command empty. Set the deploy command to:
   ```
   npx wrangler d1 migrations apply DB --remote && npx wrangler deploy
   ```
5. **Give the build permission to change the database.** The token Cloudflare makes for builds cannot edit D1, so the first half of that command fails.
   Under [API tokens](https://dash.cloudflare.com/profile/api-tokens), edit the build token and add **Account > D1 > Edit**.
6. Turn off builds for other branches: under **Settings > Build > Branch control**, clear **Enable Preview Builds**.

The Worker's name in Cloudflare must be the same as `name` in `wrangler.jsonc`. Your web addresses stay connected. Secrets stay where they are.

The free plan has 3,000 build minutes a month. Cloudflare's pages: [builds](https://developers.cloudflare.com/workers/ci-cd/builds/),
[build settings](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/).

Do not mix the two ways without care. If you run `pnpm go-live` from an old copy of the folder, it puts the old code back. `git pull` first.

## Back up

There are three kinds. They cover different accidents.

<!-- CHECK: restore a backup -->
**1. From the admin.** Under **Settings > Backups**, make a backup with one click. To go back, choose which parts to bring back. You see what will change
first, and can undo it afterwards. Use this when an import or an edit went wrong.

**2. Time Travel.** Cloudflare keeps the last 7 days of the database, or 30 on the paid plan, at no cost. Use this when everything is wrong.

```bash
npx wrangler d1 time-travel restore <database name> --timestamp=2026-12-24T09:00:00Z
```

**It replaces the whole database.** Orders and customers that arrived after that time are gone from the store, although the payments stay in Stripe. Export
first. It prints a bookmark that undoes the restore.
([Cloudflare's guide](https://developers.cloudflare.com/d1/reference/time-travel/))

**3. A copy on your own disk.** Use this once a month, and before you move.

```bash
npx wrangler d1 export DB --remote --output my-shop.sql
```

**None of these hold your pictures or the files you sell.** Those are in the R2 bucket. Keep the originals. A backup holds customers' names and addresses, so store it somewhere
private and delete old copies.

After you go back in time, look at Stripe for payments made since then. In Stripe's Dashboard you can press **Resend** on an event up to 15 days old, and
the store makes the missing order.

## Move

**To another web address.** The admin does not offer this, because links in emails and search engines point to the old one. By hand:

1. Put the new domain on Cloudflare ([step 1](getting-online.md#1-put-your-domain-on-cloudflare)).
2. In `package.json` change `domain` under `shopiflare`. To keep the old address working, add it to `alsoAt`.
3. In `wrangler.jsonc` change `ADMIN_HOSTNAME`.
4. In Zero Trust, change the address in the Access application.
5. Run `pnpm go-live`, then tell the database:
   ```bash
   npx wrangler d1 execute DB --remote --command "UPDATE brands SET domain = 'newshop.com' WHERE id = 1"
   ```
6. In Stripe, change the webhook's address and register the new domain for Apple Pay and Google Pay.

*(Put together from the code. Not tested on a live store.)*

**Away from Shopiflare.** The JSON file from **Settings > Backups** has every table, and orders and sign-ups can be exported as CSV. The SQL file above opens
in any SQLite program. Pictures can be downloaded from the bucket.
