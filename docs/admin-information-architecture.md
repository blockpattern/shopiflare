# Where things live in the admin

`packages/api/admin/public/js/registry.js` is the single source for the menu, page titles, breadcrumbs, redirects and search targets. If it is
not in the registry, it does not exist: the router opens only registered pages, and the tests draw every one of them.

## The rule for each level

| Level | Use it when | Test |
|---|---|---|
| Menu area | It is a job an owner would name. At most 8 | "I need to go and do my..." |
| Page | It has its own records or its own task | Would you bookmark it? |
| Child page (`nav: false`) | It only makes sense from its parent, such as one order | Take the parent away: does it still make sense? If not, child |
| Tab | Another view of the same records or the same report | Switching must not lose edits without asking |
| Section | Fields that are saved together | Would saving half of it be wrong? |
| Modal | One short task that returns you to where you were | Five fields or fewer, or one decision |

Supplier names (DSers) are labels inside a task, never menu items. Labels are plain words a first-time shop owner would use.

## The registry

- `AREAS`: the menu. An area opens its first page and lists its pages while it is open. `badge` names a count in `state.badges`.
- `PAGES`: `id`, `area`, `path` (a router pattern), `label`, `words` (synonyms), `load` (imports the screen when first opened), and optionally
  `nav: false` with `parent`, `role: "owner"`, `when` (a condition such as `selectableThemes`).
- `ITEMS`: tabs, sections, fields and actions inside a page. The anchor is the slug of the visible label or heading ("Support email" is
  `support-email`), or a `data-at` attribute when the words are not unique. `?at=support-email` on any page scrolls there, highlights it and
  moves the focus. A field that is not always shown needs `shownWhen` (why) and `fallback` (where to land instead).
- `REDIRECTS`: old addresses. An address that has ever shipped keeps working. The new address replaces the old one in history.

## Search

`lib/search.js` matches the registry on the device (exact label, start of label, start of a word, synonyms, then several words across the label
and its place), with "did you mean" for typing slips. `lib/search-box.js` is the dialog: Cmd/Ctrl+K, `/`, or the button in the top bar. Records
come from `GET /api/admin/find`, 250 ms after the last key, never more than 5 D1 queries. Customer names are not searched while typing, because
that reads every order: the box offers "Search customers for..." instead. When people look for something under another word, add it to `words`.

## Adding a screen

1. Write the module. It calls `route("/area/page", (ctx) => Node)`, or `hostPage` around an existing `mountX(host, env)` body.
2. Add it to `PAGES` with the same `path`, a plain label and the words people might search for.
3. Add its sections and fields to `ITEMS`.
4. Add what it can do to `admin/test/fixtures/capabilities.ts`.
5. Moving a page? Add the old address to `REDIRECTS` and to `admin/test/fixtures/old-addresses.ts`. Never remove a row from either.

## Tests that hold this together (`packages/api/admin/test/`)

- `registry.test.ts` draws every page in jsdom against the real Worker and the demo data, checks that every search target is really on its page,
  and that every old address arrives somewhere without looping.
- `search.test.ts` holds the list of what owners type and what must come first, and drives the dialog by keyboard. Add to that list.
- `capability-parity.test.ts` fails if something the admin could do before the regrouping is no longer on its page. It also covers dialogs and the phone menu.
- `page-behaviour.test.ts` presses the real Save and Publish buttons and reads the database, and checks the unsaved-changes guard.
- `shell-modes.test.ts` repeats the shell for a staff member in a store with one fixed theme.

What was run in a real browser, and what was not: `docs/notes/admin-test-report.md`.
