// Marketing > Discounts: the list with what each code did, and one page per code. Staff can look; only the owner changes a code.
// Server: docs/api-admin-operations.md ("Discount codes").
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { date, dateTime, plural } from "../lib/format.js";
import { navigate, route } from "../lib/router.js";
import { currencySymbol, isOwner, state } from "../lib/state.js";
import { badge, button, checkbox, codeChip, confirmDialog, copyButton, debounce, emptyState, field, input, loadMore, table, toast, toggle } from "../lib/ui.js";
import { STATES, datesText, emptyDraft, offText, randomCode, readDraft, takenOffText, toDraft, usesText } from "./discounts-model.js";
import { headerActions, notice, problemsBox, setDirtyCheck, setProblems } from "./ops-kit.js";
import { moneyOf } from "./orders-ui.js";
import { productPicker } from "./product-picker.js";

const URL = "/api/admin/discounts";
const enc = encodeURIComponent;
const day = (d) => date(`${d} 12:00:00`);

// ============================================================================================ list
route("/marketing/discounts", async (ctx) => {
  const owner = isOwner();
  if (owner) ctx.setActions([button("Add discount", { primary: true, icon: "plus", onClick: () => navigate("/marketing/discounts/new") })]);
  let items = [];
  let next = null;
  let q = "";
  const search = input({ type: "search", placeholder: "Search codes", ariaLabel: "Search codes", onInput: debounce((e) => { q = e.target.value.trim(); load(); }) });
  const bar = h("div", { class: "bar" }, search);
  const list = h("section", { class: "pn flush" });
  const more = h("div");
  const open = (d) => navigate(`/marketing/discounts/${enc(d.id)}`);
  const columns = [
    { label: "Code", render: (d) => h("a", { href: `#/marketing/discounts/${enc(d.id)}` }, h("b", null, d.code)) },
    { label: "What comes off", render: (d) => h("div", null, offText(d, currencySymbol), datesText(d, day) && h("small", { class: "mu", style: { display: "block" } }, datesText(d, day))) },
    { label: "Status", render: (d) => badge(...STATES[d.state]) },
    { label: "Uses", align: "right", render: (d) => h("span", { class: "num" }, usesText(d)) },
    { label: "Taken off", align: "right", render: (d) => h("span", { class: "num" }, takenOffText(d, currencySymbol)) },
  ];
  function draw() {
    bar.hidden = !items.length && !q;
    clear(list).append(table(columns, items, { onRowClick: open, empty: q ? emptyState("No codes found", "Try the start of the code.") : emptyState("No discount codes yet", "Shoppers type a code at the checkout, and the discount comes off.", owner && button("Add discount", { primary: true, icon: "plus", onClick: () => navigate("/marketing/discounts/new") })) }));
    clear(more).append(loadMore(next !== null, () => load(true)) || "");
  }
  async function load(add = false) {
    const mine = q;
    const r = await api.get(URL, { q, cursor: add ? next : undefined });
    if (mine !== q) return;
    items = add ? [...items, ...r.discounts] : r.discounts;
    next = r.nextCursor;
    draw();
  }
  await load();
  return h("div", { class: "c-root" }, h("p", { class: "mu pg-sub" }, "Codes that shoppers type at the checkout."), bar, list, more);
});

// ============================================================================================ one code
route("/marketing/discounts/new", (ctx) => editor(ctx, null));
route("/marketing/discounts/:id", (ctx) => editor(ctx, ctx.params.id));

async function editor(ctx, id) {
  const owner = isOwner();
  const currencies = state.store.currencies.map((c) => c.currency);
  const [loaded, cats] = await Promise.all([id ? api.get(`${URL}/${enc(id)}`) : null, api.get("/api/admin/collections", { limit: 100 })]);
  const kept = loaded ? [...new Set([...currencies, ...Object.keys(loaded.discount.amounts), ...Object.keys(loaded.discount.minimums)])] : currencies;
  const d = loaded ? toDraft(loaded.discount, loaded.products, kept) : emptyDraft(kept);
  const saved = JSON.stringify(d);
  const used = loaded ? loaded.discount.uses > 0 : false;
  const box = problemsBox([]);
  let tried = false;

  const bar = owner ? headerActions(ctx.setActions, { primaryLabel: id ? "Save" : "Create discount", onSave: save, onDiscard: () => { setDirtyCheck(null); if (id) location.reload(); else navigate("/marketing/discounts"); } }) : null;
  const dirty = () => JSON.stringify(d) !== saved;
  function touch() {
    if (tried) setProblems(box, readDraft(d).problems);
    if (bar) bar.update(dirty(), false);
    setDirtyCheck(owner && dirty);
  }
  async function save() {
    const { problems, body } = readDraft(d);
    tried = true;
    setProblems(box, problems);
    if (problems.length) { box.scrollIntoView({ block: "center" }); return; }
    try {
      const r = id ? await api.patch(`${URL}/${enc(id)}`, body) : await api.post(URL, body);
      setDirtyCheck(null);
      toast(id ? "Saved" : "Discount created");
      navigate(`/marketing/discounts/${enc(r.discount.id)}`);
    } catch (err) {
      const texts = { code_taken: "There is already a discount with that code.", code_in_use: "Orders were made with this code, so it keeps its name. Make a new discount instead." };
      throw new Error(texts[err.code] || err.issues[0] || err.message);
    }
  }

  // ---- fields
  const code = input({ value: d.code, maxlength: 40, disabled: !owner || used, onInput: (e) => { d.code = e.target.value; touch(); } });
  code.style.textTransform = "uppercase";
  const codeField = field("Code", code, { required: true, hint: used ? "Orders were made with this code, so it keeps its name." : "Capital and small letters are the same to shoppers." });
  if (owner && !used) codeField.append(h("div", { class: "row", style: { marginTop: "8px" } }, button("Make one up", { small: true, onClick: () => { code.value = d.code = randomCode(); touch(); } })));

  const money = (key, label, hint) => h("div", { class: "fld", role: "group", "aria-label": label }, h("span", { class: "lb" }, label),
    h("div", { class: "grid2" }, Object.keys(d[key]).map((c) => field(c, input({ value: d[key][c], inputmode: "decimal", placeholder: "0.00", ariaLabel: `${label}, ${c}`, disabled: !owner, onInput: (e) => { d[key][c] = e.target.value; touch(); } })))),
    h("p", { class: "hint mu" }, hint));
  /** One of two, as buttons. Draws what belongs to the choice below it. */
  const choice = (label, key, options, below) => {
    const host = h("div", { class: "pe-col" });
    const seg = h("div", { class: "seg", role: "group", "aria-label": label, style: { justifySelf: "start" } });
    const draw = () => {
      seg.replaceChildren(...options.map(([value, text]) => h("button", { type: "button", "aria-pressed": String(d[key] === value), disabled: !owner, onclick: (e) => { d[key] = value; const at = [...seg.children].indexOf(e.currentTarget); draw(); seg.children[at].focus(); touch(); } }, text)));
      clear(host).append(below() || "");
      host.hidden = !host.firstChild || host.textContent === "";
    };
    draw();
    return h("div", { class: "pe-col" }, h("div", { class: "fld" }, h("span", { class: "lb" }, label), seg), host);
  };
  const percent = field("Percentage", input({ value: d.percent, inputmode: "decimal", disabled: !owner, onInput: (e) => { d.percent = e.target.value; touch(); } }), { required: true, hint: "For example 10, or 12.5." });
  const amounts = money("amounts", "Amount off", "The code does not work in a currency you leave empty.");
  const products = productPicker("Products", d.products, touch, { disabled: !owner });
  const categories = h("div", { class: "fld", role: "group", "aria-label": "Categories" }, h("span", { class: "lb" }, "Categories"), (cats.items || []).length
    ? h("div", { class: "pe-col", style: { gap: "10px" } }, cats.items.map((c) => { const k = checkbox(d.collectionIds.includes(c.id), (on) => { d.collectionIds = on ? [...d.collectionIds, c.id] : d.collectionIds.filter((x) => x !== c.id); touch(); }, c.title); k.firstChild.disabled = !owner; return k; }))
    : h("p", { class: "mu" }, "There are no categories yet."));
  const maxUses = input({ value: d.maxUses, inputmode: "numeric", ariaLabel: "Number of uses", disabled: !owner, onInput: (e) => { d.maxUses = e.target.value; touch(); } });
  maxUses.hidden = !d.limited;
  const check = (on, fn, text) => { const c = checkbox(on, fn, text); c.firstChild.disabled = !owner; return c; };
  const dayIn = (key, label, hint) => field(label, input({ type: "date", value: d[key], disabled: !owner, onInput: (e) => { d[key] = e.target.value; touch(); } }), { hint });
  const onSwitch = toggle(d.active, (v) => { d.active = v; touch(); }, "Shoppers can use this code");
  onSwitch.disabled = !owner;

  const form = h("div", { class: "pe-col" },
    box,
    h("section", { class: "pn", "aria-labelledby": "dc-1" }, h("h2", { class: "ph2", id: "dc-1" }, "Discount"), codeField,
      choice("What comes off", "kind", [["percent", "Percentage"], ["amount", "Amount"]], () => (d.kind === "percent" ? percent : amounts))),
    h("section", { class: "pn", "aria-labelledby": "dc-2" }, h("h2", { class: "ph2", id: "dc-2" }, "What it is for"),
      choice("Items", "scope", [["all", "The whole order"], ["chosen", "Chosen items"]], () => (d.scope === "chosen" ? h("div", { class: "pe-col" }, products, categories) : null)),
      money("minimums", "Minimum spend", "Optional. The items in the cart must come to this much, before the discount.")),
    h("section", { class: "pn", "aria-labelledby": "dc-3" }, h("h2", { class: "ph2", id: "dc-3" }, "Limits"),
      h("div", { class: "grid2" }, dayIn("startsOn", "First day", "Empty: works right away."), dayIn("endsOn", "Last day", "Empty: no end. The whole day counts.")),
      h("div", { class: "fld" }, check(d.limited, (v) => { d.limited = v; maxUses.hidden = !v; touch(); }, "Limit how often it can be used"), maxUses),
      h("div", { class: "fld", "data-at": "once-per-customer" }, check(d.oncePerCustomer, (v) => { d.oncePerCustomer = v; touch(); }, "Once per customer"),
        h("p", { class: "hint mu" }, "We only learn a guest's email when they pay. If they used the code before, the order still goes through and is held for you to review."))));

  const side = h("div", { class: "pe-col" }, h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Status"), onSwitch, loaded && h("div", { class: "row" }, badge(...STATES[loaded.discount.state]), h("span", { class: "cp-row" }, codeChip(loaded.discount.code), copyButton(loaded.discount.code, "Copy code")))));
  if (loaded) {
    const v = loaded.discount;
    side.append(h("section", { class: "pn" }, h("h2", { class: "ph2" }, "So far"),
      h("dl", { class: "kv", style: { gridTemplateColumns: "120px 1fr" } }, h("dt", null, "Uses"), h("dd", { class: "num" }, usesText(v)), h("dt", null, "Taken off"), h("dd", { class: "num" }, takenOffText(v, currencySymbol)),
        v.held > 0 && [h("dt", null, "Paying now"), h("dd", { class: "num" }, plural(v.held, "shopper"))]),
      loaded.orders.length > 0 && h("ul", { class: "notes", "aria-label": "Orders with this code" }, loaded.orders.map((o) => h("li", null, h("a", { href: `#/orders/${enc(o.id)}` }, o.reference), " ", h("span", { class: "num" }, `−${moneyOf(o.amountMinor, o.currency)}`), h("small", { style: { display: "block" } }, dateTime(o.createdAt)))))));
    if (owner && !used) {
      side.append(h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Delete"), button("Delete discount", { danger: true, icon: "trash", onClick: async () => {
        if (!(await confirmDialog({ title: `Delete ${v.code}?`, message: "Nobody has used it. The code stops working right away.", confirmLabel: "Delete discount", danger: true }))) return;
        try { await api.del(`${URL}/${enc(id)}`); setDirtyCheck(null); toast("Discount deleted"); navigate("/marketing/discounts"); } catch (err) { toast(err.message, "error"); }
      } })));
    }
  }
  ctx.setTitle(loaded ? loaded.discount.code : "New discount");
  touch();
  return h("div", { class: "pe" }, !owner && notice("Only the store owner can change discounts.", "info"), h("div", { class: "split pe-split" }, form, side));
}
