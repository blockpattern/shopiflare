import type { MediaRef, PageMeta, ProductPageData, SiteContext } from "./theme.ts";

/** Escapes text for HTML text nodes and double-quoted attribute values. */
export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Safe for the inside of a <script type="application/ld+json"> block (no `</script>` or `<!--` breakouts). */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(new RegExp("\\u2028", "g"), "\\u2028").replace(new RegExp("\\u2029", "g"), "\\u2029");
}

/**
 * Money is integer minor units with two decimals (every currency this platform supports today).
 * 2599 + "A$" -> "A$25.99". Negative values keep the sign in front of the symbol.
 */
export function formatMoney(minor: number, symbol: string): string {
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minor));
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}${symbol}${whole}.${String(abs % 100).padStart(2, "0")}`;
}

/** A file size for people: 900 bytes -> "1 KB", 2516582 -> "2.4 MB". Whole numbers from 10 up. */
export function formatBytes(bytes: number): string {
  const units = ["KB", "MB", "GB"];
  let n = Math.max(0, bytes) / 1024;
  let u = 0;
  while (n >= 1023.5 && u < units.length - 1) { n /= 1024; u++; }
  return `${n >= 9.95 || u === 0 ? Math.max(1, Math.round(n)) : Number(n.toFixed(1))} ${units[u]}`;
}

/** What a buyer of a digital product gets: "PDF, 2.4 MB", or "PDF and ZIP, 4 MB to 9 MB" when it depends on the variant. Empty without files. */
export function digitalSummary(d: Pick<ProductPageData, "digital" | "variants">): string {
  const files = d.digital?.files ?? [];
  if (!files.length) return "";
  const types = [...new Set(files.map((f) => f.type))];
  const totals = d.variants.map((v) => files.filter((f) => f.variantId === null || f.variantId === v.id).reduce((n, f) => n + f.sizeBytes, 0)).filter((n) => n > 0);
  const low = formatBytes(Math.min(...totals)), high = formatBytes(Math.max(...totals));
  const names = types.length > 1 ? `${types.slice(0, -1).join(", ")} and ${types[types.length - 1]}` : types[0]!;
  return totals.length ? `${names}, ${low === high ? low : `${low} to ${high}`}` : names;
}

/** URL for a media reference: an external URL as is, or the R2 key under `ctx.mediaBase`. Empty string when neither is set. */
export function mediaUrl(ctx: Pick<SiteContext, "mediaBase">, ref: Pick<MediaRef, "r2Key" | "externalUrl"> | null | undefined): string {
  if (!ref) return "";
  if (ref.externalUrl && /^https:\/\//i.test(ref.externalUrl)) return ref.externalUrl;
  // A picture that comes with a theme (ThemeManifest.picture) is a file of the site, not of the media library.
  const own = /^theme\/([a-z0-9-]+)\/([a-z0-9-]+\.(?:webp|avif|jpg|png|svg))$/.exec(ref.r2Key ?? "");
  if (own) return `/s/themes/${own[1]}/${own[2]}`;
  if (ref.r2Key) return `${ctx.mediaBase}/${ref.r2Key.split("/").map(encodeURIComponent).join("/")}`;
  return "";
}

/** Canonical, robots, Open Graph, Twitter and JSON-LD tags for the <head>. Every theme calls this. */
export function headTags(ctx: SiteContext, meta: PageMeta): string {
  const noindex = meta.noindex || ctx.preview;
  const parts = [
    `<title>${esc(meta.title)}</title>`,
    `<meta name="description" content="${esc(meta.description)}">`,
    `<link rel="canonical" href="${esc(meta.canonicalUrl)}">`,
    noindex ? `<meta name="robots" content="noindex,nofollow">` : "",
    `<meta property="og:site_name" content="${esc(ctx.store.name)}">`,
    `<meta property="og:title" content="${esc(meta.title)}">`,
    `<meta property="og:description" content="${esc(meta.description)}">`,
    `<meta property="og:type" content="${meta.ogType ?? "website"}">`,
    `<meta property="og:url" content="${esc(meta.canonicalUrl)}">`,
    meta.image ? `<meta property="og:image" content="${esc(meta.image)}">` : "",
    `<meta name="twitter:card" content="${meta.image ? "summary_large_image" : "summary"}">`,
    ...(meta.jsonLd ?? []).map((o) => `<script type="application/ld+json">${jsonForScript(o)}</script>`),
    ctx.addonHead ?? "",
  ];
  return parts.filter(Boolean).join("\n");
}
