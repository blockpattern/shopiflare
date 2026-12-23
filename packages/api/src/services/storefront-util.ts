import type { MediaRef } from "@shopiflare/shared";

// Small helpers shared by the storefront services (context, catalogue, orders). Pure; no I/O.

/** Parses a JSON array of strings; anything else yields []. */
export function parseStringArray(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** SQLite `datetime('now')` ("2026-12-01 10:20:30") -> ISO-8601 UTC ("2026-12-01T10:20:30Z"). Other strings pass through. */
export function toIso(ts: string | null | undefined): string {
  if (!ts) return "";
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(ts) ? `${ts.replace(" ", "T")}Z` : ts;
}

export function placeholders(n: number): string {
  return Array.from({ length: n }, () => "?").join(",");
}

export function mediaRef(r2Key: string | null | undefined, externalUrl: string | null | undefined, alt: string | null | undefined, fallbackAlt: string): MediaRef {
  return { r2Key: r2Key ?? null, externalUrl: externalUrl ?? null, alt: (alt ?? "").trim() || fallbackAlt, width: null, height: null };
}

/** Base64url of a JSON array: opaque keyset cursors for query strings. */
export function encodeCursor(values: (string | number)[]): string {
  const bytes = new TextEncoder().encode(JSON.stringify(values));
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(raw: string | null | undefined, arity: number): (string | number)[] | null {
  if (!raw || raw.length > 400 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const v: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!Array.isArray(v) || v.length !== arity) return null;
    return v.every((x) => typeof x === "string" || (typeof x === "number" && Number.isFinite(x))) ? (v as (string | number)[]) : null;
  } catch {
    return null;
  }
}

const REGION_NAMES = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();

/** An ISO country code becomes its English name ("FR" -> "France"); falls back to the code. */
export function countryName(code: string): string {
  const c = code.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(c)) return code;
  try {
    return REGION_NAMES?.of(c) ?? c;
  } catch {
    return c;
  }
}

/** Plain text from an HTML fragment (for meta descriptions). */
export function htmlToText(html: string, max = 300): string {
  const text = html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}

/** Replaces `{name}` placeholders in every string of a JSON-like value. Unknown placeholders are left as they are. */
export function fillPlaceholders<T>(value: T, vars: Record<string, string>): T {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return v.replace(/\{([A-Za-z]+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k]! : m));
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(value) as T;
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    if (k && !(k in out)) out[k] = part.slice(i + 1).trim();
  }
  return out;
}
