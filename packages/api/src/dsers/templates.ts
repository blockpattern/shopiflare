// The two DSers CSV Upload templates, copied from the files the owner downloaded from DSers on 2026-12-10
// (packages/api/test/fixtures/dsers-import_products.xlsx and dsers-import_orders.xlsx). The header text is what DSers reads, so it is kept
// character for character, including the full-width brackets in the product template. A test compares these lists with the fixtures.
// DSers help pages (help.dsers.com "Use CSV Upload", "Place CSV orders", "Import products via CSV", read 2026-12-10) are the source for
// the rules below; anything they do not state is marked VERIFY and is checked by importing a real file and reading DSers' error report.

export const PRODUCT_HEADERS = ["product_id", "SKU（your product SKU）", "Supplier_url（Optional）", "SKU（Supplier SKU）（Optional）"] as const;

export const ORDER_HEADERS = [
  "Order_number",
  "Date",
  "Country(Short Name of Country)",
  "Product_id",
  "Sku",
  "Product_count",
  "Order_memo",
  "Contact_person",
  "Mobile_no",
  "Email(Optional)",
  "Address",
  "Address2",
  "Province",
  "City",
  "ZIP",
  "RUT(Chile; Optional)",
  "Personal Clearance ID(Korea, Oman; Optional)",
  "Passport/Alien registration Card Number(Korea, Oman; Optional)",
  "CPF(Brazil; Optional)",
  "Turkish ID Number(Turkey; Optional)",
  "Passport Number(Turkey; Optional)",
  "RUC(Peru; Optional)",
  "RFC/CURP(Mexico; Optional)",
  "Birthday(Brazil; Optional)example:DDMMYYYY",
] as const;

/** Index of each order column, so row builders do not rely on magic numbers. */
export const ORDER_COL = {
  orderNumber: 0, date: 1, country: 2, productId: 3, sku: 4, count: 5, memo: 6, contact: 7, mobile: 8, email: 9, address: 10, address2: 11,
  province: 12, city: 13, zip: 14,
} as const;

/** DSers help (Place CSV orders): Date, Country, Product id, SKU, Product count, Mobile no, Address, Address2, Province, City, Zip are required. */
export const ORDER_REQUIRED = ["date", "country", "productId", "sku", "count", "mobile", "address", "address2", "province", "city", "zip"] as const;

/** Address2 is listed as required by DSers but a customer often has none: this placeholder is sent instead. VERIFY it is accepted. */
export const ADDRESS2_FALLBACK = "-";

/** Rows per file we will build in one go (the API also caps ids per request at 90 because D1 allows 100 bound parameters). */
export const MAX_FILE_ROWS = 2000;

/** A stable signature of the four values sent for a variant, to notice later edits. Plain string compare; not security relevant. */
export function productRowSignature(v: { productId: string; sku: string; supplierUrl: string | null; supplierSku: string | null }): string {
  return [v.productId, v.sku, v.supplierUrl ?? "", v.supplierSku ?? ""].join("␟");
}
