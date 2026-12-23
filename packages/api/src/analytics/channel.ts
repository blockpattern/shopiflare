import type { Channel } from "./types.ts";

// Traffic-source classification (docs/notes/analytics-plan.md section 2). Pure functions: no I/O, no clock.
//
// Precedence, first match wins:
//   1. paid        utm_medium cpc / ppc / paid*, or a gclid / fbclid click id
//   2. email       utm_medium email (also e-mail, e_mail, newsletter) or utm_source email
//   3. social      utm_medium social*, or a social utm_source (facebook, ig, ...)
//   4. organic_search  utm_medium organic
//   5. tagged but unrecognised utm (any utm_* present)  -> other (a campaign-only tag defers to the referrer)
//   6. referrer on the store's own host -> not a source at all: direct, with no source stored (it is dropped before step 1)
//   7. referrer host: social site -> social, search engine -> organic_search, any other host -> referral
//   8. nothing -> direct
// UTM tags beat the referrer because the owner put them there on purpose; a paid click id beats everything because ad platforms
// often strip the referrer.

export interface ClassifyInput {
  /** Referrer as sent by the browser (full URL), or empty. Only its host is ever used or kept. */
  referrer?: string | null | undefined;
  utm_source?: string | null | undefined;
  utm_medium?: string | null | undefined;
  utm_campaign?: string | null | undefined;
  /** Presence flags: click ids are unique per click, so only whether they exist matters. */
  gclid?: unknown;
  fbclid?: unknown;
  /** Host names that count as the store itself (no `www.` needed), for example the request host. */
  ownHosts?: readonly string[];
}

export interface Classified {
  channel: Channel;
  /** utm_source, else the referrer host (without `www.`), else a platform name inferred from a click id. */
  source: string | null;
  /** utm_medium, else `organic` / `social` / `referral` for referrer-based traffic, else null. */
  medium: string | null;
  campaign: string | null;
  /** Referrer host only (never a path or query), null when absent, unparseable, not http(s), or the store's own host. */
  referrerHost: string | null;
}

const MAX_UTM = 80;
const MAX_HOST = 100;

/** Trims, strips control characters and truncates a utm value. Empty becomes null. */
export function cleanUtm(value: unknown, max: number = MAX_UTM): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const v = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max).trim();
  return v === "" ? null : v;
}

const stripWww = (host: string): string => host.replace(/^www\./, "");

/** Host of an http(s) referrer, lowercased, no port, no `www.`. Anything else (android-app://, about:blank, junk) yields null. */
export function referrerHostOf(referrer: string | null | undefined): string | null {
  if (!referrer || referrer.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(referrer);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = stripWww(url.hostname.toLowerCase().replace(/\.$/, ""));
  return host === "" || host.length > MAX_HOST ? null : host;
}

const SECOND_LEVELS = new Set(["co", "com", "org", "net", "gov", "edu", "ac", "or", "ne"]);

/** Registrable-looking domain: the last two labels, or three under `co.uk` / `com.au` style suffixes. Good enough for name matching. */
function registrable(host: string): { domain: string; name: string } {
  const labels = host.split(".");
  if (labels.length <= 2) return { domain: host, name: labels[0] ?? host };
  const last = labels[labels.length - 1]!;
  const second = labels[labels.length - 2]!;
  const take = last.length === 2 && SECOND_LEVELS.has(second) ? 3 : 2;
  const parts = labels.slice(-take);
  return { domain: parts.join("."), name: parts[0]! };
}

// Matched on the registrable name so every country domain counts (google.com.au, pinterest.co.uk), plus exact short domains.
const SOCIAL_NAMES = new Set(["facebook", "instagram", "tiktok", "youtube", "pinterest", "reddit", "linkedin", "snapchat", "threads", "tumblr"]);
const SOCIAL_DOMAINS = new Set(["t.co", "twitter.com", "x.com", "fb.com", "fb.me", "youtu.be", "lnkd.in", "pin.it", "redd.it"]);
const SEARCH_NAMES = new Set(["google", "bing", "duckduckgo", "yahoo", "ecosia", "brave", "baidu", "yandex", "qwant", "startpage", "naver", "seznam", "sogou", "kagi"]);
/** Plain tokens people put in utm_source for social platforms (no domain). A bare search-engine token is deliberately not mapped: a tagged link to Google without a medium is usually an ad, so it stays "other" rather than being called organic. */
const SOCIAL_SOURCE_TOKENS = new Set(["facebook", "fb", "instagram", "ig", "tiktok", "youtube", "pinterest", "reddit", "linkedin", "twitter", "x", "snapchat", "threads", "tumblr"]);

/** What kind of site a host is. `search.brave.com` and `l.facebook.com` count by their registrable domain. */
export function hostKind(host: string): "social" | "search" | null {
  const { domain, name } = registrable(host);
  if (SOCIAL_DOMAINS.has(domain) || SOCIAL_NAMES.has(name)) return "social";
  if (SEARCH_NAMES.has(name)) return "search";
  return null;
}

function isOwnHost(host: string, own: readonly string[] | undefined): boolean {
  if (!own) return false;
  return own.some((o) => {
    const h = stripWww(o.toLowerCase().replace(/:\d+$/, ""));
    return h !== "" && (host === h || host.endsWith(`.${h}`));
  });
}

const isPaidMedium = (m: string): boolean => m === "cpc" || m === "ppc" || m.startsWith("paid");
const isEmailMedium = (m: string): boolean => m === "email" || m === "e-mail" || m === "e_mail" || m === "newsletter";
const isSocialMedium = (m: string): boolean => m.startsWith("social");

const present = (v: unknown): boolean => v !== undefined && v !== null && v !== "" && v !== false && v !== 0;

export function classifyTraffic(input: ClassifyInput): Classified {
  const utmSource = cleanUtm(input.utm_source);
  const utmMedium = cleanUtm(input.utm_medium);
  const campaign = cleanUtm(input.utm_campaign);
  const source = utmSource?.toLowerCase() ?? null;
  const medium = utmMedium?.toLowerCase() ?? null;
  const rawHost = referrerHostOf(input.referrer);
  // The store's own host is "not a new source": a visit that starts from our own page (after a 30 minute gap, say) is direct.
  const refHost = rawHost && isOwnHost(rawHost, input.ownHosts) ? null : rawHost;
  const hasClickId = present(input.gclid) || present(input.fbclid);

  const result = (channel: Channel, src: string | null, med: string | null): Classified => ({ channel, source: src, medium: med, campaign, referrerHost: refHost });

  if ((medium && isPaidMedium(medium)) || hasClickId) {
    const inferred = present(input.gclid) ? "google" : present(input.fbclid) ? "facebook" : null;
    return result("paid", source ?? refHost ?? inferred, medium ?? "cpc");
  }
  if ((medium && isEmailMedium(medium)) || source === "email" || source === "newsletter") return result("email", source ?? refHost, medium ?? "email");

  const sourceIsSocial = source ? SOCIAL_SOURCE_TOKENS.has(source) || (source.includes(".") && hostKind(source) === "social") : false;
  const hostKindValue = refHost ? hostKind(refHost) : null;

  if ((medium && isSocialMedium(medium)) || sourceIsSocial) return result("social", source ?? refHost, medium ?? "social");
  if (medium === "organic") return result("organic_search", source ?? refHost, medium ?? "organic");
  // A tagged link we cannot place (utm_medium=affiliate, a custom source...) is reported as it was tagged, not guessed at.
  if (utmSource || utmMedium || campaign) {
    if (!utmSource && !utmMedium && refHost) {
      // Only a campaign name: let the referrer decide.
      if (hostKindValue === "social") return result("social", refHost, "social");
      if (hostKindValue === "search") return result("organic_search", refHost, "organic");
      return result("referral", refHost, "referral");
    }
    return result("other", source ?? refHost, medium);
  }
  if (refHost) {
    if (hostKindValue === "social") return result("social", refHost, "social");
    if (hostKindValue === "search") return result("organic_search", refHost, "organic");
    return result("referral", refHost, "referral");
  }
  return result("direct", null, null);
}
