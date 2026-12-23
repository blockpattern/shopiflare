# Admin redesign: test report (2026-12-22)

## What ran

| What | Result |
|---|---|
| `pnpm check` (types, boundaries, tests) | pass, 2,239 tests (1,948 before the redesign) |
| Ten owner jobs in Chrome (`scripts/browser/journeys.mjs`), at 390, 768 and 1440 px, light and dark | 60 of 60 pass, each with an axe check (WCAG 2.2 A and AA) and a sideways-scroll check |
| Every admin page (32) at the same three widths and two modes | 192 combinations covered, 0 problems (axe, overflow, cut-off buttons) |
| Public pages, old engine against new, and after a rollback | byte-identical |
| Independent review of every slice by an agent that did not write it | all findings fixed, with tests where a test can hold them |
| First visit to the admin | 84 requests to 41; script 888 KB to 276 KB, uncompressed (measured after the first slice) |

The ten jobs: set up a store*, find a setting*, add, preview and publish a product, send out an order, check a held order, preview and change the
theme*, change the home page and put it back, write the policy lines, change where the store sells, open a customer's message.
Jobs marked * use the keyboard only.

After the 60 of 60 run, one more change was made (the last line below). Job 7, which it affects, was run again at all six combinations.

## Found by the browser run and fixed
- The list of countries took some 240 presses of Tab to get past. It is now one stop, with arrow keys.
- Publishing a product meant finding a drop-down at the bottom of the page on a phone. There is now a Publish button at the top.
- The order page offered a supplier file in a store that orders by hand.
- On a phone: messages covered the Publish button, the Edit and Preview switch was cut off, and a page's description was hidden by its title.
- Publishing within half a second of the last edit left the preview on the old version.

## Not verified
- CPU time on a deployed Worker, real deploys, remote migrations, and how the package reaches an install through Workers Builds.
- Safari, Firefox, real phones and tablets, and a real screen reader. Previews in Safari are the least certain: links inside them may do nothing.
- Real Cloudflare Access, Stripe, email and supplier uploads. The demo has none of them; the supplier file flow is covered by tests, not by a browser run.
- Staff (not owner) sign-in in a browser. Permissions are covered by tests.

## Run it again
`pnpm demo:reset`, add the sample orders (`scripts/browser/orders.mjs` says how), then `scripts/browser/journeys.mjs`. One set of sample orders is
enough for one full run.
