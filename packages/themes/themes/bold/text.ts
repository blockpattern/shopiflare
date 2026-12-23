import { esc } from "@shopiflare/shared";
import type { PageData, SiteContext } from "@shopiflare/shared";
import { genericSection } from "./sections.ts";

export function pageMain(ctx: SiteContext, d: PageData): string {
  const stamp = /^\d{4}-\d{2}-\d{2}/.test(d.updatedAt) ? `<p class="small muted">Last updated ${esc(d.updatedAt.slice(0, 10))}</p>` : "";
  if (d.layout) {
    return `<header class="page-head"><div class="wrap"><h1 class="page-head__h">${esc(d.title)}</h1></div></header>${d.layout.map((s) => genericSection(ctx, s) ?? "").join("\n")}`;
  }
  return `<article><header class="page-head"><div class="wrap"><h1 class="page-head__h">${esc(d.title)}</h1></div></header><div class="wrap flow flow--narrow"><div class="prose prose--long">${d.bodyHtml}</div>${stamp}</div></article>`;
}

export function notFoundMain(): string {
  return `<header class="page-head page-head--lost"><div class="wrap"><h1 class="page-head__h">Page not found</h1><p class="lede">That page does not exist, or it has moved.</p><p class="btnrow"><a class="btn" href="/collections/all">Browse the shop</a><a class="btn btn--quiet" href="/">Go to the home page</a></p></div></header>`;
}
