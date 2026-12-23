// JSON client for /api/admin/*. Same-origin, so the Access cookie rides along. Throws ApiError on any non-2xx.
export class ApiError extends Error {
  constructor(status, body) {
    super((body && (body.message || body.error)) || `HTTP ${status}`);
    this.status = status;
    this.code = (body && body.error) || "error";
    this.body = body || {};
    this.issues = (body && body.issues) || [];
  }
}
async function request(method, path, body, extraHeaders) {
  const headers = { accept: "application/json", "x-shopiflare": "1", ...extraHeaders };
  let payload;
  if (body !== undefined && !(body instanceof Blob) && !(body instanceof ArrayBuffer)) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  } else if (body !== undefined) payload = body;
  let res;
  try {
    res = await fetch(path, { method, headers, body: payload, credentials: "same-origin" });
  } catch {
    // A network-level failure. Behind Cloudflare Access this usually means the sign-in session ended (Access answers with a redirect the browser cannot follow).
    throw new ApiError(0, { error: "network", message: "Could not reach the server. Your sign-in may have expired: reload this page and try again." });
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: "bad_response", message: text.slice(0, 200) }; }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
/** A file's bytes with the answer's headers, for bodies that are not for reading here (parts of a backup). */
async function raw(path) {
  let res;
  try {
    res = await fetch(path, { headers: { "x-shopiflare": "1" }, credentials: "same-origin" });
    if (res.ok) return { blob: await res.blob(), headers: res.headers };
  } catch {
    throw new ApiError(0, { error: "network", message: "Could not reach the server. Your sign-in may have expired: reload this page and try again." });
  }
  throw new ApiError(res.status, await res.json().catch(() => null));
}
const qs = (q) => {
  if (!q) return "";
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};
export const api = {
  get: (path, query) => request("GET", path + qs(query)),
  raw: (path, query) => raw(path + qs(query)),
  post: (path, body) => request("POST", path, body ?? {}),
  put: (path, body) => request("PUT", path, body ?? {}),
  patch: (path, body) => request("PATCH", path, body ?? {}),
  del: (path) => request("DELETE", path),
  /** Non-JSON upload (images): sends the blob with its content type plus the X-Shopiflare header the server requires. */
  upload: (path, blob, headers = {}) => request("POST", path, blob, { "content-type": blob.type || "application/octet-stream", "x-shopiflare": "1", ...headers }),
};
// The server only accepts mutations from XHR-style callers; JSON calls are protected by their content type, uploads by the header above.
