# Troubleshooting

Find what you see, then read the cause and the fix. The messages in quotes are the ones the program really shows.

**Three places to look first**

- `https://your-domain/api/health` says `"ok":true` when the store and its database work.
- In the admin, **Settings > System status** and **Settings > Checkout and payments** show what is set and what is missing.
- `npx wrangler tail`, in your store's folder, shows errors as they happen. Press Ctrl+C to stop.

**Making a store**
[It fails at "Installing"](#new-store-fails-at-installing) ·
[Port 8787 is in use](#the-store-does-not-start-or-shows-another-site) ·
[Windows](#windows)

**Updating**
[`update-store` stops](#update-store-stops)

**Going online**
[Signing in to Cloudflare](#go-live-cannot-sign-in-to-cloudflare) ·
[More than one account](#more-than-one-account-available) ·
[R2](#cloudflare-asks-you-to-turn-on-r2-once) ·
[The domain](#the-domain-does-not-work)

**The admin**
[One step left](#one-step-left-the-lock-on-your-admin) ·
[Staff list](#this-email-is-not-on-the-staff-list) ·
[It keeps asking you to sign in](#the-sign-in-page-refuses-you-or-comes-back-every-time) ·
[Not found](#not-found-at-the-admins-address)

**Selling**
[Checkout not available](#checkout-is-not-available-yet) ·
[No order](#a-payment-in-stripe-but-no-order) ·
[Apple Pay and Google Pay](#apple-pay-or-google-pay-is-missing) ·
[A country or currency](#a-country-or-currency-does-not-work) ·
[Emails](#emails-do-not-arrive)

**Limits**
[The store stops answering](#the-store-worked-and-then-stopped)

## `new-store` fails at "Installing"

**You see** `This step failed: pnpm install`, with `@shopiflare/shared is not in the npm registry` or `The "pnpm" field in package.json is no longer read by pnpm`.

**Cause.** pnpm 11 and newer read some settings from another place, and the store does not say which pnpm it wants. Copies of Shopiflare from before 24 December
2026 have this problem.

**Fix.** Run `git pull` in the `shopiflare` folder, delete the half-made store folder, and run `pnpm new-store` again. For a store you already have,
[update it](updating.md#get-a-newer-shopiflare).

**Another cause:** no internet, or a company network that blocks downloads. The first install needs both npm and GitHub.

"already has files in it" means a folder with that name exists. Choose another with `--dir`.

## The store does not start, or shows another site

**You see** an error about an address in use, or a different site at http://localhost:8787.

**Cause.** Something else uses port 8787. Often it is the demo, or another store, still running in another window.

**Fix.** Press Ctrl+C in the other window. Or use another port: `pnpm dev --port 8788`, then open http://localhost:8788 and http://127.0.0.1:8788.

The store is at `localhost` and the admin is at `127.0.0.1`. They are different on purpose. If `localhost` shows the store and you wanted the admin, use the
other one.

A message such as "Unable to fetch the `Request.cf` object" is harmless. The store guesses a country instead.

## Windows

The scripts are written for Windows too, but **nobody has tested them there yet**. Reports are welcome.

- Cloudflare's Wrangler supports Windows 11, macOS 13.5 or newer, and Linux with glibc 2.35 or newer.
- "running scripts is disabled on this system": PowerShell blocks pnpm. Use the Command Prompt or Git Bash instead.
- `pnpm` not found right after installing it: close the terminal and open a new one.
- Keep the store out of OneDrive and similar folders. They lock files while they sync.

If it does not work, use [WSL](https://learn.microsoft.com/windows/wsl/install), which runs Linux inside Windows.

## `update-store` stops

| It says | Do this |
|---|---|
| "Some files are changed and not saved in Git" | Run the two lines it shows, then run it again |
| "Your store is not in Git yet" | The same, with `git init` first |
| Git asks who you are when you commit | Run `git config --global user.name "Your Name"` and `git config --global user.email you@example.com` once |
| "This step failed: pnpm typecheck" | A theme or file of your own does not fit the new version. Your store was put back. Show the message to whoever made the theme, or to your coding assistant |
| "is older than the one in your store" | You gave it a Shopiflare folder that is behind. Run `git pull` in that folder |
| "Could not reach" | No internet, or a network that blocks GitHub |

## `go-live` cannot sign in to Cloudflare

**You see** no browser window, or "You are not authenticated".

**Fix.** Run `npx wrangler login`. Copy the long address it prints into a browser **on the same computer**, because the answer comes back to `localhost:8976`.
Then run `pnpm go-live` again. If you are signed in to the wrong account, run `npx wrangler logout` first.

"This asks a few questions, so run it in a terminal" means it was started by another program. Open a terminal window and run it there.

## "More than one account available"

**Cause.** Your sign-in can see several Cloudflare accounts, and Wrangler does not know which one you mean. `pnpm go-live` asks and remembers. You see this message
with an older store, or when you run another Wrangler command first.

**Fix.** Get the newer version with [`pnpm update-store`](updating.md#get-a-newer-shopiflare), then run `pnpm go-live`. Or copy the right account ID from the
Cloudflare dashboard and add it near the top of `wrangler.jsonc`:

```jsonc
"account_id": "your account id",
```

## "Cloudflare asks you to turn on R2 once"

**Cause.** R2 has to be switched on, with a card or PayPal, before the first bucket.

**Fix.** In the dashboard: **Storage & databases > R2 > Overview**, and finish the checkout. The first 10 GB are free. Then run `pnpm go-live` again.

## The domain does not work

**You see** an error about the zone while going online, or the browser cannot find the site.

| Check | Fix |
|---|---|
| Is the domain **Active** under **Domains** in Cloudflare? | If it says "Pending Nameserver Update", wait up to 24 hours. Check that the two nameservers are copied exactly and that no others are listed |
| Was DNSSEC on at the company you bought it from? | Turn it off there. It can block the change until the old record expires |
| Is it in the same Cloudflare account you signed in to? | `npx wrangler whoami` shows the account |
| Did `go-live` finish a few minutes ago? | A new address needs a few minutes for its certificate |
| Does only `www` fail? | You said no to it in `go-live`. [Add `alsoAt`](getting-online.md#3-run-pnpm-go-live) |

Cloudflare's guide: [stuck in Pending](https://developers.cloudflare.com/dns/zone-setups/troubleshooting/pending-nameservers/).

## One step left: the lock on your admin

**You see** "One step left: the lock on your admin" and "Not set yet: `CF_ACCESS_AUD`".

**Cause.** The store is online, but it does not know your Access application yet.

**Fix.** Run `pnpm go-live` and follow [step 4](getting-online.md#4-lock-the-admin).

**"The admin cannot check who you are right now"** is a different page. The team name is wrong, or Cloudflare did not answer. Compare `CF_ACCESS_TEAM_DOMAIN` in
`wrangler.jsonc` with **Zero Trust > Settings**. It must look like `https://your-team.cloudflareaccess.com`. Correct it and run `pnpm go-live`.

## This email is not on the staff list

**You see** "You are signed in as ... and this store's staff list does not have that address."

**Cause.** Cloudflare let you in, but the store knows you by another address. The first owner is the address you typed in `pnpm new-store`.

**Fix.** Sign out at `https://admin.your-domain/cdn-cgi/access/logout`, then sign in with the right address. You may need
[One-time PIN](getting-online.md#4-lock-the-admin) for an address that is not your Cloudflare account.

If you typed the wrong address when you made the store, add yourself as an owner. Use lower case:

```bash
npx wrangler d1 execute DB --remote --command "INSERT INTO staff (brand_id, email, role) VALUES (1, 'you@example.com', 'owner')"
```

## The sign-in page refuses you, or comes back every time

**You see** Cloudflare's own page saying you do not have access, no email with a code, or "Sign in to open the admin" after you signed in.

| What happens | Cause and fix |
|---|---|
| Cloudflare says no | The address is not in the policy. Add it in the Access application |
| No code arrives | Cloudflare sends nothing to an address the policy does not allow, and does not say so. Check the policy, then the spam folder |
| Only "Cloudflare" is offered and it refuses | A new team lets in only members of your Cloudflare account. Add [One-time PIN](getting-online.md#4-lock-the-admin) |
| "Sign in to open the admin" | `CF_ACCESS_AUD` belongs to another application, or the application was made again and has a new tag. Copy the tag into `wrangler.jsonc` and run `pnpm go-live` |
| The same, and no Cloudflare page came first | The application does not cover this exact address. It must be `admin.your-domain`, with no path |
| It goes round and round | Try a private window. If that works, delete the cookies of the admin's address and of `cloudflareaccess.com` |

If the shop itself asks customers to sign in, the application covers the wrong address. Change it to the admin's.

## "Not found" at the admin's address

**Cause.** `ADMIN_HOSTNAME` is not the address you opened. The store does not say that an admin exists anywhere else.

**Fix.** Look at `ADMIN_HOSTNAME` in `wrangler.jsonc`, and open exactly that.

## Checkout is not available yet

**You see** "Checkout is not available yet. Please try again later" on the checkout page.

**Cause.** `STRIPE_PUBLISHABLE_KEY` or `STRIPE_SECRET_KEY` is missing.

**Fix.** [Step 6](getting-online.md#6-connect-stripe-with-test-keys). The publishable key needs `pnpm go-live` after you put it in the file.

Other messages at checkout:

| Message | Cause |
|---|---|
| "We could not reach our payment provider" | Stripe refused. `npx wrangler tail` shows its reason after "Stripe rejected the session". Often the key is wrong or was deleted |
| "The payment form could not be loaded" or "We could not load the secure payment form" | The visitor's browser or a content blocker stops `js.stripe.com`. Or the publishable and secret keys are from different accounts or modes |
| "The store is not taking orders at the moment" | No country is chosen under **Settings > Markets and currencies** |
| "One or more items in your cart are no longer available" | The product is a draft or sold out |

## A payment in Stripe, but no order

**Cause.** Stripe's message did not reach the store, or the store refused it. In Stripe open **Workbench > Webhooks**, your endpoint, **Event deliveries**,
and look at the answer.

| Answer | Fix |
|---|---|
| Nothing was sent | `checkout.session.completed` is not chosen, or the webhook is in the other mode (test or live) |
| 400, `invalid_signature`, reason `signature_mismatch` | The secret belongs to another webhook. Test and live each have their own. Reveal it again and run `npx wrangler secret put STRIPE_WEBHOOK_SECRET` |
| 400, reason `timestamp_out_of_tolerance` | The message was more than five minutes old. Press **Resend** |
| 500, `webhook_not_configured` | `STRIPE_WEBHOOK_SECRET` is not set |
| 302, 403 or a sign-in page | The URL is the admin's address, or Access covers the shop. Use `https://your-domain/api/stripe/webhook` |
| 400, `invalid_event`, or 200 with `ignored` | The payload format is Thin, or it is an event the store does not use. Make a new destination with **Snapshot** and the seven events |

**After the fix, press Resend on the failed event.** The order is then made as if it had arrived the first time. Sending one twice does no harm. Stripe also
tries again by itself, for up to three days with live keys.

An order marked **Needs review** did arrive. The order page says why.

## Apple Pay or Google Pay is missing

**Causes, most likely first**

1. The address is not registered. Add it on Stripe's [Payment method domains page](https://dashboard.stripe.com/settings/payment_method_domains), and `www` separately.
2. The device has no wallet or no card in it. Apple Pay needs an Apple device or a browser that supports it.
3. The wallet is turned off in Stripe's payment method settings.

Cards work without any of this.

## A country or currency does not work

**You see** a country that checkout does not offer, "We cannot take payment in ... right now", or "cannot be priced in ...".

**Cause.** A new store sells to the United States in US dollars only.

**Fix**

1. **Settings > Markets and currencies**, "Countries you sell to": add the country, and save.
2. On the same page, add the currency, its exchange rate and the countries that should see it.
3. **Apply the rate.** Saving a rate does not change prices until you do, and a product without a price in a currency cannot be bought in it.
4. Open the shop with `?currency=GBP` at the end of the address to look at another currency.

A new currency can take up to a minute to show.

## Emails do not arrive

| You see | Cause and fix |
|---|---|
| "Email sending is not set up yet" under **Settings > Emails** | `RESEND_API_KEY` or `EMAIL_FROM` is missing. [Step 8](getting-online.md#8-turn-on-emails) |
| It fails for everybody but you | The domain is not verified in Resend, or `EMAIL_FROM` uses another domain. Before that, Resend sends only to your own address |
| Older orders never got one | Orders from before email was set up are not sent later. Use **Resend confirmation** on the order |
| It is late | Resend's 100 a day are used up. It goes out after midnight UTC |
| It says sent, but is not there | Look in spam. Resend's own log shows whether it was delivered. A DMARC record helps |
| No email when you ship or refund | Those are not sent yet. Only the confirmation is |

## The store worked and then stopped

**You see** Cloudflare's "Error 1027", or every page shows an error until a certain hour.

**Cause.** A daily limit of the free plan. Error 1027 is 100,000 requests. If the log talks about D1's daily limits, it is rows read or written in the database.

**Fix.** It starts again at midnight UTC. To start at once, move to the [Workers Paid plan](https://developers.cloudflare.com/workers/platform/pricing/),
which costs at least $5 a month. Then find out why under your Worker's **Metrics**: many visitors, or a bot.

**"Error 1102"** means one page took too much processing time. If it happens now and then, reload. If it is often, the paid plan allows far more.

**"Too many API requests by single Worker invocation"** in the log is a fault in the engine or in an add-on, not in your traffic. Please report it.

## Still stuck?

[Open an issue](https://github.com/blockpattern/shopiflare/issues) and say what you did, what you expected and what happened. Add the exact message. **Never
post a key, a customer's details or an order.**
