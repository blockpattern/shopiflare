import { canonicalTimeZone } from "../analytics/time.ts";
import { CollectionLayoutSchema, ProductLayoutSchema, StaticPageLayoutSchema, parseStoredLayout } from "../content/page-layouts.ts";
import { CONTENT_SCHEMAS, SafeUrlSchema, type ContentKey } from "../content/schemas.ts";
import { PAYMENT_STATES } from "./customers-orders.ts";
import { MESSAGE_STATUSES } from "./inbox.ts";
import { FULFILLMENT_STATES } from "./orders-admin.ts";
import { SLUG_RE, hasMarker, parseYouTubeId } from "./products-common.ts";
import { safeHref, sanitizeHtml } from "./products-html.ts";
import { CONTENT_KINDS } from "./products-media.ts";
import type { Column } from "./backup-store.ts";

// A backup file from a computer can hold anything. Before a row of it is kept, it passes the rules the admin applies when somebody saves the same
// thing: HTML through the same allow-list, links and pictures only of the kinds that are allowed, content blocks and layouts through their schemas.
// A backup this store made itself and that is unchanged (its checksums match the copy in the private bucket) skips this: it is the store's own data.

export type Value = string | number | null;
export type Row = Record<string, Value>;
export interface Notes { /** Texts, links or settings that were changed or emptied. */ cleaned: number; /** Rows left out. */ dropped: number }

const MEDIA_KEY = /^media\/[A-Za-z0-9._\/-]{1,280}$/;
const CURRENCY = /^[A-Z]{3}$/;
const COUNTRY = /^[A-Z]{2}$/;
const EMAIL = /^[^\s@<>"']{1,200}@[^\s@<>"']{1,200}$/;
const MAX_MINOR = 9_999_999_999;

class Drop extends Error {}
const drop = (): never => { throw new Drop(); };

type Clean = (r: Row, fix: (col: string, to: Value) => void) => void;

const has = (r: Row, col: string): boolean => r[col] !== undefined && r[col] !== null;
const oneOf = (r: Row, col: string, list: readonly string[]): void => { if (has(r, col) && !list.includes(String(r[col]))) drop(); };
const amount = (r: Row, col: string, min = 0): void => { if (has(r, col) && !(typeof r[col] === "number" && r[col] >= min && r[col] <= MAX_MINOR)) drop(); };
const html = (r: Row, fix: (c: string, v: Value) => void, col: string): void => { if (has(r, col)) fix(col, sanitizeHtml(String(r[col]))); };
const picture = (r: Row, fix: (c: string, v: Value) => void, ...cols: string[]): void => {
  for (const c of cols) if (has(r, c) && (!MEDIA_KEY.test(String(r[c])) || String(r[c]).includes(".."))) fix(c, null);
};
const parse = (v: Value | undefined): unknown => {
  try { return JSON.parse(String(v)); } catch { return undefined; }
};
const list = (r: Row, fix: (c: string, v: Value) => void, col: string, ok: (x: unknown) => boolean): void => {
  if (!has(r, col)) return;
  const v = parse(r[col]);
  if (!Array.isArray(v)) fix(col, null);
  else if (!v.every(ok)) fix(col, JSON.stringify(v.filter(ok)));
};
const text = (x: unknown): boolean => typeof x === "string";
const layout = (r: Row, fix: (c: string, v: Value) => void, schema: Parameters<typeof parseStoredLayout>[0]): void => {
  if (!has(r, "page_layout_json")) return;
  const v = parseStoredLayout(schema, String(r["page_layout_json"]));
  fix("page_layout_json", v === null ? null : JSON.stringify(v));
};
const https = (v: Value | undefined): boolean => /^https:\/\/[^\s"'<>]+$/i.test(String(v));
const slug = (r: Row): void => { if (has(r, "slug") && !SLUG_RE.test(String(r["slug"]))) drop(); };

const CLEAN: Record<string, Clean> = {
  brands(r, fix) {
    if (!String(r["name"] ?? "").trim() || !EMAIL.test(String(r["support_email"])) || !CURRENCY.test(String(r["default_currency"]))) drop();
    if (!["none", "gst_inclusive"].includes(String(r["tax_mode"]))) drop();
    if (has(r, "tax_rate_bp") && !(Number(r["tax_rate_bp"]) >= 0 && Number(r["tax_rate_bp"]) <= 5000)) drop();
    const countries = parse(r["allowed_countries"]);
    if (!Array.isArray(countries) || countries.length === 0 || !countries.every((c) => typeof c === "string" && COUNTRY.test(c))) drop();
    if (has(r, "timezone") && canonicalTimeZone(String(r["timezone"])) === null) fix("timezone", "UTC");
    if (has(r, "theme_settings_json")) {
      // The values are checked against the theme's own list each time they are read (normalizeThemeSettings).
      const v = parse(r["theme_settings_json"]);
      if (typeof v !== "object" || v === null || Array.isArray(v)) fix("theme_settings_json", null);
    }
    if (has(r, "theme_id") && !/^[a-z0-9-]{1,40}$/.test(String(r["theme_id"]))) fix("theme_id", null);
    picture(r, fix, "logo_r2_key", "admin_logo_r2_key");
  },
  brand_currencies(r, fix) {
    if (!CURRENCY.test(String(r["currency"])) || !(Number(r["rate_micro"]) > 0) || String(r["symbol"] ?? "").length > 10) drop();
    list(r, fix, "countries_json", (c) => typeof c === "string" && COUNTRY.test(c));
  },
  collections(r, fix) {
    slug(r);
    html(r, fix, "description_html");
    picture(r, fix, "image_r2_key");
    layout(r, fix, CollectionLayoutSchema);
  },
  products(r, fix) {
    slug(r);
    oneOf(r, "status", ["draft", "active", "archived"]);
    html(r, fix, "description_html");
    layout(r, fix, ProductLayoutSchema);
    list(r, fix, "specs_json", (x) => typeof x === "object" && x !== null && text((x as Row)["label"]) && text((x as Row)["value"]));
    list(r, fix, "highlights_json", text);
    list(r, fix, "related_json", text);
    if (r["status"] === "active" && hasMarker(...Object.values(r).filter((v): v is string => typeof v === "string"))) fix("status", "draft");
  },
  product_variants(r) { amount(r, "base_price_usd_minor"); },
  variant_prices(r) {
    if (!CURRENCY.test(String(r["currency"]))) drop();
    amount(r, "amount_minor", 1);
    oneOf(r, "mode", ["auto", "manual"]);
  },
  product_media(r, fix) {
    oneOf(r, "kind", ["image", "video_r2", "video_youtube"]);
    picture(r, fix, "r2_key", "poster_r2_key");
    if (has(r, "external_url") && (r["kind"] === "video_youtube" ? parseYouTubeId(String(r["external_url"])) === null : !https(r["external_url"]))) drop();
    if (!has(r, "r2_key") && !has(r, "external_url")) drop();
  },
  product_content(r, fix) { oneOf(r, "kind", CONTENT_KINDS); html(r, fix, "body_html"); },
  feature_block_items(r, fix) {
    html(r, fix, "body_html");
    picture(r, fix, "r2_key", "poster_r2_key");
    if (has(r, "external_url") && !https(r["external_url"])) fix("external_url", null);
    if (has(r, "cta_url") && !SafeUrlSchema.safeParse(r["cta_url"]).success) fix("cta_url", null);
  },
  feature_blocks(r, fix) { if (has(r, "bg_color") && !/^[a-z0-9#-]{1,30}$/i.test(String(r["bg_color"]))) fix("bg_color", "yellow"); },
  suppliers(r) { if (!/^[a-z][a-z0-9_]{0,31}$/.test(String(r["kind"]))) drop(); },
  variant_sources(r, fix) {
    amount(r, "unit_cost_usd_minor");
    amount(r, "ship_cost_usd_minor");
    if (has(r, "supplier_url") && (safeHref(String(r["supplier_url"])) === null || !/^https?:\/\//i.test(String(r["supplier_url"])))) fix("supplier_url", null);
  },
  content_blocks(r, fix) {
    const key = String(r["key"]);
    const v = parse(r["value_json"]);
    if (typeof v !== "object" || v === null) return drop();
    const schema = CONTENT_SCHEMAS[key as ContentKey];
    // The other keys are settings: whoever reads them checks them against their schema and falls back to the default.
    if (!schema) return;
    const p = schema.safeParse(v);
    if (!p.success) return drop();
    fix("value_json", JSON.stringify(p.data));
  },
  pages(r, fix) {
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(String(r["slug"]))) drop();
    oneOf(r, "kind", ["page", "policy"]);
    layout(r, fix, StaticPageLayoutSchema);
    if (r["published"] === 1 && hasMarker(String(r["title"]), String(r["body_md"]))) fix("published", 0);
  },
  nav_items(r) {
    oneOf(r, "menu", ["header", "footer"]);
    if (!SafeUrlSchema.safeParse(r["url"]).success) drop();
  },
  media_assets(r) {
    if (!MEDIA_KEY.test(String(r["r2_key"])) || String(r["r2_key"]).includes("..")) drop();
    oneOf(r, "kind", ["image", "video"]);
  },
  export_profiles(r) { if (!Array.isArray(parse(r["columns_json"]))) drop(); },
  orders(r) {
    oneOf(r, "payment_status", PAYMENT_STATES);
    oneOf(r, "fulfillment_status", FULFILLMENT_STATES);
    for (const c of ["subtotal_minor", "total_minor", "refunded_minor"]) amount(r, c);
    amount(r, "number", 1);
    if (!CURRENCY.test(String(r["currency"]))) drop();
    if (has(r, "public_token") && !/^[A-Za-z0-9_-]{16,64}$/.test(String(r["public_token"]))) drop();
  },
  order_items(r) { amount(r, "unit_price_minor"); amount(r, "quantity", 1); },
  refunds(r) { oneOf(r, "status", ["pending", "succeeded", "failed"]); amount(r, "amount_minor"); },
  order_files(r) {
    // A key outside `files/` would turn a download link into a way to any object in the bucket, backups included.
    if (!/^files\/[A-Za-z0-9_\/-]{1,280}$/.test(String(r["r2_key"])) || !/^[A-Za-z0-9_-]{16,64}$/.test(String(r["token"]))) drop();
  },
  discount_codes(r, fix) {
    if (!["percent", "amount"].includes(String(r["kind"])) || !["all", "chosen"].includes(String(r["scope"] ?? "all"))) drop();
    if (has(r, "active") && r["active"] !== 0 && r["active"] !== 1) drop();
    if (has(r, "percent_bp") && !(Number(r["percent_bp"]) >= 1 && Number(r["percent_bp"]) <= 10_000)) drop();
    for (const c of ["amounts_json", "minimums_json"]) if (has(r, c)) { const v = parse(r[c]); if (typeof v !== "object" || v === null || Array.isArray(v) || !Object.entries(v).every(([k, n]) => CURRENCY.test(k) && Number.isSafeInteger(n) && (n as number) >= 0)) drop(); }
    list(r, fix, "product_ids_json", text);
    list(r, fix, "collection_ids_json", text);
  },
  discount_uses(r) { amount(r, "amount_minor"); },
  // The balance may be above the first amount: the owner can put money on a card.
  gift_cards(r) { amount(r, "initial_minor"); amount(r, "balance_minor"); if (!CURRENCY.test(String(r["currency"]))) drop(); },
  gift_card_entries(r) { amount(r, "balance_minor"); },
  contact_messages(r) { oneOf(r, "status", MESSAGE_STATUSES); },
  email_signups(r) { if (!EMAIL.test(String(r["email"]))) drop(); },
  email_optouts(r) { if (!EMAIL.test(String(r["email"]))) drop(); },
};

/** Tables whose rows have rules of their own. A test keeps this in step with the classification. */
export const CLEANED_TABLES: readonly string[] = Object.keys(CLEAN);

/** Type of every value, for all tables. The message of the first problem, or null. */
export function typeProblem(row: readonly unknown[], columns: readonly Column[]): string | null {
  for (let i = 0; i < columns.length; i++) {
    const v = row[i];
    const c = columns[i]!;
    if (v === null) {
      if (c.notnull || c.pk > 0) return `${c.name} is empty`;
    } else if (/INT/.test(c.type)) {
      if (!Number.isSafeInteger(v)) return `${c.name} is not a whole number`;
    } else if (/REAL|NUM|FLOA|DOUB/.test(c.type)) {
      if (typeof v !== "number") return `${c.name} is not a number`;
    } else if (typeof v !== "string") return `${c.name} is not text`;
    else if (v.includes("\u0000")) return `${c.name} has a character that is not allowed`;
  }
  return null;
}

/** Applies the table's rules to a row (changed in place). False: leave the row out. */
export function cleanRow(table: string, row: unknown[], columns: readonly Column[], notes: Notes): boolean {
  const r: Row = {};
  columns.forEach((c, i) => { r[c.name] = row[i] as Value; });
  // Ids go into web addresses and forms.
  if (typeof r["id"] === "string" && !/^[A-Za-z0-9_.:-]{1,200}$/.test(r["id"])) {
    notes.dropped += 1;
    return false;
  }
  const clean = CLEAN[table];
  if (!clean) return true;
  const at = (col: string): number => columns.findIndex((c) => c.name === col);
  try {
    clean(r, (col, to) => {
      if (r[col] === to) return;
      r[col] = to;
      row[at(col)] = to;
      notes.cleaned += 1;
    });
    return true;
  } catch (err) {
    if (!(err instanceof Drop)) throw err;
    notes.dropped += 1;
    return false;
  }
}
