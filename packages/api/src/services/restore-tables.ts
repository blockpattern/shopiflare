import { CONTENT_KEYS } from "../content/schemas.ts";
import type { BackupTable } from "./backup.ts";

// What a restore does with each table of a backup. EVERY table in BACKUP_TABLES must be here: TypeScript stops when one is missing, and so does
// test/restore.test.ts. For a new table pick one of these (docs/backups.md, "A new table"):
//
//   { never: "why" }                      not brought back. The reason is shown to nobody but the next developer.
//   exact("group", { ... })               made as it was: rows are changed and added, and rows that did not exist then go (see `later`).
//   add("group", { ... })                 only rows that are missing are added. For money, orders and everything a customer did.
//
// The order of this list is the order rows are written in: parents before children.

export const RESTORE_GROUPS = ["products", "design", "settings", "orders", "addons"] as const;
export type RestoreGroup = (typeof RESTORE_GROUPS)[number];

interface RuleBase {
  group: RestoreGroup;
  /** Only the rows whose `col` is one of these: a table that belongs to more than one group. */
  only?: { col: string; values: readonly string[] };
}
export interface ExactRule extends RuleBase {
  mode: "exact";
  /** Only these columns, on a row that always exists (brands). */
  columns?: readonly string[];
  /** Columns that stay as they are now on a row that exists (a stock count: things were sold since). A row that comes back gets the backup's. */
  keep?: readonly string[];
  /** UNIQUE columns besides the key, per brand: two products can have swapped them since. */
  unique?: readonly string[];
  /** What happens to rows that did not exist then: deleted, left alone, or changed (an SQL SET list, for something orders can point at). */
  later: "delete" | "keep" | { set: string };
  /** ...but only when they belong to something that is in the backup. A newer product keeps its own pictures and prices. */
  within?: { col: string; table: BackupTable };
  /** Do not delete such a row while this is true (SQL about `t`); `laterKept` is then done to it. */
  unless?: string;
  /** `first`: a statement before it, with `:later` for which rows. `done`: true for a row that needs nothing. */
  laterKept?: { first?: string; set: string; done: string };
  /**
   * Columns whose new value is not simply the backup's: SQL about the row now (`t`), the backup's value (`:then`) and its other columns (`:then.x`).
   * When a restore is undone, `:then` is the value from just before it and `:at` is when it was done; otherwise `:at` is empty.
   */
  merge?: Readonly<Record<string, string>>;
  /** Foreign keys. A row whose parent does not exist is dropped. */
  parents?: readonly { col: string; table: BackupTable }[];
  /** Links that are emptied when what they point at does not exist. */
  refs?: readonly { col: string; table: BackupTable }[];
  /** SQL for when everything is written, for a column that follows from one that was kept. `:b` is the brand, `:rows` the keys that were in the backup. */
  after?: string;
}
export interface AddRule extends RuleBase {
  mode: "add";
  /** Comes along only with a parent that this same restore adds. An order comes back whole or not at all. */
  parent?: { col: string; table: BackupTable };
  /** Other UNIQUE columns that show the row is there already, under another key. */
  same?: readonly string[];
  /** Undoing the restore leaves these. */
  stays?: true;
  /** ...or only while this is true: SQL about `t`, with `:at` for when the restore was done. For something that can have been used since. */
  staysIf?: string;
}
export type RestoreRule = ExactRule | AddRule;
export type Classified = readonly RestoreRule[] | { never: string };

const exact = (group: RestoreGroup, rule: Omit<ExactRule, "mode" | "group">): ExactRule => ({ mode: "exact", group, ...rule });
const add = (group: RestoreGroup, rule: Omit<AddRule, "mode" | "group"> = {}): AddRule => ({ mode: "add", group, ...rule });
const ofProduct = { within: { col: "product_id", table: "products" }, parents: [{ col: "product_id", table: "products" }] } as const;

/** `content_blocks` rows by key. A key that is in none of these lists is not brought back (test/restore.test.ts looks for forgotten ones). */
export const DESIGN_BLOCKS: readonly string[] = [...CONTENT_KEYS, "theme"];
export const SETTINGS_BLOCKS: readonly string[] = ["settings.checkout", "settings.emails", "settings.downloads", "settings.stock", "settings.accounts"];
export const PRODUCT_BLOCKS: readonly string[] = ["pricing_rule"];
/** Known and left alone, with the reason. */
export const SKIPPED_BLOCKS: Record<string, string> = { "settings.backups": "turning weekly backups off by restoring one would be a trap" };

/** Every column of `brands`. The ones left alone: what the store's address, sign-in, order numbers and connections hang on. */
export const BRAND_SETTINGS = [
  "name", "legal_name", "abn", "business_address", "phone", "support_email", "logo_r2_key", "admin_logo_r2_key", "timezone",
  "default_currency", "allowed_countries", "tax_mode", "tax_rate_bp",
] as const;
export const BRAND_DESIGN = ["theme_id", "theme_settings_json"] as const;
export const BRAND_LEFT_ALONE = ["id", "domain", "order_prefix", "content_version", "active", "created_at", "analytics_salt", "onboarding_dismissed_at", "moved_note"] as const;

export const RESTORE = {
  brands: [exact("settings", { columns: BRAND_SETTINGS, later: "keep" }), exact("design", { columns: BRAND_DESIGN, later: "keep" })],
  brand_currencies: [exact("settings", { later: { set: "enabled = 0" } })],

  suppliers: [exact("products", { later: "keep" })],
  collections: [exact("products", { unique: ["slug"], later: { set: "active = 0" } })],
  products: [exact("products", { unique: ["slug"], later: { set: "status = 'archived'" }, refs: [{ col: "collection_id", table: "collections" }] })],
  // A variant that was ordered, or has a file for sale, stays and is sold out: orders and downloads point at it.
  product_variants: [
    exact("products", {
      unique: ["sku"], keep: ["stock_count"], later: "delete", ...ofProduct,
      unless: "(EXISTS (SELECT 1 FROM order_items x WHERE x.brand_id = t.brand_id AND x.variant_id = t.id) OR EXISTS (SELECT 1 FROM product_files x WHERE x.brand_id = t.brand_id AND x.product_id = t.product_id AND x.variant_id = t.id))",
      // A count and what can be bought never disagree, so its count goes to 0 as well, with a line in the stock history that an undo reads back.
      laterKept: {
        first: "INSERT INTO stock_changes (brand_id, variant_id, op, delta, count_after, reason, actor) SELECT t.brand_id, t.id, 'restore:' || :j, -t.stock_count, 0, 'correction', 'system' FROM product_variants t WHERE :later AND t.stock_count <> 0",
        set: "in_stock = 0, stock_backorder = 0, stock_count = CASE WHEN stock_count IS NULL THEN NULL ELSE 0 END",
        done: "t.in_stock = 0 AND t.stock_backorder = 0 AND COALESCE(t.stock_count, 0) = 0",
      },
      // Counted now or then: the count decides (`after`), not a switch from another day.
      merge: { in_stock: "CASE WHEN t.stock_count IS NULL AND :then.stock_count IS NULL THEN :then ELSE t.in_stock END" },
      // Whether a counted variant can be bought follows from its count, which stayed.
      after: "UPDATE product_variants SET in_stock = CASE WHEN stock_count > 0 OR stock_backorder = 1 THEN 1 ELSE 0 END WHERE brand_id = :b AND stock_count IS NOT NULL AND id IN :rows AND in_stock <> CASE WHEN stock_count > 0 OR stock_backorder = 1 THEN 1 ELSE 0 END",
    }),
  ],
  product_media: [exact("products", { later: "delete", ...ofProduct, refs: [{ col: "variant_id", table: "product_variants" }] })],
  product_content: [exact("products", { later: "delete", ...ofProduct })],
  feature_blocks: [exact("products", { later: "delete", ...ofProduct })],
  feature_block_items: [exact("products", { later: "delete", within: { col: "block_id", table: "feature_blocks" }, parents: [{ col: "block_id", table: "feature_blocks" }] })],
  // A price in a currency the store did not have then stays: without it the product could not be bought in that currency.
  variant_prices: [exact("products", { later: "keep", parents: [{ col: "variant_id", table: "product_variants" }] })],
  variant_sources: [
    exact("products", {
      later: "delete", within: { col: "variant_id", table: "product_variants" },
      parents: [{ col: "variant_id", table: "product_variants" }, { col: "supplier_id", table: "suppliers" }],
    }),
  ],
  price_history: [add("products")],

  content_blocks: [
    exact("products", { only: { col: "key", values: PRODUCT_BLOCKS }, later: "delete" }),
    exact("design", { only: { col: "key", values: DESIGN_BLOCKS }, later: "delete" }),
    exact("settings", { only: { col: "key", values: SETTINGS_BLOCKS }, later: "delete" }),
  ],
  pages: [exact("design", { unique: ["slug"], later: { set: "published = 0" } })],
  nav_items: [exact("design", { later: "delete" })],
  media_assets: [add("design", { same: ["r2_key"] })],
  export_profiles: [exact("settings", { later: "keep" })],

  // The codes come back as they were; how often each was used stays as it is now. One that is switched off now stays off: it may have leaked.
  // Undo switches on again what the restore switched off, and nothing that somebody changed since.
  discount_codes: [
    exact("products", { unique: ["code"], keep: ["uses"], later: { set: "active = 0" }, merge: { active: "CASE WHEN datetime(t.updated_at) <= datetime(:at) THEN :then ELSE MIN(t.active, :then) END" } }),
  ],

  export_batches: [add("orders")],
  orders: [add("orders", { same: ["stripe_session_id", "public_token"] })],
  order_items: [add("orders", { parent: { col: "order_id", table: "orders" } })],
  order_events: [add("orders", { parent: { col: "order_id", table: "orders" } })],
  refunds: [add("orders", { parent: { col: "order_id", table: "orders" } })],
  order_files: [add("orders", { parent: { col: "order_id", table: "orders" } })],
  discount_uses: [add("orders", { parent: { col: "order_id", table: "orders" } })],
  // A card that exists keeps its balance and its entries. One that is missing comes back with both; undoing leaves it when it was used since,
  // or is being used at this moment. Entries of an order that comes back, for a card that exists, are in restore-sql.ts (ordersMoney).
  gift_cards: [add("orders", { same: ["code"], staysIf: "EXISTS (SELECT 1 FROM gift_card_entries x WHERE x.card_id = t.id AND datetime(x.created_at) > datetime(:at)) OR EXISTS (SELECT 1 FROM gift_card_holds h WHERE h.card_id = t.id AND h.state = 'held')" })],
  gift_card_entries: [add("orders", { parent: { col: "card_id", table: "gift_cards" } })],
  contact_messages: [add("orders")],
  email_signups: [add("orders", { same: ["email"] })],
  // Taking an unsubscribe away could write to somebody who said no.
  email_optouts: [add("orders", { stays: true })],

  gift_card_holds: { never: "payments that were open at that moment; a used one is in the card's entries" },
  stock_changes: { never: "the count stays as it is now, and so does its history" },
  customer_accounts: { never: "somebody who deleted their account stays deleted; signing in again makes a new one, with the orders of that address" },
  customer_former_emails: { never: "belongs to accounts, and is kept for a short time only" },
  staff: { never: "bringing back who may sign in could lock the owner out, or let somebody back in" },
  audit_log: { never: "the record of what happened, this restore included" },
  daily_stats: { never: "counted again from the orders that come back" },
  merchant_center: { never: "the connection with the owner's Google account as it is today" },
  merchant_offers: { never: "what Google has now; the next sync sends what changed" },
  product_files: { never: "a backup has no files, so a row could promise a download that does not exist; the files on the products now stay" },
  addon_migrations: { never: "which tables this database has now" },
  addon_state: { never: "how far add-ons have read, and what they sent today: going back would send emails twice" },
  store_events: { never: "news for add-ons: they would act on it again" },
} as const satisfies Record<BackupTable, Classified>;

export interface RuleOf { table: string; rule: RestoreRule }

/** Every rule in writing order. `addonTables`: tables that installed add-ons say may be added back (`tables.restore` in addon.ts). */
export function restoreRules(addonTables: readonly string[] = []): RuleOf[] {
  const own = Object.entries(RESTORE as Record<string, Classified>).flatMap(([table, c]) => ("never" in c ? [] : c.map((rule) => ({ table, rule }))));
  return [...own, ...addonTables.map((table) => ({ table, rule: add("addons") as RestoreRule }))];
}

/** Columns that only say when or by whom: a row where nothing else differs is the same row. */
export const STAMPS: ReadonlySet<string> = new Set(["updated_at", "updated_by", "computed_at", "rate_updated_at"]);
/** Never written to a backup. */
export const SECRET_COLUMNS: Record<string, readonly string[]> = { brands: ["analytics_salt"] };
