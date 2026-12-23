# Configuration

Every setting a store reads that is not in the admin. Most stores need the first eight rows.

There are three kinds:

- **Variable.** Not secret. In `wrangler.jsonc` under `"vars"`. Run `pnpm go-live` after a change. A variable you add in Cloudflare's dashboard is removed by the next
  deploy, so keep them in the file.
- **Secret.** Set with `npx wrangler secret put NAME`, in your store's folder. It is live at once. Never put one in a file that Git keeps.
- **Binding.** Connects the program to a database or bucket. In `wrangler.jsonc`.

## Variables and secrets

| Name | Kind | Needed | What for |
|---|---|---|---|
| `BRAND_ID` | Variable | Yes | Always `"1"`. `new-store` sets it |
| `ADMIN_HOSTNAME` | Variable | Yes | The one address the admin answers on, such as `admin.myshop.com`. Empty: there is no admin. `go-live` sets it |
| `CF_ACCESS_TEAM_DOMAIN` | Variable | For the admin | `https://your-team.cloudflareaccess.com`, with no slash at the end. `go-live` sets it |
| `CF_ACCESS_AUD` | Variable | For the admin | The AUD tag of the Access application. `go-live` sets it |
| `STRIPE_PUBLISHABLE_KEY` | Variable | To take payments | `pk_test_...` or `pk_live_...`. Public. Without it checkout shows no card form |
| `STRIPE_SECRET_KEY` | **Secret** | To take payments | `sk_...` or `rk_...`. Starts payments and refunds |
| `STRIPE_WEBHOOK_SECRET` | **Secret** | To take payments | `whsec_...`. Proves that a message is from Stripe. **Without it, people can pay but no order is made** |
| `EMAIL_FROM` | Variable | To send email | `My Shop <orders@mail.myshop.com>`. The domain must be verified in Resend. `go-live` asks for it when the Resend key is there |
| `RESEND_API_KEY` | **Secret** | To send email | `re_...`. Permission to send is enough |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | **Secret** | For Google Shopping | The whole key file of a Google service account. See [merchant-center.md](merchant-center.md) |
| `MEDIA_BASE_URL` | Variable | No | Serves pictures from an address of the bucket itself. Leave it out unless you know why. **It makes everything in `MEDIA` public**, so you then need `FILES` too |

All three Stripe values must be from the same mode: all test, or all live.

The engine makes two kinds of call to Stripe: it creates Checkout Sessions and it creates refunds. A restricted key (`rk_...`) with only those permissions has
not been tested.

## Bindings

| Name | Kind | Needed | What for |
|---|---|---|---|
| `DB` | D1 database | Yes | All data |
| `ASSETS` | Static files | Yes | `public/`: the design's files and the admin app |
| `MEDIA` | R2 bucket | Yes, for pictures | Pictures and video. Also the files you sell and backups, at addresses the store never serves |
| `FILES` | R2 bucket | Only with `MEDIA_BASE_URL` | A second, private bucket for the files you sell and backups |

`new-store` writes the first three. To add `FILES`:

```bash
npx wrangler r2 bucket create my-shop-files
```

```jsonc
"r2_buckets": [
  { "binding": "MEDIA", "bucket_name": "my-shop" },
  { "binding": "FILES", "bucket_name": "my-shop-files" }
]
```

## Other parts of `wrangler.jsonc`

| Setting | Leave it as | Why |
|---|---|---|
| `workers_dev`, `preview_urls` | `false` | The store answers only on your own addresses |
| `triggers.crons` | `["17,47 * * * *"]` | Twice an hour: waiting emails and Google Shopping, then add-ons |
| `run_worker_first` | As written | Theme and admin files are served without starting the program, which is free |
| `database_id` | What `go-live` wrote | Your online database |
| `preview_database_id` | `"local"` | The database on your computer |
| `observability.enabled` | `true` | Keeps logs you can read in the dashboard |
| `compatibility_date` | As written | Change it only when the changelog says so |

`account_id` is there only if your Cloudflare sign-in can open several accounts. `go-live` asks which one and writes it.

## `package.json`

| Setting | What for |
|---|---|
| `shopiflare.domain` | Your store's address. `go-live` sets it. It is here and not in `wrangler.jsonc`, so that `pnpm dev` still answers on `localhost` |
| `shopiflare.alsoAt` | More addresses for the same store, such as `["www.myshop.com"]`. `go-live` asks about `www` |
| `shopiflare.addons` | Written by `pnpm addon` |
| `shopiflare.engine` | Which Shopiflare the store has. Written by `pnpm update-store` |
| `packageManager` | The version of pnpm the store is installed with |

## On your computer

`.dev.vars` holds settings for `pnpm dev` only. Git ignores it.

| Name | Value | What for |
|---|---|---|
| `ENVIRONMENT` | `development` | Allows the next line. **Never set it online: it turns the admin's lock off** |
| `DEV_ADMIN_EMAIL` | Your address | You are signed in as this person. It must be on the staff list |
| `ADMIN_HOSTNAME` | `127.0.0.1` | The admin's address on your computer |

You can put Stripe **test** keys here to see the payment form. A payment cannot be completed on your computer, because Stripe sends the buyer back to an
`https://` address. Use the online store for test orders.

## Settings in the admin

Everything else is in the admin: name and contact details, countries, currencies, tax wording, download limits, email texts, staff. Press Ctrl+K or Cmd+K and type what
you are looking for.
