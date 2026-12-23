import type { Theme } from "@shopiflare/shared";
import { collectionMain, homeMain, productMain } from "./catalogue.ts";
import { checkoutMain, confirmationMain, contactMain, trackFormMain, trackResultMain } from "./flow.ts";
import { shell } from "./layout.ts";
import { manifest } from "./manifest.ts";
import { notFoundMain, pageMain } from "./text.ts";

/**
 * Bold: loud, confident, energetic. A full-bleed accent hero, giant heavy headlines in the visitor's own system fonts, thick outlines
 * with hard offset shadows, and blocks of colour (accent, dark, light) that change from section to section. Product cards are boxed
 * with a price sticker and a full-width add button; the product page is a mosaic of oversized pictures beside a boxed buying panel.
 * Every delivery, warranty and returns line is a `ctx.policy` string, never wording of the theme's own. Interactive parts are the shared
 * storefront scripts (`/s/themes/_shared/`, see docs/themes.md "Storefront scripts and the DOM contract").
 */
export const boldTheme: Theme = {
  id: "bold",
  manifest,
  home: (ctx, d) => shell(ctx, d.meta, manifest, "home", homeMain(ctx, d)),
  collection: (ctx, d) => shell(ctx, d.meta, manifest, "collection", collectionMain(ctx, d)),
  product: (ctx, d) => shell(ctx, d.meta, manifest, "product", productMain(ctx, d)),
  checkout: (ctx, d) => shell(ctx, d.meta, manifest, "checkout", checkoutMain(ctx, d)),
  confirmation: (ctx, d) => shell(ctx, d.meta, manifest, "confirmation", confirmationMain(ctx, d)),
  trackForm: (ctx, d) => shell(ctx, d.meta, manifest, "track", trackFormMain(ctx, d)),
  trackResult: (ctx, d) => shell(ctx, d.meta, manifest, "track", trackResultMain(ctx, d.order)),
  contact: (ctx, d) => shell(ctx, d.meta, manifest, "contact", contactMain(ctx, d)),
  page: (ctx, d) => shell(ctx, d.meta, manifest, "page", pageMain(ctx, d)),
  notFound: (ctx, meta) => shell(ctx, meta, manifest, "notfound", notFoundMain()),
};

export default boldTheme;
