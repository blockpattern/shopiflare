import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { accessToken, resetTokenCache } from "./auth.ts";

// Thin Merchant API v1 client over `fetch`. Every path below comes from Google's REST discovery documents (merchantapi.googleapis.com/$discovery/rest,
// read 2026-12-15) or the developer guides, except where marked VERIFY. Each helper is exactly one HTTP request: Workers Free allows 50 subrequests
// per invocation, so callers count them.

export const API_BASE = "https://merchantapi.googleapis.com";

export class MerchantApiError extends ServiceError {
  constructor(
    message: string,
    /** HTTP status Google answered with (0 when the request itself failed). */
    readonly httpStatus: number,
  ) {
    super("merchant_api_error", message, 502, { httpStatus });
  }
  /** Failures that make every other call in the same run pointless. */
  get stopsRun(): boolean {
    return this.httpStatus === 401 || this.httpStatus === 403 || this.httpStatus === 429;
  }
}

export interface MerchantClient {
  env: Pick<Env, "GOOGLE_SERVICE_ACCOUNT_JSON">;
  fetchImpl: typeof fetch;
}

function accountPath(merchantId: string): string {
  if (!/^\d{1,20}$/.test(merchantId)) throw new ServiceError("invalid_input", "the Merchant Center ID must be digits only", 400);
  return `accounts/${merchantId}`;
}

async function call(c: MerchantClient, method: string, path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<any> {
  const token = await accessToken(c.env, c.fetchImpl);
  const qs = opts.query ? `?${new URLSearchParams(opts.query).toString()}` : "";
  let res: Response;
  // Called as a bare function on purpose: `c.fetchImpl(...)` would run the global fetch with the client object as `this`,
  // which Cloudflare Workers rejects ("Illegal invocation").
  const doFetch = c.fetchImpl;
  try {
    res = await doFetch(`${API_BASE}/${path}${qs}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(opts.body !== undefined ? { "content-type": "application/json" } : {}) },
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
  } catch (err) {
    console.error("merchant: request failed before an answer", method, path, err instanceof Error ? err.message : err);
    throw new MerchantApiError(`could not reach the Merchant API (${err instanceof Error ? err.message.slice(0, 120) : "network error"})`, 0);
  }
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok) {
    if (res.status === 401) resetTokenCache();
    // Google's standard error body: { error: { code, message, status } }.
    const msg = typeof data?.error?.message === "string" ? data.error.message : text.slice(0, 200) || `HTTP ${res.status}`;
    throw new MerchantApiError(`Google answered ${res.status}: ${msg.slice(0, 300)}`, res.status);
  }
  return data;
}

/** products.productInputs.insert: POST products/v1/{parent=accounts/*}/productInputs:insert?dataSource=... Returns the ProductInput, whose `name` is what delete needs.
 *  VERIFY on the first real run: `dataSource` takes the full resource name `accounts/{id}/dataSources/{id}`. */
export function insertProductInput(c: MerchantClient, merchantId: string, dataSource: string, input: unknown): Promise<{ name?: string }> {
  return call(c, "POST", `products/v1/${accountPath(merchantId)}/productInputs:insert`, { query: { dataSource }, body: input });
}

/** products.productInputs.delete: DELETE products/v1/{name=accounts/*\/productInputs/*}?dataSource=... A 404 means it is already gone, which is the goal. */
export async function deleteProductInput(c: MerchantClient, name: string, dataSource: string): Promise<void> {
  if (!/^accounts\/\d+\/productInputs\/.+$/.test(name)) throw new ServiceError("invalid_input", "stored product name looks wrong", 400);
  try {
    await call(c, "DELETE", `products/v1/${name}`, { query: { dataSource } });
  } catch (err) {
    if (err instanceof MerchantApiError && err.httpStatus === 404) return;
    throw err;
  }
}

/** products.list: GET products/v1/{parent=accounts/*}/products?pageSize&pageToken. pageSize maximum 1000 (discovery document). */
export function listProducts(c: MerchantClient, merchantId: string, pageToken?: string): Promise<{ products?: any[]; nextPageToken?: string }> {
  return call(c, "GET", `products/v1/${accountPath(merchantId)}/products`, { query: { pageSize: "1000", ...(pageToken ? { pageToken } : {}) } });
}

/** dataSources.create with no feedLabel or contentLanguage: one source that accepts every market (guide "Manage API data sources for product uploads"). */
export function createApiDataSource(c: MerchantClient, merchantId: string, displayName: string): Promise<{ name?: string }> {
  return call(c, "POST", `datasources/v1/${accountPath(merchantId)}/dataSources`, { body: { displayName, primaryProductDataSource: {} } });
}

/** developerRegistration.registerGcp: POST accounts/v1/accounts/{id}/developerRegistration:registerGcp { developerEmail } (guide "Register as a developer"). */
export function registerGcp(c: MerchantClient, merchantId: string, developerEmail: string | null): Promise<unknown> {
  return call(c, "POST", `accounts/v1/${accountPath(merchantId)}/developerRegistration:registerGcp`, { body: developerEmail ? { developerEmail } : {} });
}
