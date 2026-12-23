// What an add-on is, and everything it may use from the engine. An add-on is a package of its own that a store installs beside the engine
// (`pnpm addon add <file>`), so this file is a contract: only add to it. Import it as "@shopiflare/api/addon".
//
// An add-on can: answer admin API calls and show a page in the admin; answer one address of its own on the admin hostname for tools; keep tables of
// its own; hear what happens in the store; do a job every hour; add safe HTML to the places a theme offers on public pages; answer public addresses
// under /x/<id>/; and send emails through the store's own email account. It cannot change prices, checkout or payments, or another part's tables.
import type { AdminUser } from "./admin/auth.ts";
import type { AdminRoute } from "./admin/router.ts";
import type { Env } from "./env.ts";
import type { ThemeRegistry } from "./storefront/themes.ts";
import { tablePrefix, tableProblem } from "./addons/tables.ts";

export interface AddonContext {
  env: Env;
  /** The signed-in member of staff. Already checked. */
  user: AdminUser;
  themes: ThemeRegistry;
  waitUntil(p: Promise<unknown>): void;
}

/** What every public or background part of an add-on is given. There is no signed-in person here. */
export interface AddonRuntime {
  env: Env;
  addonId: string;
  themes: ThemeRegistry;
  waitUntil(p: Promise<unknown>): void;
  /** Use this instead of `fetch`, so tests can answer. */
  fetchImpl: typeof fetch;
  /** The time to work with (tests set it). Database times are UTC text, "2026-12-23 09:30:00". */
  nowMs: number;
}

export type StoreEventType = "order.paid" | "order.shipped" | "order.delivered" | "order.cancelled" | "order.refunded" | "subscriber.added";
export type StoreEvent = { seq: number; at: string } & ({ type: Exclude<StoreEventType, "subscriber.added">; orderId: string } | { type: "subscriber.added"; email: string; source: string | null });

export interface ProductPlace {
  productId: string;
  slug: string;
  title: string;
  currency: string;
  variants: { id: string; title: string; inStock: boolean }[];
}

/** Every string is HTML that goes into the page as it is: escape everything that came from a person with `esc` from @shopiflare/shared. */
export interface AddonPlaces {
  /** Files in the package's `public/` folder, served from /s/addons/<id>/ and loaded on every public page. Keep them small. */
  styles?: string[];
  scripts?: string[];
  /** `rating` goes into the product's structured data for search engines. Only from real reviews. */
  product?(p: ProductPlace, rt: AddonRuntime): Promise<{ underTitle?: string; underBuy?: string; sections?: string; rating?: { aggregateRating: Record<string, unknown>; review?: Record<string, unknown>[] } } | null>;
  /** One line of HTML for each product, by product id. Asked once for a whole page of cards: use one query. */
  cards?(productIds: string[], rt: AddonRuntime): Promise<Record<string, string>>;
  /** Between the cart and the payment form. */
  checkout?(rt: AddonRuntime): Promise<string | null>;
  /** On the thank-you page, after the order. */
  confirmation?(p: { orderToken: string }, rt: AddonRuntime): Promise<string | null>;
}

export interface AddonVisit extends AddonRuntime {
  /** What follows /x/<id>, for example "/r/abc". */
  path: string;
  /** A page in the store's own look. `bodyHtml` goes in as it is. */
  page(input: { title: string; bodyHtml: string; status?: number }): Promise<Response>;
  /** Counts this visitor and says whether they are within the limit. Use it before anything that writes or can be guessed. */
  allow(bucket: string, limit: number, windowSeconds: number): Promise<boolean>;
  /** Sends what is queued after this answer, not at the next hour. Call it once the emails are in the queue. The daily limit holds. */
  sendSoon(): void;
}

export interface AddonEmail {
  subject: string;
  /** Always needed. Put the unsubscribe address it was given in it; the engine adds a line when it is missing. */
  text: string;
  /** Made from `text` when left out. */
  html?: string;
  replyTo?: string;
}

export interface Addon {
  /** Lower-case letters, digits and hyphens. Also its folder and address. */
  id: string;
  name: string;
  version: string;
  /** One sentence for the Add-ons page. */
  description: string;
  /** Admin API calls. Every path must start with /api/admin/addons/<id>/. */
  routes?: AdminRoute[];
  /** One address on the admin hostname that is not under /api, for example "/mcp". */
  endpoint?: { path: string; handler(request: Request, ctx: AddonContext): Promise<Response> };
  /** True when the package ships admin/index.js with `mount(host, kit)`: its page in the admin. */
  page?: boolean;

  /**
   * Its own tables, named addon_<id>_* (hyphens become underscores), each with a `brand_id`. The engine makes them. Only CREATE TABLE IF NOT EXISTS,
   * CREATE INDEX IF NOT EXISTS and ALTER TABLE ... ADD COLUMN, one statement in each string, no semicolon. Never change a migration that was sold:
   * add another. `names` puts the tables in the owner's backup. The add-on may read the engine's tables, and writes only to its own.
   * `restore`: those of `names` whose missing rows may be added back from a backup. Rows that exist are never changed. Leave out what makes something
   * happen (a queue, "sent" marks, tokens). The rows can come from a file somebody uploaded, so treat them as input: escape them, check links.
   */
  tables?: { names: string[]; restore?: string[]; migrations: { id: string; statements: string[] }[] };
  /** Told what happened, in groups of up to 50, soon after an order or sign-up and otherwise every hour. Can be told twice: make that harmless. `calls`: queries and outside calls it may make for the group. */
  events?: { on: StoreEventType[]; handle(events: StoreEvent[], rt: AddonRuntime & { calls: number }): Promise<void> };
  /**
   * The store's sign-up form. `handle` runs after every accepted sign-up, also for an address that is on the list already (the event `subscriber.added` comes
   * only the first time), and what it queues is sent at once. `message` is what the shopper reads instead of the usual thanks; null keeps those. It is not
   * told who signed up, because the answer must be the same for everybody. At most 8 calls each.
   * `allow` counts the visitor who sent the form, together with the add-on's own public addresses.
   */
  signup?: { handle(signup: { email: string; source: string | null }, rt: AddonRuntime & Pick<AddonVisit, "allow">): Promise<void>; message?(rt: AddonRuntime): Promise<string | null> };
  /**
   * A turn every hour. `calls`: how many database and outside calls it may make (a batch counts as one). Do a part and leave the rest for the next hour.
   * D1 allows 100 values in one query: pass a list as JSON and read it with json_each.
   */
  hourly?(rt: AddonRuntime & { calls: number }): Promise<void>;
  /** What it adds to public pages. */
  places?: AddonPlaces;
  /** Public addresses under /x/<id>/. Null: not found. */
  visit?(request: Request, rt: AddonVisit): Promise<Response | null>;
  /**
   * Emails it queued with `queueAddonEmail`, written at the moment they are sent. Answer the whole list (up to 100) with one or two queries, by `id`: `ref` can be the
   * same for many people, `id` never is. One that is missing from the answer is not sent (the cart was bought, the review came in). The engine leaves out everybody who unsubscribed,
   * except for an email queued with `consent`.
   * `askedBefore`: the provider was asked about this one earlier and its answer was lost, so it may have arrived already. Do not plan it a second time.
   */
  emails?: { render(list: { id: string; ref: string; to: string; unsubscribeUrl: string; askedBefore?: boolean }[], rt: AddonRuntime): Promise<Map<string, AddonEmail>> };
}

export const ADDON_ID = /^[a-z][a-z0-9-]{1,30}$/;
/** Addresses the engine itself answers on the admin hostname. */
const TAKEN = /^\/(api|_admin|s|media)(\/|$)|^\/$/;

/** Stops the store from starting with an add-on that breaks the contract: better at deploy than in front of a customer. */
export function checkAddons(addons: readonly Addon[]): readonly Addon[] {
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const a of addons) {
    if (!ADDON_ID.test(a.id)) throw new Error(`add-on id "${a.id}" is not valid`);
    if (a.id === "unsubscribe" || a.id === "core") throw new Error(`the add-on id "${a.id}" is taken`);
    const near = addons.find((b) => b.id !== a.id && tablePrefix(b.id).startsWith(tablePrefix(a.id)));
    if (near) throw new Error(`add-ons "${a.id}" and "${near.id}" cannot be used together: their table names overlap`);
    const tables = tableProblem(a);
    if (tables) throw new Error(`add-on "${a.id}": ${tables}`);
    for (const f of [...(a.places?.styles ?? []), ...(a.places?.scripts ?? [])]) if (!/^[a-z0-9][a-z0-9._-]*\.(css|js)$/.test(f)) throw new Error(`add-on "${a.id}": the file name ${f} is not valid`);
    if (ids.has(a.id)) throw new Error(`the add-on "${a.id}" is installed twice`);
    ids.add(a.id);
    for (const r of a.routes ?? []) if (!r.path.startsWith(`/api/admin/addons/${a.id}/`)) throw new Error(`add-on "${a.id}": ${r.path} must be under /api/admin/addons/${a.id}/`);
    if (a.endpoint) {
      const p = a.endpoint.path;
      if (!/^\/[a-z0-9-]+$/.test(p) || TAKEN.test(p) || paths.has(p)) throw new Error(`add-on "${a.id}": the address ${p} cannot be used`);
      paths.add(p);
    }
  }
  return addons;
}

// ---- what add-ons may call. Read the store through these services where one fits; an add-on writes SQL only for its own tables.
export type { AdminRequest, AdminRoute } from "./admin/router.ts";
export type { AdminUser } from "./admin/auth.ts";
export type { Env } from "./env.ts";
export { ServiceError } from "./errors.ts";
export { bigBody } from "./admin/router.ts";
export { listCollections } from "./services/collections-admin.ts";
export { listContentBlocks } from "./services/content.ts";
export { getNavigation } from "./services/navigation.ts";
export { getPageLayout } from "./services/page-layouts.ts";
export { getPage, listPages } from "./services/pages.ts";
export { getProductEditor, listProducts } from "./services/products-catalog.ts";
export { previewPage } from "./services/preview.ts";
export { themeOverview } from "./services/theme.ts";
export { loadStoreBase } from "./services/storefront-context.ts";
export { getState, setStateStatement } from "./addons/state.ts";
export { addonEmailCounts, addonEmailKey, emailAllowance, isOptedOut, optOut, queueAddonEmail, removeOptOut, removeOptOutStatements, sendAddonEmailNow, setEmailDailyLimit } from "./addons/emails.ts";
/** Makes changed public pages show at once (they are kept for up to a minute otherwise). Put it in the same batch as the change. */
export { auditStatement, bumpVersionStatement } from "./services/audit.ts";
export { referenceFor } from "./services/tracking.ts";
export { formatMinor, oneLine, textToHtml } from "./services/email.ts";
