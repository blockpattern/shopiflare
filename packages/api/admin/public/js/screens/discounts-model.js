// Pure helpers for Marketing > Discounts (no DOM, unit tested in admin/test/discounts.test.ts).
import { money, minorToInput, parseMoney } from "../lib/format.js";
import { bpToPercentText } from "./ops-logic.js";

export const STATES = { on: ["On", "g"], scheduled: ["Not started", "bl"], ended: ["Ended", ""], used_up: ["Used up", "y"], off: ["Off", ""] };

/** "12.5" -> 1250, "10%" -> 1000, or null. Whole numbers only. */
export function percentToBp(text) {
  const m = /^\s*(\d{1,3})(?:[.,](\d{1,2}))?\s*%?\s*$/.exec(String(text));
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  return bp >= 1 && bp <= 10000 ? bp : null;
}
/** "10% off", "US$5.00 or A$8.00 off". */
export function offText(d, symbol) {
  if (d.kind === "percent") return `${bpToPercentText(d.percentBp || 0)}% off`;
  return `${Object.entries(d.amounts).map(([c, v]) => money(v, symbol(c))).join(" or ")} off`;
}
/** "3", "3 of 100". */
export const usesText = (d) => (d.maxUses === null ? String(d.uses) : `${d.uses} of ${d.maxUses}`);
export const takenOffText = (d, symbol) => d.takenOff.map((t) => money(t.amountMinor, symbol(t.currency))).join(" · ") || "–";
/** "1 Dec to 31 Dec", "From 1 Dec", "Until 31 Dec", or "". `day` formats a date. */
export function datesText(d, day) {
  if (d.startsOn && d.endsOn) return `${day(d.startsOn)} to ${day(d.endsOn)}`;
  return d.startsOn ? `From ${day(d.startsOn)}` : d.endsOn ? `Until ${day(d.endsOn)}` : "";
}

const texts = (amounts, currencies) => Object.fromEntries(currencies.map((c) => [c, amounts[c] ? minorToInput(amounts[c]) : ""]));
export const emptyDraft = (currencies) => ({ code: "", kind: "percent", percent: "10", amounts: texts({}, currencies), minimums: texts({}, currencies), scope: "all", products: [], collectionIds: [], startsOn: "", endsOn: "", limited: false, maxUses: "100", oncePerCustomer: false, active: true });
export const toDraft = (d, products, currencies) => ({
  code: d.code, kind: d.kind, percent: d.percentBp ? bpToPercentText(d.percentBp) : "10", amounts: texts(d.amounts, currencies), minimums: texts(d.minimums, currencies), scope: d.scope,
  products: d.productIds.map((id) => ({ id, title: (products.find((p) => p.id === id) || {}).title || "A product that was removed" })), collectionIds: d.collectionIds,
  startsOn: d.startsOn || "", endsOn: d.endsOn || "", limited: d.maxUses !== null, maxUses: d.maxUses === null ? "100" : String(d.maxUses), oncePerCustomer: d.oncePerCustomer, active: d.active,
});

function readAmounts(fields, what, problems) {
  const out = {};
  for (const [c, text] of Object.entries(fields)) {
    if (!text.trim()) continue;
    const v = parseMoney(text);
    if (!v) problems.push(`${what} in ${c}: type an amount like 5.00, or leave it empty.`);
    else out[c] = v;
  }
  return out;
}
/** What to send, and what is wrong with it. */
export function readDraft(d) {
  const problems = [];
  const code = d.code.trim().replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_-]{2,39}$/.test(code)) problems.push("Code: use 3 to 40 letters, numbers, - or _.");
  const percentBp = d.kind === "percent" ? percentToBp(d.percent) : null;
  if (d.kind === "percent" && percentBp === null) problems.push("Percentage: type a number from 0.01 to 100.");
  const amounts = d.kind === "amount" ? readAmounts(d.amounts, "Amount off", problems) : {};
  if (d.kind === "amount" && !Object.keys(amounts).length) problems.push("Amount off: type an amount for at least one currency.");
  const minimums = readAmounts(d.minimums, "Minimum spend", problems);
  if (d.scope === "chosen" && !d.products.length && !d.collectionIds.length) problems.push("Choose at least one product or category.");
  if (d.startsOn && d.endsOn && d.endsOn < d.startsOn) problems.push("The last day is before the first day.");
  const maxUses = d.limited ? (/^\d{1,7}$/.test(d.maxUses.trim()) ? Number(d.maxUses) : 0) : null;
  if (maxUses !== null && (maxUses < 1 || maxUses > 1000000)) problems.push("Number of uses: type a whole number, 1 or more.");
  return { problems, body: { code, kind: d.kind, percentBp, amounts, minimums, scope: d.scope, productIds: d.scope === "chosen" ? d.products.map((p) => p.id) : [], collectionIds: d.scope === "chosen" ? d.collectionIds : [], startsOn: d.startsOn || null, endsOn: d.endsOn || null, maxUses, oncePerCustomer: d.oncePerCustomer, active: d.active } };
}
/** A code that is easy to read out. */
export function randomCode(random = () => crypto.getRandomValues(new Uint32Array(1))[0]) {
  const letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 8 }, () => letters[random() % letters.length]).join("");
}
