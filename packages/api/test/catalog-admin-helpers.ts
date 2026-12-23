// Shared helpers for the catalogue admin tests: a seeded in-memory D1, the admin handler with the development identity, a fake R2 bucket.
import { handleAdmin } from "../src/admin/routes.ts";
import type { Env } from "../src/env.ts";
import { resetContentVersionCache } from "../src/public/cache.ts";
import { ShimD1 } from "./d1-shim.ts";

export const HOST = "admin.example.test";

export class FakeBucket {
  objects = new Map<string, { body: Uint8Array; contentType?: string }>();
  failDelete = false;
  async put(key: string, value: ArrayBuffer | Uint8Array, options?: { httpMetadata?: { contentType?: string } }): Promise<null> {
    const body = value instanceof Uint8Array ? value : new Uint8Array(value);
    this.objects.set(key, options?.httpMetadata?.contentType === undefined ? { body } : { body, contentType: options.httpMetadata.contentType });
    return null;
  }
  async delete(key: string): Promise<void> {
    if (this.failDelete) throw new Error("r2 down");
    this.objects.delete(key);
  }
}

export interface Harness {
  db: ShimD1;
  env: Env;
  bucket: FakeBucket;
  call(method: string, path: string, opts?: { as?: "owner" | "staff"; body?: unknown; headers?: Record<string, string>; raw?: Uint8Array | string }): Promise<{ status: number; body: any }>;
  version(): number;
  audit(action: string): { entity: string; entity_id: string | null; actor: string; diff_json: string | null }[];
}

export function harness(opts: { media?: boolean } = {}): Harness {
  resetContentVersionCache();
  const db = new ShimD1();
  const bucket = new FakeBucket();
  const env: Env = {
    DB: db as unknown as D1Database,
    ASSETS: {} as Fetcher,
    ADMIN_HOSTNAME: HOST,
    ENVIRONMENT: "development",
    DEV_ADMIN_EMAIL: "owner@example.com",
    ...(opts.media === false ? {} : { MEDIA: bucket as unknown as R2Bucket }),
  };
  db.raw.exec("INSERT INTO staff (brand_id, email, role) VALUES (1, 'owner@example.com', 'owner'), (1, 'staff@example.com', 'staff')");
  return {
    db, env, bucket,
    async call(method, path, o = {}) {
      env.DEV_ADMIN_EMAIL = o.as === "staff" ? "staff@example.com" : "owner@example.com";
      const headers = new Headers(o.headers ?? {});
      if (!headers.has("x-shopiflare") && headers.get("x-no-xhr") === null) headers.set("x-shopiflare", "1");
      headers.delete("x-no-xhr");
      let body: BodyInit | undefined;
      if (o.raw !== undefined) body = o.raw as BodyInit;
      else if (o.body !== undefined) {
        headers.set("content-type", "application/json");
        body = JSON.stringify(o.body);
      }
      const res = await handleAdmin(new Request(`https://${HOST}${path}`, { method, headers, ...(body !== undefined ? { body } : {}) }), env);
      const text = await res.text();
      return { status: res.status, body: text ? JSON.parse(text) : null };
    },
    version: () => (db.raw.prepare("SELECT content_version AS v FROM brands WHERE id = 1").get() as { v: number }).v,
    audit: (action) => db.raw.prepare("SELECT entity, entity_id, actor, diff_json FROM audit_log WHERE action = ? ORDER BY rowid").all(action) as never,
  };
}

/** A tiny but magic-byte-valid file of each type. */
export function fileBytes(type: "webp" | "jpeg" | "png" | "avif" | "mp4", size = 64): Uint8Array {
  const b = new Uint8Array(size);
  const set = (at: number, text: string): void => text.split("").forEach((c, i) => (b[at + i] = c.charCodeAt(0)));
  if (type === "webp") {
    set(0, "RIFF");
    set(8, "WEBP");
  } else if (type === "jpeg") b.set([0xff, 0xd8, 0xff, 0xe0]);
  else if (type === "png") b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  else if (type === "avif") {
    set(4, "ftyp");
    set(8, "avif");
  } else {
    set(4, "ftyp");
    set(8, "isom");
  }
  return b;
}

/** Uploads a file through the real route and returns the asset. */
export async function upload(h: Harness, type: "webp" | "jpeg" | "png" | "avif" | "mp4", query = ""): Promise<any> {
  const mime = type === "mp4" ? "video/mp4" : `image/${type}`;
  const bytes = fileBytes(type);
  const res = await h.call("POST", `/api/admin/media${query}`, { headers: { "content-type": mime, "x-shopiflare": "1", "content-length": String(bytes.byteLength) }, raw: bytes });
  if (res.status !== 200) throw new Error(`upload failed ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}
