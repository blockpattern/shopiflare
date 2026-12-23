import { esc, getBrandId, renderMarkdown } from "@shopiflare/shared";
import type { CollectionData, ContactData, HomeData, PageData, PageMeta, ProductPageData, SiteContext, Theme } from "@shopiflare/shared";
import type { Env } from "../env.ts";
import { type CacheLike, getContentVersion, withEdgeCache } from "../public/cache.ts";
import { CONTACT_TOPICS, FormError, submitContact, submitSignup } from "../services/contact.ts";
import { getCollectionPage, getHomeData, getProductPage, parseSort, viewLayout, viewStaticPageLayout } from "../services/storefront-catalog.ts";
import { type BuiltContext, type StoreBase, absoluteUrl, buildSiteContext, loadStoreBase } from "../services/storefront-context.ts";
import { RULES, clientAddress, hitRateLimit } from "../services/storefront-ratelimit.ts";
import { breadcrumbLd, buildSitemap, robotsTxt } from "../services/storefront-seo.ts";
import { toIso } from "../services/storefront-util.ts";
import { codesOffered } from "../services/checkout-codes.ts";
import { withoutSecrets } from "../services/gift-cards.ts";
import { downloadFile } from "../services/order-files.ts";
import { getOrderBySession, getOrderByToken, lookupOrderToken, SESSION_PATTERN } from "../services/tracking.ts";
import { handleAccount } from "./account.ts";
import { html, readBody, redirect, wantsHtml } from "./http.ts";
import { type ThemeRegistry, resolveActiveTheme } from "./themes.ts";
import { checkoutHtml, confirmationHtml, fillCollection, fillHome, fillProduct, headOf } from "../addons/places.ts";
import { signedUp } from "../addons/signup.ts";
import { type HostDeps, addonsOf } from "../addons/runtime.ts";

// Server-rendered storefront routes. Thin: every decision about data lives in services/storefront-*.ts, tracking.ts and
// contact.ts; the theme turns the view objects into HTML. Returns null when the path is not a storefront page (the caller
// answers a JSON 404), so /api/* and unknown non-GET requests fall through.
//
//   /  /collections/:slug (incl. all)  /products/:slug  /policies/:slug  /pages/:slug  /contact  /checkout  /sitemap.xml  /robots.txt
//        -> GET/HEAD, cached at the edge (public, 60 s) under a key of path + query + currency + visitor country + content_version
//   /order/:token/files/:file
//        -> one file of a digital product (services/order-files.ts); a page in the store's own look when it is closed
//   /checkout/success  /order/:token  /track  (GET and POST)  and every POST
//        -> never cached (`cache-control: private, no-store`), noindex
//   /account (GET and POST, only while customer accounts are on)
//        -> storefront/account.ts: never cached, noindex
//   /checkout/cancel and /cart -> 302 /

export interface SiteDeps {
  themes: ThemeRegistry;
  cache: Cache | CacheLike | undefined;
  waitUntil: (p: Promise<unknown>) => void;
  visitorCountry: string | null;
}

const PRIVATE = { "cache-control": "private, no-store", "x-robots-tag": "noindex" } as const;
const SLUG = /^[a-z0-9][a-z0-9-]{0,99}$/;
const GENERIC_TRACK_ERROR = "We could not find an order with those details. Check the order number and the email you used at checkout, then try again.";


export async function handleSite(request: Request, env: Env, deps: SiteDeps): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith("/api/") || path === "/api") {
    // The one /api path the page router owns: a no-JS email signup form post (JSON posts are handled by public/api.ts).
    if (path === "/api/signup" && request.method === "POST") return await guard(() => signupForm(request, env, deps));
    return null;
  }
  const method = request.method;
  const isRead = method === "GET" || method === "HEAD";

  if (path.length > 1 && path.endsWith("/")) {
    // One slash in front: a browser reads "//name" as another site.
    url.pathname = path.replace(/\/+$/, "").replace(/^\/+/, "/") || "/";
    return redirect(`${url.pathname}${url.search}`, 301);
  }
  if (path === "/checkout/cancel" || path === "/cart") return redirect("/", 302);

  if (path === "/account") {
    const account = await accountRoute(request, env, deps, url);
    if (account) return account;
  }

  const route = matchRoute(path);
  if (!route) {
    if (!isRead) return null;
    return await guard(() => notFoundPage(request, env, deps, url));
  }
  if (route.name === "collections-index") return redirect("/collections/all", 301);
  const postable = route.name === "track" || route.name === "contact";
  if (!isRead && !(postable && method === "POST")) return new Response("Method Not Allowed", { status: 405, headers: { allow: postable ? "GET, HEAD, POST" : "GET, HEAD" } });

  return await guard(async () => {
    return method === "POST" ? await handlePost(route, request, env, deps, url) : await handleGet(route, request, env, deps, url);
  });
}

/** Null while accounts are off: the address is then unknown, like any other. */
async function accountRoute(request: Request, env: Env, deps: SiteDeps, url: URL): Promise<Response | null> {
  if (!(await loadStoreBase(env))?.brand.accounts) return null;
  return await guard(async () => {
    const page = await pageContext(request, env, deps, url);
    return page ? await handleAccount({ request, env, theme: page.theme, ctx: page.ctx, base: page.base, waitUntil: deps.waitUntil }) : unavailable();
  });
}

type Route =
  | { name: "home" | "collections-index" | "checkout" | "checkout-success" | "track" | "contact" | "sitemap" | "robots" }
  | { name: "collection" | "product" | "policy" | "page" | "order"; param: string }
  | { name: "order-file"; param: string; file: string };

function matchRoute(path: string): Route | null {
  switch (path) {
    case "/":
      return { name: "home" };
    case "/collections":
      return { name: "collections-index" };
    case "/checkout":
      return { name: "checkout" };
    case "/checkout/success":
      return { name: "checkout-success" };
    case "/track":
      return { name: "track" };
    case "/contact":
      return { name: "contact" };
    case "/sitemap.xml":
      return { name: "sitemap" };
    case "/robots.txt":
      return { name: "robots" };
  }
  const f = /^\/order\/([A-Za-z0-9_-]{16,64})\/files\/([A-Za-z0-9_-]{16,64})$/.exec(path);
  if (f) return { name: "order-file", param: f[1]!, file: f[2]! };
  const m = /^\/(collections|products|policies|pages|order)\/([^/]+)$/.exec(path);
  if (!m) return null;
  const param = decodeSegment(m[2]!);
  if (param === null) return null;
  const name = ({ collections: "collection", products: "product", policies: "policy", pages: "page", order: "order" } as const)[m[1] as "collections"];
  return { name, param } as Route;
}

function decodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function guard(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    console.error("storefront route failed", err);
    return new Response("Something went wrong. Please try again in a moment.", { status: 500, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
}

// ---------------------------------------------------------------------------------------------------------------------

interface Page {
  theme: Theme;
  base: StoreBase;
  built: BuiltContext;
  ctx: SiteContext;
  deps: HostDeps;
}

async function pageContext(request: Request, env: Env, deps: SiteDeps, url: URL): Promise<Page | null> {
  let base = await loadStoreBase(env);
  if (!base) return null;
  // The version read is memoised for 30 s and shared with the page cache. If it moved past the data we hold, reload.
  if ((await getContentVersion(env)) !== base.brand.contentVersion) base = (await loadStoreBase(env, Date.now(), true)) ?? base;
  const preview = url.searchParams.get("preview") === "draft";
  const active = resolveActiveTheme(deps.themes, base.brand.themeId, base.brand.themeSettingsJson);
  const built = buildSiteContext(base, { url, country: deps.visitorCountry, mediaBaseUrl: env.MEDIA_BASE_URL, assetBase: active.assetBase, themeSettings: active.settings }, preview);
  return withAddons({ theme: active.theme, base, built, ctx: built.ctx, deps: { themes: deps.themes, waitUntil: deps.waitUntil } });
}

/** The page with what add-ons and the theme's own sections need. */
function withAddons(page: Page): Page {
  const head = headOf(addonsOf(page.deps.themes));
  if (head) page.ctx.addonHead = head;
  const m = page.theme.manifest;
  return m ? { ...page, base: { ...page.base, ...(m.sections ? { sectionDefs: m.sections } : {}), themed: { id: page.theme.id, ...(m.picture ? { picture: m.picture } : {}) } } } : page;
}

const unavailable = (): Response => new Response("This store is not set up yet.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "retry-after": "60" } });

function stripBody(res: Response, request: Request): Response {
  return request.method === "HEAD" ? new Response(null, { status: res.status, headers: res.headers }) : res;
}

const noindexMeta = (ctx: SiteContext, title: string, description: string, path: string): PageMeta => ({ title: `${title} | ${ctx.store.name}`, description, canonicalUrl: absoluteUrl(ctx, path), noindex: true });

async function notFoundPage(request: Request, env: Env, deps: SiteDeps, url: URL): Promise<Response> {
  const page = await pageContext(request, env, deps, url);
  if (!page) return unavailable();
  const meta = noindexMeta(page.ctx, "Page not found", "That page does not exist.", url.pathname);
  return stripBody(html(page.theme.notFound(page.ctx, meta), 404, { "cache-control": "no-store", "x-robots-tag": "noindex" }), request);
}

/** `GET /order/<order>/files/<file>`. The store's pages are only built when there is no file to hand out. */
async function handleFile(route: Extract<Route, { name: "order-file" }>, request: Request, env: Env, deps: SiteDeps, url: URL): Promise<Response> {
  // A preview shows pages, never files.
  if (url.searchParams.has("preview")) return await notFoundPage(request, env, deps, url);
  const say = async (title: string, text: string, status: number, extra: Record<string, string> = {}): Promise<Response> => {
    const page = await pageContext(request, env, deps, url);
    if (!page) return unavailable();
    const { ctx } = page;
    const mail = ctx.store.supportEmail;
    const data: PageData = {
      meta: noindexMeta(ctx, title, text, "/"),
      slug: "download",
      title,
      kind: "page",
      bodyHtml: `<p>${esc(text)}</p><p><a href="/order/${esc(encodeURIComponent(route.param))}">See your order</a>, or <a href="/contact">contact us</a>${mail ? ` at <a href="mailto:${esc(mail)}">${esc(mail)}</a>` : ""} if you need help.</p>`,
      updatedAt: "",
    };
    return stripBody(html(page.theme.page(ctx, data), status, { ...PRIVATE, "referrer-policy": "no-referrer", ...extra }), request);
  };
  const limit = await hitRateLimit(env, RULES.download, clientAddress(request));
  if (!limit.allowed) return await say("Too many downloads", "There were too many downloads from your connection. Wait a few minutes and try again.", 429, { "retry-after": String(limit.retryAfterSeconds) });
  const out = await downloadFile(env, route.param, route.file, request);
  switch (out.kind) {
    case "file":
      return out.response;
    case "closed":
      return await say(out.title, out.text, out.status);
    case "unavailable":
      return await say("This file is not available", "We could not find this file. Contact us and we will sort it out.", 503);
    default:
      return await notFoundPage(request, env, deps, url);
  }
}

async function handleGet(route: Route, request: Request, env: Env, deps: SiteDeps, url: URL): Promise<Response> {
  if (route.name === "order-file") return await handleFile(route, request, env, deps, url);
  const page = await pageContext(request, env, deps, url);
  if (!page) return unavailable();
  const { base, ctx } = page;
  const theme = page.theme;

  // Never cached: order data, tracking and the post-payment page.
  if (route.name === "order") {
    const order = await getOrderByToken(env, base, route.param);
    if (!order) return stripBody(html(theme.notFound(ctx, noindexMeta(ctx, "Order not found", "We could not find that order.", url.pathname)), 404, { ...PRIVATE, "referrer-policy": "no-referrer" }), request);
    return stripBody(html(theme.trackResult(ctx, { meta: noindexMeta(ctx, `Order ${order.reference}`, "Order status.", url.pathname), order }), 200, { ...PRIVATE, "referrer-policy": "no-referrer" }), request);
  }
  if (route.name === "checkout-success") {
    const sessionId = url.searchParams.get("session_id") ?? "";
    const meta = noindexMeta(ctx, "Order confirmation", "Your order confirmation.", url.pathname);
    if (!SESSION_PATTERN.test(sessionId)) return stripBody(html(theme.confirmation(ctx, { meta, order: null, state: "not_found" }), 404, PRIVATE), request);
    const order = await getOrderBySession(env, base, sessionId);
    const addonHtml = order ? await confirmationHtml(env, addonsOf(deps.themes), page.deps, order.token) : undefined;
    return stripBody(html(theme.confirmation(ctx, { meta, order, state: order ? "paid" : "pending", ...(addonHtml ? { addonHtml } : {}) }), 200, { ...PRIVATE, "referrer-policy": "no-referrer" }), request);
  }
  if (route.name === "track") {
    const data = { meta: noindexMeta(ctx, "Track your order", "Look up your order with your order number and email.", url.pathname), error: null, reference: "" };
    return stripBody(html(theme.trackForm(ctx, data), 200, PRIVATE), request);
  }

  const produce = (): Promise<Response> => renderPage(route, env, page, url);

  // Drafts previews (`?preview=draft`, from the admin iframe) are noindex and never stored or served from the cache.
  if (ctx.preview) {
    const res = await produce();
    const headers = new Headers(res.headers);
    headers.set("cache-control", "private, no-store");
    headers.set("x-robots-tag", "noindex");
    return stripBody(new Response(res.body, { status: res.status, headers }), request);
  }
  const key = `${ctx.currency}:${page.built.cacheCountry}`;
  const cacheReq = request.method === "GET" ? request : new Request(request.url, { method: "GET" });
  const res = await withEdgeCache(cacheReq, env, deps.cache, deps.waitUntil, produce, key);
  return stripBody(res, request);
}

/** The page itself: data in, HTML out. The same code for a visitor and for the admin's preview, so a preview cannot drift from the store. */
async function renderPage(route: Route, env: Env, page: Page, url: URL, draft: PageDraft = {}): Promise<Response> {
  const { base, ctx, theme } = page;
  const addons = addonsOf(page.deps.themes);
  {
    switch (route.name) {
      case "home": {
        const data = await getHomeData(env, base, ctx);
        draft.fill?.home(data);
        await fillHome(env, addons, page.deps, data);
        return html(theme.home(ctx, data));
      }
      case "collection": {
        if (route.param !== "all" && !SLUG.test(route.param)) return notFoundResponse(theme, ctx, url);
        const cursor = url.searchParams.get("cursor");
        const data = await getCollectionPage(env, base, ctx, route.param, { sort: parseSort(url.searchParams.get("sort")), cursor });
        if (data && draft.layout) data.layout = viewLayout(draft.layout, base);
        if (data) draft.fill?.collection(data);
        if (!data) return notFoundResponse(theme, ctx, url);
        // Paged and re-sorted views duplicate the first page: keep them out of the index.
        if (cursor || url.searchParams.has("sort")) data.meta = { ...data.meta, noindex: true };
        await fillCollection(env, addons, page.deps, data);
        return html(theme.collection(ctx, data));
      }
      case "product": {
        const data = draft.fill?.product(route.param) ?? (await getProductPage(env, base, ctx, route.param, draft.layout || draft.anyStatus ? draft : undefined));
        if (data && draft.fill && draft.layout) data.layout = viewLayout(draft.layout, base);
        if (data) await fillProduct(env, addons, page.deps, data, ctx.currency);
        return data ? html(theme.product(ctx, data)) : notFoundResponse(theme, ctx, url);
      }
      case "policy":
      case "page": {
        const data = await getTextPage(env, base, ctx, route.name === "policy" ? "policy" : "page", route.param);
        if (data && draft.layout && route.name === "page") data.layout = viewLayout(draft.layout, base);
        return data ? html(theme.page(ctx, data)) : notFoundResponse(theme, ctx, url);
      }
      case "contact":
        return html(theme.contact(ctx, contactData(ctx, "idle", null)));
      case "checkout": {
        const [addonHtml, codes] = await Promise.all([checkoutHtml(env, addons, page.deps), codesOffered(env)]);
        return html(theme.checkout(ctx, { ...(addonHtml ? { addonHtml } : {}), meta: noindexMeta(ctx, "Checkout", "Review your order.", url.pathname), allowedCountries: base.brand.allowedCountries, ...(base.brand.hasDigital ? { digital: true as const } : {}), ...(codes ? { codes: true as const } : {}), stripePublishableKey: /^pk_(test|live)_[A-Za-z0-9]{10,}$/.test(env.STRIPE_PUBLISHABLE_KEY ?? "") ? env.STRIPE_PUBLISHABLE_KEY! : null }));
      }
      case "sitemap":
        return new Response(await buildSitemap(env, ctx, base), { status: 200, headers: { "content-type": "application/xml; charset=utf-8" } });
      case "robots":
        return new Response(robotsTxt(ctx), { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } });
      default:
        return notFoundResponse(theme, ctx, url);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Admin preview (services/preview.ts). Never reached by a visitor: only the admin route calls it, and it touches no cache.

/** Changes for one preview render. All of them are already validated. */
export interface PageDraft {
  /** An unsaved section list for the page being previewed. */
  layout?: Parameters<typeof viewLayout>[0];
  /** Show a product that is not published yet. */
  anyStatus?: boolean;
  /** Fills empty product lists with samples (a store with no products yet). */
  fill?: { home(d: HomeData): void; collection(d: CollectionData): void; product(slug: string): ProductPageData | null };
}
export interface PreviewRender {
  path: string;
  themeId?: string;
  /** Unsaved settings of that theme. */
  settings?: Record<string, string>;
  /** Changes the store data before the page is built (blocks, menus). Gets a copy: the shared, memoised data is never changed. */
  change?: (base: StoreBase) => StoreBase;
  draft?: PageDraft;
}
const PREVIEWABLE = new Set<Route["name"]>(["home", "collection", "product", "policy", "page", "contact", "checkout", "track"]);

/** Renders one storefront page with unsaved changes. Null when the path is not a page that can be previewed (order pages show customer data). */
export async function renderPreview(env: Env, themes: ThemeRegistry, input: PreviewRender): Promise<Response | null> {
  const url = new URL(input.path, "https://preview.invalid");
  const route = matchRoute(url.pathname);
  if (!route || !PREVIEWABLE.has(route.name)) return null;
  // Read past the 30-second memo (the owner may have saved a moment ago) and leave it as it is for visitors.
  const loaded = await loadStoreBase(env, Date.now(), true, false);
  if (!loaded) return unavailable();
  const base = input.change ? input.change(loaded) : loaded;
  const id = input.themeId ?? base.brand.themeId;
  const active = resolveActiveTheme(themes, id, input.settings && input.themeId ? JSON.stringify({ [input.themeId]: input.settings }) : base.brand.themeSettingsJson);
  const built = buildSiteContext(base, { url, country: null, mediaBaseUrl: env.MEDIA_BASE_URL, assetBase: active.assetBase, themeSettings: active.settings }, true);
  const page = withAddons({ theme: active.theme, base, built, ctx: built.ctx, deps: { themes, waitUntil: () => {} } });
  if (route.name === "track") return html(page.theme.trackForm(page.ctx, { meta: noindexMeta(page.ctx, "Track your order", "", url.pathname), error: null, reference: "" }));
  // No publishable key: a preview must never start a real payment form.
  return await renderPage(route, { ...env, STRIPE_PUBLISHABLE_KEY: undefined } as unknown as Env, page, url, input.draft);
}

function notFoundResponse(theme: Theme, ctx: SiteContext, url: URL): Response {
  return html(theme.notFound(ctx, noindexMeta(ctx, "Page not found", "That page does not exist.", url.pathname)), 404, { "cache-control": "no-store", "x-robots-tag": "noindex" });
}

async function getTextPage(env: Env, base: StoreBase, ctx: SiteContext, kind: "policy" | "page", slug: string): Promise<PageData | null> {
  if (!SLUG.test(slug)) return null;
  const row = await env.DB.prepare("SELECT slug, title, body_md, page_layout_json, updated_at FROM pages WHERE brand_id = ? AND slug = ? AND kind = ? AND published = 1")
    .bind(getBrandId(env), slug, kind)
    .first<{ slug: string; title: string; body_md: string; page_layout_json: string | null; updated_at: string }>();
  if (!row) return null;
  const path = `/${kind === "policy" ? "policies" : "pages"}/${row.slug}`;
  return {
    meta: {
      title: `${row.title} | ${ctx.store.name}`,
      description: `${row.title} at ${ctx.store.name}.`,
      canonicalUrl: absoluteUrl(ctx, path),
      jsonLd: [breadcrumbLd(ctx, [{ name: "Home", path: "/" }, { name: row.title, path }])],
      ogType: "article",
    },
    slug: row.slug,
    title: row.title,
    kind,
    bodyHtml: renderMarkdown(row.body_md),
    layout: kind === "page" ? viewStaticPageLayout(row.page_layout_json, base) : null,
    updatedAt: toIso(row.updated_at),
  };
}

function contactData(ctx: SiteContext, state: ContactData["state"], errorMessage: string | null): ContactData {
  return {
    meta: { title: `Contact | ${ctx.store.name}`, description: `Get in touch with ${ctx.store.name}.`, canonicalUrl: absoluteUrl(ctx, "/contact"), ...(state === "idle" ? {} : { noindex: true }) },
    topics: CONTACT_TOPICS.map((t) => ({ value: t.value, label: t.label })),
    state,
    errorMessage,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// POST

async function handlePost(route: Route, request: Request, env: Env, deps: SiteDeps, url: URL): Promise<Response> {
  const page = await pageContext(request, env, deps, url);
  if (!page) return unavailable();
  const { base, ctx } = page;
  const theme = page.theme;

  if (route.name === "contact") {
    const done = (state: ContactData["state"], message: string | null, status: number, extra: Record<string, string> = {}): Response =>
      html(theme.contact(ctx, contactData(ctx, state, message)), status, { ...PRIVATE, ...extra });
    const limit = await hitRateLimit(env, RULES.contact, clientAddress(request));
    if (!limit.allowed) return done("error", "You have sent a few messages already. Please wait a little while and try again.", 429, { "retry-after": String(limit.retryAfterSeconds) });
    const body = await readBody(request, 32_768);
    if (!body.ok) return done("error", "We could not read your message. Please try again.", body.status === 413 ? 413 : 400);
    try {
      await submitContact(env, body.value, { country: deps.visitorCountry, waitUntil: deps.waitUntil });
      return done("sent", null, 200);
    } catch (err) {
      if (err instanceof FormError) return done("error", "Some of your details were not accepted. Please check the form (a valid email and a message of at least 10 characters) and try again.", 400);
      throw err;
    }
  }

  if (route.name === "track") {
    const form = (error: string, reference: string, status: number, extra: Record<string, string> = {}): Response =>
      html(theme.trackForm(ctx, { meta: noindexMeta(ctx, "Track your order", "Look up your order with your order number and email.", "/track"), error, reference }), status, { ...PRIVATE, ...extra });
    const limit = await hitRateLimit(env, RULES.track, clientAddress(request));
    if (!limit.allowed) return form("Too many attempts. Please wait a few minutes and try again.", "", 429, { "retry-after": String(limit.retryAfterSeconds) });
    const body = await readBody(request, 4_096);
    if (!body.ok) return form(GENERIC_TRACK_ERROR, "", 400);
    const reference = typeof body.value["reference"] === "string" ? body.value["reference"].trim().slice(0, 40) : "";
    const email = typeof body.value["email"] === "string" ? body.value["email"] : "";
    // A miss, a wrong email and a malformed reference all produce the same response (never reveal which part was wrong).
    const token = await lookupOrderToken(env, base, reference, email);
    if (!token) return form(GENERIC_TRACK_ERROR, reference, 200);
    // An order number and an email are not enough to be handed gift card codes, nor the link of the page that has them.
    const order = await getOrderByToken(env, base, token);
    if (order?.giftCards) return html(theme.trackResult(ctx, { meta: noindexMeta(ctx, `Order ${order.reference}`, "Order status.", "/track"), order: withoutSecrets(order) }), 200, PRIVATE);
    return redirect(`/order/${encodeURIComponent(token)}`, 303);
  }

  // Anything else is a POST to a page that only reads.
  return new Response("Method Not Allowed", { status: 405, headers: { allow: "GET, HEAD" } });
}

/** A plain page in the store's own look, for the public addresses of add-ons. */
export function storePage(request: Request, env: Env, deps: SiteDeps): (input: { title: string; bodyHtml: string; status?: number }) => Promise<Response> {
  return async ({ title, bodyHtml, status = 200 }) => {
    const url = new URL(request.url);
    const page = await pageContext(request, env, deps, url);
    if (!page) return unavailable();
    const data: PageData = { meta: noindexMeta(page.ctx, title, title, url.pathname), slug: "addon", title, kind: "page", bodyHtml, updatedAt: "" };
    // The address can be a private key (a review link, a saved cart), so the browser tells it to nobody.
    return stripBody(html(page.theme.page(page.ctx, data), status, { ...PRIVATE, "referrer-policy": "no-referrer" }), request);
  };
}

/** `POST /api/signup` as a plain form (no JS): answer with a page, not JSON. */
async function signupForm(request: Request, env: Env, deps: SiteDeps): Promise<Response> {
  const url = new URL(request.url);
  if (!wantsHtml(request)) return new Response(JSON.stringify({ error: "unsupported_media_type" }), { status: 415, headers: { "content-type": "application/json; charset=utf-8" } });
  const page = await pageContext(request, env, deps, url);
  if (!page) return unavailable();
  const { ctx } = page;
  const say = (title: string, text: string, status: number, extra: Record<string, string> = {}): Response => {
    const data: PageData = {
      meta: noindexMeta(ctx, title, text, "/"),
      slug: "signup",
      title,
      kind: "page",
      bodyHtml: `<p>${text.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p><p><a href="/">Back to the store</a></p>`,
      updatedAt: "",
    };
    return html(page.theme.page(ctx, data), status, { ...PRIVATE, ...extra });
  };
  const limit = await hitRateLimit(env, RULES.signup, clientAddress(request));
  if (!limit.allowed) return say("Please try again later", "Too many sign-ups from your connection. Please wait a few minutes and try again.", 429, { "retry-after": String(limit.retryAfterSeconds) });
  const body = await readBody(request, 4_096);
  if (!body.ok) return say("Sign-up failed", "We could not read that. Please go back and try again.", 400);
  try {
    const message = await signedUp(env, addonsOf(deps.themes), { themes: deps.themes, waitUntil: deps.waitUntil }, await submitSignup(env, body.value), request);
    return say("Thanks for signing up", message ?? `You are on the list for ${ctx.store.name} updates.`, 200);
  } catch (err) {
    if (err instanceof FormError) return say("Sign-up failed", "That email address was not accepted. Please go back and check it.", 400);
    throw err;
  }
}
