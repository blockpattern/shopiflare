import { z } from "zod";
import { DeliveryStepsData, EmailSignupData, FaqData, FeatureData, HeaderData, SECTION_WIDTHS, SectionId, Slug, Text, TextData } from "./schemas.ts";
import { type ThemeSectionConfig, orThemeSection } from "./theme-sections.ts";

// Page layouts for product pages and category (collection) pages: an ordered list of sections the owner edits in Content,
// the same idea as the homepage (`home_sections`). Stored per product in `products.page_layout_json` and per collection in
// `collections.page_layout_json` (NULL = the built-in default layout, so nothing changes until someone edits it).
//
// Section types
//   generic (same data as the Home sections of the same name): header, text, feature, email_signup, faq, delivery_steps
//   product pages only: p_about (the description), p_specs (specifications as a table or an accordion), p_questions (the product's
//     Questions list), p_related ("Pairs well with": the product's own related list, or products picked here)
//   category pages only: c_products (the product grid with the category pills and sort; exactly one)
// The gallery, price and add-to-cart box are fixed at the top of a product page, and the category title and description at the top of
// a category page.

const section = <T extends string, D extends z.ZodType>(type: T, data: D) => z.object({ id: SectionId, type: z.literal(type), enabled: z.boolean().default(true), data });

/** `width`: reading = the narrow column used today (900 px); full = the full page width, in line with feature blocks. */
export const PAboutData = z.object({ kicker: Text(40).default("OVERVIEW"), title: Text(80).default("About this product"), width: z.enum(SECTION_WIDTHS).default("reading") });
export const PSpecsData = z.object({
  kicker: Text(40).default("STATS"),
  title: Text(80).default("Specifications"),
  /** "table" shows the list on the page; "accordion" folds it into a section the visitor opens. */
  display: z.enum(["table", "accordion"]).default("table"),
  width: z.enum(SECTION_WIDTHS).default("reading"),
  /** Accordion only: start open. */
  open: z.boolean().default(false),
});
export const PQuestionsData = z.object({ kicker: Text(40).default("HELP"), title: Text(80).default("Questions") });
export const PRelatedData = z.object({
  kicker: Text(40).default("NEXT LEVEL"),
  title: Text(80).default("Pairs well with"),
  /** "product" = the list on the product (Product editor > Related), else the rest of its category. "slugs" = the products picked below. */
  source: z.enum(["product", "slugs"]).default("product"),
  slugs: z.array(Slug).max(4).default([]),
});

const GENERIC = [
  section("header", HeaderData.prefault({})),
  section("text", TextData.prefault({})),
  section("feature", FeatureData.prefault({})),
  section("email_signup", EmailSignupData),
  section("faq", FaqData),
  section("delivery_steps", DeliveryStepsData),
] as const;

const PRODUCT_ONLY = [
  section("p_about", PAboutData.prefault({})),
  section("p_specs", PSpecsData.prefault({})),
  section("p_questions", PQuestionsData.prefault({})),
  section("p_related", PRelatedData.prefault({})),
] as const;

export const CProductsData = z.object({
  /** Small label above the category title. Empty hides it. */
  kicker: Text(40).default("LEVEL SELECT"),
  /** Shown when the category has no products. */
  emptyTitle: Text(60).default("NO LOOT HERE YET"),
  emptyText: Text(200).default("Nothing is listed in this category right now."),
  /** The email signup card at the end of the grid. */
  showSignup: z.boolean().default(true),
  signupTitle: Text(60).default("PRESS F FOR EARLY ACCESS"),
  signupText: Text(200).default("Get offers and new arrivals by email. Unsubscribe any time."),
});

const COLLECTION_ONLY = [section("c_products", CProductsData.prefault({}))] as const;

export const PRODUCT_SECTION_TYPES = [...GENERIC, ...PRODUCT_ONLY].map((s) => s.shape.type.value);
export const COLLECTION_SECTION_TYPES = [...GENERIC, ...COLLECTION_ONLY].map((s) => s.shape.type.value);

/** Pages (Content > Pages, kind "page"): the generic sections only. Without a stored layout the page shows its Markdown text. */
export const STATIC_PAGE_SECTION_TYPES = GENERIC.map((s) => s.shape.type.value);
export const StaticPageSectionSchema = z.discriminatedUnion("type", [...GENERIC]);
export const StaticPageLayoutSchema = z.object({ sections: z.array(orThemeSection(StaticPageSectionSchema)).max(30) }).superRefine(uniqueIds);
export type StaticPageLayout = z.infer<typeof StaticPageLayoutSchema>;

/** What a designed page starts from: nothing below the page title, which is fixed at the top. */
export function defaultStaticPageLayout(): StaticPageLayout {
  return StaticPageLayoutSchema.parse({ sections: [] });
}

export const ProductSectionSchema = z.discriminatedUnion("type", [...GENERIC, ...PRODUCT_ONLY]);
export const CollectionSectionSchema = z.discriminatedUnion("type", [...GENERIC, ...COLLECTION_ONLY]);
export type ProductSection = z.infer<typeof ProductSectionSchema>;
export type CollectionSection = z.infer<typeof CollectionSectionSchema>;
export type PageSectionConfig = ProductSection | CollectionSection | ThemeSectionConfig;

function uniqueIds(v: { sections: { id: string }[] }, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  v.sections.forEach((s, i) => {
    if (seen.has(s.id)) ctx.addIssue({ code: "custom", path: ["sections", i, "id"], message: `duplicate section id "${s.id}"` });
    seen.add(s.id);
  });
}

export const ProductLayoutSchema = z.object({ sections: z.array(orThemeSection(ProductSectionSchema)).max(30) }).superRefine(uniqueIds);
export const CollectionLayoutSchema = z
  .object({ sections: z.array(orThemeSection(CollectionSectionSchema)).max(30) })
  .superRefine(uniqueIds)
  .superRefine((v, ctx) => {
    const n = v.sections.filter((s) => s.type === "c_products").length;
    if (n !== 1) ctx.addIssue({ code: "custom", path: ["sections"], message: "a category page needs exactly one Products section (the product grid)" });
  });
export type ProductLayout = z.infer<typeof ProductLayoutSchema>;
export type CollectionLayout = z.infer<typeof CollectionLayoutSchema>;

/** Today's product page order: About, Specifications, Questions, Pairs well with. */
export function defaultProductLayout(): ProductLayout {
  return ProductLayoutSchema.parse({
    sections: [
      { id: "about", type: "p_about", data: {} },
      { id: "specs", type: "p_specs", data: {} },
      { id: "questions", type: "p_questions", data: {} },
      { id: "related", type: "p_related", data: {} },
    ],
  });
}

export function defaultCollectionLayout(): CollectionLayout {
  return CollectionLayoutSchema.parse({ sections: [{ id: "products", type: "c_products", data: {} }] });
}

/** Parses a stored layout; anything unreadable counts as "no layout" so a bad row can never break a page. */
export function parseStoredLayout<T>(schema: z.ZodType<T>, json: string | null | undefined): T | null {
  if (!json) return null;
  try {
    const r = schema.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
