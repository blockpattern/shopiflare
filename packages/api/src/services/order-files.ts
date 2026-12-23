import { formatBytes, getBrandId } from "@shopiflare/shared";
import type { OrderPublicView } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, auditStatement, newId, notFound } from "./audit.ts";
import { fileBuckets, fileType } from "./product-files.ts";
import { loadDownloadSettings } from "./settings.ts";

// What an order may download, and handing it out. The rows are written in the same batch as the order (services/orders.ts).
//
// Whether a file is open is decided at the moment of the download, from the order itself: a full refund (made here, in Stripe, or confirmed later
// by a webhook), a dispute and a cancelled order close the files without anything being written, and a refund that failed opens them again.
//
// Counting: a download counts when it starts. A request for a later part of the file (a paused download, a download manager) belongs to the
// download it continues, for a day. Two starts within 30 seconds are one (a double tap, a browser that asks for the first bytes as a test).

const CONTINUE_SECONDS = 86_400;
const SAME_START_SECONDS = 30;

export type FileState = "open" | "refunded" | "disputed" | "cancelled" | "expired" | "used_up";

interface OrderFileRow {
  id: string;
  file_id: string;
  product_id: string;
  variant_id: string | null;
  name: string;
  size_bytes: number;
  r2_key: string;
  etag: string | null;
  token: string;
  used: number;
  max_downloads: number | null;
  expires_at: string | null;
  last_started_at: number | null;
  open_in_dispute: number;
}
interface OrderState {
  payment_status: string;
  fulfillment_status: string;
}

// The product's file as it is now; the snapshot when that row is gone.
const COLS =
  "f.id, f.file_id, f.product_id, f.variant_id, COALESCE(p.name, f.name) AS name, COALESCE(p.size_bytes, f.size_bytes) AS size_bytes, COALESCE(p.r2_key, f.r2_key) AS r2_key, p.etag, " +
  "f.token, f.used, f.max_downloads, f.expires_at, f.last_started_at, f.open_in_dispute";
const FROM = "FROM order_files f LEFT JOIN product_files p ON p.id = f.file_id AND p.brand_id = f.brand_id";

/** SQLite's own text format, so it can be compared with `datetime('now')`. */
const sqlTime = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

function stateOf(f: OrderFileRow, o: OrderState, nowMs: number): FileState {
  if (o.payment_status === "refunded") return "refunded";
  if (o.fulfillment_status === "cancelled") return "cancelled";
  if (o.payment_status === "disputed" && f.open_in_dispute !== 1) return "disputed";
  if (f.expires_at !== null && f.expires_at <= sqlTime(nowMs)) return "expired";
  if (f.max_downloads !== null && f.used >= f.max_downloads) return "used_up";
  return "open";
}

// ------------------------------------------------------------------ created with the order

export interface DigitalItem {
  productId: string;
  variantId: string;
  title: string;
}

/** 24 url-safe characters (144 bits). */
function newToken(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))).replace(/\+/g, "-").replace(/\//g, "_");
}

/** The statement that gives an order its files, and the titles of items that have no file to give. Two queries, whatever the size of the cart. */
export async function orderFilesPlan(env: Env, orderId: string, items: DigitalItem[]): Promise<{ statements: D1PreparedStatement[]; missing: string[] }> {
  if (items.length === 0) return { statements: [], missing: [] };
  const brandId = getBrandId(env);
  const [settings, files] = await Promise.all([
    loadDownloadSettings(env),
    env.DB.prepare(
      "SELECT id, product_id, variant_id, name, size_bytes, r2_key FROM product_files WHERE brand_id = ? AND product_id IN (SELECT value FROM json_each(?)) AND state = 'ready' AND removed_at IS NULL ORDER BY created_at, rowid",
    )
      .bind(brandId, JSON.stringify([...new Set(items.map((i) => i.productId))]))
      .all<{ id: string; product_id: string; variant_id: string | null; name: string; size_bytes: number; r2_key: string }>(),
  ]);
  const picked = new Map<string, Record<string, unknown>>();
  const missing: string[] = [];
  for (const item of items) {
    const mine = files.results.filter((f) => f.product_id === item.productId && (f.variant_id === null || f.variant_id === item.variantId));
    if (mine.length === 0) missing.push(item.title);
    for (const f of mine) {
      if (!picked.has(f.id)) picked.set(f.id, { i: newId("ofl"), f: f.id, p: f.product_id, v: f.variant_id, n: f.name, s: f.size_bytes, k: f.r2_key, t: newToken() });
    }
  }
  if (picked.size === 0) return { statements: [], missing };
  const at = (key: string): string => `json_extract(j.value, '$.${key}')`;
  const statement = env.DB.prepare(
    "INSERT INTO order_files (id, brand_id, order_id, file_id, product_id, variant_id, name, size_bytes, r2_key, token, max_downloads, expires_at) " +
      `SELECT ${at("i")}, ?, ?, ${at("f")}, ${at("p")}, ${at("v")}, ${at("n")}, ${at("s")}, ${at("k")}, ${at("t")}, ?, ? FROM json_each(?) j WHERE true ON CONFLICT (order_id, file_id) DO NOTHING`,
  ).bind(brandId, orderId, settings.limit, settings.days === null ? null : sqlTime(Date.now() + settings.days * 86_400_000), JSON.stringify([...picked.values()]));
  return { statements: [statement], missing };
}

export const deliveredStatement = (env: Env, orderId: string, actor: string, text = "Files ready to download."): D1PreparedStatement =>
  env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'delivered', ?, ?)").bind(newId("oev"), orderId, getBrandId(env), text, actor);

// ------------------------------------------------------------------ what the customer sees

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const dayOf = (sql: string): string => DAY.format(new Date(`${sql.replace(" ", "T")}Z`));

const CLOSED: Record<Exclude<FileState, "open">, string> = {
  refunded: "This order was refunded, so its files are closed.",
  cancelled: "This order was cancelled, so its files are closed.",
  disputed: "The payment for this order is disputed, so its files are on hold.",
  expired: "The time to download this file has passed.",
  used_up: "This file has been downloaded the most times it can be.",
};

/** "4 of 5 downloads left, until 21 January 2027". Null when neither is limited. */
function allowance(f: OrderFileRow): string | null {
  const left = f.max_downloads === null ? "" : `${Math.max(0, f.max_downloads - f.used)} of ${f.max_downloads} downloads left`;
  const until = f.expires_at === null ? "" : `${left ? "until" : "Until"} ${dayOf(f.expires_at)}`;
  return [left, until].filter(Boolean).join(", ") || null;
}

async function rowsOf(env: Env, orderId: string): Promise<OrderFileRow[]> {
  return (await env.DB.prepare(`SELECT ${COLS} ${FROM} WHERE f.brand_id = ? AND f.order_id = ? ORDER BY f.rowid LIMIT 500`).bind(getBrandId(env), orderId).all<OrderFileRow>()).results;
}

const covers = (files: OrderFileRow[], item: { product_id: string; variant_id: string }): boolean =>
  files.some((f) => f.product_id === item.product_id && (f.variant_id === null || f.variant_id === item.variant_id));

/** The files of an order for its own page. Only called for an order with a digital item, so other orders cost nothing. */
export async function publicDownloads(env: Env, order: OrderState & { id: string; public_token: string }, digitalItems: { product_id: string; variant_id: string; product_title: string }[]): Promise<NonNullable<OrderPublicView["downloads"]>> {
  const files = await rowsOf(env, order.id);
  const now = Date.now();
  return [
    ...files.map((f) => {
      const state = stateOf(f, order, now);
      return { name: f.name, sizeBytes: f.size_bytes, url: state === "open" ? filePath(order.public_token, f.token) : null, note: state === "open" ? allowance(f) : CLOSED[state] };
    }),
    // Bought before there was a file: the order is flagged for the owner, and the customer is told instead of seeing nothing.
    ...digitalItems.filter((i) => !covers(files, i)).map((i) => ({ name: i.product_title, sizeBytes: 0, url: null, note: "This file is not ready yet. Contact us and we will sort it out." })),
  ];
}

const filePath = (orderToken: string, fileToken: string): string => `/order/${encodeURIComponent(orderToken)}/files/${encodeURIComponent(fileToken)}`;

/** The files as text for the confirmation email. Empty when the order has none that can be downloaded. */
export async function downloadsText(env: Env, order: OrderState & { id: string; public_token: string | null }, origin: string): Promise<string> {
  if (!order.public_token) return "";
  const now = Date.now();
  const open = (await rowsOf(env, order.id)).filter((f) => stateOf(f, order, now) === "open");
  if (open.length === 0) return "";
  return ["Your files", ...open.map((f) => [`${f.name} (${formatBytes(f.size_bytes)})`, allowance(f), `${origin}${filePath(order.public_token!, f.token)}`].filter(Boolean).join("\n"))].join("\n\n");
}

// ------------------------------------------------------------------ the download itself

export type DownloadResult = { kind: "file"; response: Response } | { kind: "closed"; title: string; text: string; status: 403 | 410 } | { kind: "unavailable" } | { kind: "not_found" };

const TOKEN = /^[A-Za-z0-9_-]{16,64}$/;
const TITLES: Record<Exclude<FileState, "open">, string> = { refunded: "This file is closed", cancelled: "This file is closed", disputed: "This file is on hold", expired: "This download has ended", used_up: "No downloads left" };

/** `bytes=a-b`, `bytes=a-` and `bytes=-n`. Null: no range, or one we answer with the whole file (several ranges, nonsense). */
function parseRange(header: string | null, size: number): { start: number; end: number } | "unsatisfiable" | null {
  const m = /^bytes=(\d{0,15})-(\d{0,15})$/.exec((header ?? "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") return Number(m[2]) === 0 ? "unsatisfiable" : { start: Math.max(0, size - Number(m[2])), end: size - 1 };
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(size - 1, Number(m[2]));
  if (start >= size) return "unsatisfiable";
  return end < start ? null : { start, end };
}

const TYPES: Record<string, string> = { PDF: "application/pdf", ZIP: "application/zip", EPUB: "application/epub+zip", MP3: "audio/mpeg", MP4: "video/mp4", PNG: "image/png", JPG: "image/jpeg", JPEG: "image/jpeg" };

/** A name for every browser: plain ASCII first, then the real one (RFC 6266). Neither can break out of the header. */
export function attachment(name: string): string {
  const ascii = name.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\%;/]/g, "_").trim() || "file";
  const full = encodeURIComponent(name.replace(/[\p{Cc}\p{Cs}/\\]/gu, "_")).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${full}`;
}

/**
 * Hands out one file of one order. Both tokens must belong together. HEAD answers the headers and counts nothing. The caller has already
 * limited how often this address may be tried.
 */
export async function downloadFile(env: Env, orderToken: string, fileToken: string, request: Request, nowMs: number = Date.now()): Promise<DownloadResult> {
  if (!TOKEN.test(orderToken) || !TOKEN.test(fileToken)) return { kind: "not_found" };
  const brandId = getBrandId(env);
  const row = await env.DB.prepare(`SELECT ${COLS}, o.payment_status, o.fulfillment_status ${FROM} JOIN orders o ON o.id = f.order_id AND o.brand_id = f.brand_id WHERE f.brand_id = ? AND f.token = ? AND o.public_token = ?`)
    .bind(brandId, fileToken, orderToken)
    .first<OrderFileRow & OrderState>();
  if (!row) return { kind: "not_found" };

  const now = Math.floor(nowMs / 1000);
  const since = row.last_started_at === null ? Infinity : now - row.last_started_at;
  // A browser that resumes names the version it has. If the owner replaced the file since, it gets the whole new one, not the end of it.
  const ifRange = request.headers.get("if-range");
  const range = ifRange !== null && ifRange !== row.etag ? null : parseRange(request.headers.get("range"), row.size_bytes);
  const continues = range !== null && range !== "unsatisfiable" && range.start > 0;
  const partOfLast = since < (continues ? CONTINUE_SECONDS : SAME_START_SECONDS);

  const state = stateOf(row, row, nowMs);
  const closed = (s: Exclude<FileState, "open">): DownloadResult => ({ kind: "closed", title: TITLES[s], text: CLOSED[s], status: s === "disputed" ? 403 : 410 });
  if (state !== "open" && !((state === "expired" || state === "used_up") && partOfLast)) return closed(state);

  const headers = new Headers({
    "content-type": TYPES[fileType(row.name)] ?? "application/octet-stream",
    "content-disposition": attachment(row.name),
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex",
    "referrer-policy": "no-referrer",
    "accept-ranges": "bytes",
    ...(row.etag ? { etag: row.etag } : {}),
  });
  if (range === "unsatisfiable") {
    headers.set("content-range", `bytes */${row.size_bytes}`);
    return { kind: "file", response: new Response(null, { status: 416, headers }) };
  }
  const length = range ? range.end - range.start + 1 : row.size_bytes;
  headers.set("content-length", String(length));
  if (range) headers.set("content-range", `bytes ${range.start}-${range.end}/${row.size_bytes}`);
  const status = range ? 206 : 200;
  if (request.method === "HEAD") return { kind: "file", response: new Response(null, { status, headers }) };

  // The object first: a file that is not there must not use up a download.
  let object: R2ObjectBody | null = null;
  for (const b of fileBuckets(env)) if ((object ??= await b.get(row.r2_key, range ? { range: { offset: range.start, length } } : {}))) break;
  if (!object) {
    console.error(`download: the file of order_files ${row.id} is not in storage`);
    return { kind: "unavailable" };
  }
  if (!partOfLast) {
    const counted = await env.DB.prepare(
      "UPDATE order_files SET used = used + 1, last_started_at = ? WHERE brand_id = ? AND id = ? AND (max_downloads IS NULL OR used < max_downloads) AND (last_started_at IS NULL OR last_started_at <= ?) RETURNING used",
    )
      .bind(now, brandId, row.id, now - SAME_START_SECONDS)
      .first<{ used: number }>();
    if (!counted) {
      // Somebody started it between our read and now. The same moment is the same download; otherwise the last one is gone.
      const again = await env.DB.prepare("SELECT last_started_at AS at FROM order_files WHERE brand_id = ? AND id = ?").bind(brandId, row.id).first<{ at: number | null }>();
      if (!again || again.at === null || now - again.at >= SAME_START_SECONDS) {
        await object.body.cancel().catch(() => {});
        return closed("used_up");
      }
    }
  }
  return { kind: "file", response: new Response(object.body, { status, headers }) };
}

// ------------------------------------------------------------------ the owner's side

export interface OrderFileView {
  id: string;
  name: string;
  sizeBytes: number;
  used: number;
  limit: number | null;
  expiresAt: string | null;
  state: FileState;
}
export interface OrderFilesView {
  files: OrderFileView[];
  /** Titles of items in this order with nothing to download. */
  missing: string[];
}

export async function orderFilesView(env: Env, order: OrderState & { id: string }, digitalItems: { product_id: string; variant_id: string; product_title: string }[]): Promise<OrderFilesView> {
  const rows = await rowsOf(env, order.id);
  const now = Date.now();
  return {
    files: rows.map((f) => ({ id: f.id, name: f.name, sizeBytes: f.size_bytes, used: f.used, limit: f.max_downloads, expiresAt: f.expires_at, state: stateOf(f, order, now) })),
    missing: digitalItems.filter((i) => !covers(rows, i)).map((i) => i.product_title),
  };
}

async function loadDigitalOrder(env: Env, orderId: string) {
  const brandId = getBrandId(env);
  const order = await env.DB.prepare("SELECT id, payment_status, fulfillment_status, requires_shipping, customer_email FROM orders WHERE brand_id = ? AND id = ?")
    .bind(brandId, orderId)
    .first<OrderState & { id: string; requires_shipping: number; customer_email: string }>();
  if (!order) throw notFound("order");
  const items = (await env.DB.prepare("SELECT product_id, variant_id, product_title FROM order_items WHERE brand_id = ? AND order_id = ? AND requires_shipping = 0 AND gift_card = 0").bind(brandId, orderId).all<{ product_id: string; variant_id: string; product_title: string }>()).results;
  if (items.length === 0) throw new ServiceError("no_files", "this order has no digital products", 409);
  return { order, items };
}

function refuseClosed(o: OrderState): void {
  if (o.payment_status === "refunded") throw new ServiceError("order_refunded", "This order was refunded, so its files stay closed.", 409);
  if (o.fulfillment_status === "cancelled") throw new ServiceError("order_cancelled", "This order is cancelled, so its files stay closed.", 409);
}

/** Fresh downloads and days for every file of the order, on top of what was used. While the payment is disputed only an owner may do it. */
export async function allowMoreDownloads(env: Env, rawInput: unknown): Promise<OrderFilesView> {
  const input = z.object({ actor: Actor, orderId: z.string().min(1).max(120), isOwner: z.boolean() }).strict().parse(rawInput);
  const { order, items } = await loadDigitalOrder(env, input.orderId);
  refuseClosed(order);
  const disputed = order.payment_status === "disputed";
  if (disputed && !input.isOwner) throw new ServiceError("owner_required", "The payment is disputed. Only an owner can open the files again.", 403);
  const brandId = getBrandId(env);
  const { limit, days } = await loadDownloadSettings(env);
  await env.DB.batch([
    env.DB.prepare("UPDATE order_files SET max_downloads = CASE WHEN ? IS NULL THEN NULL ELSE used + ? END, expires_at = ?, open_in_dispute = ? WHERE brand_id = ? AND order_id = ?").bind(
      limit, limit, days === null ? null : sqlTime(Date.now() + days * 86_400_000), disputed ? 1 : 0, brandId, order.id,
    ),
    env.DB.prepare("INSERT INTO order_events (id, order_id, brand_id, type, message, actor) VALUES (?, ?, ?, 'files_allowed', ?, ?)").bind(
      newId("oev"), order.id, brandId, `More downloads allowed: ${limit === null ? "no limit" : `${limit} each`}, ${days === null ? "no end date" : `for ${days} ${days === 1 ? "day" : "days"}`}.`, input.actor,
    ),
    auditStatement(env, input.actor, "order.files_allow", "orders", order.id, { limit, days, disputed }),
  ]);
  return orderFilesView(env, order, items);
}

/** Adds the files the order should have and does not (put on the product after the sale). The route then sends the email again. */
export async function addMissingFiles(env: Env, rawInput: unknown): Promise<OrderFilesView> {
  const input = z.object({ actor: Actor, orderId: z.string().min(1).max(120) }).strict().parse(rawInput);
  const { order, items } = await loadDigitalOrder(env, input.orderId);
  refuseClosed(order);
  const brandId = getBrandId(env);
  const plan = await orderFilesPlan(env, order.id, items.map((i) => ({ productId: i.product_id, variantId: i.variant_id, title: i.product_title })));
  const before = await rowsOf(env, order.id);
  const lacking = items.filter((i) => !covers(before, i)).length;
  // Files that were taken off sale stay with the order, so an item is only "missing" when it has neither an old file nor a new one.
  if (before.length === 0 && plan.statements.length === 0) throw new ServiceError("no_files", "There is no file to send. Add one to the product first.", 409);
  if (plan.statements.length > 0) {
    const nowComplete = lacking > 0 && plan.missing.length === 0;
    const delivered = order.requires_shipping === 0 && nowComplete && !(await env.DB.prepare("SELECT 1 AS ok FROM order_events WHERE brand_id = ? AND order_id = ? AND type = 'delivered' LIMIT 1").bind(brandId, order.id).first());
    await env.DB.batch([...plan.statements, ...(delivered ? [deliveredStatement(env, order.id, input.actor)] : []), auditStatement(env, input.actor, "order.files_send", "orders", order.id, { files: before.length })]);
  }
  return orderFilesView(env, order, items);
}
