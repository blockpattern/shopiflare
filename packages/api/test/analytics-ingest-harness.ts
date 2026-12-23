import type { Env } from "../src/env.ts";
import { handleBeacon } from "../src/analytics/ingest.ts";
import { ShimD1 } from "./d1-shim.ts";

// Shared by the analytics ingest tests: a real (SQLite-backed) D1 with the real migrations and a beacon sender.
export const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
export const IP = "203.0.113.77";
/** 03:00 UTC on 2026-12-08: 14:00 in Sydney (UTC+11), so the local day is the same in UTC and in Sydney. */
export const T0 = Date.UTC(2026, 11, 8, 3, 0, 0);
export const MIN = 60_000;

export interface SendOpts {
  ip?: string;
  ua?: string | null;
  headers?: Record<string, string>;
  country?: string | null;
  region?: string;
  now?: number;
  raw?: string;
  host?: string;
}

export function beaconRequest(body: unknown, opts: SendOpts = {}): Request {
  // The storefront script sends text/plain (a Blob, to avoid a CORS preflight), so the tests do too.
  const headers = new Headers({ "content-type": "text/plain;charset=UTF-8", ...(opts.headers ?? {}) });
  if (opts.ua !== null) headers.set("user-agent", opts.ua ?? UA);
  headers.set("cf-connecting-ip", opts.ip ?? IP);
  const req = new Request(`https://${opts.host ?? "shop.example.test"}/api/t`, { method: "POST", headers, body: opts.raw ?? JSON.stringify(body) });
  if (opts.region !== undefined) Object.defineProperty(req, "cf", { value: { region: opts.region } });
  return req;
}

export interface Ctx {
  db: ShimD1;
  env: Env;
  send(body: unknown, opts?: SendOpts): Promise<Response>;
  sessions(): any[];
  count(table: string): number;
}

export function setup(extra: Partial<Env> = {}): Ctx {
  const db = new ShimD1();
  const env: Env = { DB: db as unknown as D1Database, ...extra };
  return {
    db,
    env,
    send: (body, opts = {}) => handleBeacon(beaconRequest(body, opts), env, { waitUntil: () => {}, visitorCountry: opts.country === undefined ? "AU" : opts.country, now: opts.now ?? T0 }),
    sessions: () => db.raw.prepare("SELECT * FROM an_sessions ORDER BY started_at, rowid").all() as any[],
    count: (t) => db.count(t),
  };
}

export const pv = (p: string, extra: Record<string, unknown> = {}) => ({ e: "pv", p, r: "", q: {}, w: 1280, l: "en-AU", ...extra });
