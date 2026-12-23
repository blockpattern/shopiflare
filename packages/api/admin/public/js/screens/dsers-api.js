// Fetchers for /api/admin/dsers/*. Request and response shapes: packages/api/src/dsers/types.ts. Every function returns the parsed JSON
// (api.js throws an Error with .code/.message on a non-2xx answer).
import { api } from "../lib/api.js";

const base = "/api/admin/dsers";
const enc = encodeURIComponent;

export const fetchSummary = () => api.get(`${base}/summary`);
export const fetchVariants = (q = {}) => api.get(`${base}/variants`, q); // { state, q, limit, cursor }
export const patchVariant = (variantId, body) => api.patch(`${base}/variants/${enc(variantId)}`, body); // { supplierUrl?, supplierSku?, dsersProductId?, mapped? }

export const exportProducts = (body) => api.post(`${base}/products/export`, body); // { variantIds?: string[] (<= 90) , scope?: "unsent_or_changed"|"all" } -> DsersFilePayload
export const previewProductImport = (rows) => api.post(`${base}/products/import/preview`, { rows }); // ImportRowIn[] (<= 500)
export const applyProductImport = (decisions) => api.post(`${base}/products/import/apply`, { decisions }); // ImportDecision[] (<= 90)

export const checkOrders = (orderIds) => api.post(`${base}/orders/check`, { orderIds }); // <= 90 -> { checks: OrderCheck[] }
export const exportOrders = (orderIds) => api.post(`${base}/orders/export`, { orderIds }); // <= 90 -> DsersFilePayload
export const releaseOrders = (orderIds) => api.post(`${base}/orders/release`, { orderIds }); // back to unfulfilled (exported only)
export const markOrdered = (orderIds) => api.post(`${base}/orders/mark-ordered`, { orderIds }); // <= 40
export const editShipping = (orderId, body) => api.patch(`/api/admin/orders/${enc(orderId)}/shipping`, body); // ShippingEdit

export const previewTracking = (rows) => api.post(`${base}/tracking/preview`, { rows }); // TrackingRowIn[] (<= 500)
export const applyTracking = (items) => api.post(`${base}/tracking/apply`, { items }); // TrackingApplyItem[] (<= 40)

export const fetchBatches = (q = {}) => api.get(`${base}/batches`, q); // { kind, limit, cursor } -> { items: BatchListItem[], nextCursor }
export const fetchBatchFile = (batchId) => api.get(`${base}/batches/${enc(batchId)}/file`); // DsersFilePayload (rebuilt from current data)
