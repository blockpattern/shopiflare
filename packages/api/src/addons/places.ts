import type { CollectionData, HomeData, ProductAddonHtml, ProductCardView, ProductPageData } from "@shopiflare/shared";
import type { Addon, ProductPlace } from "../addon.ts";
import type { Env } from "../env.ts";
import { runtime, type HostDeps } from "./runtime.ts";
import { ensureTables } from "./tables.ts";

// Places on public pages that add-ons may fill. The theme decides where each place is; a theme that does not know them shows nothing.
// A page is complete without its add-ons: one that fails is left out and written to the log. With no add-ons nothing here runs, so the page is
// the same to the last byte.

const placed = (addons: readonly Addon[]): Addon[] => addons.filter((a) => a.places);

async function collect<T>(env: Env, addons: readonly Addon[], deps: HostDeps, what: string, ask: (p: NonNullable<Addon["places"]>, rt: ReturnType<typeof runtime>) => Promise<T | null> | T | null | undefined): Promise<T[]> {
  let list: readonly Addon[] = placed(addons);
  if (!list.length) return [];
  try {
    // Asked with every add-on, so there is one answer to remember for each Worker instance.
    const usable = await ensureTables(env, addons);
    list = list.filter((a) => usable.includes(a));
  } catch (err) {
    console.error("add-ons: tables are not ready", err);
    return [];
  }
  const out = await Promise.all(
    list.map(async (a) => {
      try {
        return (await inTime(Promise.resolve(ask(a.places!, runtime(env, a, deps))))) ?? null;
      } catch (err) {
        console.error(`add-on ${a.id}: ${what} failed`, err);
        return null;
      }
    }),
  );
  return out.filter((x): x is NonNullable<typeof x> => x !== null && x !== undefined);
}

/** A page waits this long for an add-on, not longer. */
const PATIENCE_MS = 1_500;
export function inTime<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([p, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error(`took longer than ${PATIENCE_MS} ms`)), PATIENCE_MS); })]).finally(() => clearTimeout(timer));
}

/** Tags for <head>. Synchronous on purpose: it is on every page. */
export function headOf(addons: readonly Addon[]): string {
  return placed(addons).flatMap((a) => [
    ...(a.places!.styles ?? []).map((f) => `<link rel="stylesheet" href="/s/addons/${a.id}/${f}?v=${encodeURIComponent(a.version)}">`),
    ...(a.places!.scripts ?? []).map((f) => `<script type="module" src="/s/addons/${a.id}/${f}?v=${encodeURIComponent(a.version)}"></script>`),
  ]).join("\n");
}

async function fillCards(env: Env, addons: readonly Addon[], deps: HostDeps, lists: ProductCardView[][]): Promise<void> {
  const cards = lists.flat();
  const ids = [...new Set(cards.map((c) => c.id))].slice(0, 200);
  if (!ids.length || !placed(addons).some((a) => a.places!.cards)) return;
  for (const html of await collect(env, addons, deps, "product cards", (p, rt) => p.cards?.(ids, rt))) for (const c of cards) if (html[c.id]) c.addonHtml = (c.addonHtml ?? "") + html[c.id];
}

export const fillHome = (env: Env, addons: readonly Addon[], deps: HostDeps, d: HomeData): Promise<void> => fillCards(env, addons, deps, Object.values(d.productRows));
export const fillCollection = (env: Env, addons: readonly Addon[], deps: HostDeps, d: CollectionData): Promise<void> => fillCards(env, addons, deps, [d.products]);

export async function fillProduct(env: Env, addons: readonly Addon[], deps: HostDeps, d: ProductPageData, currency: string): Promise<void> {
  if (!placed(addons).length) return;
  const about: ProductPlace = { productId: d.product.id, slug: d.product.slug, title: d.product.title, currency, variants: d.variants.map((v) => ({ id: v.id, title: v.title, inStock: v.inStock })) };
  const [parts] = await Promise.all([
    collect(env, addons, deps, "product page", (p, rt) => p.product?.(about, rt)),
    fillCards(env, addons, deps, [d.related, ...Object.values(d.relatedBySection ?? {})]),
  ]);
  if (!parts.length) return;
  const html: ProductAddonHtml = {};
  for (const x of parts) {
    for (const k of ["underTitle", "underBuy", "sections"] as const) if (x[k]) html[k] = (html[k] ?? "") + x[k];
    // Only these two may be added to the product's own structured data, and only when they come from real reviews (the add-on's duty).
    if (x.rating && d.meta.jsonLd) d.meta.jsonLd = d.meta.jsonLd.map((o) => (isProduct(o) ? { ...o, aggregateRating: x.rating!.aggregateRating, ...(x.rating!.review ? { review: x.rating!.review } : {}) } : o));
  }
  if (Object.keys(html).length) d.addons = html;
}
const isProduct = (o: unknown): o is Record<string, unknown> => !!o && typeof o === "object" && ["Product", "ProductGroup"].includes(String((o as Record<string, unknown>)["@type"]));

export async function checkoutHtml(env: Env, addons: readonly Addon[], deps: HostDeps): Promise<string | undefined> {
  return (await collect(env, addons, deps, "checkout page", (p, rt) => p.checkout?.(rt))).join("") || undefined;
}
export async function confirmationHtml(env: Env, addons: readonly Addon[], deps: HostDeps, orderToken: string): Promise<string | undefined> {
  return (await collect(env, addons, deps, "order page", (p, rt) => p.confirmation?.({ orderToken }, rt))).join("") || undefined;
}
