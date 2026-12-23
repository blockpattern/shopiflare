import { getBrandId } from "@shopiflare/shared";
import type { Env } from "../env.ts";

// Store-local calendar days and hours for analytics. Uses Intl.DateTimeFormat only (no date library), which Workers and Node both
// ship with the full IANA database. Daylight saving is handled by Intl: a 23 or 25 hour day is still one `day` value.

export const DEFAULT_TIME_ZONE = "UTC";

// IANA names look like `Australia/Sydney`, `America/Argentina/Buenos_Aires`, `Etc/GMT+10` or `UTC`. Intl also accepts offset strings
// such as "+10:00" (a fixed offset with no daylight saving), which is not what an owner means by a store time zone, so refuse them.
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    // en-CA gives YYYY-MM-DD ordering; hourCycle h23 avoids the "24" some engines print for midnight with hour12:false.
    f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True when `timeZone` is a real IANA zone name known to this runtime. Never throws. */
export function isValidTimeZone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== "string" || timeZone.length === 0 || timeZone.length > 64 || !IANA_SHAPE.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** The zone's canonical spelling (`australia/sydney` becomes `Australia/Sydney`), or null when invalid. */
export function canonicalTimeZone(timeZone: unknown): string | null {
  if (!isValidTimeZone(timeZone)) return null;
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export interface LocalDayHour {
  /** `YYYY-MM-DD` in the store's zone. */
  day: string;
  /** 0 to 23 in the store's zone. */
  hour: number;
}

/** Store-local day and hour for a unix-millisecond instant. An invalid zone falls back to UTC rather than failing a request. */
export function localDayHour(ms: number, timeZone: string): LocalDayHour {
  const zone = isValidTimeZone(timeZone) ? timeZone : DEFAULT_TIME_ZONE;
  let year = "1970";
  let month = "01";
  let dayOfMonth = "01";
  let hour = 0;
  for (const part of formatterFor(zone).formatToParts(new Date(ms))) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") dayOfMonth = part.value;
    else if (part.type === "hour") hour = Number(part.value) % 24;
  }
  return { day: `${year}-${month}-${dayOfMonth}`, hour };
}

/** The UTC calendar day (`YYYY-MM-DD`). D1's daily write limits reset at UTC midnight, so the sampling budget is keyed by it. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The store's analytics time zone (`brands.timezone`), UTC when unreadable. A direct read, for admin queries; the beacon path uses the
 * cached copy in salt.ts instead so it does not read `brands` on every request.
 */
export async function analyticsTimezone(env: Env): Promise<string> {
  try {
    const row = await env.DB.prepare("SELECT timezone FROM brands WHERE id = ?").bind(getBrandId(env)).first<{ timezone: string | null }>();
    return isValidTimeZone(row?.timezone) ? row.timezone : DEFAULT_TIME_ZONE;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}
