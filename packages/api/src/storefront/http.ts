// HTTP helpers shared by the storefront routes and the public JSON endpoints.

export const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } as const;

export function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...extra } });
}

export function html(body: string, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", ...extra },
  });
}

export function redirect(location: string, status: 301 | 302 | 303 = 302): Response {
  return new Response(null, { status, headers: { location, "cache-control": "no-store" } });
}

export type BodyResult = { ok: true; value: Record<string, unknown>; kind: "json" | "form" } | { ok: false; status: 400 | 413 | 415 };

/** Reads a small JSON or form body. Oversized, malformed or non-object bodies are refused without parsing further. */
export async function readBody(request: Request, maxBytes: number): Promise<BodyResult> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, status: 413 };
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, status: 400 };
  }
  if (text.length > maxBytes) return { ok: false, status: 413 };
  if (type.includes("application/json")) {
    try {
      const v: unknown = JSON.parse(text);
      return v && typeof v === "object" && !Array.isArray(v) ? { ok: true, value: v as Record<string, unknown>, kind: "json" } : { ok: false, status: 400 };
    } catch {
      return { ok: false, status: 400 };
    }
  }
  if (type.includes("application/x-www-form-urlencoded")) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of new URLSearchParams(text)) if (!(k in out)) out[k] = v;
    return { ok: true, value: out, kind: "form" };
  }
  return { ok: false, status: 415 };
}

/** True when the request came from a plain HTML form post (no JS) rather than fetch(). */
export function wantsHtml(request: Request): boolean {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  return type.includes("application/x-www-form-urlencoded") && !(request.headers.get("accept") ?? "").includes("application/json");
}
