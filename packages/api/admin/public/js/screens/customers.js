// Customers (not on a board; follows the Orders language). Derived from orders, grouped by email: list + detail with their orders.
// Customer accounts (docs/accounts.md): "Has an account" lists them, also those without an order; the customer's page can sign them out or delete the account.
//   GET /customer-accounts?q&cursor -> { accounts: [{ id, email, name, createdAt, lastSignInAt, sessions, formerEmails, orderCount }], nextCursor }
//   POST /customer-accounts/:id/sign-out (owner); DELETE /customer-accounts/:id (owner)
import { api } from "../lib/api.js";
import { append, clear, h } from "../lib/h.js";
import { date, dateTime, number, plural } from "../lib/format.js";
import { navigate, redraw, route, setQuery } from "../lib/router.js";
import { isOwner } from "../lib/state.js";
import { asyncClick, badge, button, confirmDialog, debounce, emptyState, input, spinner, statTile, tabs, toast } from "../lib/ui.js";
import { currencySymbols, fetchCustomer, fetchCustomers, learnPrefixFrom } from "./orders-api.js";
import { addressLines, countryName, initials, listDate, spentText } from "./orders-model.js";
import { errorState, fulfilmentBadgeEl, orderLink, pageSub, paymentBadgeEl, reviewBadgeEl, totalOf } from "./orders-ui.js";


const custHref = (email) => `#/customers/${encodeURIComponent(email)}`;

const VIEWS = [{ id: "all", label: "Everyone who ordered" }, { id: "accounts", label: "Has an account" }];
const fetchAccounts = async ({ q = "", cursor = null } = {}) => { const r = await api.get("/api/admin/customer-accounts", { q: q.trim(), cursor, limit: 50 }); return { customers: r.accounts, nextCursor: r.nextCursor }; };

route("/customers", (ctx) => {
  let q = ctx.query.get("q") || "";
  let show = ctx.query.get("show") === "accounts" ? "accounts" : "all";
  const fetchRows = (o) => (show === "accounts" ? fetchAccounts(o) : fetchCustomers(o));
  let rows = [];
  let next = null;
  let token = 0;
  const result = h("section", { class: "pn flush", "aria-label": "Customers" });
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });

  function draw(loading = false, error = null) {
    clear(result);
    if (error) return result.append(errorState(error, () => load()));
    if (loading && !rows.length) return result.append(spinner("Loading customers…"));
    if (!rows.length) return result.append(emptyState(q ? "No customers match that search" : show === "accounts" ? "No accounts yet" : "No customers yet", q ? "Try part of the name or the start of the email." : show === "accounts" ? h("span", null, "Customers can sign in once accounts are on. ", h("a", { href: "#/settings/accounts" }, "Customer accounts in Settings")) : "A customer appears here after their first paid order."));
    const sym = currencySymbols();
    result.append(
      show === "accounts" ? accountsTable(rows) : h("div", { class: "tbw" }, h("table", { class: "tb" },
        h("caption", { class: "sr" }, "Customers, most recent order first"),
        h("thead", null, h("tr", null, ["Customer", "Country", "Orders", "Spent (after refunds)", "Last order"].map((c) => h("th", { scope: "col", class: c === "Orders" || c.startsWith("Spent") ? "r" : "" }, c)))),
        h("tbody", null, rows.map((c) => h("tr", { class: "click", onclick: (e) => { if (!e.target.closest("a")) navigate(`/customers/${encodeURIComponent(c.email)}`); } },
          h("td", null, h("a", { class: "olink", href: custHref(c.email) }, h("b", null, c.name || c.email)), c.name && h("div", { class: "mu" }, c.email), c.account && badge("Has an account")),
          h("td", null, countryName(c.shipCountry) || "–"),
          h("td", { class: "r num" }, number(c.orderCount)),
          h("td", { class: "r num" }, spentText(c.totals, sym)),
          h("td", { class: "mu" }, listDate(c.lastOrderAt), c.lastOrderReference && h("span", null, " · ", h("a", { class: "olink", href: "#/orders?q=" + encodeURIComponent(String(c.lastOrderNumber ?? "")) }, c.lastOrderReference)))))))),
      h("div", { class: "ord-foot" }, h("span", { class: "mu" }, `Showing ${plural(rows.length, "customer")}${next ? " (more available)" : ""}`), next && button("Load more", { onClick: asyncClick(async () => {
        const p = await fetchRows({ q, cursor: next });
        rows = rows.concat(p.customers);
        next = p.nextCursor;
        draw();
        live.textContent = `${rows.length} customers loaded`;
      }) })));
  }

  async function load() {
    const my = ++token;
    setQuery({ q, show: show === "accounts" ? show : null });
    rows = [];
    next = null;
    draw(true);
    try {
      const p = await fetchRows({ q });
      if (my !== token) return;
      rows = p.customers;
      next = p.nextCursor;
      draw();
      live.textContent = rows.length ? `${plural(rows.length, "customer")} shown` : "No customers match";
    } catch (err) {
      if (my === token) draw(false, err);
    }
  }

  const search = debounce((v) => { q = v; load(); }, 300);
  const tabBar = h("div");
  const drawTabs = () => clear(tabBar).append(tabs(VIEWS, show, (id) => { show = id; drawTabs(); load(); }, { label: "Which customers" }));
  drawTabs();
  const root = h("div", { style: { display: "grid", gap: "16px" } },
    pageSub("People who have ordered, grouped by email address."), tabBar,
    h("div", { class: "bar" }, input({ type: "search", value: q, placeholder: "Search name or email", ariaLabel: "Search customers by name or email", onInput: (e) => search(e.target.value) })),
    result, live);
  load();
  return root;
});

const accountsTable = (rows) => h("div", { class: "tbw" }, h("table", { class: "tb" },
  h("caption", { class: "sr" }, "Customer accounts, newest first"),
  h("thead", null, h("tr", null, ["Customer", "Orders", "Last sign-in", "Account since"].map((c) => h("th", { scope: "col", class: c === "Orders" ? "r" : "" }, c)))),
  h("tbody", null, rows.map((c) => h("tr", { class: "click", onclick: (e) => { if (!e.target.closest("a")) navigate(`/customers/${encodeURIComponent(c.email)}`); } },
    h("td", null, h("a", { class: "olink", href: custHref(c.email) }, h("b", null, c.name || c.email)), c.name && h("div", { class: "mu" }, c.email)),
    h("td", { class: "r num" }, number(c.orderCount)),
    h("td", { class: "mu" }, c.lastSignInAt ? listDate(c.lastSignInAt) : "–"),
    h("td", { class: "mu" }, listDate(c.createdAt)))))));

/** The account of one customer, or nothing. `done` runs after a change. */
function accountPanel(a, done) {
  if (!a) return null;
  const act = (ask, call, said, gone = false) => asyncClick(async () => {
    if (!(await confirmDialog(ask))) return;
    await call();
    toast(said);
    done(gone);
  });
  const path = `/api/admin/customer-accounts/${encodeURIComponent(a.id)}`;
  return h("section", { class: "pn", "aria-labelledby": "cacc-h" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "cacc-h" }, "Customer account")),
    h("dl", { class: "kv" },
      h("dt", null, "Since"), h("dd", null, date(a.createdAt)),
      h("dt", null, "Last sign-in"), h("dd", null, a.lastSignInAt ? dateTime(a.lastSignInAt) : "–"),
      h("dt", null, "Signed in on"), h("dd", null, plural(a.sessions, "device")),
      a.formerEmails.length > 0 && [h("dt", null, "Used before"), h("dd", null, a.formerEmails.join(", "))]),
    isOwner()
      ? h("div", { class: "row" },
          button("Sign out everywhere", { small: true, disabled: !a.sessions, onClick: act({ title: "Sign this customer out?", message: "They are signed out on every device and can sign in again with a new code.", confirmLabel: "Sign out" }, () => api.post(`${path}/sign-out`, {}), "Customer signed out") }),
          button("Delete account", { small: true, danger: true, onClick: act({ title: "Delete this account?", message: "This deletes the account with its saved name and address. Orders stay. This cannot be undone, but the customer can make a new account.", confirmLabel: "Delete account", danger: true }, () => api.del(path), "Account deleted", true) }))
      : h("p", { class: "hint mu" }, "Only the owner can sign a customer out or delete the account."));
}

route("/customers/:email", async (ctx) => {
  const email = ctx.params.email;
  let data;
  try {
    data = await fetchCustomer(email);
  } catch (err) {
    if (err.status === 404) return h("div", null, emptyState("Customer not found", "There are no orders and no account for that email address.", h("a", { class: "b", href: "#/customers" }, "Back to customers")));
    return errorState(err, () => navigate(`/customers/${encodeURIComponent(email)}`));
  }
  const { customer: c } = data;
  let orders = data.orders;
  let next = data.nextCursor;
  const sym = currencySymbols();
  ctx.setTitle(c.name || c.email || email);
  const list = h("section", { class: "pn flush", "aria-labelledby": "co-h" });

  function drawOrders() {
    clear(list).append(...[
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "co-h" }, "Orders")),
      orders.length
        ? h("div", { class: "tbw" }, h("table", { class: "tb" },
            h("thead", null, h("tr", null, ["Order", "Date", "Total", "Payment", "Fulfilment"].map((x) => h("th", { scope: "col", class: x === "Total" ? "r" : "" }, x)))),
            h("tbody", null, orders.map((o) => h("tr", { class: "click", onclick: (e) => { if (!e.target.closest("a")) navigate(`/orders/${encodeURIComponent(o.id)}`); } },
              h("td", null, h("b", null, orderLink(o))), h("td", { class: "mu" }, listDate(o.createdAt)), h("td", { class: "r num" }, totalOf(o)),
              h("td", null, paymentBadgeEl(o.paymentStatus)), h("td", null, h("span", { class: "badges" }, o.needsReview && reviewBadgeEl(), fulfilmentBadgeEl(o.fulfillmentStatus))))))))
        : emptyState("No orders"),
      next && h("div", { class: "ord-foot" }, h("span", { class: "mu" }, `Showing ${orders.length} orders`), button("Load more", { onClick: asyncClick(async () => {
        const p = await fetchCustomer(email, { cursor: next });
        orders = orders.concat(p.orders);
        next = p.nextCursor;
        learnPrefixFrom(orders);
        drawOrders();
      }) }))].filter(Boolean));
  }
  drawOrders();

  const a = c.address;
  const addr = a ? addressLines({ customerName: c.name, shipLine1: a.line1, shipLine2: a.line2, shipCity: a.city, shipState: a.state, shipPostalCode: a.postalCode, shipCountry: a.country }) : [];
  return h("div", { style: { display: "grid", gap: "20px" } },
    h("div", { class: "cu-head" }, h("span", { class: "av", "aria-hidden": "true" }, initials(c.name, c.email)),
      h("div", null, h("b", { style: { fontSize: "18px" } }, c.name || c.email), h("div", null, h("a", { class: "mu", href: `mailto:${c.email}` }, c.email), c.phone && h("span", { class: "mu" }, ` · ${c.phone}`)))),
    h("div", { class: "stat-row" },
      statTile({ label: "Orders", value: number(c.orderCount) }),
      statTile({ label: "Spent (after refunds)", value: spentText(c.totals, sym) }),
      statTile({ label: "First order", value: c.firstOrderAt ? date(c.firstOrderAt) : "–", hint: c.lastOrderAt ? `Last order ${dateTime(c.lastOrderAt)}` : undefined })),
    h("div", { class: "od-grid" }, list, h("div", { style: { display: "grid", gap: "20px", alignContent: "start" } }, accountPanel(c.account, (gone) => (gone && !c.orderCount ? navigate("/customers?show=accounts") : redraw())),
      h("section", { class: "pn", "aria-labelledby": "ca-h" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ca-h" }, "Latest shipping address")),
        addr.length ? h("address", { class: "addr" }, addr.join("\n")) : h("p", { class: "mu" }, "No address recorded.")))));
});
