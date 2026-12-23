# Update, back up and move

Run these commands in your store's folder unless a step says otherwise.

## Change something in the store

| You changed | Do this |
|---|---|
| Products, words, pictures, colours, settings | Nothing. The admin saves to the online store. The shop can take up to a minute to show it |
| A theme, `wrangler.jsonc` or a file in `worker/` | `pnpm go-live` |
| A secret | Nothing. `npx wrangler secret put NAME` is live at once |

`pnpm go-live` builds your store's files, runs new database changes and then uploads the code. When nothing needs an answer it asks nothing. To see a theme
change on your computer first, run `pnpm build:assets` and then `pnpm dev`.

## Get a newer Shopiflare

```bash
pnpm update-store
```

It takes a minute or two and changes only the copy on your computer. It gets the newest release, or the newest code while there is no release yet. Then it puts it in
your store, updates the database on this computer, checks that your store still builds with it, and shows what is new in the
[changelog](../CHANGELOG.md) since your last update. Do what that asks of a store.

It never touches `site/`, `worker/`, `wrangler.jsonc`, your secrets or anything online. Add-ons stay in place, and it says when one needs a newer file.

**Before it starts,** your store's folder must be saved in Git. It stops if something is not, because Git is how it can put everything back. If a step fails, it
does that by itself. You can run it as often as you like.

**Afterwards,** look at your store with `pnpm dev`. If it is good:

```bash
git add -A
git commit -m "Newer Shopiflare"
```

Make a [backup](#back-up), then put it online with `pnpm go-live`. If you publish from GitHub, a push does that.

**A store that has no `update-store` command yet** was made before 24 December 2026. Run this once in your store's folder, with `../shopiflare` as the path to
the Shopiflare folder you made it with. It adds the command, and the line that newer versions of pnpm need. In an older PowerShell, run the two parts one at a time.

```bash
git -C ../shopiflare pull && node ../shopiflare/packages/api/scripts/update-store.mjs ../shopiflare
```

**Go back**

| When | Do this |
|---|---|
| Before you commit | `git checkout HEAD -- .`, then `git clean -fd -- vendor public`, then `pnpm install` |
| After you commit | `git revert --no-edit HEAD`, then `pnpm install`, then `pnpm go-live` if it was online |
| The shop is broken right now | `npx wrangler rollback` puts the previous program online at once *(not tested here)*. Then do the row above |

After the very first update of an older store, use `npx pnpm@10.28.0 install` instead of `pnpm install` in this table. The script prints the right one.
Database changes only ever add, so the older program works with the newer database.

**Options:** `pnpm update-store ../shopiflare` takes a Shopiflare folder on your computer as it is. `--main` takes the newest code instead of the newest release. `--repo
<address>` takes a fork. `--no-check` keeps the update when a check fails, for somebody who wants to repair a theme by hand.

## Publish from GitHub

With this, every push to `main` updates the live store. The steps come from Cloudflare's documentation and *were not run for this guide*.

1. Run `pnpm go-live` once from your computer first. The database, addresses and lock come from there.
2. Put your store's folder in a **private** GitHub repo. Include `vendor/`, `public/` and `pnpm-lock.yaml`: the build needs them.
   Cloudflare does not build `public/` for you: run `pnpm build:assets` before you commit a theme change.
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
