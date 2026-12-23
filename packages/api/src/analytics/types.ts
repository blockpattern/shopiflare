// Shared contract for analytics: dimensions, metrics, filters and response shapes. The ingest side (collection), the query side
// (roll-ups, reports, export) and the admin UI all follow this file; change it only together with docs/notes/analytics-plan.md.

/** Session-level dimensions that can be filtered on and broken down by. Blank values are stored as '' and reported as "(none)". */
export const FILTER_DIMS = ["country", "region", "device", "browser", "os", "channel", "source", "campaign", "landing"] as const;
export type FilterDim = (typeof FILTER_DIMS)[number];

/** Dimensions a breakdown can group by. `page` and `exit` use the page roll-up; the rest use the session roll-up. */
export const BREAKDOWN_DIMS = [...FILTER_DIMS, "page", "exit"] as const;
export type BreakdownDim = (typeof BREAKDOWN_DIMS)[number];

export const CHANNELS = ["direct", "organic_search", "paid", "social", "email", "referral", "other"] as const;
export type Channel = (typeof CHANNELS)[number];
export const DEVICES = ["desktop", "mobile", "tablet"] as const;
export type Device = (typeof DEVICES)[number];
export const GRANULARITIES = ["hour", "day", "week", "month"] as const;
export type Granularity = (typeof GRANULARITIES)[number];
export const COMPARES = ["none", "previous", "year"] as const;
export type Compare = (typeof COMPARES)[number];

/** Query parameters shared by every analytics read endpoint. `from`/`to` are store-local dates (YYYY-MM-DD), inclusive. */
export interface AnalyticsQuery {
  from: string;
  to: string;
  compare: Compare;
  granularity: Granularity | null; // null = choose from the range length
  currency: string | null; // revenue is reported in one currency at a time; null = the store's default
  filters: Partial<Record<FilterDim, string>>;
  /** Path prefix filter on pages seen (breakdown `page` only). */
  page?: string;
}

/** Totals for one period. Rates are 0..1 or null when the denominator is 0. Durations are milliseconds. */
export interface Totals {
  visitors: number | null; // sum of per-day distinct visitors (one day only); null while a filter on channel/source/campaign/landing/region is active
  sessions: number;
  pageviews: number;
  bounceRate: number | null; // single-page sessions with no add to cart / checkout / order, divided by sessions
  avgDurationMs: number | null; // engaged (visible) time per session
  pagesPerSession: number | null;
  cartRate: number | null; // sessions with an add to cart / sessions
  checkoutRate: number | null; // sessions that reached checkout / sessions
  conversionRate: number | null; // sessions with an order / sessions
  orders: number; // orders attributed to a visit (an order whose buyer's visit could not be linked is not counted here)
  revenueMinor: number; // in `currency`
}
export type MetricId = keyof Totals;

export interface SeriesPoint extends Totals {
  /** Bucket start: 'YYYY-MM-DD' for day/week/month (week = Monday), 'YYYY-MM-DDTHH' for hour; all store-local. */
  t: string;
}

export interface SummaryResponse {
  range: { from: string; to: string; days: number };
  compare: { from: string; to: string } | null;
  timezone: string; // IANA name from Settings
  timezoneIsDefault: boolean; // true while the store still has the UTC default: the UI nudges the owner to set it
  currency: string;
  currencies: string[];
  granularity: Granularity;
  /** True when any session in range was admitted by sampling: counts are estimates. */
  sampled: boolean;
  totals: Totals;
  previous: Totals | null;
  series: SeriesPoint[];
  previousSeries: SeriesPoint[] | null; // aligned to `series` by index
}

export interface BreakdownRow {
  key: string; // raw value ('' for none); the UI uses it as the filter value when drilling down
  label: string; // display text
  sessions: number;
  visitors: number | null; // null for dimensions that are not fixed per visitor (channel, source, campaign, landing, page)
  pageviews: number;
  bounceRate: number | null;
  avgDurationMs: number | null;
  conversionRate: number | null;
  orders: number;
  revenueMinor: number;
  share: number; // sessions / total sessions, 0..1
  previous: { sessions: number; conversionRate: number | null; revenueMinor: number } | null;
  /** Page dimension only. */
  views?: number;
  entrances?: number;
  exits?: number;
  exitRate?: number | null;
}
export interface BreakdownResponse {
  dim: BreakdownDim;
  sort: string;
  dir: "asc" | "desc";
  rows: BreakdownRow[];
  total: number; // number of distinct rows before limit/offset
  totals: Totals;
  currency: string;
  sampled: boolean;
}

export interface FunnelStep {
  id: "sessions" | "product" | "cart" | "checkout" | "order";
  label: string;
  count: number;
  /** Share of the previous step that continued (1 for the first step). */
  rate: number | null;
  /** Share of all sessions. */
  overall: number | null;
  previousCount: number | null;
}
export interface FunnelResponse {
  steps: FunnelStep[];
  sampled: boolean;
}

export interface RealtimeResponse {
  windowMinutes: number; // 5
  activeVisitors: number;
  activeSessions: { id: string; country: string; device: string; path: string; secondsAgo: number }[];
  perMinute: { minutesAgo: number; pageviews: number }[]; // last 30 minutes
  topPages: { path: string; visitors: number }[];
  topCountries: { country: string; visitors: number }[];
}

export interface SessionListItem {
  id: string;
  startedAt: number;
  country: string;
  region: string;
  device: string;
  browser: string;
  os: string;
  channel: string;
  source: string;
  pageviews: number;
  durationMs: number;
  entryPath: string;
  exitPath: string;
  orderId: string | null;
  revenueMinor: number;
  currency: string | null;
}
export interface SessionDetail extends SessionListItem {
  screen: string;
  language: string;
  campaign: string;
  medium: string;
  referrerHost: string;
  pages: { path: string; t: number }[];
  cartAdded: boolean;
  checkoutStarted: boolean;
}

/** Limits that keep analytics inside the free tiers. See docs/notes/analytics-plan.md section 4. */
export const LIMITS = {
  /** Visits stored per UTC day before 1-in-N sampling starts (about 5 D1 rows per visit including indexes: VERIFY with meta.rows_written). */
  sessionsPerUtcDayBeforeSampling: 5000,
  sessionIdleMs: 30 * 60 * 1000,
  maxPagesPerSession: 50,
  rawRetentionDays: 180,
  rollupAfterDays: 2,
  maxRangeDays: 800,
} as const;
