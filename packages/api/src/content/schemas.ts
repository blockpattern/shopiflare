import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { MediaSchema, SafeUrlSchema, SectionId, Slug, Text } from "./schema-parts.ts";
import { orThemeSection } from "./theme-sections.ts";

// Content block schemas: the shape of `content_blocks.value_json` for the six keys the storefront reads.
//   marquee, announcement, home_sections, footer, trust_strip, policy_copy
// Imported by the storefront builder (services/storefront-*.ts) AND by the admin content service (B3), so there is one
// definition. Every block has a default so a brand-new, empty store still renders (a missing, unparsable or invalid row
// falls back to the default; the storefront never answers 500 because content is missing).
//
// Placeholders: any string inside a block may contain `{storeName}`; the storefront replaces it with `brands.name`, so
// defaults never hard-code a store name. Home section text may also contain `{shipping}`, `{dispatch}`, `{warranty}`
// and `{returns}`, replaced with the matching `policy_copy` string, so delivery/warranty/returns claims stay in one place.
//
// Claims: the default policy copy is EXACTLY the approved claims of the design system (section 5.2). Nothing here may
// state an unverified claim (no ratings, review counts, compare-at prices, stock countdowns, "sale").

export const CONTENT_KEYS = ["marquee", "announcement", "home_sections", "footer", "trust_strip", "policy_copy"] as const;
export type ContentKey = (typeof CONTENT_KEYS)[number];

export { SafeUrlSchema, Slug, Text };

const CtaSchema = z.object({ label: Text(40).min(1), url: SafeUrlSchema });
export type Cta = z.infer<typeof CtaSchema>;

export type ContentMedia = z.infer<typeof MediaSchema>;

// ---------------------------------------------------------------------------------------------------------------------
// marquee

const SALE_WORDS = /\bsale\b|%\s*off|\bclearance\b|\bdiscount\b/i;

export const MarqueeSchema = z
  .object({
    enabled: z.boolean().default(true),
    items: z.array(Text(80).min(1)).max(20).default([]),
    /** Seconds for one full loop. */
    speedSeconds: z.number().int().min(10).max(120).default(38),
    /** Must be `true` (set in the admin after confirming a genuine sale) for an item that says SALE, % OFF, DISCOUNT or CLEARANCE. */
    genuineSale: z.boolean().default(false),
  })
  .superRefine((m, ctx) => {
    if (!m.genuineSale && m.items.some((i) => SALE_WORDS.test(i))) {
      ctx.addIssue({ code: "custom", path: ["items"], message: "a SALE / % OFF item needs genuineSale: true (confirm a real sale first)" });
    }
  });
export type Marquee = z.infer<typeof MarqueeSchema>;
/** Off and empty of claims until the owner writes their own ticker. */
export const DEFAULT_MARQUEE: Marquee = { enabled: false, items: [], speedSeconds: 38, genuineSale: false };

// ---------------------------------------------------------------------------------------------------------------------
// announcement

export const AnnouncementSchema = z.object({
  enabled: z.boolean().default(false),
  text: Text(200).default(""),
  url: SafeUrlSchema.nullable().default(null),
});
export type Announcement = z.infer<typeof AnnouncementSchema>;
export const DEFAULT_ANNOUNCEMENT: Announcement = { enabled: false, text: "", url: null };

// ---------------------------------------------------------------------------------------------------------------------
// trust_strip ("POWER-UPS INCLUDED")

export const TRUST_ICONS = ["shipping", "warranty", "support", "secure", "controller", "returns", "box", "clock", "star", "mail", "phone", "pin", "document"] as const;
export const TrustStripSchema = z.object({
  title: Text(60).default("POWER-UPS INCLUDED"),
  items: z
    .array(z.object({ icon: z.enum(TRUST_ICONS).default("star"), label: Text(60).min(1) }))
    .max(6)
    .default([]),
});
export type TrustStrip = z.infer<typeof TrustStripSchema>;
export const DEFAULT_TRUST_STRIP: TrustStrip = { title: "", items: [{ icon: "secure", label: "Secure checkout" }] };

// ---------------------------------------------------------------------------------------------------------------------
// policy_copy: the single source of truth for delivery, warranty, returns and shipping claims

export const PolicyCopySchema = z.object({
  dispatch: Text(300).min(1),
  /** Optional: the text a * in the dispatch line points to. Empty hides it everywhere. */
  deliveryFootnote: Text(300).default(""),
  warranty: Text(300).min(1),
  returns: Text(300).min(1),
  shipping: Text(100).min(1),
});
export type PolicyCopyBlock = z.infer<typeof PolicyCopySchema>;
/**
 * The built-in wording says nothing: delivery, returns and warranty are promises only the owner can make. Every theme leaves an empty line out.
 * (Stores that existed before migration 0020 keep the older wording, saved as their own.)
 */
export const DEFAULT_POLICY_COPY: PolicyCopyBlock = { dispatch: "", deliveryFootnote: "", warranty: "", returns: "", shipping: "" };

// ---------------------------------------------------------------------------------------------------------------------
// footer

export const FooterSchema = z.object({
  tagline: Text(300).default(""),
  /** Empty: the storefront builds Shop / Support / Legal columns from collections and policy pages. */
  columns: z
    .array(z.object({ title: Text(40).min(1), links: z.array(z.object({ label: Text(60).min(1), url: SafeUrlSchema })).max(12) }))
    .max(4)
    .default([]),
  /** `{storeName}` is replaced with the brand name. */
  disclaimer: Text(1500).default(""),
});
export type Footer = z.infer<typeof FooterSchema>;
/** Neutral, with the store name as a placeholder (the engine never hard-codes it). */
export const DEFAULT_FOOTER_DISCLAIMER = "Product names, logos and brands belong to their respective owners. {storeName} is not affiliated with them unless it says so.";
export const DEFAULT_FOOTER: Footer = { tagline: "", columns: [], disclaimer: DEFAULT_FOOTER_DISCLAIMER };

// ---------------------------------------------------------------------------------------------------------------------
// home_sections: `{ sections: [...] }`, rendered in order by the theme. `data` is validated per `type`.
// The storefront passes `data` to the theme with defaults filled and placeholders replaced; Markdown fields get a sibling
// `*Html` field (`body` -> `bodyHtml`, `answer` -> `answerHtml`) already sanitised. Layout of each type:
//   hero           kicker, headline ("\n" = line break), body, primaryCta, secondaryCta, image, backgroundImage, sticker (badgeText),
//                  backgroundMode ("arcade"|"image"), backgroundOverlay (0-90), effects[] (HERO_EFFECTS),
//                  featuredProductSlug + priceLabel (the view gets `priceTag: {product, label}`; the product's card is in
//                  HomeData.productRows[section.id], at most one)
//   trust_strip    title, items[{icon,label}]  (copied from the `trust_strip` block)
//   collections    kicker, title, slugs[]      (cards are in HomeData.collections)
//   product_row    kicker, title, source ("featured"|"collection"|"slugs"|"all"), collectionSlug, productSlugs[], limit, layout, cta
//                  (cards are in HomeData.productRows[section.id]; the view also carries ctaLabel / ctaUrl)
//   delivery_steps kicker, title, steps[{label,title,body}]
//   feature        video band: videoUrl (or youtubeId), poster, title, chip, height (short|standard|tall|screen), focus (center|top|bottom). Cards band: kicker, title, items[{icon,title,body}].
//                  (also quote, body/bodyHtml, cta, image, tone ("red"|"yellow"|"cream"|"white"|"ink"|"cyan"))
//   header         kicker, title, bodyHtml, width (reading|full): a heading with optional text, no media
//   email_signup   kicker, title, body, buttonLabel -> view `button`, successText -> `ok`, errorText -> `err`
//   faq            kicker, title, items[{question,answer/answerHtml}]
//   text           tone ("red" promise band | "plain"), kicker, title, quote, body/bodyHtml, cta, note, items[{icon,title,body}]

const TONES = ["red", "yellow", "cream", "white", "ink", "cyan"] as const;
export { SectionId };

/**
 * Hero background. `backgroundMode` "arcade" is the built-in dark arcade look (no image); "image" uses `backgroundImage` under a
 * black overlay of `backgroundOverlay` percent. Null mode: "image" when a background image is set, else "arcade" (how heroes
 * saved before this existed behave). `effects` lists the animated overlays that are switched on; null keeps the original set.
 */
export const HERO_EFFECTS = ["hud", "coins", "sparkles", "popups", "scanlines", "vignette", "dots", "gamify"] as const;
export type HeroEffect = (typeof HERO_EFFECTS)[number];
export const DEFAULT_HERO_EFFECTS: readonly HeroEffect[] = ["hud", "coins", "sparkles", "popups", "scanlines"];
export const DEFAULT_HERO_OVERLAY = 55;

const HeroData = z.object({
  kicker: Text(60).default(""),
  headline: Text(160).min(1),
  body: Text(400).default(""),
  primaryCta: CtaSchema.nullable().default(null),
  secondaryCta: CtaSchema.nullable().default(null),
  image: MediaSchema.nullable().default(null),
  /** Without a picture of its own the section shows the one that comes with the theme. False: no picture at all. */
  themePicture: z.boolean().default(true),
  /** Text inside the starburst sticker. Empty: the theme shows the policy shipping line. (`badgeText` is the older name; both are accepted.) */
  sticker: Text(30).nullable().default(null),
  badgeText: Text(30).nullable().default(null),
  backgroundImage: MediaSchema.nullable().default(null),
  backgroundMode: z.enum(["arcade", "image"]).nullable().default(null),
  /** Black overlay on a custom background image, 0 (none) to 90 percent. Null: DEFAULT_HERO_OVERLAY. */
  backgroundOverlay: z.number().int().min(0).max(90).nullable().default(null),
  effects: z.array(z.enum(HERO_EFFECTS)).max(HERO_EFFECTS.length).nullable().default(null),
  /** Shows the live price of this product (page currency) as a price tag on the hero art. Never a typed-in price. */
  featuredProductSlug: Slug.nullable().default(null),
  priceLabel: Text(40).nullable().default(null),
  /** Score bar text (the "1UP" and "CREDIT 01" strip across the top). Null: the original wording. */
  hudLeft: Text(30).nullable().default(null),
  hudRight: Text(30).nullable().default(null),
});
export const TrustStripData = z.object({ title: Text(60).optional() });
const CollectionsData = z.object({ kicker: Text(40).default("LEVEL SELECT"), title: Text(80).default("Shop by category"), slugs: z.array(Slug).max(12).default([]) });
export const ProductRowData = z.object({
  kicker: Text(40).default(""),
  title: Text(80).min(1),
  source: z.enum(["featured", "collection", "slugs", "all"]).default("featured"),
  collectionSlug: Slug.nullable().default(null),
  productSlugs: z.array(Slug).max(12).default([]),
  limit: z.number().int().min(1).max(12).default(8),
  /** "feature" = large cards (1-2 products), "compact" = grid. Empty: the theme decides by product count. */
  layout: z.enum(["feature", "compact"]).nullable().default(null),
  cta: CtaSchema.nullable().default(null),
});
export const DeliveryStepsData = z.object({
  kicker: Text(40).default("QUEST LOG"),
  title: Text(80).default("How delivery works"),
  /** Label above the progress bar. Null: "DELIVERY PROGRESS". */
  progressLabel: Text(40).nullable().default(null),
  steps: z
    .array(z.object({ label: Text(30).default(""), title: Text(80).min(1), body: Text(300).default("") }))
    .min(1)
    .max(6),
});
export const VIDEO_HEIGHTS = ["short", "standard", "tall", "screen"] as const;
export const VIDEO_FOCUS = ["center", "top", "bottom"] as const;
export const FEATURE_LAYOUTS = ["band", "media_left", "media_right", "text", "cards"] as const;
export const FEATURE_MEDIA_WIDTHS = ["narrow", "half", "wide"] as const;
export const FEATURE_MOBILE_ORDER = ["media_first", "text_first"] as const;
/** The shape of the box round a picture or video beside text. Null: automatic (4:3, or 16:9 for a YouTube video). */
export const FEATURE_MEDIA_SHAPES = ["wide", "standard", "square", "tall"] as const;
/** The frame round media beside text, matching the site's image styles: sticker = 3 px border + 6 px shadow (cards), small = 3 px shadow (thumbnails), red = 8 px red shadow, outline = border only, none. Null: automatic (sticker, or none when `borders` is off). */
export const FEATURE_MEDIA_FRAMES = ["sticker", "small", "red", "outline", "none"] as const;
/** Corner radius of the media box: round 16 px (default, as cards), small 12 px (as thumbnails), square. */
export const FEATURE_MEDIA_CORNERS = ["round", "small", "square"] as const;
/** Space above or below a block: none, small, large. Null: standard. */
export const FEATURE_SPACES = ["none", "small", "large"] as const;
/** reading = the 900 px column About this product and Specifications use; full = the full page width, in line with feature blocks. */
export const SECTION_WIDTHS = ["reading", "full"] as const;
export const FeatureData = z.object({
  /**
   * band: a full-width video or picture. media_left / media_right: a picture or video beside kicker, title, text and a button.
   * text: kicker, title, text and a button on a coloured ground. cards: a row of small cards (no media).
   * Null: the original behaviour (a video band when there is a video, else cards), so saved sections look the same.
   */
  layout: z.enum(FEATURE_LAYOUTS).nullable().default(null),
  /** Formatted text (bold, italic, links, lists) from the rich editor; sanitised when read. Wins over the plain `body`. */
  bodyHtml: z.string().trim().max(6000).default(""),
  /** media_left / media_right: how much of the width the media takes. Null: half. */
  mediaWidth: z.enum(FEATURE_MEDIA_WIDTHS).nullable().default(null),
  /** media_left / media_right: the shape of the picture or video box (wide 16:9, standard 4:3, square, tall 3:4). Null: automatic. */
  mediaShape: z.enum(FEATURE_MEDIA_SHAPES).nullable().default(null),
  /** media_left / media_right: the frame round the picture or video. Null: automatic. */
  mediaFrame: z.enum(FEATURE_MEDIA_FRAMES).nullable().default(null),
  /** media_left / media_right: corner radius of that box. Null: round. */
  mediaCorners: z.enum(FEATURE_MEDIA_CORNERS).nullable().default(null),
  /** Space above and below the block (not a full-width band). Null: standard. */
  paddingTop: z.enum(FEATURE_SPACES).nullable().default(null),
  paddingBottom: z.enum(FEATURE_SPACES).nullable().default(null),
  /** media_left / media_right on a phone: which comes first. Null: media first. */
  mobileOrder: z.enum(FEATURE_MOBILE_ORDER).nullable().default(null),
  kicker: Text(40).default(""),
  title: Text(100).default(""),
  quote: Text(200).default(""),
  body: Text(2000).default(""),
  cta: CtaSchema.nullable().default(null),
  image: MediaSchema.nullable().default(null),
  youtubeId: z.string().regex(/^[A-Za-z0-9_-]{11}$/).nullable().default(null),
  /** Video band: the link the play button opens (https). Empty and `youtubeId` set: the YouTube watch URL is used. */
  videoUrl: z.string().trim().max(500).regex(/^https:\/\//i).nullable().default(null),
  /**
   * A video uploaded to the Media Library (only `r2Key` is used). It wins over the YouTube link. The poster picture is optional for it:
   * without one the browser shows the first frame.
   */
  videoFile: MediaSchema.nullable().default(null),
  /**
   * Library video only: play on its own, muted and looping, with a pause button (browsers only autoplay muted video).
   * YouTube stays click-to-play so nothing loads from YouTube until a visitor asks for it.
   */
  autoplay: z.boolean().default(false),
  chip: Text(40).nullable().default(null),
  poster: MediaSchema.nullable().default(null),
  /** Video band height: short, standard (the original), tall, or screen (fills the visible window). Null: standard. */
  height: z.enum(VIDEO_HEIGHTS).nullable().default(null),
  /** Where the poster is anchored when the band crops it. Null: centre. */
  focus: z.enum(VIDEO_FOCUS).nullable().default(null),
  tone: z.enum(TONES).default("yellow"),
  /** The page's dot grid over the background colour (light dots on red and black). Media-left/right and text layouts. */
  dots: z.boolean().default(false),
  /** The black lines: the block's bottom edge and the frame round its picture or video (top and bottom of a band). Default on, as before. */
  borders: z.boolean().default(true),
  /** Cards band ("WHO WE ARE"): used when there is no video. A card with a `url` is a link card: the whole card is the link, `linkLabel` is its call to action. */
  items: z.array(z.object({ icon: z.enum(TRUST_ICONS).nullable().default(null), title: Text(80).min(1), body: Text(400).default(""), url: SafeUrlSchema.nullable().default(null), linkLabel: Text(30).default("") })).max(6).default([]),
  /** Cards layout: the colour of the band behind the cards. Null: the page's cream, as before. (`tone` does not apply to cards.) */
  cardsTone: z.enum(TONES).nullable().default(null),
});
export const HeaderData = z.object({
  kicker: Text(40).default(""),
  title: Text(100).default(""),
  /** Formatted text from the rich editor; sanitised when read. */
  bodyHtml: z.string().trim().max(6000).default(""),
  width: z.enum(SECTION_WIDTHS).default("reading"),
});
export const EmailSignupData = z.object({
  kicker: Text(40).default(""),
  title: Text(80).min(1),
  body: Text(300).default(""),
  buttonLabel: Text(30).default("SIGN ME UP"),
  successText: Text(120).nullable().default(null),
  errorText: Text(120).nullable().default(null),
});
export const FaqData = z.object({
  kicker: Text(40).default(""),
  title: Text(80).default("Quick answers"),
  items: z.array(z.object({ question: Text(200).min(1), answer: Text(2000).min(1) })).min(1).max(20),
});
export const TextData = z.object({
  /** "red" = the promise band, "plain" = reading column. */
  tone: z.enum(["red", "plain"]).default("plain"),
  kicker: Text(40).default(""),
  title: Text(100).default(""),
  quote: Text(200).default(""),
  /** Paragraphs separated by blank lines. */
  body: Text(4000).default(""),
  cta: CtaSchema.nullable().default(null),
  note: Text(300).default(""),
  items: z.array(z.object({ icon: z.enum(TRUST_ICONS).nullable().default(null), title: Text(80).min(1), body: Text(400).default("") })).max(6).default([]),
});

const section = <T extends string, D extends z.ZodType>(type: T, data: D) =>
  z.object({ id: SectionId, type: z.literal(type), enabled: z.boolean().default(true), data: data });

export const HomeSectionSchema = z.discriminatedUnion("type", [
  section("hero", HeroData),
  section("trust_strip", TrustStripData.prefault({})),
  section("collections", CollectionsData.prefault({})),
  section("product_row", ProductRowData),
  section("delivery_steps", DeliveryStepsData),
  section("header", HeaderData.prefault({})),
  section("feature", FeatureData.prefault({})),
  section("email_signup", EmailSignupData),
  section("faq", FaqData),
  section("text", TextData.prefault({})),
]);
export type HomeSectionConfig = z.infer<typeof HomeSectionSchema>;

export const HomeSectionsSchema = z
  .object({ sections: z.array(orThemeSection(HomeSectionSchema)).max(30).default([]) })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    v.sections.forEach((s, i) => {
      if (seen.has(s.id)) ctx.addIssue({ code: "custom", path: ["sections", i, "id"], message: `duplicate section id "${s.id}"` });
      seen.add(s.id);
    });
  });
export type HomeSections = z.infer<typeof HomeSectionsSchema>;

/** A generic home page that works for any brand on an empty database. Text is neutral; the brand's own copy lives in D1. */
export const DEFAULT_HOME_SECTIONS: HomeSections = HomeSectionsSchema.parse({
  sections: [
    {
      id: "hero",
      type: "hero",
      data: {
        headline: "Welcome to {storeName}",
        primaryCta: { label: "Shop all", url: "/collections/all" },
      },
    },
    { id: "trust", type: "trust_strip", data: {} },
    { id: "collections", type: "collections", data: {} },
    { id: "featured", type: "product_row", data: { kicker: "", title: "Featured", source: "featured", limit: 8, cta: { label: "View all", url: "/collections/all" } } },
    {
      id: "delivery",
      type: "delivery_steps",
      data: {
        steps: [
          { label: "", title: "You order", body: "Pay securely at checkout." },
          { label: "", title: "We send it", body: "We get your order ready and send it to you." },
          { label: "", title: "Follow it", body: "Look up your order at any time under Track order." },
        ],
      },
    },
    { id: "signup", type: "email_signup", data: { kicker: "", title: "Get updates", body: "Be the first to hear about new products." } },
  ],
});

// ---------------------------------------------------------------------------------------------------------------------
// Loading

export interface ContentBlockTypes {
  marquee: Marquee;
  announcement: Announcement;
  home_sections: HomeSections;
  footer: Footer;
  trust_strip: TrustStrip;
  policy_copy: PolicyCopyBlock;
}

export const CONTENT_SCHEMAS: { [K in ContentKey]: z.ZodType<ContentBlockTypes[K], unknown> } = {
  marquee: MarqueeSchema,
  announcement: AnnouncementSchema,
  home_sections: HomeSectionsSchema,
  footer: FooterSchema,
  trust_strip: TrustStripSchema,
  policy_copy: PolicyCopySchema,
};

export const CONTENT_DEFAULTS: ContentBlockTypes = {
  marquee: DEFAULT_MARQUEE,
  announcement: DEFAULT_ANNOUNCEMENT,
  home_sections: DEFAULT_HOME_SECTIONS,
  footer: DEFAULT_FOOTER,
  trust_strip: DEFAULT_TRUST_STRIP,
  policy_copy: DEFAULT_POLICY_COPY,
};

/** Parses one stored value. A missing, unparsable or invalid value yields the default (a bad row must never take the site down). */
export function parseContentBlock<K extends ContentKey>(key: K, valueJson: string | null | undefined): ContentBlockTypes[K] {
  if (valueJson === null || valueJson === undefined || valueJson === "") return CONTENT_DEFAULTS[key];
  let raw: unknown;
  try {
    raw = JSON.parse(valueJson);
  } catch {
    console.warn(`content_blocks.${key}: invalid JSON, using the default`);
    return CONTENT_DEFAULTS[key];
  }
  const parsed = CONTENT_SCHEMAS[key].safeParse(raw);
  if (!parsed.success) {
    console.warn(`content_blocks.${key}: invalid value, using the default (${parsed.error.issues[0]?.message ?? "unknown"})`);
    return CONTENT_DEFAULTS[key];
  }
  return parsed.data;
}

/** Reads one block for this brand and validates it; falls back to the default. */
export async function loadContentBlock<K extends ContentKey>(env: Env, key: K): Promise<ContentBlockTypes[K]> {
  const row = await env.DB.prepare("SELECT value_json FROM content_blocks WHERE brand_id = ? AND key = ?")
    .bind(getBrandId(env), key)
    .first<{ value_json: string }>();
  return parseContentBlock(key, row?.value_json);
}

/** All six blocks in one query (the storefront uses this: one D1 read instead of six). */
export async function loadContentBlocks(env: Env): Promise<ContentBlockTypes> {
  const rows = (
    await env.DB.prepare(`SELECT key, value_json FROM content_blocks WHERE brand_id = ? AND key IN (${CONTENT_KEYS.map(() => "?").join(",")})`)
      .bind(getBrandId(env), ...CONTENT_KEYS)
      .all<{ key: string; value_json: string }>()
  ).results;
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
