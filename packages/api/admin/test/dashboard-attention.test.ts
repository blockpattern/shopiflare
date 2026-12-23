import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module shared with the browser
import * as D from "../public/js/screens/dashboard-model.js";

const api = (...a: Array<[string, number]>) => a.map(([key, count]) => ({ key, label: key, count, area: "orders" }));
const keys = (rows: Array<{ key: string }>) => rows.map((r) => r.key);

describe("normalizeDsers", () => {
  it("is null when the API does not send the block", () => {
    expect(D.normalizeDsers(undefined)).toBeNull();
    expect(D.normalizeDashboard({}).dsers).toBeNull();
  });
  it("reads the four numbers and zero-fills bad values", () => {
    expect(D.normalizeDsers({ variantsToSend: 3, ordersToSend: "2", ordersAwaitingOrder: null })).toEqual({ variantsToSend: 3, ordersToSend: 2, ordersAwaitingOrder: 0, productsNeedingAttention: 0 });
  });
});

describe("attentionItems", () => {
  const base = (dsers: unknown, att = api(["orders_to_fulfil", 4], ["orders_need_review", 1], ["inbox_new", 2])) => D.normalizeDashboard({ attention: att, dsers });

  it("is exactly the API list when there is no dsers block", () => {
    expect(keys(D.attentionItems(base(undefined)))).toEqual(["orders_to_fulfil", "orders_need_review", "inbox_new"]);
  });

  it("shows the DSers rows, hides zero ones, and replaces 'Orders to fulfil' with 'Orders to send to DSers'", () => {
    const rows = D.attentionItems(base({ variantsToSend: 5, ordersToSend: 3, ordersAwaitingOrder: 0, productsNeedingAttention: 2 }));
    expect(keys(rows)).toEqual(["dsers_orders_to_send", "orders_need_review", "dsers_variants_to_send", "dsers_products_attention", "inbox_new"]);
    const byKey = Object.fromEntries(rows.map((r: { key: string }) => [r.key, r]));
    expect(byKey.dsers_orders_to_send).toMatchObject({ count: 3, label: "Orders to send to your supplier" });
    expect(D.attentionHref(byKey.dsers_orders_to_send)).toBe("#/orders/fulfilment");
    expect(D.attentionHref(byKey.dsers_variants_to_send)).toBe("#/products/suppliers/links?part=products");
    expect(D.attentionHref(byKey.dsers_products_attention)).toBe("#/products?dsers=attention");
  });

  it("leaves the supplier rows out of a store that has no such supplier: they would never go away", () => {
    expect(keys(D.attentionItems(base({ supplierName: null, variantsToSend: 5, ordersToSend: 3, ordersAwaitingOrder: 0, productsNeedingAttention: 2 })))).toEqual(["orders_to_fulfil", "orders_need_review", "inbox_new"]);
    expect(keys(D.attentionItems(base({ supplierName: "A supplier", variantsToSend: 5 })))).toContain("dsers_variants_to_send");
  });
  it("lists orders waiting to be ordered after the order rows", () => {
    const rows = D.attentionItems(base({ variantsToSend: 0, ordersToSend: 2, ordersAwaitingOrder: 6, productsNeedingAttention: 0 }));
    expect(keys(rows)).toEqual(["dsers_orders_to_send", "orders_need_review", "dsers_orders_waiting", "inbox_new"]);
    expect(rows[2].label).toBe("Orders sent to your supplier, waiting to be ordered");
  });

  it("keeps 'Orders to fulfil' (and its link) when nothing is ready to send, e.g. all unfulfilled orders are held for review", () => {
    const rows = D.attentionItems(base({ variantsToSend: 0, ordersToSend: 0, ordersAwaitingOrder: 0, productsNeedingAttention: 0 }));
    expect(keys(rows)).toEqual(["orders_to_fulfil", "orders_need_review", "inbox_new"]);
    expect(D.attentionHref(rows[0])).toBe("#/orders/fulfilment");
  });

  it("shows nothing extra when every DSers number is zero and the API list is empty", () => {
    expect(D.attentionItems(base({ variantsToSend: 0, ordersToSend: 0, ordersAwaitingOrder: 0, productsNeedingAttention: 0 }, []))).toEqual([]);
  });
});
