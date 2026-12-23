# Getting your store online

From a store on your computer to a shop that takes real money. Written for somebody who has never used Cloudflare.

Dashboard names were checked against each company's own documentation on 24 December 2026. They change. If a button has another name, follow the link in
that step.

**What was tested for this guide.** Making a store, running it, and every question `pnpm go-live` asks were run on Linux. Cloudflare's side was played by a
stand-in, because the test had no account. Lines marked *(not tested here)* come from the companies' documentation.

## Before you start

| Step | Your time | Waiting | Cost |
|---|---|---|---|
| [1. Domain on Cloudflare](#1-put-your-domain-on-cloudflare) | 15 minutes | Up to 24 hours | The domain |
| [2. Turn on R2 and Zero Trust](#2-turn-on-the-two-services-that-ask-for-a-card) | 5 minutes | | Free amounts, card on file |
| [3. Run `pnpm go-live`](#3-run-pnpm-go-live) | 10 minutes | A few minutes | Free |
| [4. Lock the admin](#4-lock-the-admin) | 10 minutes | | Free for 50 people |
| [5. Open the admin](#5-open-the-admin) | 2 minutes | | |
| [6. Connect Stripe](#6-connect-stripe-with-test-keys) | 15 minutes | | Free to set up |
| [7. A test order](#7-place-a-test-order) | 5 minutes | | Nothing is charged |
| [8. Emails](#8-turn-on-emails) | 10 minutes | 15 minutes, at worst 3 days | Free to 100 a day |
| [9. Go live](#9-take-real-orders) | 30 minutes | Stripe's checks | Stripe's fee on each sale |

The times are estimates, not measurements.

You need a store on your computer first. If you do not have one, follow [Try it on your computer](../README.md#try-it-on-your-computer).

**All commands here run in your store's folder**, the one with `wrangler.jsonc` in it, not in the `shopiflare` folder. If you are not sure where you are,
run `pnpm go-live`: in the wrong folder it stops without changing anything.

**Keep secrets out of files and chats.** Keys that start `sk_`, `rk_`, `whsec_` or `re_` are passwords. This guide always sends them straight to
Cloudflare.

## 1. Put your domain on Cloudflare

Your domain can stay with the company you bought it from. Only its DNS, the part that says where the name points, moves to Cloudflare.

1. Make a [Cloudflare account](https://dash.cloudflare.com/sign-up) and confirm your email address. Turn on two-factor sign-in: this account will control
   your shop. **Use the same email address you gave `pnpm new-store`.** It saves work in step 4.
2. In the dashboard open **Domains** and choose **Onboard a domain**. Type the name without `www`, such as `myshop.com`, and choose the **Free** plan.
3. Look through the DNS records Cloudflare found. **If you use email at this domain, check that its MX and TXT records are all there.** A missing one
   stops your mail.
4. If the domain has DNSSEC turned on at the company you bought it from, turn that off there first. If you do not, the domain can stop working.
5. Cloudflare shows two nameservers. At the company you bought the domain from, replace the nameservers with those two, copied exactly.

**Check it worked.** Cloudflare sends an email, and the domain says **Active** under **Domains**. Allow up to 24 hours. Do not go on until it is active.

**Undo.** Put the old nameservers back.

**An old website on the same address?** It stops being visible at that address in step 3. To keep it, give the shop a name of its own, such as
`shop.myshop.com`.

Cloudflare's guide: [Set up a domain](https://developers.cloudflare.com/dns/zone-setups/full-setup/setup/).

## 2. Turn on the two services that ask for a card

Both have a free amount and both ask for a card or PayPal before you can use it. You could do this when `go-live` asks, but now is easier.

1. **R2** keeps your pictures and the files you sell. Open **Storage & databases > R2 > Overview** and finish the checkout. The first 10 GB are free. More than that is
   charged to your card. ([Cloudflare's guide](https://developers.cloudflare.com/r2/get-started/))
2. **Zero Trust** is the lock on your admin. Open **Zero Trust**, choose a team name and the **Free** plan. The team name becomes part of an address
   (`your-team.cloudflareaccess.com`), so keep it short. Write it down. ([Cloudflare's guide](https://developers.cloudflare.com/cloudflare-one/setup/))

**Check it worked.** The R2 page offers **Create bucket**, and Zero Trust opens without asking for a plan. You do not need to create a bucket.

**Undo.** Neither is charged while it is empty. You can cancel both in the dashboard's billing pages.

## 3. Run `pnpm go-live`

If your store is running, press Ctrl+C in its window. Then:

```bash
pnpm go-live
```

It has six parts and says which one it is in. It never deletes anything. If it stops, fix what it says and run it again: it looks at what is there and
carries on.

It begins by building your store's files. If your design has a mistake it stops there, before anything online has changed.

**1 of 6, your Cloudflare account.** A browser window opens. Sign in and allow Wrangler, which is Cloudflare's command line program. You may see an
advertisement for another Cloudflare tool called `cf`. You do not need it. If your sign-in can open several accounts, it lists them and
asks which one is for this store.

**2 of 6, your web address.**

```
  Your store's address, for example myshop.com or shop.myshop.com: myshop.com
  Your store will be at https://myshop.com and your admin at https://admin.myshop.com
  Is that right, and is the domain on your Cloudflare account? (y/n):
```

Take care here. The admin cannot change this address afterwards. Answer `n` if it is wrong, and no address is saved.

For a plain domain it also asks `Should www.myshop.com open your store as well?` Answer `y`: many people type it.

**3 of 6, database and picture storage.** It makes both, then asks:

```
  Take what you made on this computer with you (12 products, 4 pages, 30 picture files, and your settings)? (y/n): y
  Tables made, and everything you made on this computer is in.
```

Answer `y` to bring your work. Test orders and visits on your computer stay behind. Answer `n` to start with an empty store. **It asks only once**, while the
online store is empty. After that the two are separate, and you make changes in the online admin.

**4 of 6, a lock on your admin.** This is step 4 below. Leave the terminal open and do that now. Or answer `n`: the store goes online with its admin closed to
everybody, and you run `pnpm go-live` again when you are ready.

**5 of 6, going online.** The code is uploaded and connected to both addresses. If Wrangler says a DNS record is in the way and asks whether to point it to your store,
answer yes only if nothing you need is at that address.

**6 of 6, taking payments.** It tells you whether the Stripe keys are set. They will not be yet.

```
  Your store is online.
    Store   https://myshop.com
    Admin   https://admin.myshop.com    the setup guide opens by itself
  A new address can take a few minutes to work the first time.
```

**Check it worked.** Open `https://myshop.com/api/health`. You should see `"ok":true` and your store's name.

**Save your folder.** `go-live` wrote your settings into `wrangler.jsonc` and `package.json`. Nothing in them is secret. Put the folder in a **private** Git
repo now, or copy it somewhere safe. You need it for every update.

**`www.myshop.com`.** If you said yes to it, both addresses show the shop, and search engines are told which one is the main one. To add it later, put `alsoAt` in the
`shopiflare` part of `package.json` and run `pnpm go-live` again:

```json
"shopiflare": { "domain": "myshop.com", "alsoAt": ["www.myshop.com"] }
```

The store does not send visitors from one to the other, and a cart filled at one address is not at the other. To have only one, add a redirect in Cloudflare
after `go-live` has finished: a redirect rule for `https://www.*` to `https://${1}`, code 301, with **Preserve query string** on.
([Cloudflare's example](https://developers.cloudflare.com/rules/url-forwarding/examples/redirect-www-to-root/)) *(not tested here)*

**Undo.** This takes the shop offline and deletes everything in it, for good. Export a backup first.

```bash
npx wrangler delete                      # the program
npx wrangler d1 delete <database name>   # the database
npx wrangler r2 bucket delete <bucket>   # the pictures; empty the bucket in the dashboard first
```

The names are in `wrangler.jsonc`. Also delete the Access application under Zero Trust. *(not tested here)*

## 4. Lock the admin

Cloudflare Access puts a sign-in page in front of your admin. The store checks that sign-in again on every request.

1. In the Cloudflare dashboard: **Zero Trust > Access controls > Applications**, then **Create new application**, then **Self-hosted and private**.
2. Choose **Add public hostname** and enter your admin's address, such as `admin.myshop.com`. Leave the path empty. **Do not enter the shop's own
   address**, or your customers will meet the sign-in page.
3. Under **Access policies**, create a policy: action **Allow**, include **Emails**, and the email address you gave when you made the store.
4. Choose **Create**.
5. Open the application again with **Edit**. Under **Additional settings**, copy the **Application Audience (AUD) Tag**. It is 64 letters and digits.
6. Back in the terminal, answer `y`, paste the tag, and type your team name.

**Which email address can sign in?** This stops more people than any other step. A new team starts with one way to sign in: your Cloudflare account. So the
address you sign in to Cloudflare with, the address in the policy and the address on the store's staff list must be the same one. If they differ, or when
other people need to get in, add a sign-in by emailed code: **Zero Trust > Integrations > Identity providers > Add new identity provider > One-time PIN**.
The code comes from `noreply@notify.cloudflare.com` and lasts 10 minutes.

**Check it worked.** Open your admin's address in a private window. You should get Cloudflare's sign-in page, not your admin.

**Undo.** Delete the application. The admin then closes to everybody. It never opens to everybody.

Cloudflare's guides: [self-hosted applications](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/),
[Cloudflare sign-in](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/cloudflare/),
[one-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/).

## 5. Open the admin

Go to `https://admin.myshop.com` and sign in. The setup guide opens. It marks a step done when it really is.

**To let somebody else in,** do two things. Add their address to the Access policy (and turn on One-time PIN, above). Then add them under **Settings > Staff**. Staff
can manage orders and content. Only owners can refund, change staff, or export data.

## 6. Connect Stripe, with test keys

Do the whole of this with test keys. They cannot charge anybody.

1. Make a [Stripe account](https://dashboard.stripe.com/register). Stay in the sandbox (test mode).
2. Open the [API keys page](https://dashboard.stripe.com/apikeys). You need the publishable key (`pk_test_...`) and the secret key (`sk_test_...`).
3. Open `wrangler.jsonc` in a text editor and put the **publishable** key between the empty quotes. This key is public.
   ```jsonc
   "STRIPE_PUBLISHABLE_KEY": "pk_test_..."
   ```
4. Store the **secret** key on Cloudflare. Paste it when asked. Nothing shows while you paste.
   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY
   ```
5. Tell Stripe where to report payments. Open [Webhooks](https://dashboard.stripe.com/webhooks) and choose **Create an event destination**.
   - Events from: **Your account**.
   - Payload format: **Snapshot**. Stripe recommends Thin, but this store cannot read that.
   - API version: the one your admin's setup guide shows, `2026-11-18.endive`. If Stripe does not offer it, take the closest one and check the test order in
     step 7 with care.
   - Events:
     ```
     checkout.session.completed
     checkout.session.async_payment_succeeded
     charge.refunded
     charge.dispute.created
     refund.failed
     checkout.session.expired
     checkout.session.async_payment_failed
     ```
   - Destination type: **Webhook endpoint**, with the URL `https://myshop.com/api/stripe/webhook`. Use the shop's address, not the admin's.
6. On the page that follows choose **Reveal secret**. It starts `whsec_`. Store it:
   ```bash
   npx wrangler secret put STRIPE_WEBHOOK_SECRET
   ```
7. Send the publishable key online:
   ```bash
   pnpm go-live
   ```

**Check it worked.** In the admin, **Settings > Checkout and payments** shows the keys as set, in test mode. The shop's checkout page shows a card form.

![Checkout before the Stripe keys are set: the order, and a note that checkout is not available yet](images/checkout-without-stripe.png)

*Before the keys are set, checkout looks like this.*

**Undo.** `npx wrangler secret delete STRIPE_SECRET_KEY`. Checkout says it is not available, and the rest of the shop keeps working.

## 7. Place a test order

Do this on the online shop. A payment started on your computer cannot come back to it.

1. **Settings > Markets and currencies:** a new store sells to the United States in US dollars. Add your own countries and currencies.
2. Publish at least one product, then buy it in the shop with an address in a country you sell to.
3. Pay with one of [Stripe's test cards](https://docs.stripe.com/testing). Use any future date and any three digits.

| Card number | What happens |
|---|---|
| `4242 4242 4242 4242` | The payment works |
| `4000 0000 0000 0002` | The card is declined |
| `4000 0000 0000 3220` | The bank asks for approval first (3D Secure) |

**Check it worked.** The thank-you page shows the order, and it is in the admin under **Orders**. Make a refund there too, and see the order change.

**No order?** Read [A payment in Stripe, but no order](troubleshooting.md#a-payment-in-stripe-but-no-order). Do not go on until this works.

**Clean up.** Cancel the test order. Orders cannot be deleted, so it stays in the list, and its amount stays in the sales figures.

*(The payment form has not been run against Stripe in this project's own tests. The open points are in [verify.md](verify.md).)*

## 8. Turn on emails

Without this, buyers get no confirmation. Orders and messages are still in your admin.

1. Make a free account at [Resend](https://resend.com). It allows 3,000 emails a month and 100 a day.
2. Under **Domains**, choose **Add Domain**. Resend recommends a name under your own, such as `mail.myshop.com`.
3. Add the DNS records it shows in Cloudflare, under your domain's **DNS**, copied exactly. For a CNAME record, turn the orange cloud off.
4. Wait until Resend says the domain is verified. That is often 15 minutes, and can be 72 hours. ([Resend's guide](https://resend.com/docs/add-a-domain))
5. Make an API key in Resend. Permission to send is enough. Store it:
   ```bash
   npx wrangler secret put RESEND_API_KEY
   ```
6. Run `pnpm go-live`. It sees the key and asks which address your emails come from. Type a name and an address at the domain you verified, such as
   `My Shop <orders@mail.myshop.com>`. It writes that in `wrangler.jsonc` as `EMAIL_FROM`, where you can change it later.

**Check it worked.** **Settings > Emails** says "Email sending is on." Open your test order and press **Resend confirmation**. It goes to the address used in that
order.

**Undo.** `npx wrangler secret delete RESEND_API_KEY`.

*(Sending through a real Resend account was not tested for this guide.)*

What is sent, and what happens when the daily limit is reached: [email.md](email.md).

## 9. Take real orders

1. Finish Stripe's own account checks: your business, your identity and a bank account.
2. Write your policies under **Online store > Policies**. A new store says nothing about delivery, returns or warranty until you do. Say only what you
   will really do.
3. **Decide about delivery costs.** Checkout adds no shipping amount. Either your prices cover it, or delivery is free.
4. Register your address for Apple Pay and Google Pay on Stripe's
   [Payment method domains page](https://dashboard.stripe.com/settings/payment_method_domains). Add `www.myshop.com` as well if you use it.
5. In Stripe, leave the sandbox. Live mode has its **own** publishable key, secret key, webhook and webhook secret. Do step 6 again with those four.
   Stripe shows a live secret key only once.
6. In the admin, open **Home**, then the setup checklist. Everything should be ticked.
7. Buy something small with your own card, then refund it. Stripe does not give its fee back.

**Check it worked.** **Settings > Checkout and payments** says live mode, and your own order arrived.

**Undo.** Put the test keys back, the same way. Never leave a shop open to customers with test keys: orders would arrive that nobody paid for.

## Next

- [Update, back up and move](updating.md), including publishing from GitHub
- [Google Shopping](merchant-center.md), which has not been tried with a real account yet
- [Every setting](configuration.md)
- [Troubleshooting](troubleshooting.md)
