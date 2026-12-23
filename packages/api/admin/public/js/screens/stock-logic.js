// Stock counts, the part without a DOM: what somebody typed, what a row says, and what is sent. Server: packages/api/src/services/stock.ts.

export const MAX_STOCK = 1_000_000;

/** A count as people see it: never below zero. Empty = not counted. */
export const countText = (n) => (n === null || n === undefined ? "" : String(Math.max(0, n)));

/** "12" sets, "+5" and "-2" change what is there, "" stops counting. -> { value: number | null } or { error }. */
export function parseCount(text, now = null) {
  const t = String(text ?? "").trim().replace(/\u2212/g, "-");
  if (t === "") return { value: null };
  const m = /^([+-]?)(\d{1,7})$/.exec(t);
  if (!m) return { error: "Type a whole number." };
  const n = Number(m[2]);
  const value = m[1] === "+" ? (now ?? 0) + n : m[1] === "-" ? (now ?? 0) - n : n;
  if (value < 0) return { error: "There are not that many to take off." };
  return value > MAX_STOCK ? { error: "That is more than can be counted." } : { value };
}

/** [words, badge tone] for a variant: { inStock, stockCount, stockBackorder, stockLowAt }. */
export function stockState(v, lowAt) {
  if (v.stockCount === null) return v.inStock ? ["In stock", ""] : ["Sold out", "r"];
  if (v.stockCount <= 0) return v.stockBackorder ? ["On back order", "y"] : ["Sold out", "r"];
  return v.stockCount <= (v.stockLowAt ?? lowAt) ? ["Low", "y"] : ["In stock", "g"];
}

/** What a count below zero means, or "". */
export const owedText = (v) => (v.stockCount !== null && v.stockCount < 0 ? `${-v.stockCount} ${v.stockBackorder ? "on back order" : "sold too many"}` : "");

const FIELDS = ["stockCount", "stockBackorder", "stockLowAt", "inStock"];
/** The change to send for a row, or null. `stockSeq` goes with a count, so a sale made meanwhile is not lost. */
export function stockPatch(draft, base) {
  const out = {};
  for (const k of FIELDS) if (draft[k] !== base[k]) out[k] = draft[k];
  if (typeof draft.stockCount === "number") delete out.inStock; // the count decides
  if (!Object.keys(out).length) return null;
  return "stockCount" in out ? { ...out, stockSeq: base.stockSeq } : out;
}

const REASONS = { sale: "Sold", returned: "Back in stock", correction: "Changed by hand", import: "Imported" };
export function historyText(x) {
  if (x.countAfter === null) return "Stopped counting";
  if (x.reason === "sale" && !["stripe", "system"].includes(x.actor)) return "Order opened again";
  return REASONS[x.reason] || x.reason;
}
export const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `\u2212${-n}` : "0");
/** Payment events have no person behind them. */
export const whoText = (actor) => (actor === "stripe" ? "Customer" : actor);

/** What an order can still give back: [{ id, title, open }]. */
export const returnable = (items) => items.map((i) => ({ id: i.id, title: i.variantTitle && i.variantTitle !== "Default" ? `${i.productTitle} (${i.variantTitle})` : i.productTitle, open: (i.stockTaken || 0) - (i.stockReturned || 0) })).filter((i) => i.open > 0);
/** Ticked for the owner: the items are still here. Once sent they may never come back, and a part refund often has nothing to do with an item. */
export const restockByDefault = (order, wholeRefund = true) => wholeRefund && !["shipped", "delivered"].includes(order.fulfillmentStatus);
