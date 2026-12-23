// Customers (not on a board; follows the Orders language). Derived from orders, grouped by email: list + detail with their orders.
import { clear, h } from "../lib/h.js";
import { date, dateTime, number, plural } from "../lib/format.js";
import { navigate, route, setQuery } from "../lib/router.js";
import { asyncClick, button, debounce, emptyState, input, spinner, statTile } from "../lib/ui.js";
import { currencySymbols, fetchCustomer, fetchCustomers, learnPrefixFrom } from "./orders-api.js";
import { addressLines, countryName, initials, listDate, spentText } from "./orders-model.js";
import { errorState, fulfilmentBadgeEl, orderLink, pageSub, paymentBadgeEl, reviewBadgeEl, totalOf } from "./orders-ui.js";


const custHref = (email) => `#/customers/${encodeURIComponent(email)}`;

route("/customers", (ctx) => {
  let q = ctx.query.get("q") || "";
  let rows = [];
  let next = null;
  let token = 0;
  const result = h("section", { class: "pn flush", "aria-label": "Customers" });
  const live = h("p", { class: "sr", role: "status", "aria-live": "polite" });

  function draw(loading = false, error = null) {
    clear(result);
    if (error) return result.append(errorState(error, () => load()));
    if (loading && !rows.length) return result.append(spinner("Loading customers…"));
    if (!rows.length) return result.append(emptyState(q ? "No customers match that search" : "No customers yet", q ? "Try part of the name or the start of the email." : "A customer appears here after their first paid order."));
    const sym = currencySymbols();
    result.append(
      h("div", { class: "tbw" }, h("table", { class: "tb" },
        h("caption", { class: "sr" }, "Customers, most recent order first"),
        h("thead", null, h("tr", null, ["Customer", "Country", "Orders", "Spent (after refunds)", "Last order"].map((c) => h("th", { scope: "col", class: c === "Orders" || c.startsWith("Spent") ? "r" : "" }, c)))),
        h("tbody", null, rows.map((c) => h("tr", { class: "click", onclick: (e) => { if (!e.target.closest("a")) navigate(`/customers/${encodeURIComponent(c.email)}`); } },
          h("td", null, h("a", { class: "olink", href: custHref(c.email) }, h("b", null, c.name || c.email)), c.name && h("div", { class: "mu" }, c.email)),
          h("td", null, countryName(c.shipCountry) || "–"),
          h("td", { class: "r num" }, number(c.orderCount)),
          h("td", { class: "r num" }, spentText(c.totals, sym)),
          h("td", { class: "mu" }, listDate(c.lastOrderAt), c.lastOrderReference && h("span", null, " · ", h("a", { class: "olink", href: "#/orders?q=" + encodeURIComponent(String(c.lastOrderNumber ?? "")) }, c.lastOrderReference)))))))),
      h("div", { class: "ord-foot" }, h("span", { class: "mu" }, `Showing ${plural(rows.length, "customer")}${next ? " (more available)" : ""}`), next && button("Load more", { onClick: asyncClick(async () => {
        const p = await fetchCustomers({ q, cursor: next });
        rows = rows.concat(p.customers);
        next = p.nextCursor;
        draw();
        live.textContent = `${rows.length} customers loaded`;
      }) })));
  }

  async function load() {
    const my = ++token;
    setQuery({ q });
    rows = [];
    next = null;
    draw(true);
    try {
      const p = await fetchCustomers({ q });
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
  const root = h("div", { style: { display: "grid", gap: "16px" } },
    pageSub("People who have ordered, grouped by email address."),
    h("div", { class: "bar" }, input({ type: "search", value: q, placeholder: "Search name or email", ariaLabel: "Search customers by name or email", onInput: (e) => search(e.target.value) })),
    result, live);
  load();
  return root;
});

route("/customers/:email", async (ctx) => {
  const email = ctx.params.email;
  let data;
  try {
    data = await fetchCustomer(email);
  } catch (err) {
    if (err.status === 404) return h("div", null, emptyState("Customer not found", "There are no orders for that email address.", h("a", { class: "b", href: "#/customers" }, "Back to customers")));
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
    h("div", { class: "od-grid" }, list,
      h("section", { class: "pn", "aria-labelledby": "ca-h" }, h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ca-h" }, "Latest shipping address")),
        addr.length ? h("address", { class: "addr" }, addr.join("\n")) : h("p", { class: "mu" }, "No address recorded."))));
});
