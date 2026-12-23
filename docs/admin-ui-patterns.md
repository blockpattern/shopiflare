# Admin UI patterns (one way to do each thing)

Every screen uses these. If a screen needs something not listed, add it here and to `lib/ui.js` first, then use it everywhere it applies.
Colours come from tokens only (light and dark). Body text is 14px or more. Controls are at least 40px high (44px on touch). Colour is never the only signal.

| Need | Use | Where |
|---|---|---|
| Page title and actions | the router's title + `ctx.setActions([...])`, then ONE short `<p class="mu pg-sub">` (a few words, e.g. "6 orders in total") | `lib/router.js` |
| Where a screen lives, its title and breadcrumb | one entry in `js/registry.js` (rules: `docs/admin-information-architecture.md`) | `registry.js` |
| Mount an editor as a page | `hostPage(ctx, { sub, parts })`: guards unsaved edits, wires the header buttons, adds a tab bar when there are several parts | `lib/page.js` |
| Sections / tabs | `tabs([{id,label,count?}], active, onSelect)`; counts are muted plain numbers (`.tab-n`), never pills. **One tab bar per screen**: the first level is tabs; a second level (a status filter under a hub tab) is a `select` in the filter bar, with the count in the option ("Open (3)") | `lib/ui.js` |
| Filter by status | `tabs()` when it is the only level (Orders, Products, Fulfilment), otherwise a `select` as above; never chips or pills | |
| Search + filters row | `.bar` containing `input.in[type=search]` then `<select>`s (see products.js) | |
| Figures | `statTile({label,value,hint \| foot,spark,tone,selected,onClick \| href})` in a `.kpis` grid (`.kpis.k3` for three across). `foot` = `deltaBadge` + "vs previous period"; `spark` = `sparkline()` from `lib/charts.js`; `selected` makes it a toggle (Analytics) | `lib/ui.js` |
| One choice of a few | `<div class="seg" role="group">` of buttons with `aria-pressed` | `12-patterns.css` |
| Notes in a panel | `.callout` with tone `ok` `warn` `bad` or `info` | `12-patterns.css` |
| Cards / sections | `panel(title, ...)` (`.pn`) | `lib/ui.js` |
| Tables | `table()` or `.tbw > table.tb`; right-align numbers (`.r`); row action = a small `button`. On a phone every `table.tb` becomes one card per row automatically (`lib/stack.js` copies each column header into the cells as `data-label`; a cell's own `data-label` wins, `data-label=""` shows the value with no label). Opt out with class `nostk` | `lib/ui.js`, `lib/stack.js` |
| Technical values (SKU, ids) | `codeChip(text)`; with a copy button `copyButton(text,label)` where people paste them elsewhere | |
| Outside links | `extLink(url, label?)` | |
| Status | `badge(text, tone)` with a text label (tones g y r bl k and none) | |
| Edit or inspect a record from a list | `modal({title, body, actions})` (never a side drawer): DSers variant edit, Audit "View changes", Analytics drill-down | |
| Make something findable | add it to `ITEMS` in `registry.js` with the words people might use | `registry.js` |
| Confirm | `confirmDialog`. Dialogs stack: only the top one reacts to Esc and Tab, everything under it is inert | |
| Link to the storefront | `storefrontBase(state)` + path. Never a relative link: on the admin address every page is the admin | `ops-kit.js` |
| Empty / loading / error | `emptyState`, `spinner`, `errorBox` | |
| Lists that grow | keyset pagination + `loadMore` | |
| Forms | `field(label, control, {hint})`, `input`, `select`, `toggle`, `checkbox` | |
| Messages | `toast` (success short, errors with the reason) | |

Language: plain, no jargon. The fulfilment status `exported` is always shown as **Sent to DSers** (`orders-model.js` `FULFILMENT_LABELS`).

Page-header buttons sit on their own full-width row under the title on a phone (`10-base.css`).

## Deliberate exceptions (each has a reason)
- **Orders list** has its own compact order-card layout on phones (`.ord-tb`): reference, total, customer and badges are arranged, not just labelled.
- **Product editor** variant and Supplier and DSers tables (`.pe-vt`, `.pe-st`) are forms with inputs, so they use form-shaped phone layouts.
- **Analytics report tables** (`.rt-tb`) are wide comparison grids: they keep a sticky first column and scroll sideways on a phone.
- **File previews** (DSers import preview, Fulfilment CSV preview) are grids of a file's columns: `nostk`, scroll sideways.
- **Analytics filter bar** is sticky and its date range is a popover; its buttons, selects and tiles are the shared ones.

## The design workspace

`screens/workspace.js` hosts every editor that publishes something visible on the store. An editor knows only its own fields: it calls
`env.load(key)`, draws, then calls `env.doc({ key, label, href, get, saved, set, problems, committed, target? })` last and `touch()` after each
edit. Drafts, undo, discard, history, publishing, conflicts and the preview are the workspace's. To add an editor: describe how its document is
read, saved, compared and found in the activity log in `screens/design-docs.js`, then add a tab in `screens/store-pages.js`.

- Drafts live in `localStorage` (`shopiflare.design.v1`, `lib/drafts.js`) with the published version they started from. Leaving a page never
  loses them, so it asks nothing; a browser that cannot store them asks instead.
- Before saving, the published version is read again. If it is not the one the draft started from, the owner chooses.
- Restoring a version makes a draft. Nothing in History publishes by itself.
- Rarely used fields sit under "More options" (`more()` in `content-sections.js`), which opens by itself when one of them is in use.

## Words

| Use | Not |
|---|---|
| Category | Collection (the address stays `/collections/...`) |
| Web address | Handle, slug |
| Sent to supplier | Sent to DSers, exported |
| Publish (visitors see it) | Save, for anything with a preview |
| Save (settings and records) | Publish |
| Unpublished change | Draft, for design edits. "Draft" is a product's status |

"DSers" stays where it means the tool itself: its files, its product ids and mapping.

## Saving, on every page

Undo, Discard and the main button are in the page header, which stays in view (`[data-save]` in `10-base.css`); at 900 px and below they are at the
bottom of the screen. `headerActions()` (ops-kit) and the workspace set this up. Leaving with unsaved edits asks first (`lib/leave.js`), except in
the workspace, which keeps them.

## Lists

`lib/views.js` gives a list saved views: it keeps the filters that are already in the address, so a list only needs its filters in `setQuery()`.
