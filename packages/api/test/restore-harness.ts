import type { Env } from "../src/env.ts";
import { BACKUP_TABLES } from "../src/services/backup.ts";
import type { ThemeRegistry } from "../src/storefront/themes.ts";
import type { ShimD1 } from "./d1-shim.ts";
import { FakeR2 } from "./fake-r2.ts";
import { type Harness, harness } from "./ops-harness.ts";

/** Real seed, real routes, a private bucket, and the same calls in the same order as the admin's Backups page. */
export interface Shop extends Harness {
  r2: FakeR2;
  themes?: ThemeRegistry;
  api<T = any>(method: string, path: string, body?: unknown): Promise<T>;
  backup(): Promise<string>;
  /** Reads a stored backup in and checks it. */
  open(id: string): Promise<any>;
  /** The same from a file's lines. */
  openFile(lines: string[]): Promise<any>;
  file(id: string): string[];
  apply(id: string, groups: string[], confirm?: string): Promise<any>;
}

export function shop(options: Parameters<typeof harness>[0] = {}): Shop {
  const h: Harness & { themes?: ThemeRegistry } = { ...harness(options), ...options };
  const r2 = new FakeR2();
  h.env.MEDIA = r2 as unknown as R2Bucket;
  h.db.raw.exec("UPDATE brands SET name = 'Test Shop', domain = 'shop.test' WHERE id = 1");
  const api = async (method: string, path: string, body?: unknown): Promise<any> => {
    const res = await h.json(method, `/api/admin/backup/${path}`, body === undefined ? {} : { body });
    if (res.status !== 200) throw Object.assign(new Error(`${res.status} ${res.body.error}: ${res.body.message ?? JSON.stringify(res.body)}`), { status: res.status, code: res.body.error });
    return res.body;
  };
  const dec = new TextDecoder();
  const read = async (job: any, lines?: string[]): Promise<any> => {
    for (const n of job.missing) await send(h, job.id, n, lines?.[n + 1]);
    for (let after = "", done = false; !done; ) ({ done, after } = await api("POST", `restores/${job.id}/pictures`, { after }));
    return api("POST", `restores/${job.id}/check`, {});
  };
  return {
    ...h, r2, api,
    async backup() {
      let { id, next: at } = await api("POST", "stored", {});
      for (let done = false; !done; ) ({ done, next: at } = await api("POST", `stored/${id}/step`, { at }));
      return id;
    },
    open: async (id) => read(await api("POST", "restores", { backup: id })),
    openFile: async (lines) => read(await api("POST", "restores", { header: lines[0] }), lines),
    file(id) {
      const get = (n: string) => dec.decode(r2.objects.get(`backups/${id}/${n}`)!);
      const head = get("manifest.json");
      return [head, ...JSON.parse(head).parts.map((_: unknown, i: number) => get(`p${String(i).padStart(5, "0")}.json`))];
    },
    apply: (id, groups, confirm = "Test Shop") => api("POST", `restores/${id}/apply`, { groups, confirm }),
  };
}

/** A part as the browser sends it: the bytes as they are, not JSON of them. */
export async function send(h: Harness & { themes?: ThemeRegistry }, job: string, n: number, text?: string): Promise<void> {
  const { handleAdmin } = await import("../src/admin/routes.ts");
  h.env.DEV_ADMIN_EMAIL = "owner@example.com";
  const res = await handleAdmin(new Request(`https://admin.example.test/api/admin/backup/restores/${job}/parts/${n}`, { method: "POST", headers: { "x-shopiflare": "1", "content-type": "text/plain" }, body: text ?? "" }), h.env, h.themes ? { themes: h.themes } : {});
  const body: any = await res.json();
  if (res.status !== 200) throw Object.assign(new Error(`${res.status} ${body.error}: ${body.message}`), { status: res.status, code: body.error });
}

const LOGS = new Set(["audit_log", "daily_stats"]);
/** Every row of every table, without the columns that only move forward. */
export function dump(db: ShimD1, tables: readonly string[] = BACKUP_TABLES.filter((t) => !LOGS.has(t))): Record<string, unknown[]> {
  return Object.fromEntries(tables.map((t) => {
    const pk = (db.raw.prepare(`PRAGMA table_info(${t})`).all() as { name: string; pk: number }[]).filter((c) => c.pk).map((c) => c.name);
    return [t, (db.raw.prepare(`SELECT * FROM ${t} ORDER BY ${pk.join(", ")}`).all() as Record<string, unknown>[]).map((r) => (t === "brands" ? { ...r, content_version: 0 } : { ...r }))];
  }));
}

/** Counts the queries of each request (a batch is one), and can fail the n-th one: before it does anything, or after it is done and the answer is lost. */
export function meter(env: Env): { calls: number; failAt: number; afterCommit: boolean } {
  const m = { calls: 0, failAt: -1, afterCommit: false };
  const db = env.DB as any;
  const counted = async <T>(run: () => Promise<T>): Promise<T> => {
    const mine = ++m.calls;
    if (mine === m.failAt && !m.afterCommit) throw new Error("D1_ERROR: storage caused object to be reset");
    const out = await run();
    if (mine === m.failAt) throw new Error("D1_ERROR: Network connection lost.");
    return out;
  };
  const batch = db.batch.bind(db);
  const prepare = db.prepare.bind(db);
  db.batch = (list: any[]) => counted(() => batch(list.map((s) => s.plain)));
  db.prepare = (sql: string) => {
    const s = prepare(sql);
    return {
      plain: s,
      bind(...v: any[]) { s.bind(...v); return this; },
      first: () => counted(() => s.first()),
      all: () => counted(() => s.all()),
      run: () => counted(() => s.run()),
    };
  };
  return m;
}
