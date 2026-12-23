// Shared contract for the DSers hand-off: API request/response shapes used by the services, the routes and the admin UI.
// Change it only together with docs/notes/dsers-plan.md. All routes live under /api/admin/dsers/*, are staff-accessible unless noted,
// answer JSON, and put the 'xhr' guard on every non-GET (the admin client does this already).

/** What a file the browser must build looks like. The server never builds .xlsx (Worker CPU limit): the browser writes it from these rows. */
export interface DsersFilePayload {
  batchId: string;
  kind: "dsers_products" | "dsers_orders";
  /** File name without extension, e.g. "dsers-orders-2026-12-10-1432". The browser adds .xlsx or .csv. */
  fileBase: string;
  headers: string[];
  /** One array per row, same length and order as `headers`. All values are text. */
  rows: string[][];
  count: number; // orders (kind dsers_orders) or variants (dsers_products)
  warnings: string[];
}

// ------------------------------------------------------------------ products

export type DsersVariantState = "no_source" | "unsent" | "changed" | "sent" | "mapped";

/** Per product (its variants), for the products list and editor. `linked` = variants with a DSers-kind source; unsent/changed/sent/mapped count linked variants only;
 * `incomplete` = linked but supplier link or supplier SKU blank. docs/notes/dsers-surfacing-plan.md. */
export interface DsersCounts { total: number; linked: number; unsent: number; changed: number; sent: number; mapped: number; incomplete: number }

export interface DsersVariantRow {
  variantId: string;
  productId: string;
  productTitle: string;
  productSlug: string;
  variantTitle: string;
  sku: string;
  sourceId: string | null;
  supplierId: string | null;
  supplierName: string | null;
  supplierUrl: string | null;
  supplierSku: string | null;
  /** The product_id value DSers has (frozen at first export). null until then. */
  dsersProductId: string | null;
  /** What would be sent as product_id now: dsersProductId, else the product slug. */
  plannedProductId: string;
  sentAt: string | null;
  mappedAt: string | null;
  state: DsersVariantState;
  /** Optional DSers columns that are empty. The file still works, but mapping then has to be done by hand in DSers. */
  missing: ("supplierUrl" | "supplierSku")[];
}

export interface DsersSummary {
  dsersSupplier: { id: string; name: string } | null; // first active supplier with kind 'dsers'
  variants: { total: number; noSource: number; unsent: number; changed: number; sent: number; mapped: number; incomplete: number };
  orders: { toSend: number; needsReview: number; exported: number; ordered: number; shippedLast30Days: number };
}

export interface DsersVariantsResponse { items: DsersVariantRow[]; nextCursor: string | null; total: number }

// import: file rows -> existing variants
export interface ImportRowIn { index: number; productId: string; sku: string; supplierUrl: string; supplierSku: string }

export type ImportMatchKind = "exact" | "suggested" | "none" | "duplicate";

export interface ImportCandidate {
  variantId: string;
  sku: string;
  productTitle: string;
  variantTitle: string;
  /** 0..1, higher is closer. Exact SKU match is 1. */
  score: number;
  /** Plain-language reasons, e.g. "Same SKU apart from capitals", "Same supplier link already on this variant". */
  reasons: string[];
}

export interface ImportPreviewRow {
  index: number;
  in: ImportRowIn;
  match: ImportMatchKind;
  /** Best candidates, best first, at most 5. For `exact` there is exactly one with score 1. */
  candidates: ImportCandidate[];
  /** For the best candidate: what would change. Only fields whose value differs. */
  changes: { field: "supplierUrl" | "supplierSku" | "dsersProductId"; current: string | null; incoming: string }[];
  /** true when the target already holds a different non-empty value, so applying needs overwrite = true. */
  conflicts: boolean;
  note: string | null;
}

export interface ImportPreviewResponse {
  rows: ImportPreviewRow[];
  counts: { exact: number; suggested: number; none: number; duplicate: number; unchanged: number; conflicts: number };
  /** Variants in the store with a DSers source that the file does not mention (helps spot forgotten ones). */
  notInFile: number;
}

export interface ImportDecision {
  index: number;
  variantId: string;
  productId: string;
  supplierUrl: string;
  supplierSku: string;
  overwrite: boolean;
}

export interface ImportApplyResponse {
  applied: number;
  createdSources: number;
  updatedSources: number;
  unchanged: number;
  errors: { index: number; message: string }[];
}

// ------------------------------------------------------------------ orders

export type IssueSeverity = "block" | "warn" | "info";

export interface OrderIssue {
  code:
    | "needs_review" | "not_unfulfilled" | "no_items" | "no_phone" | "no_country" | "country_not_recognised" | "no_province" | "province_expanded"
    | "no_postcode" | "no_address" | "address2_placeholder" | "text_cleaned" | "phone_cleaned" | "item_not_in_dsers" | "item_not_mapped"
    | "item_sku_changed" | "item_no_supplier_sku" | "variant_missing";
  severity: IssueSeverity;
  field?: "phone" | "line1" | "line2" | "city" | "state" | "postalCode" | "country";
  message: string;
  /** The value we will send, when it differs from what is stored. */
  willSend?: string;
}

export interface OrderCheck {
  orderId: string;
  ref: string; // e.g. the order prefix plus number
  customerName: string;
  country: string; // display name
  itemCount: number;
  status: "ok" | "warning" | "blocked";
  issues: OrderIssue[];
  /** The exact cells for the first item row (header order), so the owner can see what DSers will receive. */
  preview: string[] | null;
}

export interface ShippingEdit {
  phone?: string | null; line1?: string; line2?: string | null; city?: string; state?: string | null; postalCode?: string; country?: string;
}

export interface TrackingRowIn { index: number; orderRef: string; tracking: string; carrier: string }
export type TrackingAction = "ship" | "update_tracking" | "skip_same" | "skip_status" | "no_match" | "ambiguous" | "invalid";
export interface TrackingPreviewRow {
  index: number;
  in: TrackingRowIn;
  action: TrackingAction;
  orderId: string | null;
  ref: string | null;
  customerName: string | null;
  currentStatus: string | null;
  currentTracking: string | null;
  note: string | null;
}
export interface TrackingApplyItem { orderId: string; tracking: string; carrier: string }
export interface TrackingApplyResponse { shipped: number; updated: number; skipped: number; errors: { orderId: string; message: string }[] }

export interface BatchListItem {
  id: string;
  kind: "dsers_products" | "dsers_orders";
  count: number;
  createdAt: string;
  createdBy: string;
  fileName: string | null;
  /** Orders still in `exported` (not yet marked ordered) for an orders batch. */
  stillExported: number | null;
}
