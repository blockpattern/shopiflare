# Customer accounts

Customers can sign in, see their orders and check out with their email address filled in. There are no passwords. Off until the owner turns it on, and
buying without an account always works.

## Turn it on
1. Set up email ([email.md](email.md)): customers get a code by email, so `RESEND_API_KEY` and `EMAIL_FROM` must be set.
2. Admin, Settings > Customer accounts, "Let customers have an account".

An **Account** link appears in the header of the bundled themes, and in the footer's Support list when you have not made your own footer. In a theme of your
own, add the link as [themes.md](themes.md) says, or put `/account` in your header menu.

To try it on your computer run `pnpm demo` and open `http://localhost:8787/account`. The code appears in the terminal. That happens only when the store is marked as
development, is opened at localhost without https, and has no email service. A store on the internet cannot do it.

## What customers get
- `/account`: type an email address, get a code of 6 digits, type it. An account is made at the first sign-in.
- Their orders, also the ones from before the account, matched by the email address they proved is theirs.
- A name and a delivery address they can save. With a name and a postcode it is filled in at checkout.
- Change the email address (needs a code sent to the new one), sign out, sign out on every device, delete the account.

Deleting an account removes the account, its saved name and address and its sessions. **Orders stay**, because a store has to keep its sales records.

## What the owner gets
Customers shows who has an account and when they last signed in ("Has an account"). On a customer's page the owner can sign them out or delete the account.
Turning accounts off hides them at once and keeps them for later.

**When somebody asks for their data.** There is no single button. Their account, latest address and orders are on their customer page; Orders > Export with their
email address in the search box gives the orders as a file; look in Messages and Email sign-ups for the same address.

## Text for your privacy page
Change it to fit your store, and check the rules where you sell. This is not legal advice.

> **Customer accounts.** You can buy without an account. If you make one we keep your email address, the time you made it and last signed in, and the name and
> delivery address you choose to save. We use them to sign you in, show your orders and fill in the checkout. We email you a code when you ask to sign in. A
> cookie keeps you signed in for 60 days after your last visit to your account; it is not used for advertising or statistics. You can delete your account at any
> time on your account page. We keep records of orders for as long as the law asks us to.

## How it works, for developers
Code: `services/accounts.ts` (codes, sessions, orders), `services/accounts-admin.ts`, `storefront/account.ts` (the page). Migration 0028.

| Table | In the backup | |
|---|---|---|
| `customer_accounts` | yes | id, email, name, `address_json`, created, last sign-in |
| `customer_former_emails` | yes | addresses an account had, and until when |
| `customer_sessions` | no | SHA-256 of the cookie, 60 days |
| `customer_codes` | no | SHA-256 of the code, 10 minutes |

The hourly run deletes codes and sessions that are over, also when accounts are off.

- Other features ask who is signed in with `customerFromRequest(env, request)` from `services/accounts.ts`: `{ id, email }` or null. It never throws, and costs no query for a
  visitor without the cookie. Never use the answer on a page that is cached.
- Orders have no account column. The address is the proof, so earlier orders show without a rewrite, and there is one rule for who sees an order. After a change
  of address the account keeps the orders of the old one that arrive up to two hours later: a payment page is open for an hour, and Stripe's message can take a while. Somebody who later proves the old address sees the orders of that address.
- `POST /api/checkout` sends `customer_email` to Stripe for a signed-in customer. Stripe shows it and does not let them change it there. The answer has an extra `contact` (the saved
  address) for Stripe's form. A guest's request to Stripe and the answer are the same as before.

### Threats

| Threat | What stops it |
|---|---|
| Guessing a code | 5 tries for a code, 4 codes an hour and 8 a day for an address: at most 40 tries in a million a day. 30 tries in 10 minutes for a connection. Tries are counted in one statement, before the code is looked at |
| Finding out who is a customer | Every address gets the same page and the same email. An address with too many codes gets the same page, also when the store's share is used up |
| A code that was talked out of somebody, or read over a shoulder | It only works in the browser that asked for it |
| Signing somebody in to a stranger's account (their next order would go there) | The same browser cookie, `SameSite=Lax`, and only posts from the store's own page |
| A key planted before the sign-in | Every sign-in makes a new one and ends the old one. `__Host-` cookies cannot be set from a subdomain |
| A stolen copy of the database or backup | Only hashes of sessions and codes; a code's hash is mixed with a value that is only in the browser |
| Using up the emails for orders | Codes have their own share (20 a day). Add-ons give it up out of their 70. Never queued, never sent twice |
| One connection using up the day's codes for everybody | 5 requests in 10 minutes, and a third of the share in a day (never more than 8): 6 of 20 |
| Cancelling somebody's code by asking for another | Every browser has a code of its own. One that gets no new code keeps the one it has |
| Filling somebody's inbox | The limits above; `name+x@` counts as `name@` |
| Ordering with somebody else's address | Shows nothing of theirs. They see that order in their account, as they already get its confirmation email; the page never shows the street or phone |
| Another site drawing the page in a frame | `X-Frame-Options` and `frame-ancestors` |
| Taking over an account left open on a shared computer | Changing the address needs a sign-in of at most a day old, and the old address is told by an email that waits in the queue of order emails, so it is tried again and does not need the share. Sign out on every device |

What remains:
- People behind one connection (an office, a school) share its limit: 6 requests for a code a day when the store sends 20.
- Whoever can read somebody's email can sign in as them. That is how sign-in by email works.
- A stranger can ask for codes for an address until its limit is reached, and then its owner cannot sign in for that hour or day. With four or more connections somebody can use up the
  day's share for the whole store. Buying and tracking an order go on working in both cases. Cloudflare's own rate limiting in front of `/account` helps.
- A code that is talked out of somebody together with the browser it belongs to (a fake page that passes everything on) still works, as with every code sent by email.
- After Cloudflare takes the whole database back in time, sessions that were ended since work again. Sign customers out, or delete all rows of `customer_sessions`.
