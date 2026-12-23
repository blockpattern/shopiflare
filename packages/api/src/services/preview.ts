import { contrastProblems, getBrandId, normalizeThemeSettings, validateThemeSettings } from "@shopiflare/shared";
import type { CollectionData, HomeData, ProductCardView, ProductPageData } from "@shopiflare/shared";
import { z } from "zod";
import { CollectionLayoutSchema, ProductLayoutSchema, StaticPageLayoutSchema } from "../content/page-layouts.ts";
import { AnnouncementSchema, FooterSchema, HomeSectionsSchema, MarqueeSchema, PolicyCopySchema, TrustStripSchema } from "../content/schemas.ts";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { type PageDraft, renderPreview } from "../storefront/routes.ts";
import type { ThemeRegistry } from "../storefront/themes.ts";
import { MenusSchema } from "./navigation.ts";
import type { StoreBase } from "./storefront-context.ts";

// The admin's preview (POST /api/admin/preview): one storefront page drawn by the storefront's own code with changes that are not saved.
// It writes nothing, caches nothing and answers JSON ({ html }) on the admin hostname only; the admin shows the HTML in a sandboxed frame
// with scripts off. What may be previewed follows who may publish it: themes, colours and options are the owner's, content is anybody's
// who can save content. Drafts go through the same schemas as a save, so a preview never shows something that could not be published.

/** The same as the content save's schemas, all optional: only what changed is sent. */
const Blocks = z
  .object({ home_sections: HomeSectionsSchema, marquee: MarqueeSchema, announcement: AnnouncementSchema, footer: FooterSchema, trust_strip: TrustStripSchema, policy_copy: PolicyCopySchema })
  .partial()
  .strict();

const Input = z
  .object({
    /** A storefront path, or let the server choose a page with something on it. */
    path: z.string().trim().max(300).regex(/^\/(?!\/)[^\s\\]*$/, "must be a path on the store").optional(),
    pick: z.enum(["product", "category"]).optional(),
    themeId: z.string().trim().min(1).max(40).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
    blocks: Blocks.optional(),
    menus: MenusSchema.optional(),
    /** An unsaved section list for the page itself: a product, category or designed page. */
    layout: z.unknown().optional(),
    /** Show a product that is not published. */
    draft: z.boolean().optional(),
  })
  .strict();

export interface PreviewResult {
  html: string;
  /** The page that was drawn. */
  path: string;
  /** False when the page does not exist (the HTML is the store's own "not found" page). */
  found: boolean;
  /** True when sample products stand in because the store has none yet. */
  sample: boolean;
}

export async function previewPage(env: Env, themes: ThemeRegistry, who: { owner: boolean }, rawInput: unknown): Promise<PreviewResult> {
  const input = Input.parse(rawInput);

  let settings: Record<string, string> | undefined;
  if (input.themeId !== undefined || input.settings !== undefined) {
    if (!who.owner) throw new ServiceError("forbidden", "only the store owner can preview themes and colours", 403);
    if (!themes.selectable) throw new ServiceError("themes_not_selectable", "this store uses a single fixed theme", 409);
    const theme = input.themeId === undefined ? undefined : themes.get(input.themeId);
    if (!theme) throw new ServiceError("unknown_theme", "name one of the installed themes", 400);
    if (input.settings !== undefined) {
      if (!theme.manifest) throw new ServiceError("unknown_theme", `"${theme.id}" has no settings`, 400);
      // Hard-to-read colours are shown (that is how the owner sees why they are refused); anything malformed is not.
      const hard = new Set(contrastProblems(theme.manifest, normalizeThemeSettings(theme.manifest, input.settings)));
      const { values, problems } = validateThemeSettings(theme.manifest, input.settings);
      const bad = problems.filter((p) => !hard.has(p));
      if (bad.length) throw new ServiceError("invalid_settings", bad.join("; "), 400, { problems: bad });
      settings = values;
    }
  }

  const [path, empty] = await choosePath(env, input);
  const layout = input.layout === undefined ? undefined : layoutFor(path, input.layout);
  const fill = empty ? sampleProducts() : undefined;
  const draft: PageDraft = { ...(layout ? { layout } : {}), ...(input.draft ? { anyStatus: true } : {}), ...(fill ? { fill } : {}) };
  const { blocks, menus } = input;
  const res = await renderPreview(env, themes, {
    path,
    ...(input.themeId ? { themeId: input.themeId } : {}),
    ...(settings ? { settings } : {}),
    draft,
    ...(blocks || menus ? { change: (base: StoreBase): StoreBase => ({ ...base, blocks: { ...base.blocks, ...(blocks as Partial<StoreBase["blocks"]>) }, nav: { header: menus?.header ?? base.nav.header, footer: menus?.footer ?? base.nav.footer } }) } : {}),
  });
  if (!res) throw new ServiceError("not_previewable", "that page cannot be previewed", 400);
  if (res.status >= 500) throw new ServiceError("preview_failed", "the page could not be drawn", 500);
  return { html: await res.text(), path, found: res.status < 400, sample: fill?.used() ?? false };
}

/** The path to draw, and whether the store has no product to show (then samples stand in). At most one query. */
async function choosePath(env: Env, input: z.infer<typeof Input>): Promise<[string, boolean]> {
  const brandId = getBrandId(env);
  const row = await env.DB.prepare(
    "SELECT (SELECT slug FROM products WHERE brand_id = ? AND status = 'active' AND EXISTS (SELECT 1 FROM product_variants v JOIN variant_prices pr ON pr.variant_id = v.id WHERE v.product_id = products.id) ORDER BY featured DESC, sort_order, slug LIMIT 1) AS product, " +
      "(SELECT c.slug FROM collections c WHERE c.brand_id = ? AND c.active = 1 AND EXISTS (SELECT 1 FROM products p WHERE p.brand_id = c.brand_id AND p.collection_id = c.id AND p.status = 'active') ORDER BY c.sort_order, c.slug LIMIT 1) AS category",
  )
    .bind(brandId, brandId)
    .first<{ product: string | null; category: string | null }>();
  const empty = !row?.product;
  if (input.path !== undefined) return [input.path, empty && !input.draft];
  if (input.pick === "product") return [`/products/${row?.product ?? SAMPLE_SLUG}`, empty];
  if (input.pick === "category") return [`/collections/${row?.category ?? "all"}`, empty];
  return ["/", empty];
}

function layoutFor(path: string, raw: unknown): NonNullable<PageDraft["layout"]> {
  if (path.startsWith("/products/")) return ProductLayoutSchema.parse(raw);
  if (path.startsWith("/collections/")) return CollectionLayoutSchema.parse(raw);
  if (path.startsWith("/pages/")) return StaticPageLayoutSchema.parse(raw);
  throw new ServiceError("invalid_input", "layout: this page has no section list of its own", 400);
}

// ---------------------------------------------------------------------------------------------------------------------
// Samples: only in a preview, only while the store has no live product, always labelled as samples in the admin.

const SAMPLE_SLUG = "sample-product-1";
function sampleProducts(): NonNullable<PageDraft["fill"]> & { used(): boolean } {
  let used = false;
  const card = (n: number): ProductCardView => ({ id: `sample-${n}`, slug: `sample-product-${n}`, title: `Sample product ${n}`, subtitle: "Your own products appear here", fromAmountMinor: 1000 * n + 900, inStock: true, image: null, badge: null, quickAddVariantId: null });
  const cards = (count: number): ProductCardView[] => Array.from({ length: Math.min(count, 8) }, (_, i) => card(i + 1));
  return {
    used: () => used,
    home(d: HomeData) {
      for (const [id, rows] of Object.entries(d.productRows)) if (rows.length === 0) { d.productRows[id] = cards(4); used = true; }
    },
    collection(d: CollectionData) {
      if (d.products.length === 0) { d.products = cards(8); d.collection = { ...d.collection, productCount: 8 }; used = true; }
    },
    product(slug: string): ProductPageData | null {
      const n = Number(/^sample-product-([1-8])$/.exec(slug)?.[1] ?? 0);
      if (!n) return null;
      used = true;
      const c = card(n);
      return {
        meta: { title: c.title, description: "", canonicalUrl: "https://preview.invalid/", noindex: true },
        product: { id: c.id, slug: c.slug, title: c.title, subtitle: c.subtitle, descriptionHtml: "<p>This is a sample. Your product's own description appears here.</p>", specs: [{ label: "Material", value: "Your specification" }, { label: "Size", value: "Your specification" }], highlights: ["Your first highlight", "Your second highlight"], deliveryNote: null, collection: null },
        variants: [{ id: `${c.id}-v`, sku: "SAMPLE", title: "Default", options: [], inStock: true, amountMinor: c.fromAmountMinor }],
        optionGroups: [],
        media: [],
        content: { faq: [], inBox: [], accordion: [] },
        related: cards(4).filter((x) => x.id !== c.id),
        layout: null,
        relatedBySection: {},
      };
    },
  };
}
