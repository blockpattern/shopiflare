# Email (Resend)

Outbound email goes through Resend with `fetch` only (no SDK). Code: `packages/api/src/services/email.ts`. Table: `email_outbox` (migration 0009).

## What is sent today
- **Order confirmation** to the customer, when a payment completes (and from the admin "Resend confirmation" button). Subject and body come from Settings > Emails (`order_confirmation`).
- **Contact form notification** to the brand support address, with the customer's address as Reply-To. It has a fixed format (not a template). Nobody is emailed in reply to a contact form submission, so the form cannot be used to send mail to strangers.
- **Sign-in codes**, when customer accounts are on ([accounts.md](accounts.md)). Sent at once and once: they are never in `email_outbox` and never retried.
- **A notice to the old address** when a customer changes their email address (`account_email_changed`). Queued and retried like an order confirmation, and deleted a day after it was sent.
- Not sent yet: shipping notice, refund notice, contact reply (templates are stored only).

## How it works
1. The webhook (or the contact form) writes an `email_outbox` row in the same D1 batch as the order (or message). The `dedupe_key` makes a replayed webhook queue nothing twice.
2. After the response, `flushOutbox` sends up to 5 queued rows. The outbox row id is the `Idempotency-Key`.
3. Transient failures (network, 409, 5xx) leave the row `queued` and retry on the next flush, up to 5 attempts. A 429 (too fast, or the day's or month's quota is used up) leaves it `queued` too and is not counted as an attempt, so the email goes out when the provider takes it again.
   After an unclear answer (none, 409, 5xx) it may have arrived. It is tried again for 23 hours, while the provider still knows the key, and then marked `failed` with that reason.
   A row that is `sent` never changes again, also when two runs handled it at the same moment. Other errors mark it `failed`. With no key configured a row becomes `skipped` (it is never sent later, so enabling email does not mail old test orders).
   What flushes: the next order or contact message, and the hourly cron (17 minutes past), so an email held back by the daily quota goes out after midnight UTC without anybody visiting.
4. A sent or failed confirmation adds an `email` event to the order timeline.

## Setup (one time)
1. Resend: create an account and add a sending domain. Resend recommends a subdomain such as `mail.example.com`. Add the DNS records Resend shows (SPF, DKIM). DMARC is optional. VERIFY the exact records on the Resend page.
2. Create an API key in Resend. A key limited to "sending access" is enough; VERIFY in the dashboard.
3. Add the secret: `wrangler secret put RESEND_API_KEY` (never commit it; for local runs put it in `.dev.vars`).
4. Set the sender var in `wrangler.jsonc`: `"EMAIL_FROM": "Shop Name <orders@mail.example.com>"`. The domain must be verified or Resend answers 403 (before verification it only allows sending to your own address).
5. Push to `main`. In the admin, Settings > Emails shows "Email sending is on".

## Limits (checked 2026-12-23)
Resend Free: 3,000 emails a month and 100 a day, one webhook endpoint, 30 days of logs. A daily or monthly quota error is a 429 and stays queued. The day starts at midnight UTC, and emails received through Resend count too.
Of the 100, add-ons use 70 (the owner can change it) and contact notices 15, which leaves 15 for orders. With customer accounts on, sign-in codes use 20 (the owner can change it) and add-ons get what is left of their 70; an add-on limit the owner set above 70 means a bigger plan and stays. Past the 15 a message is still in the admin inbox. Cloudflare Email Sending is in beta and on the Free plan only sends to verified addresses, so it cannot email customers without Workers Paid.
