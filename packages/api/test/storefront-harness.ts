import { esc, headTags } from "@shopiflare/shared";
import type { PageMeta, SiteContext, Theme, ThemeManifest } from "@shopiflare/shared";
import type { Env } from "../src/env.ts";
import { handlePublicApi } from "../src/public/api.ts";
import { resetContentVersionCache } from "../src/public/cache.ts";
import { resetStoreBaseMemo } from "../src/services/storefront-context.ts";
import { handleSite } from "../src/storefront/routes.ts";
import { createThemeRegistry } from "../src/storefront/themes.ts";
import { ShimD1 } from "./d1-shim.ts";

// Test harness for the storefront: a real (SQLite-backed) D1 with the real migrations, a fake theme that records what the
// Worker handed it, and a Map-backed Cache. The fake theme never imports site/.

export interface Call {
  name: string;
  ctx: SiteContext;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data: any;
}

export interface FakeTheme extends Theme {
  calls: Call[];
  last(): Call;
  /** Page body content marker, so tests can assert which template produced a response. */
}

export function fakeTheme(id = "fake", manifest?: ThemeManifest): FakeTheme {
  const calls: Call[] = [];
  const doc = (name: string, ctx: SiteContext, meta: PageMeta, extra = ""): string =>
    `<!doctype html><html><head>${headTags(ctx, meta)}</head><body data-page="${name}" data-currency="${esc(ctx.currency)}">${extra}</body></html>`;
  const make = (name: string) => (ctx: SiteContext, data: { meta: PageMeta } & Record<string, unknown>): string => {
    calls.push({ name, ctx, data });
    return doc(name, ctx, data.meta, name === "page" ? String((data as { bodyHtml?: string }).bodyHtml ?? "") : "");
  };
  const theme = {
    id,
    ...(manifest ? { manifest } : {}),
    calls,
    last: () => calls[calls.length - 1]!,
    home: make("home"),
    collection: make("collection"),
    product: make("product"),
    checkout: make("checkout"),
    confirmation: make("confirmation"),
    trackForm: make("trackForm"),
    trackResult: make("trackResult"),
    contact: make("contact"),
    page: make("page"),
    notFound: (ctx: SiteContext, meta: PageMeta) => {
      calls.push({ name: "notFound", ctx, data: { meta } });
      return doc("notFound", ctx, meta);
    },
  } as unknown as FakeTheme;
  return theme;
}

export class MapCache {
  readonly store = new Map<string, Response>();
  puts = 0;
  async match(req: Request): Promise<Response | undefined> {
    return this.store.get(req.url)?.clone();
  }
  async put(req: Request, res: Response): Promise<void> {
    this.puts++;
    this.store.set(req.url, res.clone());
  }
}

export interface Harness {
  db: ShimD1;
  env: Env;
  theme: FakeTheme;
  cache: MapCache;
  site(path: string, init?: RequestInit & { country?: string | null; useCache?: boolean }): Promise<Response>;
  api(path: string, init?: RequestInit & { country?: string | null }): Promise<Response | null>;
  json(path: string, body: unknown, init?: { ip?: string; country?: string | null }): Promise<Response | null>;
  html(res: Response): Promise<string>;
}

export const ORIGIN = "https://shop.test";

/**
 * Builds a fresh store. The seed brand has two collections and draft products; `withCatalog` adds three ACTIVE products
 * (two handhelds, one accessory) priced in the two enabled currencies, plus one draft and one unpriced product.
 */
export function makeHarness(options: { withCatalog?: boolean; media?: R2Bucket; selectable?: { themes: FakeTheme[]; defaultThemeId: string } } = {}): Harness {
  const db = new ShimD1();
  const env = { DB: db, ASSETS: { fetch: async () => new Response("asset") }, ...(options.media ? { MEDIA: options.media } : {}) } as unknown as Env;
  resetContentVersionCache();
  resetStoreBaseMemo(env);
  if (options.withCatalog !== false) addCatalog(db);
  const theme = options.selectable?.themes[0] ?? fakeTheme();
  const registry = createThemeRegistry(options.selectable ? { themes: options.selectable.themes, defaultThemeId: options.selectable.defaultThemeId } : { theme });
  const cache = new MapCache();
  const waits: Promise<unknown>[] = [];
  const waitUntil = (p: Promise<unknown>): void => void waits.push(p);
  const h: Harness = {
    db,
    env,
    theme,
    cache,
    async site(path, init = {}) {
      const { country = null, useCache = true, ...rest } = init;
      const res = await handleSite(new Request(`${ORIGIN}${path}`, rest), env, { themes: registry, cache: useCache ? cache : undefined, waitUntil, visitorCountry: country });
      await Promise.all(waits.splice(0));
      return res ?? new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "content-type": "application/json" } });
    },
    async api(path, init = {}) {
      const { country = null, ...rest } = init;
      return handlePublicApi(new Request(`${ORIGIN}${path}`, rest), env, { waitUntil, visitorCountry: country });
    },
    async json(path, body, init = {}) {
      return h.api(path, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": init.ip ?? "203.0.113.7" },
        body: JSON.stringify(body),
        country: init.country ?? null,
      });
    },
    html: (res) => res.text(),
  };
  return h;
}

export function addCatalog(db: ShimD1): void {
  const r = db.raw;
  r.exec(`
    UPDATE collections SET image_r2_key = NULL;
    INSERT INTO products (id, brand_id, collection_id, slug, title, subtitle, description_html, specs_json, highlights_json, status, featured, sort_order, tags, related_json) VALUES
      ('prd_a', 1, 'col_handhelds', 'alpha', 'Alpha <b>One</b>', 'First handheld', '<p>Alpha description <script>alert(1)</script></p>', '[{"label":"Screen","value":"4 inch"},{"label":"","value":"skip"}]', '["Tracked shipping"]', 'active', 1, 1, 'badge:P1', NULL),
      ('prd_b', 1, 'col_handhelds', 'bravo', 'Bravo Two', NULL, '<p>Bravo</p>', NULL, NULL, 'active', 0, 2, NULL, '["charlie"]'),
      ('prd_c', 1, 'col_loot', 'charlie', 'Charlie Case', NULL, '<p>Case</p>', NULL, NULL, 'active', 0, 3, NULL, NULL),
      ('prd_d', 1, 'col_loot', 'draft-one', 'Draft One', NULL, '<p>Draft</p>', NULL, NULL, 'draft', 0, 4, NULL, NULL),
      ('prd_e', 1, 'col_loot', 'no-price', 'No Price', NULL, '<p>x</p>', NULL, NULL, 'active', 0, 5, NULL, NULL);
    INSERT INTO product_variants (id, brand_id, product_id, sku, title, option1_name, option1_value, option2_name, option2_value, base_price_usd_minor, in_stock, sort_order) VALUES
      ('var_a1', 1, 'prd_a', 'T-A1', 'Black / 64 GB', 'Colour', 'Black', 'Storage', '64 GB', 10000, 1, 1),
      ('var_a2', 1, 'prd_a', 'T-A2', 'White / 64 GB', 'Colour', 'White', 'Storage', '64 GB', 10500, 1, 2),
      ('var_a3', 1, 'prd_a', 'T-A3', 'Black / 128 GB', 'Colour', 'Black', 'Storage', '128 GB', 12000, 0, 3),
      ('var_b1', 1, 'prd_b', 'T-B1', 'Default', NULL, NULL, NULL, NULL, 15000, 1, 1),
      ('var_c1', 1, 'prd_c', 'T-C1', 'Default', NULL, NULL, NULL, NULL, 2599, 1, 1),
      ('var_c2', 1, 'prd_c', 'T-C2', 'Sold out', NULL, NULL, NULL, NULL, 2599, 0, 2),
      ('var_d1', 1, 'prd_d', 'T-D1', 'Default', NULL, NULL, NULL, NULL, 999, 1, 1),
      ('var_e1', 1, 'prd_e', 'T-E1', 'Default', NULL, NULL, NULL, NULL, 999, 1, 1);
    INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES
      ('var_a1', 1, 'USD', 10000, 'auto'), ('var_a1', 1, 'AUD', 15099, 'auto'),
      ('var_a2', 1, 'USD', 10500, 'auto'), ('var_a2', 1, 'AUD', 15999, 'auto'),
      ('var_a3', 1, 'USD', 12000, 'auto'), ('var_a3', 1, 'AUD', 18099, 'auto'),
      ('var_b1', 1, 'USD', 15000, 'auto'), ('var_b1', 1, 'AUD', 22599, 'auto'),
      ('var_c1', 1, 'USD', 2599, 'auto'),  ('var_c1', 1, 'AUD', 3999, 'auto'),
      ('var_c2', 1, 'USD', 2599, 'auto'),  ('var_c2', 1, 'AUD', 3999, 'auto'),
      ('var_d1', 1, 'USD', 999, 'auto'),   ('var_d1', 1, 'AUD', 1499, 'auto');
    INSERT INTO product_media (id, brand_id, product_id, kind, r2_key, external_url, alt_text, sort_order, poster_r2_key) VALUES
      ('med_a1', 1, 'prd_a', 'image', 'media/2026/12/a-1.webp', NULL, 'Alpha front', 1, NULL),
      ('med_a2', 1, 'prd_a', 'image', 'media/2026/12/a-2.webp', NULL, NULL, 2, NULL),
      ('med_a3', 1, 'prd_a', 'video_youtube', NULL, 'https://youtu.be/dQw4w9WgXcQ', 'Alpha video', 3, NULL),
      ('med_a4', 1, 'prd_a', 'video_r2', 'media/2026/12/a-clip.mp4', NULL, 'Alpha clip', 4, 'media/2026/12/a-clip-poster.webp'),
      ('med_a5', 1, 'prd_a', 'video_r2', 'media/2026/12/a-clip2.mp4', NULL, 'Alpha clip two', 5, NULL),
      ('med_c1', 1, 'prd_c', 'image', NULL, 'https://cdn.example/c.webp', 'Case', 1, NULL);
    INSERT INTO product_content (id, brand_id, product_id, kind, title, body_html, sort_order) VALUES
      ('pc_1', 1, 'prd_a', 'faq', 'Does it work?', '<p>Yes <img src=x onerror=alert(1)></p>', 1),
      ('pc_2', 1, 'prd_a', 'in_box', 'Handheld', '<p>One</p>', 1),
      ('pc_3', 1, 'prd_a', 'accordion', 'Care', '<p>Keep dry</p>', 1),
      ('pc_4', 1, 'prd_a', 'feature', 'Ignored', '<p>x</p>', 1);
    INSERT INTO feature_blocks (id, brand_id, product_id, tagline, title, layout, bg_color, mobile_format, sort_order, active) VALUES
      ('fb_1', 1, 'prd_a', 'POWER-UPS', 'Highlights', 'cards', 'yellow', 'swipe', 1, 1),
      ('fb_2', 1, 'prd_a', NULL, 'Hidden', 'rows', 'red', 'stack', 2, 0);
    INSERT INTO feature_block_items (id, brand_id, block_id, media_kind, r2_key, external_url, poster_r2_key, alt_text, tagline, title, body_html, cta_label, cta_url, sort_order) VALUES
      ('fi_1', 1, 'fb_1', 'image', 'media/2026/12/f1.webp', NULL, NULL, 'Feature one', NULL, 'One', '<p>Body</p>', NULL, NULL, 1),
      ('fi_2', 1, 'fb_1', 'video_youtube', NULL, 'https://youtu.be/dQw4w9WgXcQ', 'media/2026/12/poster.webp', 'Video', NULL, 'Two', '<p>Body</p>', NULL, NULL, 2),
      ('fi_3', 1, 'fb_1', 'video_r2', 'media/2026/12/v.mp4', NULL, NULL, 'No poster', NULL, 'Three', '<p>Body</p>', NULL, NULL, 3);
    UPDATE brands SET content_version = content_version + 1;
  `);
}

/** Inserts an order (and one item and a "created" event) directly. Returns the public token. */
export function addOrder(
  db: ShimD1,
  o: { number?: number; email?: string; name?: string; status?: string; token?: string; session?: string; tracking?: string | null; carrier?: string | null; events?: { type: string; at: string }[] } = {},
): { token: string; session: string; number: number } {
  const number = o.number ?? 1001;
  const token = o.token ?? `tok${String(number).padStart(4, "0")}ABCDEFGHIJKLMNOP`;
  const session = o.session ?? `cs_test_session${number}`;
  const id = `ord_${number}`;
  db.raw
    .prepare(
      "INSERT INTO orders (id, brand_id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor, fulfillment_status, tracking_number, tracking_carrier, public_token, created_at) VALUES (?, 1, ?, ?, ?, ?, '12 Secret Street', 'Sydney', '2000', 'AU', 'AUD', 15099, 15099, ?, ?, ?, ?, '2026-11-18 21:03:00')",
    )
    .run(id, number, session, o.email ?? "alex@example.com", o.name ?? "Alex Sample", o.status ?? "unfulfilled", o.tracking ?? null, o.carrier ?? null, token);
  db.raw
    .prepare("INSERT INTO order_items (id, order_id, brand_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor) VALUES (?, ?, 1, 'prd_a', 'var_a1', 'T-A1', 'Alpha One', 'Black / 64 GB', 1, 15099)")
    .run(`oit_${number}`, id);
  const events = o.events ?? [{ type: "created", at: "2026-11-18 21:03:00" }];
  events.forEach((e, i) => db.raw.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor, created_at) VALUES (?, ?, 1, ?, 'm', 'test', ?)").run(`oev_${number}_${i}`, id, e.type, e.at));
  return { token, session, number };
}

export function setBlock(db: ShimD1, key: string, value: unknown): void {
  db.raw.prepare("INSERT INTO content_blocks (brand_id, key, value_json) VALUES (1, ?, ?) ON CONFLICT (brand_id, key) DO UPDATE SET value_json = excluded.value_json").run(key, typeof value === "string" ? value : JSON.stringify(value));
}

/** Simulates an admin write: bumps the content version and forgets the isolate memos (as a new 30 s window would). */
export function bumpVersion(h: Harness): void {
  h.db.raw.exec("UPDATE brands SET content_version = content_version + 1");
  resetContentVersionCache();
  resetStoreBaseMemo(h.env);
}
