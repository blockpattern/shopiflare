// Sends one file of a digital product to the server in parts (docs/api-admin-catalogue.md, "Files of digital products"). A part that fails on the
// way is tried again; stopping, or giving up, tells the server to drop what has arrived.
import { ApiError, api } from "./api.js";

const enc = encodeURIComponent;
const TRIES = 4;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Worth another try: the connection broke, or the server was busy. Anything else will fail again. */
const passing = (err) => err instanceof ApiError && (err.status === 0 || err.status === 429 || err.status >= 500) && err.code !== "files_not_configured" && err.code !== "files_bucket_public";

/** PUT with progress, which fetch cannot report. */
function putPart(url, blob, { onProgress, signal }) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.setRequestHeader("x-shopiflare", "1");
    x.setRequestHeader("accept", "application/json");
    x.setRequestHeader("content-type", "application/octet-stream");
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => {
      let body = null;
      try { body = JSON.parse(x.responseText); } catch { /* not ours: a proxy or the sign-in page */ }
      if (x.status === 200 && body && body.etag) resolve(body); else reject(new ApiError(x.status === 200 ? 0 : x.status, body || { message: "The server gave no usable answer. Reload this page and try again." }));
    };
    x.onerror = () => reject(new ApiError(0, { error: "network", message: "The connection was lost." }));
    x.onabort = () => reject(new DOMException("stopped", "AbortError"));
    signal.addEventListener("abort", () => x.abort(), { once: true });
    x.send(blob);
  });
}

/** -> { promise, stop(), leave() }. The promise resolves to the saved file, or rejects (AbortError after stop()). `onProgress(0..1)`. */
export function sendProductFile(productId, file, { variantId = null, replaces, onProgress = () => {}, put = putPart, pause = wait } = {}) {
  const ctl = new AbortController();
  let id = null;
  const drop = () => (id ? api.del(`/api/admin/product-files/${enc(id)}`).catch(() => {}) : Promise.resolve());
  const check = () => { if (ctl.signal.aborted) throw new DOMException("stopped", "AbortError"); };
  async function run() {
    try {
      const start = await api.post(`/api/admin/products/${enc(productId)}/files`, { name: file.name, sizeBytes: file.size, ...(replaces ? { replaces } : { variantId }) });
      id = start.id;
      const parts = [];
      for (let n = 1; n <= start.parts; n++) {
        const from = (n - 1) * start.partBytes;
        const blob = file.slice(from, from + start.partBytes);
        for (let t = 1; ; t++) {
          check();
          try {
            parts.push(await put(`/api/admin/product-files/${enc(id)}/parts/${n}`, blob, { onProgress: (sent) => onProgress(Math.min(1, (from + Math.min(sent, blob.size)) / file.size)), signal: ctl.signal }));
            break;
          } catch (err) {
            if (t >= TRIES || !passing(err)) throw err;
            await pause(1000 * 2 ** (t - 1));
          }
        }
        onProgress(Math.min(1, (from + blob.size) / file.size));
      }
      check();
      const done = await api.post(`/api/admin/product-files/${enc(id)}/complete`, { parts: parts.map((p) => ({ partNumber: p.partNumber, etag: p.etag })) });
      id = null;
      return done.file;
    } catch (err) {
      await drop();
      id = null;
      throw err;
    }
  }
  return {
    promise: run(),
    stop: () => ctl.abort(),
    /** The page is closing: a normal request would be cancelled with it. What this misses, the server drops after a day. */
    leave: () => { if (id) fetch(`/api/admin/product-files/${enc(id)}`, { method: "DELETE", headers: { "x-shopiflare": "1" }, credentials: "same-origin", keepalive: true }).catch(() => {}); },
  };
}

/** 900 -> "1 KB", 2516582 -> "2.4 MB". The same as `formatBytes` in packages/shared (a test compares them). */
export function fileSize(bytes) {
  const units = ["KB", "MB", "GB"];
  let n = Math.max(0, bytes) / 1024, u = 0;
  while (n >= 1023.5 && u < units.length - 1) { n /= 1024; u++; }
  return `${n >= 9.95 || u === 0 ? Math.max(1, Math.round(n)) : Number(n.toFixed(1))} ${units[u]}`;
}
