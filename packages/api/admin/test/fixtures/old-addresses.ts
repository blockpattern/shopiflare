// Every address the admin had before the menu was regrouped (commit 4c52192), and where it must lead now. Never remove a row: people bookmark
// these, and docs, emails and older links point at them.
export const OLD_ADDRESSES: [string, string][] = [
  ["#/", "#/"], ["#/setup", "#/?setup=1"], ["#/setup?step=payments", "#/?setup=payments"],
  ["#/analytics", "#/analytics"], ["#/analytics/funnel?from=2026-11-01", "#/analytics/funnel?from=2026-11-01"],
  ["#/orders", "#/orders"], ["#/orders?tab=review", "#/orders?tab=review"], ["#/orders/ord_1", "#/orders/ord_1"],
  ["#/fulfilment", "#/orders/fulfilment"], ["#/fulfilment?tab=shipped", "#/orders/fulfilment?tab=shipped"],
  ["#/dsers", "#/products/suppliers/links"], ["#/dsers?tab=overview", "#/products/suppliers/links"], ["#/dsers?tab=nonsense", "#/products/suppliers/links"],
  ["#/dsers?tab=products&state=unsent&q=mat", "#/products/suppliers/links?state=unsent&q=mat&part=products"],
  ["#/dsers?tab=orders&view=exported", "#/orders/fulfilment?tab=exported"], ["#/orders/fulfilment/send", "#/orders/fulfilment"], ["#/dsers?tab=tracking", "#/orders/fulfilment/tracking"], ["#/dsers?tab=history", "#/orders/fulfilment/files"],
  ["#/products", "#/products"], ["#/products?dsers=attention", "#/products?dsers=attention"], ["#/products/new", "#/products/new"], ["#/products/prd_1?sec=layout", "#/products/prd_1?sec=layout"],
  ["#/categories", "#/products/categories"], ["#/categories/new", "#/products/categories/new"], ["#/categories/col_1", "#/products/categories/col_1"],
  ["#/customers", "#/customers"], ["#/customers/a%40b.co", "#/customers/a%40b.co"],
  ["#/content", "#/store/design?page=home"], ["#/content?tab=homepage", "#/store/design?page=home"], ["#/content?tab=product-pages&item=lamp", "#/store/design?item=lamp&page=product"],
  ["#/content?tab=category-pages&item=desk", "#/store/design?item=desk&page=category"], ["#/content?tab=marquee", "#/store/design?page=everywhere"], ["#/content?tab=footer", "#/store/menus?part=footer"],
  ["#/content?tab=policy", "#/store/policies"], ["#/content?tab=pages", "#/store/pages"], ["#/content?tab=pages&page=pg_1", "#/store/pages?page=pg_1"], ["#/content?tab=pages&new=1", "#/store/pages?new=1"], ["#/content?tab=navigation", "#/store/menus?part=menus"],
  ["#/pricing", "#/products/pricing"], ["#/media", "#/store/files"], ["#/media?kind=video&q=x", "#/store/files?kind=video&q=x"],
  ["#/inbox", "#/customers/messages"], ["#/inbox?status=replied&id=m1", "#/customers/messages?status=replied&id=m1"], ["#/inbox?tab=signups", "#/marketing/signups"],
  ["#/settings", "#/settings/store"], ["#/settings?tab=brand", "#/settings/store"], ["#/settings?tab=markets", "#/settings/markets"], ["#/settings?tab=tax", "#/settings/tax"], ["#/settings?tab=checkout", "#/settings/checkout"],
  ["#/settings?tab=emails", "#/settings/emails"], ["#/settings?tab=staff", "#/settings/staff"], ["#/settings?tab=status", "#/settings/checkout?at=stripe"], ["#/settings?tab=theme", "#/store/themes"],
  ["#/settings?tab=google", "#/marketing/google"], ["#/settings?tab=backups", "#/settings/backups"], ["#/audit", "#/settings/activity"], ["#/audit?entity=orders&actor=x", "#/settings/activity?entity=orders&actor=x"],
];
