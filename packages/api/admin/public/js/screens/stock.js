// Pieces of the stock screens that several pages use: the history of a variant, the settings, and putting an order's items back.
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { dateTime } from "../lib/format.js";
import { button, checkbox, emptyState, errorBox, field, input, loadMore, modal, spinner, table, toast, toggle } from "../lib/ui.js";
import { formModal } from "./orders-ui.js";
import { countText, historyText, returnable, signed, whoText } from "./stock-logic.js";

const enc = encodeURIComponent;
/** GET /inventory?q=&show=all|counted|low|out&cursor=&limit= ; POST { items: [{ variantId, stockCount?, stockSeq?, add?, stockBackorder?, stockLowAt?, inStock? }] } -> { items: [{ variantId, status, stockCount, inStock, stockSeq }] } */
export const fetchInventory = (q) => api.get("/api/admin/inventory", q);
export const saveInventory = (items) => api.post("/api/admin/inventory", { items });
/** POST /orders/:id/restock { items?: [{ itemId, quantity }] } -> { returned }. Without items: everything that can still go back. */
export const restockOrder = (id, items) => api.post(`/api/admin/orders/${enc(id)}/restock`, items ? { items } : {});

export function historyModal(variantId, name) {
  const list = h("div", { "aria-live": "polite" }, spinner());
  const more = h("div");
  let rows = [];
  async function load(cursor) {
    try {
      const r = await api.get(`/api/admin/variants/${enc(variantId)}/stock-history`, { cursor, limit: 30 });
      rows = rows.concat(r.items);
      clear(list).append(table([
        { label: "When", render: (x) => dateTime(x.at) },
        { label: "What", render: (x) => (x.order ? h("span", null, historyText(x), " · ", h("a", { href: `#/orders/${enc(x.order.id)}`, onclick: () => m.close() }, `Order ${x.order.number}`)) : historyText(x)) },
        { label: "Change", align: "right", render: (x) => h("span", { class: "num" }, signed(x.change)) },
        { label: "Left", align: "right", render: (x) => h("b", { class: "num" }, x.countAfter === null ? "–" : countText(x.countAfter), x.countAfter < 0 && h("small", { class: "mu" }, `, ${-x.countAfter} owed`)) },
        { label: "Who", render: (x) => whoText(x.actor) },
      ], rows, { empty: emptyState("No changes yet", "Sales and changes to the count show here.") }));
      clear(more).append(loadMore(Boolean(r.nextCursor), () => load(r.nextCursor)) || "");
    } catch (err) { clear(list).append(errorBox(err, () => load(cursor))); }
  }
  const m = modal({ title: `Stock history: ${name}`, class: "wide", body: h("div", null, list, more), actions: [button("Close", { onClick: () => m.close() })] });
  load();
}

/** Owner only. `onSaved(settings)`. */
export function stockSettingsModal(settings, onSaved) {
  let show = settings.showLeft;
  const lowAt = input({ type: "number", value: settings.lowAt, min: 0, max: 1000, inputmode: "numeric" });
  const leftAt = input({ type: "number", value: settings.showLeftAt, min: 1, max: 20, inputmode: "numeric" });
  const leftField = field("Show it from", leftAt, { hint: "1 to 20. The number is always the real one." });
  leftField.hidden = !show;
  formModal({
    title: "Stock settings", submitLabel: "Save",
    body: [
      field("Running low from", lowAt, { hint: "Home and Inventory show variants with this many or fewer. A variant can have its own number." }),
      h("div", { class: "fld" }, toggle(show, (on) => { show = on; leftField.hidden = !on; }, "Tell shoppers when few are left"), h("p", { class: "hint mu" }, "Product pages then say \u201cOnly 3 left\u201d.")),
      leftField],
    onSubmit: async () => {
      const whole = (el, min, max, name) => { const n = Number(el.value); if (el.value.trim() === "" || !Number.isInteger(n) || n < min || n > max) throw new Error(`${name}: a whole number from ${min} to ${max}.`); return n; };
      const body = { lowAt: whole(lowAt, 0, 1000, "Running low from"), showLeft: show, showLeftAt: show ? whole(leftAt, 1, 20, "Show it from") : settings.showLeftAt };
      const r = await api.put("/api/admin/settings/stock", body);
      toast("Stock settings saved");
      onSaved(r.settings);
    },
  });
}

/** The question in the cancel and refund dialogs. Null when nothing of the order is counted. */
export function restockChoice(items, on) {
  const back = returnable(items);
  if (!back.length) return null;
  let checked = on;
  let touched = false;
  const el = checkbox(on, (v) => { checked = v; touched = true; }, "Put the items back in stock");
  return {
    el: h("div", { class: "fld" }, el, h("p", { class: "hint mu" }, back.map((b) => `${b.open} \u00d7 ${b.title}`).join(", "))),
    get on() { return checked; },
    /** A new suggestion, unless the person already chose. */
    suggest(v) { if (!touched) { checked = v; el.querySelector("input").checked = v; } },
  };
}

/** Some or all of an order's items back, by number (a parcel that came back). */
export function restockModal(orderId, items, onDone) {
  const back = returnable(items);
  const inputs = back.map((b) => input({ type: "number", value: b.open, min: 0, max: b.open, inputmode: "numeric" }));
  formModal({
    title: "Put back in stock", submitLabel: "Put back",
    body: back.map((b, i) => field(b.title, inputs[i], { hint: `Up to ${b.open}` })),
    onSubmit: async () => {
      const lines = back.map((b, i) => ({ itemId: b.id, quantity: Number(inputs[i].value || 0), open: b.open }));
      if (lines.some((l) => !Number.isInteger(l.quantity) || l.quantity < 0 || l.quantity > l.open)) throw new Error("Give whole numbers, no more than were sold.");
      const some = lines.filter((l) => l.quantity > 0).map(({ itemId, quantity }) => ({ itemId, quantity }));
      if (!some.length) throw new Error("Nothing to put back.");
      await restockOrder(orderId, some);
      toast("Back in stock");
      await onDone();
    },
  });
}
