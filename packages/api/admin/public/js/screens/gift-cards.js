// Marketing > Gift cards: what customers can still spend, making a card by hand, and one page per card with everything that happened to it.
// The whole code is shown once, to the owner who makes the card. Staff can look; only the owner changes anything.
// Server: docs/api-admin-operations.md ("Gift cards").
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { date, dateTime, parseMoney, plural } from "../lib/format.js";
import { navigate, route, setQuery } from "../lib/router.js";
import { isOwner, state } from "../lib/state.js";
import { badge, button, codeChip, confirmDialog, copyButton, debounce, emptyState, field, input, loadMore, select, statTile, table, textarea, toast } from "../lib/ui.js";
import { notice, setDirtyCheck } from "./ops-kit.js";
import { formModal, moneyOf } from "./orders-ui.js";

const URL = "/api/admin/gift-cards";
const enc = encodeURIComponent;
const href = (id) => `#/marketing/gift-cards/${enc(id)}`;
const status = (c) => (!c.active ? badge("Off", "") : c.balanceMinor === 0 ? badge("Empty", "y") : badge("On", "g"));
const KINDS = { issued: "Made", used: "Paid with", refund: "Refund put back", adjust: "Changed by hand", off: "Switched off", on: "Switched on", sent: "Sent by email" };
const signed = (minor, currency) => (minor === 0 ? "–" : `${minor > 0 ? "+" : "−"}${moneyOf(Math.abs(minor), currency)}`);
/** What came of an email, in words. */
const emailText = (e) => (e.status === "sent" ? "The email was sent." : e.status === "queued" ? "The email is waiting and will be tried again." : `The email was not sent${e.error ? `: ${e.error}` : "."}`);

// ============================================================================================ list
route("/marketing/gift-cards", async (ctx) => {
  const owner = isOwner();
  const add = () => button("Make a gift card", { primary: true, icon: "plus", onClick: () => navigate("/marketing/gift-cards/new") });
  if (owner) ctx.setActions([add()]);
  const filter = { q: "", state: ctx.query.get("state") || "" };
  let items = [];
  let next = null;
  const code = input({ placeholder: "ABCD-EFGH-JKMN-PQRS", maxlength: 40 });
  code.style.textTransform = "uppercase";
  const findErr = h("p", { class: "fld-err", role: "alert" });
  const find = h("section", { class: "pn" }, h("form", { onsubmit: async (e) => {
    e.preventDefault();
    findErr.textContent = "";
    try { navigate(`/marketing/gift-cards/${enc((await api.post(`${URL}/find`, { code: code.value })).id)}`); } catch (err) { findErr.textContent = err.status === 404 ? "There is no gift card with that code." : err.message; code.focus(); }
  } }, field("Gift card code", code, { hint: "For a customer who asks what is left on their card." }), findErr, h("div", { class: "row", style: { marginTop: "10px" } }, button("Find", { type: "submit" }))));
  const tiles = h("div", { class: "kpis k3" });
  const bar = h("div", { class: "bar" },
    input({ type: "search", placeholder: "Last 4 characters or email", ariaLabel: "Search by the last 4 characters or email", onInput: debounce((e) => { filter.q = e.target.value.trim(); load(); }) }),
    select([{ value: "", label: "All cards" }, { value: "usable", label: "With money on them" }, { value: "empty", label: "Empty" }, { value: "off", label: "Off" }], filter.state, (e) => { filter.state = e.target.value; setQuery({ state: filter.state }); load(); }, { ariaLabel: "Filter by status" }));
  const list = h("section", { class: "pn flush" });
  const more = h("div");
  const columns = [
    { label: "Card", render: (c) => h("a", { href: href(c.id) }, h("b", null, `Ending ${c.last4}`)) },
    { label: "From", render: (c) => (c.order ? h("a", { href: `#/orders/${enc(c.order.id)}` }, c.order.reference || "An order") : "Made by hand") },
    { label: "For", render: (c) => c.recipientEmail || h("span", { class: "mu" }, "–") },
    { label: "Status", render: status },
    { label: "Made", render: (c) => date(c.createdAt) },
    { label: "Left", align: "right", render: (c) => h("span", { class: "num" }, `${moneyOf(c.balanceMinor, c.currency)} of ${moneyOf(c.initialMinor, c.currency)}`) },
  ];
  async function load(addMore = false) {
    const mine = JSON.stringify(filter);
    const r = await api.get(URL, { ...filter, cursor: addMore ? next : undefined });
    if (mine !== JSON.stringify(filter)) return;
    items = addMore ? [...items, ...r.cards] : r.cards;
    next = r.nextCursor;
    clear(tiles).append(...r.outstanding.map((o) => statTile({ label: `Still to be spent (${o.currency})`, value: moneyOf(o.balanceMinor, o.currency), hint: `on ${plural(o.cards, "card")}` })));
    tiles.hidden = !r.outstanding.length;
    const none = !items.length && !filter.q && !filter.state;
    bar.hidden = none;
    find.hidden = none;
    clear(list).append(table(columns, items, { onRowClick: (c) => navigate(href(c.id).slice(1)), empty: none ? emptyState("No gift cards yet", "Make one by hand, or sell them: add a product and switch on \u201cThis is a gift card\u201d.", owner && add()) : emptyState("No cards found") }));
    clear(more).append(loadMore(next !== null, () => load(true)) || "");
  }
  await load();
  return h("div", { class: "c-root" }, h("p", { class: "mu pg-sub" }, "Customers type the code at the checkout to pay with it."), tiles, find, bar, list, more);
});

// ============================================================================================ a new card
route("/marketing/gift-cards/new", (ctx) => {
  if (!isOwner()) return h("div", null, notice("Only the store owner can make gift cards.", "info"));
  const d = { amount: "", currency: state.store.defaultCurrency || state.store.currencies[0].currency, email: "", message: "", reason: "" };
  const set = (key) => (e) => { d[key] = e.target.value; setDirtyCheck(() => Boolean(d.amount || d.email || d.message || d.reason)); };
  const err = h("p", { class: "fld-err", role: "alert" });
  const root = h("div", { class: "pe" });
  const make = button("Make gift card", { primary: true, type: "submit" });
  const form = h("form", { class: "pn", novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = "";
    const amountMinor = parseMoney(d.amount);
    if (!amountMinor) { err.textContent = "Type an amount, like 25.00."; return; }
    make.disabled = true;
    try {
      const r = await api.post(URL, { currency: d.currency, amountMinor, recipientEmail: d.email.trim() || null, message: d.message.trim() || null, reason: d.reason.trim() || null });
      setDirtyCheck(null);
      done(r);
    } catch (ex) { err.textContent = ex.code === "email_not_configured" ? "Email is not set up in this store. Leave the email empty and pass the code on yourself." : (ex.issues[0] || ex.message).replace(/^recipientEmail: .*/, "That email address does not look right."); } finally { make.disabled = false; }
  } },
  h("div", { class: "grid2" }, field("Amount", input({ inputmode: "decimal", placeholder: "25.00", onInput: set("amount") }), { required: true }),
    field("Currency", select(state.store.currencies.map((c) => ({ value: c.currency, label: c.currency })), d.currency, set("currency")), { hint: "The card only works for prices in this currency." })),
  field("Send to", input({ type: "email", placeholder: "name@example.com", onInput: set("email") }), { hint: "Optional. They get the code by email. Without it, you see the code once and pass it on." }),
  field("Message", textarea({ rows: 3, maxlength: 500, onInput: set("message") }), { hint: "Optional. Goes at the top of the email." }),
  field("Why", input({ maxlength: 300, placeholder: "For example: sorry for the late parcel", onInput: set("reason") }), { hint: "Optional. Only you and your staff see this." }),
  err, h("div", { class: "row" }, make));
  function done(r) {
    ctx.setTitle("Gift card made");
    const box = h("section", { class: "pn", tabindex: "-1" }, h("h2", { class: "ph2" }, `A gift card of ${moneyOf(r.card.initialMinor, r.card.currency)}`),
      h("p", { class: "cp-row" }, h("b", { class: "cc", style: { fontSize: "18px" } }, r.code), copyButton(r.code, "Copy the code")),
      h("div", { class: "callout warn" }, icon("alert", 16), h("span", null, "Copy the code now if you need it. It is not shown here again.")),
      r.email && h("p", null, emailText(r.email)),
      h("div", { class: "row" }, h("a", { class: "b", href: href(r.card.id) }, "Open the card"), h("a", { class: "b", href: "#/marketing/gift-cards" }, "All gift cards")));
    clear(root).append(box);
    box.focus();
  }
  root.append(form);
  return root;
});

// ============================================================================================ one card
route("/marketing/gift-cards/:id", async (ctx) => {
  const id = ctx.params.id;
  const owner = isOwner();
  const root = h("div", { class: "pe" });
  let { card, entries } = await api.get(`${URL}/${enc(id)}`);
  const update = (r) => { card = r.card; entries = r.entries; draw(); };
  const free = () => Math.max(0, card.balanceMinor - card.heldMinor);

  function change() {
    let way = "add";
    const amount = input({ inputmode: "decimal", placeholder: "0.00" });
    const why = input({ maxlength: 300 });
    const seg = h("div", { class: "seg", role: "group", "aria-label": "What to do", style: { justifySelf: "start" } });
    const drawSeg = () => seg.replaceChildren(...[["add", "Put money on"], ["take", "Take money off"]].map(([v, t], i) => h("button", { type: "button", "aria-pressed": String(way === v), onclick: () => { way = v; drawSeg(); seg.children[i].focus(); } }, t)));
    drawSeg();
    formModal({
      title: "Change the balance", submitLabel: "Save",
      body: [h("p", { class: "mu" }, `There is ${moneyOf(card.balanceMinor, card.currency)} on this card${card.heldMinor > 0 ? `, of which ${moneyOf(card.heldMinor, card.currency)} is in a checkout that is open now` : ""}.`), seg,
        field(`Amount (${card.currency})`, amount, { required: true }),
        free() > 0 && h("div", null, button(`Use all of it: ${moneyOf(free(), card.currency)}`, { small: true, onClick: () => { way = "take"; drawSeg(); amount.value = `${Math.floor(free() / 100)}.${String(free() % 100).padStart(2, "0")}`; } })),
        field("Why", why, { required: true, hint: "Kept with the card." })],
      onSubmit: async () => {
        const minor = parseMoney(amount.value);
        if (!minor) throw new Error("Type an amount, like 25.00.");
        if (why.value.trim().length < 3) throw new Error("Say why, in a few words.");
        update(await api.post(`${URL}/${enc(id)}/adjust`, { amountMinor: way === "add" ? minor : -minor, reason: why.value.trim() }));
        toast("Balance changed");
      },
    });
  }
  function sendIt() {
    const to = input({ type: "email", value: card.recipientEmail || "" });
    formModal({
      title: "Send the code", submitLabel: "Send",
      body: [h("p", { class: "mu" }, "Whoever gets this email can spend what is on the card."), field("Email", to, { required: true })],
      onSubmit: async () => {
        let r;
        try { r = await api.post(`${URL}/${enc(id)}/send`, { email: to.value.trim() }); } catch (err) { throw new Error(err.code === "email_not_configured" ? "Email is not set up in this store." : err.code === "invalid_input" ? "That email address does not look right." : err.message); }
        update(r);
        toast(emailText(r.email), r.email.status === "sent" ? "ok" : "error");
      },
    });
  }
  async function flip() {
    if (card.active && !(await confirmDialog({ title: `Switch off the card ending ${card.last4}?`, message: `Nobody can pay with it until you switch it on again. The ${moneyOf(card.balanceMinor, card.currency)} stays on it.${card.heldMinor > 0 ? " Somebody has it in an open checkout right now. That checkout will be closed." : ""}`, confirmLabel: "Switch off", danger: true }))) return;
    try {
      const r = await api.patch(`${URL}/${enc(id)}`, { active: !card.active });
      update(r);
      const open = r.stillOpen;
      if (open) toast(`Switched off, but ${moneyOf(open.paidMinor + open.unknownMinor, card.currency)} ${open.unknownMinor > 0 ? "may still be spent in a checkout we could not check" : "was just spent on an order that will show up in a moment"}.`, "error");
      else toast(card.active ? "Switched on" : "Switched off");
    } catch (err) { toast(err.message, "error"); }
  }

  function draw() {
    ctx.setTitle(`Gift card ending ${card.last4}`);
    ctx.setActions([status(card), owner && card.active && button("Send the code", { onClick: sendIt }), owner && button("Change the balance", { onClick: change }), owner && button(card.active ? "Switch off" : "Switch on", { danger: card.active, onClick: flip })]);
    const columns = [
      { label: "When", render: (e) => dateTime(e.createdAt) },
      { label: "What", render: (e) => h("div", null, KINDS[e.kind] || e.kind, e.order && [" ", h("a", { href: `#/orders/${enc(e.order.id)}` }, e.order.reference || "an order")], e.reason && h("small", { class: "mu", style: { display: "block" } }, e.reason)) },
      { label: "Who", render: (e) => (e.actor === "stripe" ? "Checkout" : e.actor) },
      { label: "Amount", align: "right", render: (e) => h("span", { class: "num" }, signed(e.amountMinor, card.currency)) },
      { label: "On the card", align: "right", render: (e) => h("span", { class: "num" }, moneyOf(e.balanceMinor, card.currency)) },
    ];
    clear(root).append(
      h("div", { class: "kpis k3" }, statTile({ label: "On the card", value: moneyOf(card.balanceMinor, card.currency), hint: card.heldMinor > 0 ? `${moneyOf(card.heldMinor, card.currency)} in a checkout right now` : `of ${moneyOf(card.initialMinor, card.currency)}` })),
      h("section", { class: "pn", "aria-labelledby": "gd-h" }, h("h2", { class: "ph2", id: "gd-h" }, "Details"),
        h("dl", { class: "kv" }, h("dt", null, "Code"), h("dd", null, codeChip(`•••• •••• •••• ${card.last4}`)), h("dt", null, "Works for"), h("dd", null, `Prices in ${card.currency}. No end date.`),
          h("dt", null, "From"), h("dd", null, card.order ? h("a", { href: `#/orders/${enc(card.order.id)}` }, card.order.reference || "An order") : `Made by ${card.createdBy}`),
          card.recipientEmail && [h("dt", null, "Sent to"), h("dd", null, card.recipientEmail)], card.message && [h("dt", null, "Message"), h("dd", null, card.message)])),
      h("section", { class: "pn flush", "aria-labelledby": "ge-h" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ge-h" }, "Everything that happened")), table(columns, entries)));
  }
  draw();
  return root;
});
