import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { PAGE_LIMIT, recomputePrices } from "../src/services/pricing.ts";
import { ShimD1 } from "./d1-shim.ts";

interface PriceRow {
  variant_id: string;
  currency: string;
  amount_minor: number;
  mode: string;
}

describe("recomputePrices", () => {
  let db: ShimD1;
  let env: Env;

  const prices = (variantId: string): Record<string, number> =>
    Object.fromEntries(
      (db.raw.prepare("SELECT currency, amount_minor FROM variant_prices WHERE variant_id = ?").all(variantId) as unknown as PriceRow[]).map(
        (r) => [r.currency, r.amount_minor],
      ),
    );
  const contentVersion = (): number =>
    (db.raw.prepare("SELECT content_version AS v FROM brands WHERE id = 1").get() as { v: number }).v;

  beforeEach(() => {
    db = new ShimD1();
    env = { DB: db as unknown as D1Database };
    // These tests are about the service, not the example shop seed numbers, so set up a known state: all four
    // currencies enabled at simple rates, no pinned AUD prices, and the original USD base prices.
    db.raw.exec(`
      UPDATE brand_currencies SET enabled = 1;
      UPDATE brand_currencies SET rate_micro = 1500000 WHERE currency = 'AUD';
      UPDATE brand_currencies SET rate_micro = 1700000 WHERE currency = 'NZD';
      UPDATE brand_currencies SET rate_micro = 800000 WHERE currency = 'GBP';
      DELETE FROM variant_prices;
      UPDATE product_variants SET base_price_usd_minor = 19999 WHERE id = 'var_go_max';
      UPDATE product_variants SET base_price_usd_minor = 24999 WHERE id = 'var_go_ultra';
      UPDATE product_variants SET base_price_usd_minor = 2599 WHERE id = 'var_go_max_case';
      INSERT INTO variant_prices (variant_id, brand_id, currency, amount_minor, mode) VALUES
        ('var_go_max', 1, 'USD', 19999, 'auto'), ('var_go_ultra', 1, 'USD', 24999, 'auto'), ('var_go_max_case', 1, 'USD', 2599, 'auto');
    `);
  });

  it("prices every seeded variant in every enabled currency (1.00 step, .99 ending)", async () => {
    const r = await recomputePrices(env, { actor: "test" });
    expect(r).toMatchObject({ processedVariants: 3, nextCursor: null, problems: [] });
    // Expected values worked out independently from the spec formula, not by calling the engine.
    expect(prices("var_go_max")).toEqual({ USD: 19999, AUD: 29999, NZD: 33999, GBP: 15999 });
    expect(prices("var_go_ultra")).toEqual({ USD: 24999, AUD: 37499, NZD: 42499, GBP: 19999 });
    expect(prices("var_go_max_case")).toEqual({ USD: 2599, AUD: 3899, NZD: 4499, GBP: 2099 });
  });

  it("never converts or rounds the base currency", async () => {
    db.raw.prepare("UPDATE product_variants SET base_price_usd_minor = 2501 WHERE id = 'var_go_max_case'").run();
    db.raw.prepare("UPDATE variant_prices SET amount_minor = 1 WHERE variant_id = 'var_go_max_case' AND currency = 'USD'").run();
    await recomputePrices(env, { actor: "test" });
    expect(prices("var_go_max_case").USD).toBe(2501);
  });

  it("is idempotent: a second run writes nothing, adds no history and does not bump content_version", async () => {
    await recomputePrices(env, { actor: "test" });
    const version = contentVersion();
    const history = db.count("price_history");
    const again = await recomputePrices(env, { actor: "test" });
    expect(again.pricesWritten).toBe(0);
    expect(again.pricesUnchanged).toBe(12);
    expect(db.count("price_history")).toBe(history);
    expect(contentVersion()).toBe(version);
  });

  it("records history (old and new), an audit row and a content_version bump when prices change", async () => {
    await recomputePrices(env, { actor: "test" });
    const version = contentVersion();
    db.raw.prepare("UPDATE brand_currencies SET rate_micro = 1600000 WHERE currency = 'AUD'").run();
    const r = await recomputePrices(env, { actor: "owner" });
    expect(r.pricesWritten).toBe(3);
    // 19999 * 1.6 = 31998.4 -> 31998; +1 = 31999; next 1.00 boundary 32000; minus 1 = 31999
    expect(prices("var_go_max").AUD).toBe(31999);
    const hist = db.raw
      .prepare("SELECT old_minor, new_minor, actor, brand_id FROM price_history WHERE variant_id = 'var_go_max' AND currency = 'AUD' AND actor = 'owner'")
      .all() as { old_minor: number; new_minor: number; actor: string; brand_id: number }[];
    expect(hist).toEqual([{ old_minor: 29999, new_minor: 31999, actor: "owner", brand_id: 1 }]);
    expect(contentVersion()).toBe(version + 1);
    const audit = db.raw.prepare("SELECT action, actor FROM audit_log WHERE actor = 'owner'").all();
    expect(audit).toEqual([{ action: "prices.recompute", actor: "owner" }]);
  });

  it("leaves manual prices alone even when the rate changes", async () => {
    await recomputePrices(env, { actor: "test" });
    db.raw.prepare("UPDATE variant_prices SET amount_minor = 31000, mode = 'manual' WHERE variant_id = 'var_go_max' AND currency = 'AUD'").run();
    db.raw.prepare("UPDATE brand_currencies SET rate_micro = 1700000 WHERE currency = 'AUD'").run();
    const r = await recomputePrices(env, { actor: "test" });
    expect(r.pricesSkippedManual).toBe(1);
    expect(prices("var_go_max").AUD).toBe(31000);
    expect(prices("var_go_ultra").AUD).not.toBe(37499); // the others did update
  });

  it("skips a currency with no usable rate, reports it, and still prices the rest", async () => {
    db.raw.prepare("UPDATE brand_currencies SET rate_micro = 0 WHERE currency = 'NZD'").run();
    const r = await recomputePrices(env, { actor: "test" });
    expect(r.problems).toHaveLength(3);
    expect(r.problems[0]).toMatch(/NZD: no usable exchange rate/);
    expect(prices("var_go_max")).toEqual({ USD: 19999, AUD: 29999, GBP: 15999 });
  });

  it("ignores disabled currencies", async () => {
    db.raw.prepare("UPDATE brand_currencies SET enabled = 0 WHERE currency = 'GBP'").run();
    await recomputePrices(env, { actor: "test" });
    expect(prices("var_go_max")).toEqual({ USD: 19999, AUD: 29999, NZD: 33999 });
  });

  it("pages through large catalogues with a cursor and covers every variant exactly once", async () => {
    const insert = db.raw.prepare(
      "INSERT INTO product_variants (id, brand_id, product_id, sku, title, base_price_usd_minor) VALUES (?, 1, 'prd_go_max', ?, 'Extra', 5000)",
    );
    for (let i = 0; i < 20; i++) insert.run(`var_x${i}`, `X-${String(i).padStart(2, "0")}`);

    let cursor: string | undefined;
    let total = 0;
    let pages = 0;
    do {
      const r = await recomputePrices(env, { actor: "test", cursor });
      expect(r.processedVariants).toBeLessThanOrEqual(PAGE_LIMIT);
      total += r.processedVariants;
      pages++;
      cursor = r.nextCursor ?? undefined;
    } while (cursor);
    expect(total).toBe(23);
    expect(pages).toBe(2);
    const priced = db.raw.prepare("SELECT COUNT(DISTINCT variant_id) AS n FROM variant_prices").get() as { n: number };
    expect(priced.n).toBe(23);
  });

  it("scopes everything to the configured brand", async () => {
    await recomputePrices(env, { actor: "test" });
    const other = db.raw.prepare("SELECT COUNT(*) AS n FROM variant_prices WHERE brand_id <> 1").get() as { n: number };
    expect(other.n).toBe(0);
    // A brand id with no rows prices nothing.
    const none = await recomputePrices({ ...env, BRAND_ID: "2" }, { actor: "test" });
    expect(none.processedVariants).toBe(0);
  });

  it("validates input", async () => {
    await expect(recomputePrices(env, {})).rejects.toThrow();
    await expect(recomputePrices(env, { actor: "  " })).rejects.toThrow();
    await expect(recomputePrices(env, { actor: "t", limit: PAGE_LIMIT + 1 })).rejects.toThrow();
  });
});
