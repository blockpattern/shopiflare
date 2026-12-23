// Backups without the DOM: reading files (also the earlier formats), what a restore will change in words, and the steps with their retries.
import { dateTime } from "../lib/format.js";

export const FORMAT = "shopiflare-backup";
const CHUNK_CHARS = 100_000;
const CHUNK_ROWS = 500;

export async function sha256(text) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}
const stampOf = (iso) => {
  const d = new Date(iso);
  return (Number.isNaN(d.getTime()) ? new Date(0) : d).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
};

/** Tables of rows as objects (how backups were made before) to the lines of a file as it is now. */
export async function fromTables(tables, exportedAt) {
  const parts = [];
  const lines = [];
  const counts = {};
  for (const [table, rows] of Object.entries(tables)) {
    if (!Array.isArray(rows)) throw new Error("This file is not a backup of a Shopiflare store.");
    counts[table] = rows.length;
    const columns = [...new Set(rows.flatMap((r) => Object.keys(r || {})))].filter((c) => c !== "_rowid");
    let group = [];
    let size = 0;
    const flush = async () => {
      if (!group.length) return;
      const text = `{"table":${JSON.stringify(table)},"columns":${JSON.stringify(columns)},"rows":[${group.join(",")}]}`;
      parts.push({ table, rows: group.length, sha256: await sha256(text) });
      lines.push(text);
      group = [];
      size = 0;
    };
    for (const r of rows) {
      const text = JSON.stringify(columns.map((c) => (r[c] === undefined ? null : r[c])));
      if (group.length && (size + text.length > CHUNK_CHARS || group.length >= CHUNK_ROWS)) await flush();
      group.push(text);
      size += text.length;
    }
    await flush();
  }
  const brand = (tables.brands || [])[0] || {};
  const header = { format: FORMAT, v: 2, id: stampOf(exportedAt), kind: "older", createdAt: String(exportedAt || ""), schema: 0, store: { name: String(brand.name || ""), domain: String(brand.domain || "") }, tables: counts, parts };
  return [JSON.stringify(header), ...lines];
}

/** The text of a file to its lines: the list of contents, then the parts. */
export async function readFile(text) {
  const clean = text.replace(/^\uFEFF/, "");
  const first = clean.slice(0, clean.indexOf("\n") < 0 ? undefined : clean.indexOf("\n")).trim();
  let head = null;
  try { head = JSON.parse(first); } catch { /* the earlier format can be spread over lines */ }
  if (head && head.format === FORMAT) {
    const lines = clean.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l)).filter((l, i) => i === 0 || l !== "");
    if (lines.length - 1 < (head.parts || []).length) throw new Error("This file is not complete: the end is missing. Download the backup again.");
    return lines;
  }
  let old = head;
  if (!old) try { old = JSON.parse(clean); } catch { throw new Error("This file is not a backup, or it was cut off while downloading."); }
  if (old && old.format === "json-tables-v1" && old.tables && typeof old.tables === "object") return fromTables(old.tables, old.exportedAt);
  throw new Error("This file is not a backup of a Shopiflare store.");
}

/** The pages of an earlier copy in storage (`orders-0.json`, `orders-500.json`) to tables. A page that is missing stops it. */
export function fromPages(pages) {
  const tables = {};
  let exportedAt = "";
  const by = new Map(pages.map((p) => [`${p.table}-${p.cursor}`, p]));
  for (const table of new Set(pages.map((p) => p.table))) {
    const rows = [];
    for (let cursor = 0; cursor !== null; ) {
      const p = by.get(`${table}-${cursor}`);
      if (!p) throw new Error(`This backup is not complete: a page of "${table}" is missing.`);
      rows.push(...p.rows);
      exportedAt = p.exportedAt > exportedAt ? p.exportedAt : exportedAt;
      if (p.nextCursor !== null && !(p.nextCursor > cursor)) throw new Error(`This backup is damaged ("${table}").`);
      cursor = p.nextCursor;
    }
    tables[table] = rows;
  }
  return { tables, exportedAt };
}

// ---------------------------------------------------------------- in words
export const GROUPS = {
  products: { label: "Products and prices", what: "Products, variants, prices, categories, suppliers and discount codes", also: "Stock counts stay as they are now. A discount code that is off now stays off." },
  design: { label: "Design, pages and menus", what: "Theme, home page, banners, pages and menus" },
  settings: { label: "Settings", what: "Store details, currencies, tax, checkout limits and email texts" },
  orders: { label: "Orders and customers", what: "Orders, refunds, gift cards, messages and sign-ups", also: "Only missing ones are added. The orders, refunds, gift cards and messages you have now are not replaced." },
  addons: { label: "Add-ons", what: "What your add-ons kept" },
};
/** Under the choices. A variant that comes back has no count now, so it does get the backup's. */
export const NEVER = "Never changed: the stock counts you have now, staff, your web address, payments, Google, the activity log and files you sell.";
const NOUNS = {
  products: ["product", "products"], product_variants: ["variant", "variants"], variant_prices: ["price", "prices"], collections: ["category", "categories"], suppliers: ["supplier", "suppliers"],
  pages: ["page", "pages"], nav_items: ["menu link", "menu links"], media_assets: ["picture in Files", "pictures in Files"], orders: ["order", "orders"], contact_messages: ["message", "messages"], email_signups: ["sign-up", "sign-ups"],
  brand_currencies: ["currency", "currencies"], discount_codes: ["discount code", "discount codes"],
};
const FIELDS = {
  name: "Store name", legal_name: "Legal name", abn: "ABN", business_address: "Address", phone: "Phone", support_email: "Support email", logo_r2_key: "Logo", admin_logo_r2_key: "Admin logo", timezone: "Time zone",
  default_currency: "Default currency", allowed_countries: "Countries you sell to", tax_mode: "Tax", tax_rate_bp: "Tax rate",
};
export const count = (n, table) => `${n.toLocaleString("en")} ${NOUNS[table][n === 1 ? 0 : 1]}`;
const verb = (n, one, many) => (n === 1 ? one : many);
const minor = (n, currency) => { const f = new Intl.NumberFormat("en", { style: "currency", currency }); return f.format(n / 10 ** f.resolvedOptions().maximumFractionDigits); };
const short = (v) => { const s = v === null || v === "" ? "empty" : String(v); return s.length > 60 ? `${s.slice(0, 57)}…` : s; };

/** Lines that say what bringing a group back does. Empty: it is the same as now. */
export function groupLines(group, preview) {
  const t = Object.fromEntries(group.tables.map((x) => [x.table, x]));
  const out = [];
  if (group.id === "orders") {
    for (const k of ["orders", "contact_messages", "email_signups"]) if (t[k] && t[k].added) out.push(`${count(t[k].added, k)} that ${verb(t[k].added, "is", "are")} missing now ${verb(t[k].added, "comes", "come")} back.`);
    for (const c of preview.giftCards) out.push(`${c.count === 1 ? "1 gift card" : `${c.count} gift cards`} missing now ${verb(c.count, "comes", "come")} back, with ${minor(c.totalMinor, c.currency)} on ${verb(c.count, "it", "them")}.`);
    if (t.orders && t.orders.added && t.gift_card_entries && t.gift_card_entries.total) out.push("What those orders paid with a gift card you still have comes off that card again.");
    if (preview.stockSold) out.push("Your stock counts do not change with them. Count your stock again afterwards.");
    const d = preview.differentOrders;
    if (d.count) out.push(`${d.count === 1 ? "1 order is" : `${d.count.toLocaleString("en")} orders are`} different in the backup (${d.numbers.join(", ")}${d.count > d.numbers.length ? " and more" : ""}). ${verb(d.count, "It is", "They are")} not changed. Check ${verb(d.count, "it", "them")} before you send or refund.`);
    if (!out.length && group.changes) out.push("A few records that are missing now come back.");
    return out;
  }
  if (group.id === "addons") return group.changes ? ["What is missing now comes back. Nothing else changes."] : [];
  const main = { products: ["products", "product_variants", "variant_prices", "collections", "suppliers", "discount_codes"], design: ["pages", "nav_items", "media_assets"], settings: ["brand_currencies"] }[group.id];
  for (const k of main) {
    const x = t[k];
    if (!x) continue;
    const bits = [x.changed && `${count(x.changed, k)} ${verb(x.changed, "changes", "change")}`, x.added && `${count(x.added, k)} ${verb(x.added, "comes", "come")} back`].filter(Boolean);
    if (bits.length) out.push(`${bits.join(", ")}.`);
    if (x.later) {
      const names = x.names.length ? ` (${x.names.slice(0, 3).join(", ")}${x.later > 3 ? " and more" : ""})` : "";
      const then = { products: "archived", collections: "hidden", pages: "unpublished", brand_currencies: "switched off", discount_codes: "switched off", product_variants: "removed, or sold out if it was ordered", nav_items: "removed" }[k];
      out.push(`${count(x.later, k)} added since then will be ${then}${names}.`);
    }
  }
  if (group.id === "products" && preview.backOnSale) out.push(`${count(preview.backOnSale, "products")} ${verb(preview.backOnSale, "goes", "go")} back on sale.`);
  if (group.id === "products" && preview.backInStock) out.push(`${count(preview.backInStock, "product_variants")} ${verb(preview.backInStock, "goes", "go")} from sold out to in stock.`);
  if (group.id === "design" && t.brands && t.brands.changed) out.push("The theme and its colours change.");
  const blocks = t.content_blocks ? t.content_blocks.added + t.content_blocks.changed + t.content_blocks.later : 0;
  if (group.id === "design" && blocks) out.push("The home page, banners, footer or policy texts change.");
  if (group.id === "settings") {
    for (const s of preview.settings) out.push(s.field === "allowed_countries" || /logo/.test(s.field) ? `${FIELDS[s.field]} ${s.field === "allowed_countries" ? "change" : "changes"}.` : `${FIELDS[s.field]}: ${short(s.from)} becomes ${short(s.to)}.`);
    if (blocks) out.push("Checkout limits, download limits or email texts change.");
  }
  if (!out.length && group.changes) out.push("Small details change.");
  return out;
}

export const FREE_WRITES = 100_000;
/** A warning when the free plan's day could be too short, or null. */
export function writesWarning(writes) {
  if (writes < FREE_WRITES * 0.5) return null;
  const n = (Math.round(writes / 1000) * 1000).toLocaleString("en");
  return writes >= FREE_WRITES * 0.95
    ? `This writes up to about ${n} rows. Cloudflare's free plan allows 100,000 a day, so it may stop without changing anything. Bring back one group a day, or use the paid plan for a month.`
    : `This writes up to about ${n} rows. Cloudflare's free plan allows 100,000 a day for everything your store does. The day starts at midnight UTC.`;
}

/** Things worth knowing before choosing. */
export function notes(job) {
  const p = job.preview;
  const out = [];
  if (job.backup.otherStore) out.push(["warn", job.backup.store.domain ? `This backup is from another store: ${job.backup.store.name || job.backup.store.domain} (${job.backup.store.domain}).` : "This backup does not say which store it is from."]);
  if (p.pictures && p.pictures.missing) out.push(["warn", `${p.pictures.missing === 1 ? "1 picture" : `${p.pictures.missing} pictures`} the backup uses ${p.pictures.missing === 1 ? "is" : "are"} not in your storage any more. Upload ${p.pictures.missing === 1 ? "it" : "them"} again after the restore.`, p.pictures.keys.map((k) => k.split("/").pop())]);
  if (p.dropped || p.cleaned) out.push(["info", `Because this is a file, it was checked like anything you save here.${p.dropped ? ` ${p.dropped === 1 ? "1 record is" : `${p.dropped} records are`} left out.` : ""}${p.cleaned ? ` ${p.cleaned === 1 ? "1 text or link was" : `${p.cleaned} texts or links were`} cleaned.` : ""}`]);
  if (p.unknown.length) out.push(["info", `Not brought back, because this version does not know it: ${p.unknown.join(", ")}.`]);
  return out;
}

export const sizeText = (n) => (n === null || n === undefined ? "–" : n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const KINDS = { manual: "You", auto: "Every week", before: "Before a restore", older: "Earlier version" };
export const fileName = (store, iso) => `${(store || "store").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "store"}-backup-${String(iso).slice(0, 10)}.jsonl`;
export const backupDate = (job) => (job.backup.createdAt ? dateTime(job.backup.createdAt) : "an unknown day");

/** Tries again when the connection or the server had a moment. An answer that will not change (4xx) is final. */
export async function patient(run, { tries = 4, pause = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  for (let n = 1; ; n++) {
    try { return await run(); } catch (err) {
      const again = err.status === 0 || err.status >= 500;
      if (!again || n >= tries || ["daily_limit", "media_not_configured", "files_bucket_public"].includes(err.code)) throw err;
      await pause(600 * n * n);
    }
  }
}
