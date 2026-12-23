// Draws the real admin in jsdom against the real Worker: every request the screens make goes through createWorker().fetch on an in-memory
// database filled with the demo store. So a test sees what an owner sees, not a mock's idea of it.
import { JSDOM } from "jsdom";
import { createWorker } from "../../src/index.ts";
import type { Env } from "../../src/index.ts";
import type { Theme } from "@shopiflare/shared";
import { bundledThemes } from "../../../themes/src/index.ts";
import { ShimD1 } from "../../test/d1-shim.ts";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Admin {
  dom: JSDOM;
  db: ShimD1;
  requests: string[];
  errors: string[];
  /** Opens an address and waits until its data has been drawn. */
  go(hash: string): Promise<void>;
  settle(): Promise<void>;
  $(sel: string): any;
  $$(sel: string): any[];
}

export async function bootAdmin(o: { hash?: string; role?: "owner" | "staff"; singleTheme?: boolean; setup?: (db: ShimD1) => void; fresh?: boolean; themes?: Theme[] } = {}): Promise<Admin> {
  const db = new ShimD1(new URL("../../../../demo/seed/", import.meta.url));
  // Tests bring their own orders; the sample store's one is for people.
  db.raw.exec("DELETE FROM order_events WHERE order_id = 'ord_demo'; DELETE FROM order_items WHERE order_id = 'ord_demo'; DELETE FROM orders WHERE id = 'ord_demo'");
  // The in-memory database has one connection: screens ask for several things at once, so batches take turns.
  const batch = db.batch.bind(db);
  let turn: Promise<unknown> = Promise.resolve();
  db.batch = (list) => { const next = turn.then(() => batch(list)); turn = next.catch(() => {}); return next; };
  const email = o.role === "staff" ? "staff@demo.local" : "owner@demo.local";
  if (o.role === "staff") db.raw.exec("INSERT INTO staff (brand_id, email, role) VALUES (1, 'staff@demo.local', 'staff')");
  if (!o.fresh) db.raw.exec("UPDATE brands SET onboarding_dismissed_at = datetime('now')");
  o.setup?.(db);
  const env = { DB: db, BRAND_ID: "1", ADMIN_HOSTNAME: "admin.test", ENVIRONMENT: "development", DEV_ADMIN_EMAIL: email, STRIPE_SECRET_KEY: "sk_test_placeholder" } as unknown as Env;
  const worker = createWorker(o.singleTheme ? { theme: bundledThemes[0]! } : { themes: o.themes ?? bundledThemes, defaultThemeId: (o.themes ?? bundledThemes)[0]!.id });

  const dom = new JSDOM(`<!doctype html><html lang="en"><body><div id="app"></div></body></html>`, { url: `https://admin.test/${o.hash ?? "#/"}`, pretendToBeVisual: true });
  const w = dom.window as any;
  const requests: string[] = [];
  const errors: string[] = [];
  let open = 0;
  const fetchImpl = async (path: string, init: any = {}) => {
    const url = new URL(path, "https://admin.test");
    requests.push(`${init.method ?? "GET"} ${url.pathname}${url.search}`);
    open++;
    try {
      return await worker.fetch!(new Request(url, { method: init.method, headers: init.headers, body: init.body }) as never, env, { waitUntil() {}, passThroughOnException() {} } as never);
    } finally { open--; }
  };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {};
  w.Element.prototype.scrollIntoView = function () { (w.__scrolled ||= []).push(this); };
  const keys = ["window", "document", "location", "history", "localStorage", "sessionStorage", "Node", "Element", "HTMLElement", "HTMLTableElement", "HTMLInputElement", "HTMLSelectElement", "HTMLTextAreaElement", "HTMLButtonElement", "MutationObserver", "CustomEvent", "Event", "KeyboardEvent", "MouseEvent", "DOMParser", "getComputedStyle", "requestAnimationFrame", "navigator"];
  for (const k of keys) Object.defineProperty(globalThis, k, { value: k === "window" ? w : typeof w[k] === "function" && !/^[A-Z]/.test(k) ? w[k].bind(w) : w[k], configurable: true, writable: true });
  (globalThis as any).fetch = fetchImpl;
  w.addEventListener("error", (e: any) => errors.push(String(e.message)));

  const settle = async () => {
    for (let quiet = 0, i = 0; quiet < 3 && i < 400; i++) { await sleep(8); quiet = open === 0 && !w.document.querySelector(".spin") ? quiet + 1 : 0; }
  };
  // @ts-expect-error plain JS module
  await import("../public/js/app.js");
  await settle();
  return {
    dom, db, requests, errors, settle,
    async go(hash) { w.location.hash = hash; await sleep(15); await settle(); },
    $: (s) => w.document.querySelector(s),
    $$: (s) => [...w.document.querySelectorAll(s)],
  };
}

/** One paid order, so order and customer pages have something to show. */
export function addOrder(db: ShimD1, id = "ord_1", number = 1001): void {
  db.raw.prepare(
    `INSERT INTO orders (id, brand_id, number, stripe_session_id, customer_email, customer_name, ship_line1, ship_city, ship_postal_code, ship_country, currency, subtotal_minor, total_minor, payment_status, fulfillment_status, stripe_payment_intent_id)
     VALUES (?, 1, ?, ?, 'kari@example.net', 'Kari Sample', '1 Test St', 'Testville', '2000', 'US', 'USD', 2400, 2400, 'paid', 'unfulfilled', 'pi_test')`,
  ).run(id, number, `cs_${id}`);
}

/** A gift card with 20.00 of 50.00 left; `soldBy` makes it one that an order bought. The code is ABCD-EFGH-JKMN-PQRS. */
export function addGiftCard(db: ShimD1, id = "gft_test", soldBy: string | null = null): void {
  db.raw.prepare("INSERT INTO gift_cards (id, code, last4, currency, initial_minor, balance_minor, order_id, created_by) VALUES (?, 'ABCDEFGHJKMNPQRS', 'PQRS', 'USD', 5000, 2000, ?, 'owner@demo.local')").run(id, soldBy);
  db.raw.prepare("INSERT INTO gift_card_entries (id, card_id, kind, amount_minor, balance_minor, order_id, actor) VALUES (?, ?, 'issued', 5000, 5000, ?, 'owner@demo.local'), (?, ?, 'adjust', -3000, 2000, NULL, 'owner@demo.local')").run(`${id}_1`, id, soldBy, `${id}_2`, id);
}
