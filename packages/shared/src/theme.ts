/**
 * The Theme contract. `@shopiflare/api` fetches data, builds these view objects and calls the theme; the theme returns a full
 * HTML document string. A theme lives in `site/theme/` (it may import only `@shopiflare/shared`), is wired into the
 * Worker by `worker/index.ts`, and ships its static files from `site/theme/public/` (copied to `public/s/` by
 * `pnpm build:assets`). Themes must be pure: same input, same output, no I/O, no clock, no randomness.
 *
 * Rules every theme must follow:
 *  - Escape every dynamic string with `esc()` (see `html.ts`); `descriptionHtml`/`bodyHtml` fields are already
 *    sanitised by the API and are the only strings that may be inserted raw.
 *  - Render the SEO tags with `headTags(ctx, meta)` so canonical, Open Graph and JSON-LD are consistent.
 *  - Never print a price that is not in `ctx.currency`, and never invent copy about delivery, warranty or returns:
 *    use `ctx.policy` strings (they are the single source of truth for those claims).
 */

export interface NavLink {
  label: string;
  url: string;
}

export interface MediaRef {
  /** R2 object key; turn it into a URL with `mediaUrl(ctx, ref)`. */
  r2Key: string | null;
  externalUrl: string | null;
  alt: string;
  width?: number | null;
  height?: number | null;
}

export interface CurrencyOption {
  currency: string;
  symbol: string;
}

export interface MarqueeView {
  enabled: boolean;
  items: string[];
  /** Seconds for one full loop. */
  speedSeconds: number;
}

export interface AnnouncementView {
  enabled: boolean;
  text: string;
  url: string | null;
}

export interface FooterView {
  tagline: string;
  columns: { title: string; links: NavLink[] }[];
  /** The standard disclaimer line(s), from content_blocks.footer. */
  disclaimer: string;
}

/** Strings that make claims. Single source of truth; edited in the admin (Settings > Policies copy), never in a theme. */
export interface PolicyCopy {
  dispatch: string; // "Dispatches in 1–3 business days. Typically arrives in 7–28 business days*"
  deliveryFootnote: string; // the * explanation
  warranty: string; // "12-month warranty covering manufacturing faults and defects"
  returns: string; // faulty items only
  shipping: string; // "Shipping included"
}

export interface SiteContext {
  store: {
    name: string;
    domain: string;
    supportEmail: string;
    legalName: string | null;
    abn: string | null;
    /** Street address and phone shown on the contact page; null when not set. */
    businessAddress: string | null;
    phone: string | null;
    allowedCountries: string[];
    currencies: CurrencyOption[];
    defaultCurrency: string;
    /** Absolute or root-relative URL of the configured logo image, or null for the text wordmark. */
    logoUrl?: string | null;
  };
  /** The currency every price on this page is shown in. */
  currency: string;
  currencySymbol: string;
  /** Visitor's country (ISO 3166-1 alpha-2) as seen at the edge, or null. */
  visitorCountry: string | null;
  /** True when the edge reported a real country that the store does not ship to (the "we haven't launched there yet" notice). */
  outsideMarkets: boolean;
  nav: { header: NavLink[]; footer: NavLink[] };
  marquee: MarqueeView | null;
  announcement: AnnouncementView | null;
  footer: FooterView;
  policy: PolicyCopy;
  /** Absolute URL of this page without query string. */
  canonicalUrl: string;
  /** Where the theme's static files are served: `/s` for an install with one theme, `/s/themes/<id>` for a bundled theme. */
  assetBase: string;
  /**
   * The owner's customisation values for the active theme, already validated against `theme.manifest.settings` and merged with its
   * defaults. Absent for a theme without a manifest. Render them with `themeStyleTag(theme.manifest, ctx.themeSettings)`.
   */
  themeSettings?: Record<string, string>;
  /** Prefix for R2 media, `/media` by default or a custom media domain (no trailing slash). */
  mediaBase: string;
  contentVersion: number;
  /** True for `?preview=draft` renders (admin live preview). Previews are `noindex`. */
  preview: boolean;
  /**
   * Set while customer accounts are on: draw this link in the header. It is the same for every visitor (pages are cached), so never put a name beside it.
   * Absent when accounts are off, or when the owner has the link in the header menu already.
   */
  account?: NavLink;
  /** Style and script tags of installed add-ons. `headTags` prints them, so a theme does nothing. Absent without add-ons. */
  addonHead?: string;
}

export interface PageMeta {
  title: string;
  description: string;
  canonicalUrl: string;
  image?: string | null;
  noindex?: boolean;
  /** schema.org objects, already complete. Rendered as `<script type="application/ld+json">`. */
  jsonLd?: unknown[];
  /** `og:type`. */
  ogType?: "website" | "product" | "article";
}

export interface ProductCardView {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  fromAmountMinor: number;
  inStock: boolean;
  image: MediaRef | null;
  /** Short chip text such as "NEW"; only ever set from real data (no fake SALE chips). */
  badge: string | null;
  /** Set only when the product has exactly one variant and it is in stock; the card then offers a real ADD TO CART. Otherwise the card links to the product page. */
  quickAddVariantId?: string | null;
  /** The product's `colour:` tag, when it has one. Compare it with your own list before using it. */
  colour?: string;
  /** Safe HTML from installed add-ons (for example a star rating), shown under the price. Print it raw. Absent without add-ons. */
  addonHtml?: string;
}

export interface HomeSection {
  id: string;
  /** `x_<id>`: a section from the theme's own manifest, with every field present (see `ThemeFieldDef`). */
  type: "hero" | "header" | "trust_strip" | "collections" | "product_row" | "delivery_steps" | "feature" | "email_signup" | "faq" | "text" | `x_${string}`;
  /** Free-form per type; the API validates it against the zod schema in `packages/api/src/content/home.ts`. */
  data: Record<string, unknown>;
}

export interface HomeData {
  meta: PageMeta;
  sections: HomeSection[];
  /** Product cards keyed by section id for `product_row` sections. */
  productRows: Record<string, ProductCardView[]>;
  collections: CollectionSummary[];
}

/** One section of a product or category page layout (validated by packages/api/src/content/page-layouts.ts). */
export interface PageSectionView {
  id: string;
  type: string;
  data: Record<string, unknown>;
}

export interface CollectionSummary {
  slug: string;
  title: string;
  descriptionHtml: string | null;
  image: MediaRef | null;
  productCount: number;
}

export interface CollectionData {
  meta: PageMeta;
  collection: CollectionSummary;
  /** Other collections for the filter chips. */
  collections: CollectionSummary[];
  products: ProductCardView[];
  nextCursor: string | null;
  sort: "featured" | "price_asc" | "price_desc" | "title";
  /** The category's own section list (enabled sections only). Null: the built-in layout (just the product grid). */
  layout?: PageSectionView[] | null;
}

export interface VariantView {
  id: string;
  sku: string;
  title: string;
  options: { name: string; value: string }[];
  inStock: boolean;
  amountMinor: number;
  // The three below are only there for a variant whose stock is counted. `stockText`, `maxQuantity` and `stockData` put them to use.
  /** Fewer than ten are left: no more than this can be bought. */
  maxQuantity?: number;
  /** The owner shows "Only 3 left" and this is one of those. Never set from anything but the real count. */
  onlyLeft?: number;
  /** None are left, and the owner keeps selling. */
  backorder?: true;
}

export interface ProductPageData {
  meta: PageMeta;
  product: {
    id: string;
    slug: string;
    title: string;
    subtitle: string | null;
    descriptionHtml: string;
    specs: { label: string; value: string }[];
    highlights: string[];
    deliveryNote: string | null;
    collection: { slug: string; title: string } | null;
    /** The product's `colour:` tag, when it has one. */
    colour?: string;
  };
  variants: VariantView[];
  /** Option names in display order, e.g. ["Colour", "Storage"], with the distinct values for each. */
  optionGroups: { name: string; values: string[] }[];
  media: (MediaRef & { kind: "image" | "video_r2" | "video_youtube"; variantId: string | null; youtubeId: string | null; /** Thumbnail of an uploaded video, when it has one. */ poster?: MediaRef | null })[];
  content: { faq: { title: string; bodyHtml: string }[]; inBox: { title: string; bodyHtml: string }[]; accordion: { title: string; bodyHtml: string }[] };
  related: ProductCardView[];
  /** The product's own section list (enabled sections only). Null: the built-in order. */
  layout?: PageSectionView[] | null;
  /** Product cards for `p_related` sections that pick their own products, keyed by section id. */
  relatedBySection?: Record<string, ProductCardView[]>;
  /** Safe HTML from installed add-ons. Print each part raw where it belongs. Absent without add-ons. */
  addons?: ProductAddonHtml;
  /**
   * Set when the product is a file: nothing is posted. Show "Digital download" with `digitalSummary(data)`, and leave out the delivery and
   * shipping policy lines, the delivery footnote and `product.deliveryNote`. Absent for a product that is posted.
   */
  digital?: DigitalView;
}

/** What a digital product hands over. File names are not public, so they are not here. */
export interface DigitalView {
  /** Empty when the owner has not added a file yet. */
  /** True for a gift card: say that the code appears after the payment, instead of "Digital download". `files` is empty. */
  giftCard?: true;
  files: { /** "PDF", "ZIP"; "File" when the name has no extension. */ type: string; sizeBytes: number; /** Null: every variant gets it. */ variantId: string | null }[];
}

export interface ProductAddonHtml {
  /** One short line under the product title (for example a star rating). */
  underTitle?: string;
  /** Under the add to cart button (for example "Tell me when it is back"). */
  underBuy?: string;
  /** Whole sections after the product's own ones (for example the reviews). */
  sections?: string;
}

export interface PageData {
  meta: PageMeta;
  slug: string;
  title: string;
  kind: "policy" | "page";
  /** Markdown rendered to safe HTML by `renderMarkdown`. */
  bodyHtml: string;
  /** A designed page (kind "page"): its enabled sections, shown under the title instead of the Markdown text. Null: show the Markdown text. */
  layout?: PageSectionView[] | null;
  updatedAt: string;
}

/** `/account`. The engine writes the forms and the order list, so they work and stay safe in every theme; the theme decides what is around them. */
export interface AccountPageData {
  meta: PageMeta;
  /** The page's one h1. */
  title: string;
  state: "sign_in" | "code" | "account" | "message";
  /** Print it raw. Its headings start at h2; it uses the classes `form`, `frow`, `field`, `btn`, `btn--quiet`, `alert`, `small` and `muted`. */
  bodyHtml: string;
}

export interface ConfirmationData {
  meta: PageMeta;
  order: OrderPublicView | null;
  /** 'paid' | 'pending' | 'not_found' : pending means the webhook has not created the order yet (page polls). */
  state: "paid" | "pending" | "not_found";
  /** Safe HTML from installed add-ons, shown after the order. Print it raw. Absent without add-ons. */
  addonHtml?: string;
}

export interface OrderPublicView {
  number: number;
  /** Already formatted with the brand order prefix and number. */
  reference: string;
  token: string;
  createdAt: string;
  currency: string;
  subtotalMinor: number;
  totalMinor: number;
  customerFirstName: string;
  /** Masked email for display ("a***@example.com"); the full address is never sent to the browser. */
  emailMasked?: string;
  /** Country and city only until the visitor proves the email (privacy). */
  shipTo: { city: string; country: string };
  items: { title: string; variantTitle: string; quantity: number; unitPriceMinor: number; image: MediaRef | null }[];
  fulfillment: "unfulfilled" | "exported" | "ordered" | "shipped" | "delivered" | "cancelled";
  /** Quest Log steps, derived from fulfilment status and events. */
  timeline: { key: string; label: string; done: boolean; current: boolean; at: string | null }[];
  tracking: { number: string | null; carrier: string | null; url: string | null } | null;
  /** Files the customer bought. Show each as a download link. Absent when the order has none. */
  downloads?: { name: string; /** 0 when there is no size to show. */ sizeBytes: number; /** Null when it can no longer be downloaded: show `note` instead of a link. */ url: string | null; /** Why there is no link, or what is left ("4 of 5 downloads left, until 21 January 2027"). */ note: string | null }[];
  /** True when nothing in the order is posted (only files): leave out the delivery address and parcel steps. */
  digitalOnly?: boolean;
  /** The gift cards this order bought. Show the code large enough to copy, or `note` when there is none. Absent when it bought none. */
  giftCards?: { /** "ABCD-EFGH-JKMN-PQRS", or null when it cannot be shown here. */ code: string | null; amountMinor: number; note: string | null }[];
  /** What came off the subtotal (a discount code, gift cards), as negative amounts. Show one line each between the subtotal and the total. Absent when nothing did. */
  adjustments?: { label: string; amountMinor: number }[];
}

export interface TrackFormData {
  meta: PageMeta;
  /** Set after a failed lookup. The message never says which of reference/email was wrong. */
  error: string | null;
  reference: string;
}

export interface TrackResultData {
  meta: PageMeta;
  order: OrderPublicView;
}

export interface ContactData {
  meta: PageMeta;
  topics: { value: string; label: string }[];
  /** 'idle' | 'sent' | 'error' */
  state: "idle" | "sent" | "error";
  errorMessage: string | null;
}

export interface CheckoutPageData {
  meta: PageMeta;
  allowedCountries: string[];
  /** Stripe publishable key for the embedded payment form, or null when checkout is not configured yet. */
  stripePublishableKey: string | null;
  /** Safe HTML from installed add-ons, shown between the cart and the payment form. Print it raw. Absent without add-ons. */
  addonHtml?: string;
  /** True when the store sells files. Put `data-sf-posted` on the lines about delivery and shipping: the checkout script hides them when the cart holds only files. */
  digital?: true;
  /** True when the store has a discount code or a gift card that can be used. Put `<div data-sf-checkout-codes></div>` right after the totals: the checkout script draws the field and what a code takes off in it. */
  codes?: true;
}

/** One owner-editable theme setting. Only these two kinds exist so that every value can be validated and emitted safely as CSS. */
export type ThemeSettingDef =
  | { key: string; label: string; type: "color"; default: string; help?: string }
  | { key: string; label: string; type: "choice"; default: string; options: { value: string; label: string; /** CSS value emitted for this choice, for example a font stack. Defaults to `value`. */ css?: string }[]; help?: string };

/**
 * One field of a section that a theme brings itself. The admin builds the form from these, so a store's own design is edited like any other.
 * What the theme gets for each type is in the comments; a field the owner left empty is "" or null, never missing.
 */
export type ThemeFieldDef =
  /** A string. Escape it. `rows` above 1 allows new lines. */
  | { key: string; label: string; type: "text"; max?: number; rows?: number; required?: boolean; help?: string }
  /** Safe HTML from the rich text editor. Print it raw. */
  | { key: string; label: string; type: "rich"; help?: string }
  /** `{ label, url }` or null. */
  | { key: string; label: string; type: "link"; help?: string }
  /** A `MediaRef` or null. */
  | { key: string; label: string; type: "image"; required?: boolean; help?: string }
  /** One of the option values. */
  | { key: string; label: string; type: "choice"; default: string; options: { value: string; label: string }[]; help?: string }
  /** true or false. */
  | { key: string; label: string; type: "switch"; default?: boolean; help?: string };

/** A list of small groups of fields: tiles, rows, questions. The theme gets an array. Lists do not go inside lists. */
export interface ThemeListDef {
  key: string;
  label: string;
  type: "list";
  /** What one entry is called ("tile"): "Add tile". */
  noun: string;
  max?: number;
  fields: ThemeFieldDef[];
  help?: string;
}

/** A section only this theme has. Its `type` on a page is `x_<id>`, in the same lists as the built-in sections. */
export interface ThemeSectionDef {
  /** Lower-case letters, digits and underscores. */
  id: string;
  name: string;
  /** One line for the "Add section" list. */
  description: string;
  fields: (ThemeFieldDef | ThemeListDef)[];
  /** Where it may be added. Everywhere when left out. */
  on?: ("home" | "product" | "category" | "page")[];
}

/** What the admin needs to list a theme and edit its settings. Pure data: no functions, so it can be sent to the browser. */
export interface ThemeManifest {
  /** Same as `Theme.id`: lower-case letters, digits and hyphens, at most 40 characters. */
  id: string;
  name: string;
  /** One or two sentences for the theme picker. Must describe the look, not make claims about the store. */
  description: string;
  /** Short list of what the theme suits, for the picker ("Gaming and tech"). */
  bestFor?: string;
  settings: ThemeSettingDef[];
  /**
   * Pairs of colour settings that are drawn as text on a background. A save that would put a pair below `min` (default 4.5, the WCAG AA
   * ratio for normal text) is refused, so no customisation can make the store unreadable. Keys must be colour settings.
   */
  contrast?: { fg: string; bg: string; min?: number }[];
  /** Sections this theme adds to the built-in ones. They show only while this theme is in use; the owner's words are kept for when it returns. */
  sections?: ThemeSectionDef[];
  /**
   * The theme's own opening picture, a file in its `public/` folder. The first section of the home page shows it until the owner chooses a picture
   * of theirs, so a new store and every preview look finished. The engine hands it to the theme as the hero's `image`.
   */
  picture?: { file: string; alt: string; width: number; height: number };
  /** Colours the owner can give a product with the tag `colour:<value>`. Listed in the product editor. */
  productColours?: { value: string; label: string }[];
}

export interface Theme {
  id: string;
  /** Present on themes offered in the theme picker. A theme without one is rendered with no customisation. */
  manifest?: ThemeManifest;
  home(ctx: SiteContext, data: HomeData): string;
  collection(ctx: SiteContext, data: CollectionData): string;
  product(ctx: SiteContext, data: ProductPageData): string;
  /** `/checkout`: the one-page checkout (cart review plus Stripe's embedded payment form). Cart contents are client-side. */
  checkout(ctx: SiteContext, data: CheckoutPageData): string;
  confirmation(ctx: SiteContext, data: ConfirmationData): string;
  trackForm(ctx: SiteContext, data: TrackFormData): string;
  trackResult(ctx: SiteContext, data: TrackResultData): string;
  contact(ctx: SiteContext, data: ContactData): string;
  page(ctx: SiteContext, data: PageData): string;
  /** Optional: the customer's account page. Without it the engine draws the page with `page`. */
  account?(ctx: SiteContext, data: AccountPageData): string;
  notFound(ctx: SiteContext, meta: PageMeta): string;
}
