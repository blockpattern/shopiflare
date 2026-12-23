import { getBrandId, mediaUrl } from "@shopiflare/shared";
import type { AnnouncementView, FooterView, MarqueeView, NavLink, PolicyCopy, SiteContext, ThemeManifest, ThemeSectionDef } from "@shopiflare/shared";
import { type ContentBlockTypes, DEFAULT_FOOTER_DISCLAIMER, parseContentBlock } from "../content/schemas.ts";
import type { Env } from "../env.ts";
import { STOCK_SETTINGS_KEY, type StockSettings, parseStockSettings } from "./stock.ts";
import { ACCOUNTS_KEY, accountsOn } from "./accounts-config.ts";
import { fillPlaceholders, parseStringArray } from "./storefront-util.ts";

// Builds the `SiteContext` every storefront page shares: store facts, currency choice, navigation, marquee,
// announcement, footer and the policy copy. All of it comes from D1 (brands, brand_currencies, content_blocks, nav_items,
// collections, pages); nothing store-specific is hard-coded here.
//
// Cost: one D1 batch (5 statements, all indexed by brand_id) per isolate per 30 seconds. The result is memoised in the
// isolate (keyed by the DB binding object) so a page-cache miss, a 404 or a bot does not touch D1 for it again.
// An admin write bumps `brands.content_version`; the page router compares it with the memo and reloads on a mismatch, so a
// page is never rendered from older data than the version it is cached under.

export interface BaseBrand {
  id: number;
  name: string;
  domain: string;
  orderPrefix: string;
  supportEmail: string;
  legalName: string | null;
  abn: string | null;
  businessAddress: string | null;
  phone: string | null;
  defaultCurrency: string;
  allowedCountries: string[];
  contentVersion: number;
  logoR2Key: string | null;
  /** `brands.theme_id` and `brands.theme_settings_json`: only used by an install that offers several themes. */
  themeId: string | null;
  themeSettingsJson: string | null;
  /** The store sells at least one digital product. */
  hasDigital: boolean;
  /** Customer accounts are on (Settings) and codes can be sent. */
  accounts: boolean;
}

export interface BaseCurrency {
  currency: string;
  symbol: string;
  countries: string[];
}

export interface BaseCollection {
  id: string;
  slug: string;
  title: string;
  descriptionHtml: string | null;
  imageR2Key: string | null;
  hasProducts: boolean;
}

export interface StoreBase {
  /** Sections the active theme brings itself (ThemeManifest.sections). Set per request, by whoever chose the theme. */
  sectionDefs?: readonly ThemeSectionDef[];
  /** Set with sectionDefs, for a theme with a manifest: the playful default words of the first design are left out, and its picture is ready. */
  themed?: { id: string; picture?: ThemeManifest["picture"] };
  brand: BaseBrand;
  currencies: BaseCurrency[];
  blocks: ContentBlockTypes;
  nav: { header: NavLink[]; footer: NavLink[] };
  collections: BaseCollection[];
  policyPages: { slug: string; title: string; path: string }[];
  stock: StockSettings;
}

const BASE_TTL_MS = 30_000;
const memo = new WeakMap<object, { at: number; base: StoreBase | null }>();

/** Test hook: forget memoised store data. */
export function resetStoreBaseMemo(env?: Env): void {
  if (env) memo.delete(env.DB);
}

/**
 * Loads (and memoises) everything the shell of every page needs. Null when the brand row does not exist. `remember: false` reads without
 * touching the memo: the admin's preview uses it, so a preview can never change what a visitor's request finds there.
 */
export async function loadStoreBase(env: Env, nowMs: number = Date.now(), force = false, remember = true): Promise<StoreBase | null> {
  const hit = memo.get(env.DB);
  if (!force && hit && nowMs - hit.at < BASE_TTL_MS) return hit.base;
  const brandId = getBrandId(env);
  const [brandRes, curRes, blockRes, navRes, linkRes] = await env.DB.batch([
    env.DB.prepare(
      "SELECT id, name, domain, order_prefix, support_email, legal_name, abn, business_address, phone, default_currency, allowed_countries, content_version, logo_r2_key, theme_id, theme_settings_json, " +
        "EXISTS (SELECT 1 FROM products p WHERE p.brand_id = brands.id AND p.requires_shipping = 0 AND p.status = 'active') AS has_digital FROM brands WHERE id = ? AND active = 1",
    ).bind(brandId),
    env.DB.prepare("SELECT currency, symbol, countries_json FROM brand_currencies WHERE brand_id = ? AND enabled = 1 ORDER BY currency").bind(brandId),
    env.DB.prepare("SELECT key, value_json FROM content_blocks WHERE brand_id = ?").bind(brandId),
    env.DB.prepare("SELECT menu, label, url FROM nav_items WHERE brand_id = ? ORDER BY menu, sort_order, id").bind(brandId),
    env.DB.prepare(
      "SELECT 'c' AS k, c.id AS id, c.slug AS slug, c.title AS title, c.description_html AS description_html, c.image_r2_key AS image_r2_key, c.sort_order AS ord, " +
        "EXISTS (SELECT 1 FROM products p WHERE p.brand_id = c.brand_id AND p.collection_id = c.id AND p.status = 'active') AS has_products " +
        "FROM collections c WHERE c.brand_id = ? AND c.active = 1 " +
        "UNION ALL SELECT CASE pg.kind WHEN 'page' THEN 'g' ELSE 'p' END, pg.id, pg.slug, pg.title, NULL, NULL, 0, 1 FROM pages pg WHERE pg.brand_id = ? AND pg.kind IN ('policy', 'page') AND pg.published = 1 " +
        "ORDER BY 1, 7, 4",
    ).bind(brandId, brandId),
  ]);
  const b = (brandRes as D1Result<{ id: number; name: string; domain: string; order_prefix: string; support_email: string; legal_name: string | null; abn: string | null; business_address: string | null; phone: string | null; default_currency: string; allowed_countries: string; content_version: number; logo_r2_key: string | null; theme_id: string | null; theme_settings_json: string | null; has_digital: number }>).results[0];
  if (!b) {
    if (remember) memo.set(env.DB, { at: nowMs, base: null });
    return null;
  }
  const cur = (curRes as D1Result<{ currency: string; symbol: string; countries_json: string | null }>).results;
  const blockRows = (blockRes as D1Result<{ key: string; value_json: string }>).results;
  const navRows = (navRes as D1Result<{ menu: string; label: string; url: string }>).results;
  const linkRows = (linkRes as D1Result<{ k: string; id: string; slug: string; title: string; description_html: string | null; image_r2_key: string | null; has_products: number }>).results;

  const blocks = blocksFromRows(blockRows);
  const base: StoreBase = {
    brand: {
      id: b.id,
      name: b.name,
      domain: b.domain,
      orderPrefix: b.order_prefix,
      supportEmail: b.support_email,
      legalName: b.legal_name,
      abn: b.abn,
      businessAddress: b.business_address,
      phone: b.phone,
      defaultCurrency: b.default_currency,
      allowedCountries: parseStringArray(b.allowed_countries).map((c) => c.toUpperCase()),
      contentVersion: b.content_version,
      logoR2Key: b.logo_r2_key,
      themeId: b.theme_id,
      themeSettingsJson: b.theme_settings_json,
      hasDigital: b.has_digital === 1,
      accounts: accountsOn(env, blockRows.find((r) => r.key === ACCOUNTS_KEY)?.value_json),
    },
    currencies: cur.map((r) => ({ currency: r.currency, symbol: r.symbol, countries: parseStringArray(r.countries_json).map((c) => c.toUpperCase()) })),
    blocks,
    nav: {
      header: navRows.filter((r) => r.menu === "header").map((r) => ({ label: r.label, url: r.url })),
      footer: navRows.filter((r) => r.menu === "footer").map((r) => ({ label: r.label, url: r.url })),
    },
    stock: parseStockSettings(blockRows.find((r) => r.key === STOCK_SETTINGS_KEY)?.value_json),
    collections: linkRows.filter((r) => r.k === "c").map((r) => ({ id: r.id, slug: r.slug, title: r.title, descriptionHtml: r.description_html, imageR2Key: r.image_r2_key, hasProducts: r.has_products === 1 })),
    policyPages: linkRows.filter((r) => r.k === "p" || r.k === "g").map((r) => ({ slug: r.slug, title: r.title, path: `/${r.k === "g" ? "pages" : "policies"}/${r.slug}` })),
  };
  if (remember) memo.set(env.DB, { at: nowMs, base });
  return base;
}

function blocksFromRows(rows: { key: string; value_json: string }[]): ContentBlockTypes {
  const byKey = new Map(rows.map((r) => [r.key, r.value_json]));
  return {
    marquee: parseContentBlock("marquee", byKey.get("marquee")),
    announcement: parseContentBlock("announcement", byKey.get("announcement")),
    home_sections: parseContentBlock("home_sections", byKey.get("home_sections")),
    footer: parseContentBlock("footer", byKey.get("footer")),
    trust_strip: parseContentBlock("trust_strip", byKey.get("trust_strip")),
    policy_copy: parseContentBlock("policy_copy", byKey.get("policy_copy")),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Currency choice

export type CurrencySource = "query" | "country" | "default";

/**
 * The visitor's country picks the currency (Cloudflare's `request.cf.country`, matched against each enabled currency's
 * `countries_json`), falling back to the brand default. There is no visitor-facing selector and no cookie. `?currency=` is a
 * non-sticky override for the owner and for tests. Only currencies enabled for the brand are ever chosen.
 */
export function resolveCurrency(base: StoreBase, input: { query?: string | null | undefined; country?: string | null | undefined }): { currency: string; symbol: string; source: CurrencySource } {
  const enabled = new Map(base.currencies.map((c) => [c.currency, c]));
  const norm = (v: string | null | undefined): string | null => {
    const u = (v ?? "").trim().toUpperCase();
    return /^[A-Z]{3}$/.test(u) && enabled.has(u) ? u : null;
  };
  const q = norm(input.query);
  if (q) return { currency: q, symbol: enabled.get(q)!.symbol, source: "query" };
  const country = /^[A-Za-z]{2}$/.test(input.country ?? "") ? input.country!.toUpperCase() : null;
  if (country) {
    const match = base.currencies.find((r) => r.countries.includes(country));
    if (match) return { currency: match.currency, symbol: match.symbol, source: "country" };
  }
  const def = enabled.get(base.brand.defaultCurrency) ?? base.currencies[0];
  if (def) return { currency: def.currency, symbol: def.symbol, source: "default" };
  // No currency is enabled at all (a brand-new store): keep the default code so pages render; they will list no products.
  return { currency: base.brand.defaultCurrency, symbol: "", source: "default" };
}

// ---------------------------------------------------------------------------------------------------------------------
// Context

export interface ContextInput {
  url: URL;
  /** Raw `request.cf.country`. */
  country: string | null;
  mediaBaseUrl?: string | undefined;
  /** Where the active theme's static files are served. Default `/s`. */
  assetBase?: string | undefined;
  /** The active theme's validated customisation values (see `resolveActiveTheme`). Omitted for a theme without settings. */
  themeSettings?: Record<string, string> | undefined;
}

export interface BuiltContext {
  ctx: SiteContext;
  currencySource: CurrencySource;
  /** The country part of the page-cache key: the visitor's country when it is one we ship to, otherwise "". */
  cacheCountry: string;
}

/** The same for every visitor, because public pages are cached: never a name, never "sign out". */
const ACCOUNT_LINK: NavLink = { label: "Account", url: "/account" };
const SUPPORT_SLUG = /ship|deliver|return|refund|warrant|about/i;

export function policyCopyOf(base: StoreBase): PolicyCopy {
  const p = base.blocks.policy_copy;
  return { dispatch: p.dispatch, deliveryFootnote: p.deliveryFootnote, warranty: p.warranty, returns: p.returns, shipping: p.shipping };
}

/** Placeholder values for `{storeName}`, `{shipping}`, `{dispatch}`, `{warranty}`, `{returns}`, `{deliveryFootnote}`. */
export function placeholderVars(base: StoreBase): Record<string, string> {
  const p = base.blocks.policy_copy;
  return { storeName: base.brand.name, shipping: p.shipping, dispatch: p.dispatch, warranty: p.warranty, returns: p.returns, deliveryFootnote: p.deliveryFootnote };
}

export function buildSiteContext(base: StoreBase, input: ContextInput, preview = false): BuiltContext {
  const picked = resolveCurrency(base, { query: input.url.searchParams.get("currency"), country: input.country });
  const vars = placeholderVars(base);
  const policy = policyCopyOf(base);
  const blocks = fillPlaceholders(base.blocks, vars);

  const country = /^[A-Za-z]{2}$/.test(input.country ?? "") ? input.country!.toUpperCase() : null;
  const visitorCountry = country && base.brand.allowedCountries.includes(country) ? country : null;
  // "XX" is Cloudflare's "unknown country"; it is not a place we could have launched in, so no notice for it.
  const outsideMarkets = country !== null && country !== "XX" && visitorCountry === null && base.brand.allowedCountries.length > 0;

  const live = base.collections.filter((c) => c.hasProducts);
  const headerNav: NavLink[] = base.nav.header.length > 0 ? base.nav.header : [...live.map((c) => ({ label: c.title, url: `/collections/${c.slug}` })), { label: "Track order", url: "/track" }, { label: "Contact", url: "/contact" }];
  const supportLinks: NavLink[] = [{ label: "Track your order", url: "/track" }, { label: "Contact us", url: "/contact" }, ...(base.brand.accounts ? [ACCOUNT_LINK] : []), ...base.policyPages.filter((p) => SUPPORT_SLUG.test(p.slug)).map((p) => ({ label: p.title, url: p.path }))];
  const legalLinks: NavLink[] = base.policyPages.filter((p) => !SUPPORT_SLUG.test(p.slug)).map((p) => ({ label: p.title, url: p.path }));
  const derivedColumns = [
    { title: "Shop", links: live.length > 0 ? live.map((c) => ({ label: c.title, url: `/collections/${c.slug}` })) : [{ label: "All products", url: "/collections/all" }] },
    { title: "Support", links: supportLinks },
    ...(legalLinks.length > 0 ? [{ title: "Legal", links: legalLinks }] : []),
  ];
  const footerNav: NavLink[] = base.nav.footer.length > 0 ? base.nav.footer : derivedColumns.flatMap((c) => c.links);

  const marquee: MarqueeView | null = blocks.marquee.enabled && blocks.marquee.items.length > 0 ? { enabled: true, items: blocks.marquee.items, speedSeconds: blocks.marquee.speedSeconds } : null;
  const announcement: AnnouncementView | null = blocks.announcement.enabled && blocks.announcement.text !== "" ? { enabled: true, text: blocks.announcement.text, url: blocks.announcement.url } : null;
  const footer: FooterView = {
    tagline: blocks.footer.tagline,
    columns: blocks.footer.columns.length > 0 ? blocks.footer.columns.map((c) => ({ title: c.title, links: c.links.map((l) => ({ label: l.label, url: l.url })) })) : (base.nav.footer.length > 0 ? [{ title: "Links", links: base.nav.footer }] : derivedColumns),
    disclaimer: blocks.footer.disclaimer.trim() !== "" ? blocks.footer.disclaimer : fillPlaceholders(DEFAULT_FOOTER_DISCLAIMER, vars),
  };

  const origin = `https://${base.brand.domain}`;
  const mediaBase = (input.mediaBaseUrl ?? "").replace(/\/+$/, "") || "/media";
  const ctx: SiteContext = {
    store: {
      name: base.brand.name,
      domain: base.brand.domain,
      supportEmail: base.brand.supportEmail,
      legalName: base.brand.legalName,
      abn: base.brand.abn,
      businessAddress: base.brand.businessAddress,
      phone: base.brand.phone,
      allowedCountries: base.brand.allowedCountries,
      currencies: base.currencies.map((c) => ({ currency: c.currency, symbol: c.symbol })),
      defaultCurrency: base.brand.defaultCurrency,
      logoUrl: base.brand.logoR2Key ? mediaUrl({ mediaBase }, { r2Key: base.brand.logoR2Key, externalUrl: null }) : null,
    },
    currency: picked.currency,
    currencySymbol: picked.symbol,
    visitorCountry,
    outsideMarkets,
    nav: { header: headerNav, footer: footerNav },
    marquee,
    announcement,
    footer,
    policy,
    canonicalUrl: `${origin}${input.url.pathname}`,
    assetBase: input.assetBase ?? "/s",
    mediaBase,
    contentVersion: base.brand.contentVersion,
    preview,
    ...(base.brand.accounts && !headerNav.some((l) => l.url === ACCOUNT_LINK.url) ? { account: ACCOUNT_LINK } : {}),
    ...(input.themeSettings ? { themeSettings: input.themeSettings } : {}),
  };
  return { ctx, currencySource: picked.source, cacheCountry: outsideMarkets ? "OUT" : (visitorCountry ?? "") };
}

/** Absolute URL for a site path. */
export function absoluteUrl(ctx: Pick<SiteContext, "store">, path: string): string {
  return `https://${ctx.store.domain}${path.startsWith("/") ? path : `/${path}`}`;
}

/** Absolute URL for a media/asset URL that may be site-relative. */
export function absolutize(ctx: Pick<SiteContext, "store">, url: string): string {
  if (!url) return "";
  return /^https?:\/\//i.test(url) ? url : absoluteUrl(ctx, url);
}
