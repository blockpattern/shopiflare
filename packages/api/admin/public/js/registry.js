// The one source of truth for where everything in the admin lives: the menu, page titles, breadcrumbs, redirects from old addresses, search
// and the capability test all read this file. No DOM and no network here, so it can be unit tested. How to add a screen:
// docs/admin-information-architecture.md.
//
// AREAS   the menu (at most 8). An area opens its first page.
// PAGES   { id, area, path, label, words?, load, nav?, parent?, badge?, role?, when? }
//         path    a router pattern ("/orders/:id"). Fixed words are matched before ":id" patterns.
//         load    imports the module that registers the route, so a screen's code is fetched when it is first opened.
//         nav     false for a child page: reached from its parent, by search or by a link, never listed in the menu.
//         role    "owner": staff do not see it. when: a condition from `conditions()` (selectableThemes, or dsers: a supplier that takes DSers files).
// ITEMS   what search can land on inside a page: { page, kind, label, words?, at?, query?, role?, when?, shownWhen? }
//         at        the anchor: `data-at` in the DOM, or the slug of the visible label or heading (lib/anchors.js).
//         shownWhen plain words for a field that is not always on the page. Search then lands on `fallback` (an anchor) or the page top.

export const AREAS = [
  { id: "home", label: "Home", icon: "dashboard" },
  { id: "orders", label: "Orders", icon: "orders", badge: "reviewCount" },
  { id: "products", label: "Products", icon: "products" },
  { id: "customers", label: "Customers", icon: "customers", badge: "inboxCount" },
  { id: "analytics", label: "Analytics", icon: "analytics" },
  { id: "store", label: "Online store", icon: "content", words: ["website", "storefront", "shop"] },
  { id: "marketing", label: "Marketing", icon: "marketing", words: ["advertising", "promotion"] },
  { id: "settings", label: "Settings", icon: "settings", words: ["preferences", "configuration", "options"] },
];

const dashboard = () => import("./screens/dashboard.js");
const orders = () => import("./screens/orders.js");
const supplier = () => import("./screens/supplier-pages.js");
const pricing = () => import("./screens/pricing.js");
const categories = () => import("./screens/categories.js");
const editor = () => import("./screens/product-editor.js");
const customers = () => import("./screens/customers.js");
const inbox = () => import("./screens/inbox.js");
const analytics = () => import("./screens/analytics.js");
const store = () => import("./screens/store-pages.js");
const giftCards = () => import("./screens/gift-cards.js");
const discounts = () => import("./screens/discounts.js");
const settings = () => import("./screens/settings.js");

export const PAGES = [
  { id: "home", area: "home", path: "/", label: "Home", words: ["dashboard", "overview", "sales"], load: dashboard },

  { id: "orders.all", area: "orders", path: "/orders", label: "All orders", words: ["orders", "order", "sales", "purchases"], load: orders },
  { id: "orders.fulfilment", area: "orders", path: "/orders/fulfilment", label: "Fulfilment", words: ["send to supplier", "dsers orders", "order file", "check orders", "ship", "shipping", "shipping queue", "to send", "dispatch", "pack"], load: () => import("./screens/fulfilment.js") },
  { id: "orders.tracking", area: "orders", path: "/orders/fulfilment/tracking", label: "Import tracking", words: ["dsers tracking", "tracking numbers", "tracking file"], load: supplier, nav: false, when: "dsers", parent: "orders.fulfilment" },
  { id: "orders.files", area: "orders", path: "/orders/fulfilment/files", label: "Supplier files", words: ["dsers history", "sent files", "download again"], load: supplier, nav: false, when: "dsers", parent: "orders.fulfilment" },
  { id: "orders.one", area: "orders", path: "/orders/:id", label: "Order", load: () => import("./screens/order-detail.js"), nav: false, parent: "orders.all" },

  { id: "products.all", area: "products", path: "/products", label: "All products", words: ["products", "product", "catalogue", "items"], load: () => import("./screens/products.js") },
  { id: "products.new", area: "products", path: "/products/new", label: "New product", load: editor, nav: false, parent: "products.all" },
  { id: "products.inventory", area: "products", path: "/products/inventory", label: "Inventory", words: ["stock", "stock counts", "quantity", "how many", "sold out", "low stock", "count"], load: () => import("./screens/inventory.js") },
  { id: "products.categories", area: "products", path: "/products/categories", label: "Categories", words: ["category", "collections", "collection", "groups"], load: categories },
  { id: "products.categoryNew", area: "products", path: "/products/categories/new", label: "New category", load: categories, nav: false, parent: "products.categories" },
  { id: "products.category", area: "products", path: "/products/categories/:id", label: "Category", load: categories, nav: false, parent: "products.categories" },
  { id: "products.pricing", area: "products", path: "/products/pricing", label: "Pricing and margins", words: ["markup", "profit", "price rule"], load: pricing },
  { id: "products.suppliers", area: "products", path: "/products/suppliers", label: "Suppliers", words: ["sources", "vendors", "dsers", "aliexpress"], load: pricing },
  { id: "products.links", area: "products", path: "/products/suppliers/links", label: "Supplier links", words: ["dsers products", "mapping", "mapped", "supplier sku"], load: supplier, nav: false, when: "dsers", parent: "products.suppliers" },
  { id: "products.one", area: "products", path: "/products/:id", label: "Product", load: editor, nav: false, parent: "products.all" },

  { id: "customers.all", area: "customers", path: "/customers", label: "All customers", words: ["customers", "customer", "buyers", "people"], load: customers },
  { id: "customers.messages", area: "customers", path: "/customers/messages", label: "Messages", words: ["inbox", "contact form", "support", "enquiries"], load: inbox },
  { id: "customers.one", area: "customers", path: "/customers/:email", label: "Customer", load: customers, nav: false, parent: "customers.all" },

  { id: "analytics", area: "analytics", path: "/analytics", label: "Analytics", words: ["reports", "visitors", "traffic", "conversion"], load: analytics },
  { id: "analytics.tab", area: "analytics", path: "/analytics/:tab", label: "Analytics", load: analytics, nav: false, parent: "analytics", same: true },

  { id: "store.design", area: "store", path: "/store/design", label: "Design", words: ["home page", "homepage", "sections", "layout", "content", "editor"], load: store },
  { id: "store.themes", area: "store", path: "/store/themes", label: "Themes", words: ["look", "appearance", "style", "colours", "colors", "fonts", "template"], load: store, when: "selectableThemes" },
  { id: "store.code", area: "store", path: "/store/code", label: "Custom code", words: ["custom design", "custom theme", "own theme", "code my site", "developer", "html", "css", "ai prompt", "claude", "chatgpt", "coding assistant"], load: store },
  { id: "store.pages", area: "store", path: "/store/pages", label: "Pages", words: ["about page", "text pages", "markdown"], load: store },
  { id: "store.menus", area: "store", path: "/store/menus", label: "Menus and footer", words: ["navigation", "links", "header"], load: store },
  { id: "store.policies", area: "store", path: "/store/policies", label: "Policies", words: ["delivery", "returns", "warranty", "refund policy", "shipping policy", "shipping rates", "legal", "privacy", "terms"], load: store },
  { id: "store.files", area: "store", path: "/store/files", label: "Images and videos", words: ["media", "files", "photos", "library", "upload"], load: () => import("./screens/media.js") },

  { id: "marketing.discounts", area: "marketing", path: "/marketing/discounts", label: "Discounts", words: ["discount codes", "coupon", "coupons", "promo code", "promotion", "voucher", "sale", "percent off"], load: discounts },
  { id: "marketing.discountNew", area: "marketing", path: "/marketing/discounts/new", label: "New discount", load: discounts, nav: false, parent: "marketing.discounts" },
  { id: "marketing.discount", area: "marketing", path: "/marketing/discounts/:id", label: "Discount", load: discounts, nav: false, parent: "marketing.discounts" },
  { id: "marketing.giftCards", area: "marketing", path: "/marketing/gift-cards", label: "Gift cards", words: ["gift card", "voucher", "store credit", "gift certificate"], load: giftCards },
  { id: "marketing.giftCardNew", area: "marketing", path: "/marketing/gift-cards/new", label: "New gift card", load: giftCards, nav: false, parent: "marketing.giftCards" },
  { id: "marketing.giftCard", area: "marketing", path: "/marketing/gift-cards/:id", label: "Gift card", load: giftCards, nav: false, parent: "marketing.giftCards" },
  { id: "marketing.google", area: "marketing", path: "/marketing/google", label: "Google Shopping", words: ["merchant center", "merchant centre", "product feed", "ads"], load: settings },
  { id: "marketing.signups", area: "marketing", path: "/marketing/signups", label: "Email sign-ups", words: ["newsletter", "subscribers", "mailing list"], load: inbox },

  { id: "settings.store", area: "settings", path: "/settings/store", label: "Store details", words: ["brand", "business", "contact details", "domain", "web address"], load: settings },
  { id: "settings.markets", area: "settings", path: "/settings/markets", label: "Markets and currencies", words: ["countries", "country", "regions", "exchange rates", "international"], load: settings },
  { id: "settings.tax", area: "settings", path: "/settings/tax", label: "Tax", words: ["gst", "vat", "sales tax"], load: settings },
  { id: "settings.checkout", area: "settings", path: "/settings/checkout", label: "Checkout and payments", words: ["stripe", "api and webhooks", "cards", "apple pay", "google pay"], load: settings },
  { id: "settings.accounts", area: "settings", path: "/settings/accounts", label: "Customer accounts", words: ["login", "log in", "sign in", "customer login", "register", "members", "sign-in code"], load: settings },
  { id: "settings.emails", area: "settings", path: "/settings/emails", label: "Emails", words: ["templates", "notifications", "resend"], load: settings },
  { id: "settings.staff", area: "settings", path: "/settings/staff", label: "Staff", words: ["team", "users", "permissions", "invite", "roles"], load: settings },
  { id: "settings.addons", area: "settings", path: "/settings/addons", label: "Add-ons", words: ["plugins", "extensions", "apps", "integrations", "mcp", "shopify", "import", "migrate", "move from shopify", "shopify migration", "reviews", "email marketing"], load: () => import("./screens/addons.js") },
  { id: "settings.addon", area: "settings", path: "/settings/addons/:id", label: "Add-on", load: () => import("./screens/addons.js"), nav: false, parent: "settings.addons" },
  { id: "settings.backups", area: "settings", path: "/settings/backups", label: "Backups", words: ["export all data", "download data", "restore", "undo", "go back"], load: settings, role: "owner" },
  { id: "settings.activity", area: "settings", path: "/settings/activity", label: "Activity log", words: ["audit log", "history", "who changed"], load: () => import("./screens/audit.js") },
  { id: "settings.status", area: "settings", path: "/settings/status", label: "System status", words: ["cloudflare", "access", "hosting", "content version", "media storage"], load: settings },
];

const S = (page, kind, list) => list.map((x) => ({ page, kind, ...x }));
export const ITEMS = [
  ...S("home", "action", [{ label: "Setup guide", words: ["help", "welcome", "onboarding", "getting started", "launch checklist"], query: "setup=1" }]),
  ...S("home", "section", [{ label: "Needs attention", words: ["to do", "alerts"] }, { label: "Recent orders" }, { label: "Setup checklist", words: ["launch"] }]),
  ...S("orders.all", "action", [{ label: "Export orders", words: ["orders csv", "download orders", "export list"], at: "export-list-csv" }]),
  ...S("orders.all", "tab", [{ label: "Orders that need review", words: ["held", "flagged"], query: "tab=review" }, { label: "Refunded orders", words: ["refunds"], query: "tab=refunded" }, { label: "Shipped orders", query: "tab=shipped" }]),
  ...S("orders.fulfilment", "tab", [{ label: "Orders sent to the supplier", words: ["sent to supplier", "sent to dsers", "mark as ordered"], query: "tab=exported" }]),
  ...S("products.new", "action", [{ label: "Add product", words: ["new product", "create product"], at: "title" }, { label: "Sell a file", words: ["digital product", "digital download", "ebook", "pdf", "upload a file to sell"], at: "digital-product" }, { label: "Sell gift cards", words: ["gift card product", "voucher product"], at: "gift-card" }]),
  ...S("products.all", "tab", [{ label: "Draft products", query: "tab=draft" }, { label: "Archived products", query: "tab=archived" }, { label: "Products that need attention", query: "tab=attention" }]),
  ...S("products.inventory", "tab", [{ label: "Low stock", words: ["running low", "reorder"], query: "show=low" }, { label: "Sold out products", words: ["out of stock"], query: "show=out" }]),
  ...S("products.inventory", "action", [{ label: "Stock settings", words: ["only 3 left", "few left", "low stock number", "scarcity"], at: "stock-settings", role: "owner" }]),
  ...S("products.categoryNew", "action", [{ label: "Add category", words: ["new collection", "create category"], at: "title" }]),
  ...S("products.pricing", "section", [{ label: "Pricing rule", words: ["markup", "margin floor"] }, { label: "Margin report", words: ["profit"] }, { label: "Manual prices", words: ["price override"] }]),
  ...S("products.pricing", "field", [{ label: "Markup on cost" }, { label: "Margin floor %", at: "margin-floor", words: ["minimum margin"] }]),
  ...S("products.suppliers", "section", [{ label: "Suppliers", words: ["add supplier"] }, { label: "Variants without a source", words: ["no supplier", "missing supplier"] }]),
  ...S("analytics", "tab", [["acquisition", "Acquisition", ["channels", "referrers", "campaigns"]], ["audience", "Audience", ["countries", "devices"]], ["behaviour", "Behaviour", ["top pages", "landing pages"]], ["technology", "Technology", ["browsers"]], ["funnel", "Funnel", ["conversion", "checkout drop-off"]], ["live", "Live", ["right now", "real time"]]].map(([tab, label, words]) => ({ label: `${label} report`, words, path: `/analytics/${tab}` }))),
  ...S("store.design", "tab", [
    { label: "Home page sections", words: ["homepage", "hero", "banner", "featured products", "faq"], query: "page=home" },
    { label: "Product page layout", words: ["product pages"], query: "page=product" },
    { label: "Category page layout", words: ["category pages", "collection pages"], query: "page=category" },
    { label: "Top line", words: ["marquee", "strip", "ticker", "scrolling text", "sale"], query: "page=everywhere" },
    { label: "Announcement bar", words: ["notice", "banner"], query: "page=everywhere" },
    { label: "Trust strip", words: ["trust badges", "badges"], query: "page=everywhere", at: "trust-strip" },
  ]),
  ...S("store.code", "action", [{ label: "Get the prompt for a custom design", words: ["ai", "prompt", "md file", "guide"], at: "get-your-prompt" }]),
  ...S("store.menus", "section", [
    { label: "Header menu", words: ["navigation", "top menu"], query: "part=menus", at: "header-menu" },
    { label: "Footer menu", words: ["footer links"], query: "part=menus", at: "footer-menu" },
    { label: "Footer", words: ["tagline", "disclaimer", "link columns"], query: "part=footer", at: "footer" },
  ]),
  ...S("store.menus", "field", [{ label: "Disclaimer", words: ["small print"], query: "part=footer" }, { label: "Tagline", query: "part=footer" }]),
  ...S("store.policies", "section", [{ label: "Policy copy", words: ["delivery wording", "returns wording", "warranty wording", "dispatch times"] }]),
  ...S("store.design", "section", [{ label: "Theme colours and options", words: ["accent colour", "typeface", "corners", "font", "style"], query: "page=style", at: "customise", when: "selectableThemes" }]),
  ...S("marketing.discountNew", "action", [{ label: "Add discount", words: ["new discount code", "create coupon", "make a code"], at: "code", role: "owner" }]),
  ...S("marketing.discountNew", "field", [{ label: "Minimum spend", words: ["minimum order"], at: "minimum-spend" }, { label: "Once per customer", words: ["one use each"] }]),
  ...S("marketing.giftCards", "action", [{ label: "Find a gift card by its code", words: ["look up gift card", "gift card balance", "check a code"], at: "gift-card-code" }]),
  ...S("marketing.giftCardNew", "action", [{ label: "Make a gift card", words: ["new gift card", "give store credit", "issue gift card"], at: "amount", role: "owner" }]),
  ...S("marketing.google", "field", [{ label: "Merchant Center ID" }]),
  ...S("settings.store", "field", [
    { label: "Store name", words: ["shop name"] }, { label: "Legal name", words: ["company name"] }, { label: "ABN", words: ["business number", "company number"] },
    { label: "Support email", words: ["contact email", "customer email address"] }, { label: "Business address", words: ["street address"] }, { label: "Phone", words: ["telephone"] },
    { label: "Logo", words: ["store logo", "brand image"] }, { label: "Admin logo" }, { label: "Time zone", words: ["timezone"] },
  ]),
  ...S("settings.markets", "field", [{ label: "Countries you sell to", words: ["shipping countries", "where I ship", "allowed countries"] }, { label: "Default currency" }]),
  ...S("settings.markets", "section", [{ label: "Currencies and exchange rates", words: ["fx", "rate", "add currency", "rounding"] }, { label: "Apply rate change: preview", words: ["reprice", "update prices"] }]),
  ...S("settings.tax", "field", [{ label: "How prices relate to tax", words: ["gst", "prices include tax"] }, { label: "Tax rate (%)", words: ["gst rate", "vat rate"], shownWhen: "Shown when prices include GST.", fallback: "how-prices-relate-to-tax" }]),
  ...S("settings.checkout", "field", [{ label: "Maximum quantity per line", words: ["order limit", "max quantity"] }, { label: "Downloads per file", words: ["download limit", "digital products", "files"] }, { label: "Days to download", words: ["download expiry", "link expiry"] }]),
  ...S("settings.checkout", "section", [{ label: "Digital downloads", words: ["downloads", "ebooks", "digital goods", "files to sell"] }, { label: "Stripe", words: ["payment status", "webhook", "api keys", "test mode", "live mode"] }]),
  ...S("settings.accounts", "field", [{ label: "Let customers have an account", words: ["turn on accounts", "enable accounts", "guest checkout"], at: "customer-accounts" }, { label: "Sign-in emails a day", words: ["login emails", "code emails"] }]),
  ...S("customers.all", "tab", [{ label: "Customers with an account", words: ["who has an account", "signed up customers", "registered"], query: "show=accounts" }]),
  ...S("settings.emails", "section", [{ label: "Order confirmation", words: ["order email", "receipt"] }, { label: "Shipping notice", words: ["shipping email", "dispatch email"] }, { label: "Refund notice", words: ["refund email"] }, { label: "Contact reply", words: ["reply template"] }]),
  ...S("settings.staff", "action", [{ label: "Add a person", words: ["invite staff", "add user"], role: "owner" }]),
  ...S("settings.backups", "action", [{ label: "Back up now", words: ["export all data", "backup", "download everything"], role: "owner" }, { label: "Restore from a file", words: ["restore a backup", "bring back", "import a backup", "undo"], role: "owner" }]),
  ...S("settings.backups", "section", [{ label: "Every week", words: ["automatic backups", "weekly backup", "schedule"], role: "owner", shownWhen: "Shown when your store has private storage.", fallback: "backups" }, { label: "If you need to go back a few minutes", words: ["time travel", "d1"], role: "owner" }]),
  ...S("settings.status", "section", [{ label: "Access and hosting", words: ["cloudflare access", "r2"] }, { label: "Content", words: ["content version", "cache"] }]),
];

// ---------------------------------------------------------------- old addresses
const CONTENT = {
  homepage: ["/store/design", { page: "home" }], "product-pages": ["/store/design", { page: "product" }], "category-pages": ["/store/design", { page: "category" }],
  marquee: ["/store/design", { page: "everywhere" }], footer: ["/store/menus", { part: "footer" }], policy: ["/store/policies", {}], pages: ["/store/pages", {}], navigation: ["/store/menus", { part: "menus" }],
};
const SETTINGS = {
  brand: ["/settings/store", {}], markets: ["/settings/markets", {}], tax: ["/settings/tax", {}], checkout: ["/settings/checkout", {}], emails: ["/settings/emails", {}], staff: ["/settings/staff", {}],
  status: ["/settings/checkout", { at: "stripe" }], theme: ["/store/themes", {}], google: ["/marketing/google", {}], backups: ["/settings/backups", {}],
};
const DSERS = {
  overview: ["/products/suppliers/links", {}], products: ["/products/suppliers/links", { part: "products" }], orders: ["/orders/fulfilment", {}],
  tracking: ["/orders/fulfilment/tracking", {}], history: ["/orders/fulfilment/files", {}],
};
/** Old path -> new place. `tabs` picks by the old ?tab= value; `first` is used when there is none or it is unknown. */
export const REDIRECTS = [
  { from: "/orders/fulfilment/send", to: "/orders/fulfilment" },
  { from: "/setup", to: "/" },
  { from: "/fulfilment", to: "/orders/fulfilment" },
  { from: "/dsers", tabs: DSERS, first: "overview" },
  { from: "/categories", to: "/products/categories", deep: true },
  { from: "/pricing", to: "/products/pricing" },
  { from: "/content", tabs: CONTENT, first: "homepage" },
  { from: "/media", to: "/store/files" },
  { from: "/inbox", tabs: { messages: ["/customers/messages", {}], signups: ["/marketing/signups", {}] }, first: "messages" },
  { from: "/settings", tabs: SETTINGS, first: "brand" },
  { from: "/audit", to: "/settings/activity" },
];

/** The new address for an old one ("/content?tab=pages&page=x" -> "/store/pages?page=x"), or null when the address is current. */
export function redirectFor(path, query = new URLSearchParams()) {
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  for (const r of REDIRECTS) {
    const deep = r.deep && clean.startsWith(r.from + "/");
    if (clean !== r.from && !deep) continue;
    const q = new URLSearchParams(query);
    let to = r.to;
    if (r.tabs) {
      const [target, extra] = r.tabs[q.get("tab")] || r.tabs[r.first];
      q.delete("tab");
      to = target;
      for (const [k, v] of Object.entries(extra)) q.set(k, v);
    }
    if (to === "/orders/fulfilment" && q.get("view")) { if (q.get("view") === "exported") q.set("tab", "exported"); q.delete("view"); }
    if (r.from === "/setup") { q.set("setup", q.get("step") || "1"); q.delete("step"); } // the guide is a dialog over Home
    const s = q.toString();
    return `${to}${deep ? clean.slice(r.from.length) : ""}${s ? `?${s}` : ""}`;
  }
  return null;
}

// ---------------------------------------------------------------- lookups
/** Turns a router pattern into { re, names }. */
export function compile(pattern) {
  const names = [];
  const re = new RegExp("^" + pattern.split("/").map((s) => (s.startsWith(":") ? (names.push(s.slice(1)), "([^/]+)") : s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("/") + "/?$");
  return { re, names };
}
const compiled = PAGES.map((p) => ({ page: p, ...compile(p.path) }));
const isPattern = (p) => p.path.includes(":");
/** The page for an address. Fixed addresses win over ":id" ones, whatever the order in the list. */
export function pageFor(path) {
  const hits = compiled.filter((c) => c.re.test(path));
  return (hits.find((c) => !isPattern(c.page)) || hits[0] || {}).page || null;
}
export const pageById = (id) => PAGES.find((p) => p.id === id) || null;
export const areaById = (id) => AREAS.find((a) => a.id === id) || null;

/** What this viewer and this install can see. `me` is GET /api/admin/me; selectableThemes is null until known (then the page is shown). */
export const conditions = ({ role, selectableThemes = null, dsers = null } = {}) => ({ role, selectableThemes, dsers });
export const visible = (x, c) => !(x.role === "owner" && c.role !== "owner") && !(x.when && c[x.when] === false);
export const menuPages = (areaId, c) => PAGES.filter((p) => p.area === areaId && p.nav !== false && visible(p, c));

/** Breadcrumb for a page: [{ label, path? }], area first, the page itself left out. Areas with a single page have none. */
export function crumbs(page) {
  const out = [];
  for (let p = page.parent && pageById(page.parent); p; p = p.parent && pageById(p.parent)) out.unshift({ label: p.label, path: p.path });
  const area = areaById(page.area);
  if (page.area !== "home" && !page.same && page.label !== area.label && (out[0] || {}).label !== area.label) out.unshift({ label: area.label });
  return out;
}
/** Label to anchor: "Tax rate (%)" -> "tax-rate". */
export const slugOf = (text) => String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
export const anchorOf = (item) => item.at || (item.kind === "tab" || item.kind === "action" ? "" : slugOf(item.label));
/** The address that opens an item: its page, its tab, and the anchor to go to. */
export function hrefOf(item) {
  const q = new URLSearchParams(item.query || "");
  const at = anchorOf(item);
  if (at) q.set("at", at);
  const s = q.toString();
  return `#${item.path || pageById(item.page).path}${s ? `?${s}` : ""}`;
}
