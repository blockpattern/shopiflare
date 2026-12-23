// Client-side image preparation for the media library. The Worker never processes images: the browser resizes and
// converts to WebP (width variants) before upload. The sizing/naming logic is pure (no DOM) so it can be unit tested;
// only `makeVariants` touches canvas.

/** Target widths, largest first. A variant is never larger than the source (no upscaling). */
export const DEFAULT_WIDTHS = [1600, 800, 400];
export const WEBP_QUALITY = 0.82;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"];
export const VIDEO_TYPES = ["video/mp4"];
/** Hard client-side cap for video uploads (the server enforces its own cap too: VERIFY against docs/api-admin-catalogue.md). */
export const VIDEO_MAX_BYTES = 50 * 1024 * 1024;
export const IMAGE_MAX_SOURCE_BYTES = 40 * 1024 * 1024;

/** Sizes to produce for a source image. Never upscales; a source smaller than every target yields one variant at its own size. */
export function planVariants(srcW, srcH, widths = DEFAULT_WIDTHS) {
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW < 1 || srcH < 1) return [];
  const w0 = Math.round(srcW);
  const h0 = Math.round(srcH);
  const sizes = [...new Set(widths.filter((w) => w >= 1 && w <= w0).map(Math.round))].sort((a, b) => b - a);
  if (!sizes.length) sizes.push(w0);
  // When the source is wider than the largest target the largest target is used; when it sits between targets it is itself the top variant.
  if (w0 > sizes[0] && w0 < widths[0]) sizes.unshift(w0);
  return sizes.map((w) => ({ width: w, height: Math.max(1, Math.round((h0 * w) / w0)) }));
}

/** "My Photo (1).JPG" -> "my-photo-1" : safe, short base name for keys and downloads. */
export function slugBase(filename) {
  const base = String(filename || "image").split(/[\\/]/).pop().replace(/\.[^.]+$/, "");
  const s = base.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return s || "image";
}
/** "my-photo" + 800 -> "my-photo-800.webp" */
export const variantName = (base, width) => `${slugBase(base)}-${width}.webp`;

/** Human size: 1536 -> "1.5 KB". */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Validates a file before any work. Returns an error string or null. */
export function checkFile(file, kind = "image") {
  if (!file) return "No file chosen.";
  if (kind === "video") {
    if (!VIDEO_TYPES.includes(file.type)) return "Videos must be MP4 files.";
    if (file.size > VIDEO_MAX_BYTES) return `That video is ${formatBytes(file.size)}. The limit is ${formatBytes(VIDEO_MAX_BYTES)}.`;
    return null;
  }
  if (!IMAGE_TYPES.includes(file.type)) return "Use a JPEG, PNG, WebP or AVIF image.";
  if (file.size > IMAGE_MAX_SOURCE_BYTES) return `That image is ${formatBytes(file.size)}. The limit is ${formatBytes(IMAGE_MAX_SOURCE_BYTES)}.`;
  return null;
}

/** Share of a multi-step job as 0..1, e.g. (step 1 of 3 encoding) -> 0.33. Used by progress bars. */
export const progressOf = (done, total) => (total > 0 ? Math.min(1, Math.max(0, done / total)) : 0);

async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(file); } catch { /* fall through to <img> */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}
const canvasFor = (w, h) => {
  if (typeof OffscreenCanvas === "function") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
};
const toWebp = (canvas, quality) => (canvas.convertToBlob
  ? canvas.convertToBlob({ type: "image/webp", quality })
  : new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("This browser can't encode WebP."))), "image/webp", quality)));

/**
 * Resizes + converts one image file into WebP width variants (largest first).
 * onProgress(done, total) is called after each variant. Returns [{ width, height, blob, name }].
 * Each smaller variant is drawn from the previous (larger) one: fast and keeps edges clean.
 */
export async function makeVariants(file, { widths = DEFAULT_WIDTHS, quality = WEBP_QUALITY, onProgress } = {}) {
  const bmp = await decode(file);
  const srcW = bmp.width || bmp.naturalWidth;
  const srcH = bmp.height || bmp.naturalHeight;
  const plan = planVariants(srcW, srcH, widths);
  if (!plan.length) throw new Error("That image has no size.");
  const out = [];
  let source = bmp;
  for (let i = 0; i < plan.length; i++) {
    const { width, height } = plan[i];
    const c = canvasFor(width, height);
    const ctx = c.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(source, 0, 0, width, height);
    const blob = await toWebp(c, quality);
    if (blob.type && blob.type !== "image/webp") throw new Error("This browser can't encode WebP. Try a current Chrome, Edge, Firefox or Safari.");
    out.push({ width, height, blob, name: variantName(file.name, width) });
    source = c;
    onProgress && onProgress(i + 1, plan.length);
  }
  if (bmp.close) bmp.close();
  return out;
}

/**
 * Collapses width variants of one upload (keys like media/2026/12/<uuid>-1600.webp, -800, -400) into groups.
 * Returns [{ primary (widest), all: [assets], usedBy (sum) }] in first-seen order. Anything else is a group of one.
 */
export function groupVariants(assets) {
  const byStem = new Map();
  const out = [];
  for (const a of assets) {
    const m = a.kind === "video" ? null : /^(.*\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(\d{2,5})\.webp$/i.exec(a.r2Key || "");
    if (!m) { out.push({ primary: a, all: [a], usedBy: a.usedBy || 0 }); continue; }
    let g = byStem.get(m[1]);
    if (!g) { g = { primary: a, all: [], usedBy: 0 }; byStem.set(m[1], g); out.push(g); }
    g.all.push(a);
    g.usedBy += a.usedBy || 0;
    if ((a.width || 0) > (g.primary.width || 0)) g.primary = a;
  }
  return out;
}
