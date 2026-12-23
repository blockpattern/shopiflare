// Pure text normalisers for the DSers order file (docs/notes/dsers-plan.md, decisions "Country", "Province", "Special characters").
// No I/O, no D1. Everything here is a guess about what DSers accepts, written from the DSers help pages ("no special characters")
// and the template; the first real upload and DSers' error report settle every VERIFY below. Change the constants, not the flow.
//
// Boundary note: core/ may not contain the store's country literal as a bare word, so the province tables are keyed by lower-case
// country code ("us", "ca", ...) and every lookup lower-cases its input.

export interface Cleaned {
  value: string;
  /** The result differs from the stored text once plain whitespace trimming and collapsing is ignored. */
  changed: boolean;
  /** Something was lost, not just reformatted: characters were dropped or the text was cut. (Accent folding alone is not lossy.) */
  lossy: boolean;
}

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------------------------------------------- text

/** Letters NFKD cannot take apart. Applied before the combining marks are stripped. */
const SPECIAL_LETTERS: Record<string, string> = {
  "ß": "ss", "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "ø": "o", "Ø": "O", "đ": "d", "Đ": "D", "ð": "d", "Ð": "D",
  "þ": "th", "Þ": "Th", "ł": "l", "Ł": "L", "ı": "i", "ħ": "h", "Ħ": "H",
};

/** "é" to "e", "ß" to "ss", full-width letters to plain ones. Leaves everything else alone. */
export function foldAccents(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[ßæÆœŒøØđĐðÐþÞłŁıħĦ]/g, (c) => SPECIAL_LETTERS[c] ?? c)
    .replace(/\p{M}+/gu, "");
}

/**
 * Text cleaning rule for Address, Address2, City, Province and Contact person (documented decision, VERIFY with a real upload):
 *  1. NFKD fold: accents and compatibility forms become plain letters (é to e, ß to ss, full-width to ASCII).
 *  2. "&" becomes " and "; en/em dashes become "-".
 *  3. KEPT: ASCII letters, digits, space, and the five marks  .  ,  -  /  (a unit number "5/12" must not turn into "512").
 *  4. Brackets, braces, underscore, ; : | \ + become a space (so "Unit 5;Level 2" keeps its words apart).
 *  5. Every other character is REMOVED: apostrophes and quotes (O'Brien becomes OBrien), # @ * ! ? % $ ^ ~ = ` and anything outside
 *     ASCII after folding (Chinese, Cyrillic, emoji). There is no transliteration: if nothing is left, the caller blocks the order.
 *  6. Whitespace collapsed, trimmed, cut to 200 characters.
 * The stored order is never changed; only the file gets the cleaned text.
 */
export const TEXT_MAX = 200;
export function cleanText(value: string | null | undefined): Cleaned {
  const original = collapse(value ?? "");
  if (original === "") return { value: "", changed: false, lossy: false };
  // Accent folding, "&" to "and", dash normalising and bracket-to-space are reformatting; anything else that disappears is a loss.
  const reformatted = collapse(foldAccents(original).replace(/&/g, " and ").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[()[\]{}_;:|\\+]/g, " "));
  let cleaned = collapse(reformatted.replace(/[^A-Za-z0-9 .,/-]/g, ""));
  let cut = false;
  if (cleaned.length > TEXT_MAX) {
    cleaned = cleaned.slice(0, TEXT_MAX).trim();
    cut = true;
  }
  const lossy = cut || collapse(reformatted.replace(/[^A-Za-z0-9 .,/-]/g, "")) !== reformatted;
  return { value: cleaned, changed: cleaned !== original, lossy };
}

// ---------------------------------------------------------------------------------------------------------------- phone

/**
 * Phone rule (documented decision): keep digits and a single leading "+". Separators (space, dot, dash, brackets, slash) are dropped.
 * "00" at the start (no "+") becomes "+". A "(0)" inside an international number ("+44 (0)7700 900123") is dropped. A trailing extension
 * ("ext 12", "x12") is dropped (lossy: it would otherwise corrupt the number). A number with no "+" and no "00" is kept as typed: we
 * never guess a country code. `countryCode` is accepted so a country-specific rule can be added later; none is applied today.
 */
export function cleanPhone(value: string | null | undefined, _countryCode?: string | null): Cleaned {
  const original = collapse(value ?? "");
  if (original === "") return { value: "", changed: false, lossy: false };
  let s = original;
  let lossy = false;
  const withoutExt = s.replace(/[\s,;]*(?:ext(?:ension)?\.?|x)\s*\d+\s*$/i, "");
  if (withoutExt !== s) {
    lossy = true;
    s = withoutExt;
  }
  if (s.startsWith("+")) s = s.replace(/\(\s*0\s*\)/g, "");
  if (/[^\d\s().\-/+]/.test(s)) lossy = true;
  if (/\d\s*\+/.test(s)) lossy = true; // a "+" in the middle of the number
  const digits = s.replace(/\D/g, "");
  let out = digits;
  if (digits !== "") {
    if (s.startsWith("+")) out = `+${digits}`;
    else if (digits.startsWith("00") && digits.length > 2) out = `+${digits.slice(2)}`;
  }
  return { value: out, changed: out !== original, lossy };
}

// ---------------------------------------------------------------------------------------------------------------- zip

export const ZIP_MAX = 20;
/** Postcode rule: accents folded, only letters, digits, space and hyphen kept, upper-cased, spaces collapsed, cut to 20. */
export function cleanZip(value: string | null | undefined): Cleaned {
  const original = collapse(value ?? "");
  if (original === "") return { value: "", changed: false, lossy: false };
  const folded = collapse(foldAccents(original));
  let out = collapse(folded.replace(/[^A-Za-z0-9 -]/g, "")).toUpperCase();
  let cut = false;
  if (out.length > ZIP_MAX) {
    out = out.slice(0, ZIP_MAX).trim();
    cut = true;
  }
  return { value: out, changed: out !== original, lossy: cut || collapse(folded.replace(/[^A-Za-z0-9 -]/g, "")) !== folded };
}

// ---------------------------------------------------------------------------------------------------------------- date

/**
 * "Date" column: YYYY-MM-DD of the order's creation (orders are created when Stripe reports the payment, so this is the paid date).
 * Time zone: UTC. `orders.created_at` is stored as UTC text ("2026-12-10 03:14:15" or ISO); its first ten characters are used, so a
 * customer in Sydney who pays at 8 am on the 11th may show the 10th. VERIFY DSers' accepted date format (YYYY-MM-DD is the plan's choice).
 * Returns "" for a value that is not a date.
 */
export function orderDate(createdAt: string | null | undefined): string {
  const s = (createdAt ?? "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ]|$)/.exec(s);
  const hasOffset = /\d[+-]\d{2}:?\d{2}$/.test(s); // "...T23:30:00-05:00": convert to UTC instead of reading the local date
  if (m && !hasOffset) {
    const [, y, mo, d] = m;
    const dt = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
    return dt.getUTCFullYear() === Number(y) && dt.getUTCMonth() === Number(mo) - 1 && dt.getUTCDate() === Number(d) ? `${y}-${mo}-${d}` : "";
  }
  const t = Date.parse(s);
  return Number.isNaN(t) || s === "" ? "" : new Date(t).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------------------------- country

/** Names we set ourselves: the runtime's ICU data differs between Node and Workers and between versions, and DSers follows AliExpress' list. VERIFY each. */
export const COUNTRY_NAME_OVERRIDES: Record<string, string> = {
  US: "United States",
  GB: "United Kingdom",
  KR: "South Korea",
  HK: "Hong Kong",
  MO: "Macao",
  TW: "Taiwan",
  TR: "Turkey",
  CZ: "Czech Republic",
  MM: "Myanmar",
  RU: "Russian Federation",
  VN: "Vietnam",
  AE: "United Arab Emirates",
};

/** Region codes Intl knows but that are not countries we can post to. */
const NOT_COUNTRIES = new Set(["EU", "UN", "ZZ", "XA", "XB", "EZ", "QO"]);

let regionNames: Intl.DisplayNames | null | undefined;
function names(): Intl.DisplayNames | null {
  if (regionNames === undefined) {
    try {
      regionNames = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });
    } catch {
      regionNames = null;
    }
  }
  return regionNames;
}

export interface CountryInfo { name: string; recognised: boolean }

/** English short name for an ISO 3166-1 alpha-2 code, ASCII only ("&" to "and", accents folded). Unknown: the code itself and recognised = false. */
export function lookupCountry(code: string | null | undefined): CountryInfo {
  const raw = (code ?? "").trim();
  const c = raw.toUpperCase();
  if (!/^[A-Z]{2}$/.test(c) || NOT_COUNTRIES.has(c)) return { name: raw, recognised: false };
  const override = COUNTRY_NAME_OVERRIDES[c];
  if (override) return { name: override, recognised: true };
  let n: string | undefined;
  try {
    n = names()?.of(c);
  } catch {
    n = undefined;
  }
  if (!n || n === c) return { name: c, recognised: false };
  return { name: collapse(foldAccents(n).replace(/&/g, "and").replace(/[’‘']/g, "'")), recognised: true };
}

export const countryDisplayName = (code: string | null | undefined): string => lookupCountry(code).name;

// ---------------------------------------------------------------------------------------------------------------- province

type Entry = [code: string, name: string, ...aliases: string[]];

const AUSTRALIAN_STATES: Entry[] = [
  ["NSW", "New South Wales"], ["VIC", "Victoria"], ["QLD", "Queensland"], ["SA", "South Australia"], ["WA", "Western Australia"],
  ["TAS", "Tasmania"], ["ACT", "Australian Capital Territory", "Canberra"], ["NT", "Northern Territory"],
];

const US_STATES: Entry[] = [
  ["AL", "Alabama", "Ala"], ["AK", "Alaska"], ["AZ", "Arizona", "Ariz"], ["AR", "Arkansas", "Ark"], ["CA", "California", "Calif", "Cal"],
  ["CO", "Colorado", "Colo"], ["CT", "Connecticut", "Conn"], ["DE", "Delaware", "Del"], ["DC", "District of Columbia", "Washington DC", "Washington D.C."],
  ["FL", "Florida", "Fla"], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois", "Ill"], ["IN", "Indiana", "Ind"],
  ["IA", "Iowa"], ["KS", "Kansas", "Kan"], ["KY", "Kentucky"], ["LA", "Louisiana"], ["ME", "Maine"], ["MD", "Maryland"],
  ["MA", "Massachusetts", "Mass"], ["MI", "Michigan", "Mich"], ["MN", "Minnesota", "Minn"], ["MS", "Mississippi", "Miss"],
  ["MO", "Missouri"], ["MT", "Montana", "Mont"], ["NE", "Nebraska", "Neb"], ["NV", "Nevada", "Nev"], ["NH", "New Hampshire"],
  ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"], ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"],
  ["OK", "Oklahoma", "Okla"], ["OR", "Oregon", "Ore"], ["PA", "Pennsylvania", "Penn"], ["RI", "Rhode Island"], ["SC", "South Carolina"],
  ["SD", "South Dakota"], ["TN", "Tennessee", "Tenn"], ["TX", "Texas", "Tex"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"],
  ["WA", "Washington", "Wash"], ["WV", "West Virginia"], ["WI", "Wisconsin", "Wis"], ["WY", "Wyoming", "Wyo"],
];

const CANADIAN_PROVINCES: Entry[] = [
  ["AB", "Alberta"], ["BC", "British Columbia"], ["MB", "Manitoba"], ["NB", "New Brunswick"], ["NL", "Newfoundland and Labrador", "Newfoundland", "Labrador"],
  ["NS", "Nova Scotia"], ["NT", "Northwest Territories", "Northwest Territory"], ["NU", "Nunavut"], ["ON", "Ontario"],
  ["PE", "Prince Edward Island", "PEI"], ["QC", "Quebec", "Que", "PQ"], ["SK", "Saskatchewan"], ["YT", "Yukon", "Yukon Territory"],
];

const key = (s: string): string => foldAccents(s).toLowerCase().replace(/[^a-z0-9]/g, "");

function table(entries: Entry[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const [code, name, ...aliases] of entries) {
    for (const k of [code, name, ...aliases]) m.set(key(k), name);
  }
  return m;
}

/** Lower-case country code to (normalised spelling to full name). VERIFY: DSers must be given the spelling of the supplier's province list. */
const PROVINCES: Record<string, Map<string, string>> = { au: table(AUSTRALIAN_STATES), us: table(US_STATES), ca: table(CANADIAN_PROVINCES) };

/** True when we hold a province table for the country (so a blank province blocks the order instead of warning). */
export function hasProvinceTable(countryCode: string | null | undefined): boolean {
  return (countryCode ?? "").trim().toLowerCase() in PROVINCES;
}

/**
 * Full province name for countries with a table (state or province code, or any case/spelling variant). Other countries and values
 * we do not recognise are returned as stored (trimmed). `changed` is true when the returned text differs from the stored text.
 */
export function expandProvince(countryCode: string | null | undefined, value: string | null | undefined): { value: string; changed: boolean } {
  const original = collapse(value ?? "");
  if (original === "") return { value: "", changed: false };
  const t = PROVINCES[(countryCode ?? "").trim().toLowerCase()];
  const full = t?.get(key(original));
  if (!full) return { value: original, changed: false };
  return { value: full, changed: full !== original };
}
