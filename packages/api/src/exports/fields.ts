// The fields an export profile may reference. A profile maps a column header in the supplier's template to one of
// these names (or to a literal with the `const:` prefix), so when a supplier changes its template the profile
// changes in the admin and no code does. Rows are one per ORDER ITEM, with the order's fields repeated.
// VERIFY against the real DSers `import_orders` template whether it wants one row per item or per order.

export interface OrderRow {
  id: string;
  number: number;
  customer_email: string;
  customer_name: string;
  customer_phone: string | null;
  ship_line1: string;
  ship_line2: string | null;
  ship_city: string;
  ship_state: string | null;
  ship_postal_code: string;
  ship_country: string;
  currency: string;
}

export interface ItemRow {
  sku: string;
  supplier_sku: string | null;
  product_title: string;
  variant_title: string;
  quantity: number;
  unit_price_minor: number;
}

export interface FieldContext {
  order: OrderRow;
  item: ItemRow;
  orderPrefix: string;
}

export function countryName(code: string): string {
  try {
    // VERIFY Intl.DisplayNames is available (with English data) in the Workers runtime; falls back to the code.
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const RESOLVERS: Record<string, (c: FieldContext) => string> = {
  "order.number": (c) => `${c.orderPrefix}${c.order.number}`,
  "order.customer_name": (c) => c.order.customer_name,
  "order.customer_email": (c) => c.order.customer_email,
  "order.customer_phone": (c) => c.order.customer_phone ?? "",
  "order.ship_line1": (c) => c.order.ship_line1,
  "order.ship_line2": (c) => c.order.ship_line2 ?? "",
  "order.ship_city": (c) => c.order.ship_city,
  "order.ship_state": (c) => c.order.ship_state ?? "",
  "order.ship_postal_code": (c) => c.order.ship_postal_code,
  "order.ship_country_code": (c) => c.order.ship_country,
  "order.ship_country_name": (c) => countryName(c.order.ship_country),
  "order.currency": (c) => c.order.currency,
  "item.sku": (c) => c.item.sku,
  "item.supplier_sku": (c) => c.item.supplier_sku ?? "",
  "item.product_title": (c) => c.item.product_title,
  "item.variant_title": (c) => c.item.variant_title,
  "item.quantity": (c) => String(c.item.quantity),
  // Minor units as a plain integer. Money is never formatted through floats.
  "item.unit_price_minor": (c) => String(c.item.unit_price_minor),
};

export const KNOWN_FIELDS: readonly string[] = Object.keys(RESOLVERS);

export function isValidField(field: string): boolean {
  return field.startsWith("const:") || field in RESOLVERS;
}

export function resolveField(field: string, ctx: FieldContext): string {
  if (field.startsWith("const:")) return field.slice("const:".length);
  const fn = RESOLVERS[field];
  if (!fn) throw new Error(`unknown export field: ${field}`);
  return fn(ctx);
}
