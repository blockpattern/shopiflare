import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Admin, addGiftCard, addOrder, bootAdmin } from "./dom-harness.ts";
// @ts-expect-error plain JS module
import { validateSplitRefund } from "../public/js/screens/orders-model.js";

let a: Admin;
beforeAll(async () => {
  a = await bootAdmin({ setup: (db) => {
    addOrder(db);
    addGiftCard(db, "gft_test", "ord_1");
    // The order also paid 10.00 with another card, and nothing by card.
    db.raw.exec(`UPDATE orders SET gift_card_minor = 2400, total_minor = 0, stripe_payment_intent_id = NULL; INSERT INTO order_items (id, order_id, product_id, variant_id, sku, product_title, variant_title, quantity, unit_price_minor, requires_shipping, gift_card) VALUES ('i', 'ord_1', 'p', 'v', 'G', 'Gift card', '24', 1, 2400, 0, 1);
      INSERT INTO gift_cards (id, code, last4, currency, initial_minor, balance_minor, created_by) VALUES ('gft_paid', 'BBBBCCCCDDDDEEEE', 'EEEE', 'USD', 3000, 600, 'x');
      INSERT INTO gift_card_entries (id, card_id, kind, amount_minor, balance_minor, order_id, actor) VALUES ('e1', 'gft_paid', 'issued', 3000, 3000, NULL, 'x'), ('e2', 'gft_paid', 'used', -2400, 600, 'ord_1', 'stripe')`);
  } });
}, 30_000);
afterAll(() => a.dom.window.close());
const press = async (label: string, root = "body") => { a.$$(`${root} button`).filter((b) => b.textContent.trim() === label).at(-1).click(); await a.settle(); };
const type = (el: any, value: string) => { el.value = value; el.dispatchEvent(new a.dom.window.Event("input", { bubbles: true })); };
const control = (label: string, root = "body") => { const l = a.$$(`${root} .lb`).filter((x) => x.textContent.startsWith(label)).at(-1); return a.$(`#${l.getAttribute("for")}`); };
const row = (sql: string) => a.db.raw.prepare(sql).get() as any;

describe("gift cards in the admin", () => {
  it("finds a card by its whole code", async () => {
    await a.go("#/marketing/gift-cards");
    type(control("Gift card code"), "abcd efgh jkmn pqrs");
    await press("Find");
    expect(a.dom.window.location.hash).toBe("#/marketing/gift-cards/gft_test");
    expect(a.requests.join()).not.toMatch(/abcd|ABCD/);
  });
  it("makes a card and shows its code once", async () => {
    await a.go("#/marketing/gift-cards/new");
    await press("Make gift card");
    expect(a.$(".fld-err").textContent).toBe("Type an amount, like 25.00.");
    type(control("Amount"), "25");
    await press("Make gift card");
    const code = a.$("b.cc").textContent;
    expect(code).toMatch(/^([2-9A-HJKMNP-Z]{4}-){3}[2-9A-HJKMNP-Z]{4}$/);
    const made = row(`SELECT id FROM gift_cards WHERE code = '${code.replace(/-/g, "")}' AND balance_minor = 2500`);
    await a.go(`#/marketing/gift-cards/${made.id}`);
    expect(a.$("#app").textContent).not.toContain(code);
  });
  it("changes a balance with a reason, and switches a card off", async () => {
    await a.go("#/marketing/gift-cards/gft_paid");
    await press("Change the balance");
    await press("Use all of it: $6.00", ".modal");
    await press("Save", ".modal");
    expect(a.$(".modal .fld-err").textContent).toBe("Say why, in a few words.");
    type(control("Why", ".modal"), "Test");
    await press("Save", ".modal");
    expect(row("SELECT balance_minor AS b FROM gift_cards WHERE id = 'gft_paid'").b).toBe(0);
    await press("Switch off");
    await press("Switch off", ".modal");
    expect(row("SELECT active FROM gift_cards WHERE id = 'gft_paid'").active).toBe(0);
  });
  it("an order shows both kinds of cards; refunding it puts the money back on one and switches the other off", async () => {
    await a.go("#/orders/ord_1");
    const text = a.$("#app").textContent;
    for (const t of ["Paid with gift card", "−$24.00", "Ending EEEE", "Ending PQRS", "Sold for $50.00, $20.00 left"]) expect(text).toContain(t);
    expect(text).not.toContain("Nothing to download");
    await press("Refund");
    expect(a.$(".modal").textContent).toContain("This order sold a gift card with $20.00 left to spend.");
    expect(a.$(".modal input[type=checkbox]").checked).toBe(true);
    expect(a.$$(".modal .lb").map((l) => l.textContent).join()).not.toContain("Back to their card");
    await press("Refund", ".modal");
    expect(row("SELECT payment_status, gift_card_refunded_minor FROM orders")).toEqual({ payment_status: "refunded", gift_card_refunded_minor: 2400 });
    expect(row("SELECT active FROM gift_cards WHERE id = 'gft_test'").active).toBe(0);
    expect(row("SELECT balance_minor AS b FROM gift_cards WHERE id = 'gft_paid'").b).toBe(2400);
    expect(a.$(".modal")).toBeNull();
  });
  it("asks before a refund when money of the card may still be spent, and before filling a card that was never paid for", async () => {
    // Stripe cannot be reached, so the open checkout may have been paid for all we know.
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: any, init: any) => (String(url).startsWith("https://api.stripe.com") ? new Response("{}", { status: 500 }) : real(url, init))) as typeof fetch;
    a.db.raw.exec(`UPDATE gift_cards SET active = 1 WHERE id = 'gft_test'; UPDATE gift_cards SET order_id = 'ord_1' WHERE id = 'gft_paid';
      INSERT INTO gift_card_holds (id, card_id, checkout_id, stripe_session_id, currency, amount_minor, state, expires_at) VALUES ('h1', 'gft_test', 'c1', 'cs_test_open1234', 'USD', 1500, 'held', 1);
      DELETE FROM gift_card_entries WHERE kind = 'refund'; UPDATE orders SET gift_card_refunded_minor = 0, payment_status = 'disputed'`);
    await a.go("#/orders");
    await a.go("#/orders/ord_1");
    await press("Refund");
    expect(a.$(".modal").textContent).toContain("$15.00 of it is in a checkout that is open right now.");
    await press("Refund", ".modal");
    expect(a.$$(".modal").at(-1).textContent).toContain("we could not check a checkout that uses $15.00 of it");
    await press("Cancel", ".modal");
    expect(a.$(".modal .fld-err").textContent).toBe("Nothing was refunded. The gift card is off.");
    await press("Refund", ".modal");
    await press("Refund anyway", ".modal");
    expect(a.$$(".modal").at(-1).textContent).toContain("ending EEEE was bought with order");
    expect(row("SELECT gift_card_refunded_minor AS g FROM orders").g).toBe(0);
    await press("Put it back", ".modal");
    expect(row("SELECT gift_card_refunded_minor AS g FROM orders").g).toBe(2400);
    expect(a.$(".modal")).toBeNull();
    globalThis.fetch = real;
  });
  it("a product becomes a gift card with one switch", async () => {
    await a.go("#/products/prd_bottle");
    a.$("[data-at=gift-card]").click();
    await a.settle();
    expect(a.$(".pf").textContent).toContain("Each variant is an amount");
    await press("Save changes");
    expect(row("SELECT gift_card, requires_shipping FROM products WHERE id = 'prd_bottle'")).toEqual({ gift_card: 1, requires_shipping: 0 });
  });
  it("splits a refund only as far as each part goes", () => {
    expect(validateSplitRefund("10", "5.50", 1000, 550)).toEqual({ ok: true, card: 1000, gift: 550 });
    expect(validateSplitRefund("", "1", 1000, 550)).toEqual({ ok: true, card: 0, gift: 100 });
    for (const [c, g] of [["10.01", "0"], ["0", "5.51"], ["0", "0"], ["x", "1"], ["-1", "1"]]) expect(validateSplitRefund(c, g, 1000, 550).ok).toBe(false);
  });
});
