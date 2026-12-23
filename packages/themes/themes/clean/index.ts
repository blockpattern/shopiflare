import type { Theme } from "@shopiflare/shared";
import { collectionMain, homeMain, productMain } from "./catalogue.ts";
import { checkoutMain, confirmationMain, contactMain, trackFormMain, trackResultMain } from "./flow.ts";
import { shell } from "./layout.ts";
import { manifest } from "./manifest.ts";
import { notFoundMain, pageMain } from "./text.ts";

/**
 * Clean: a quiet, spacious storefront. White page, plain type from the visitor's own device, one accent colour. Editorial product pages
 * with the photographs stacked beside a sticky buying column. Trust is plain facts in ruled lists: every delivery, warranty and returns
 * line is a `ctx.policy` string, never wording of the theme's own. Interactive parts are the shared storefront scripts
 * (`/s/themes/_shared/`, see docs/themes.md "Storefront scripts and the DOM contract").
 */
export const cleanTheme: Theme = {
  id: "clean",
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

export default cleanTheme;
