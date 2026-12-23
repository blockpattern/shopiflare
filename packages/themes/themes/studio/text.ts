import { esc } from "@shopiflare/shared";
import type { PageData, SiteContext } from "@shopiflare/shared";
import { genericSection } from "./sections.ts";
import { fit } from "./ui.ts";

export function pageMain(ctx: SiteContext, d: PageData): string {
  const head = `<header class="head"><div class="wrap fit"><h1 class="head__h"${fit(d.title)}>${esc(d.title)}</h1></div></header>`;
  if (d.layout) return `${head}${d.layout.map((s) => genericSection(ctx, s) ?? "").join("\n")}`;
  const stamp = /^\d{4}-\d{2}-\d{2}/.test(d.updatedAt) ? `<p class="small muted sheet__side">Last updated ${esc(d.updatedAt.slice(0, 10))}</p>` : "";
  return `<article>${head}<div class="sheet inv"><div class="wrap sheet__in">${stamp}<div class="prose prose--long">${d.bodyHtml}</div></div></div></article>`;
}

export function notFoundMain(): string {
  return `<div class="wrap lost fit"><h1 class="lost__h"${fit("Page not found")}>Page not found</h1><div><p class="lede">That page does not exist, or it has moved.</p><p class="btnrow"><a class="btn" href="/collections/all">Browse the shop</a><a class="btn btn--quiet" href="/">Home page</a></p></div></div>`;
}
