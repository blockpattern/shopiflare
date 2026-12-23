import { esc, formatBytes, formatMoney } from "@shopiflare/shared";
import type { CheckoutPageData, ConfirmationData, ContactData, OrderPublicView, SiteContext, TrackFormData } from "@shopiflare/shared";
import { countryNames, href, img, symbolFor } from "./ui.ts";

// Checkout, confirmation, order tracking and contact. Every claim on these pages is a ctx.policy string, real order data, or mechanical
// wording about what the page is doing.

/** ` data-sf-posted` marks a line about delivery or shipping: the checkout script hides it when the cart holds only files. Only in a store that sells files. */
const policyFacts = (ctx: SiteContext, posted: string): string => {
  const rows = [["Delivery", ctx.policy.dispatch], ["Shipping", ctx.policy.shipping], ["Warranty", ctx.policy.warranty], ["Returns", ctx.policy.returns]].filter(([, v]) => v);
  return rows.length ? `<dl class="plain-facts">${rows.map(([k, v]) => `<div${k === "Delivery" || k === "Shipping" ? posted : ""}><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>${ctx.policy.deliveryFootnote ? `<p class="small muted"${posted}>${esc(ctx.policy.deliveryFootnote)}</p>` : ""}` : "";
};

// ---------------------------------------------------------------------------------------------------------------------
// Checkout: the cart review, then Stripe's embedded payment form (see packages/themes/shared/public/js/checkout.js)

export function checkoutMain(ctx: SiteContext, d: CheckoutPageData): string {
  const key = d.stripePublishableKey ?? "";
  const off = !key;
  const posted = d.digital ? " data-sf-posted" : "";
  const where = d.allowedCountries.length ? `<p class="small muted"${posted}>Delivery addresses are accepted in ${esc(countryNames(d.allowedCountries))}.</p>` : "";
  const unavailable = `Checkout is not available yet. Please try again later${ctx.store.supportEmail ? ` or email ${ctx.store.supportEmail}` : ""}.`;
  return `<div class="wrap flow"><h1 class="flow__h">Checkout</h1>
<div class="flow__grid" data-sf-checkout data-sf-pk="${esc(key)}" data-sf-support="${esc(ctx.store.supportEmail)}">
<section class="flow__order" aria-labelledby="ck-order"><h2 id="ck-order" class="flow__h2">Your order</h2>
<div data-sf-checkout-lines aria-busy="true"><p class="muted">Checking your cart.</p></div>
<div class="flow__totals" data-sf-checkout-totals hidden><div class="row"><span>Subtotal</span><strong data-sf-checkout-subtotal></strong></div>${ctx.policy.shipping ? `<p class="small muted"${posted}>${esc(ctx.policy.shipping)}</p>` : ""}</div>${d.codes ? `\n<div data-sf-checkout-codes></div>` : ""}
<p class="sf-sr-only" data-sf-checkout-status role="status"></p>${d.addonHtml ?? ""}
${policyFacts(ctx, posted)}</section>
<section class="flow__pay" aria-labelledby="ck-pay"><h2 id="ck-pay" class="flow__h2">Payment</h2>
<div class="alert" data-sf-checkout-error role="alert" hidden></div>
<div class="embed-box" data-sf-checkout-embed data-state="${off ? "off" : "idle"}"><p class="muted" data-sf-checkout-note>${off ? esc(unavailable) : "Checking your cart."}</p><div id="sf-checkout-mount" data-sf-checkout-mount></div></div>
<noscript><p class="alert">Paying needs JavaScript. Please turn it on, or contact us to order.</p></noscript>
${where}</section></div></div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Order view, used by the confirmation and the tracking result

/** The files of the order. A closed or missing file says why, in place of its link. No `download` attribute: a refusal is a page, not a file to save. */
function filesView(o: OrderPublicView): string {
  if (!o.downloads?.length) return "";
  const rows = o.downloads.map((f) => {
    const facts = [f.sizeBytes ? formatBytes(f.sizeBytes) : "", f.note ?? ""].filter(Boolean).map((x) => `<p class="small muted">${esc(x)}</p>`).join("");
    return `<li class="file"><div class="file__b"><p class="file__n">${esc(f.name)}</p>${facts}</div>${f.url ? `<a class="btn" href="${esc(f.url)}">Download<span class="sf-sr-only"> ${esc(f.name)}</span></a>` : ""}</li>`;
  }).join("");
  return `<h2 class="sub">Your files</h2><ul class="files">${rows}</ul>`;
}

/** The gift cards the order bought: the code, ready to copy. */
function giftCardsView(o: OrderPublicView, m: (n: number) => string): string {
  if (!o.giftCards?.length) return "";
  return `<h2 class="sub">${o.giftCards.length === 1 ? "Your gift card" : "Your gift cards"}</h2><ul class="giftc">${o.giftCards.map((c) => `<li><p class="giftc__a">${m(c.amountMinor)}</p>${c.code ? `<p class="giftc__c">${esc(c.code)}</p>` : ""}${c.note ? `<p class="small">${esc(c.note)}</p>` : ""}</li>`).join("")}</ul>${o.giftCards.some((c) => c.code) ? `<p class="small muted">Type the code at the checkout to pay with it. Whoever has the code can spend it, so keep it safe.</p>` : ""}`;
}

function orderView(ctx: SiteContext, o: OrderPublicView): string {
  const sym = symbolFor(ctx, o.currency);
  const m = (n: number): string => esc(formatMoney(n, sym));
  const items = o.items.map((i) => `<li class="ordl"><span class="ordl__img">${img(ctx, i.image, { cls: "ordl__pic" })}</span><div><p class="ordl__t">${esc(i.title)}</p>${i.variantTitle && i.variantTitle.toLowerCase() !== "default" ? `<p class="small muted">${esc(i.variantTitle)}</p>` : ""}<p class="small muted">Quantity ${i.quantity}</p></div><p class="ordl__p">${m(i.unitPriceMinor * i.quantity)}</p></li>`).join("");
  const timeline = o.timeline.length ? `<h3 class="sub">Progress</h3><ol class="timeline">${o.timeline.map((t) => `<li${t.current ? ' aria-current="step"' : ""} class="${t.done ? "is-done" : ""}${t.current ? " is-current" : ""}"><span>${esc(t.label)}</span>${t.at ? `<span class="muted small"> ${esc(t.at.slice(0, 10))}</span>` : ""}</li>`).join("")}</ol>` : "";
  const tr = o.tracking;
  const tracking = tr && (tr.number || tr.url) ? `<h3 class="sub">Tracking</h3><p>${tr.carrier ? `${esc(tr.carrier)}: ` : ""}${tr.url ? `<a href="${esc(href(tr.url))}" rel="noopener">${esc(tr.number || "Track the parcel")}</a>` : esc(tr.number ?? "")}</p>` : "";
  return `${filesView(o)}${giftCardsView(o, m)}<dl class="plain-facts plain-facts--inline"><div><dt>Order</dt><dd>${esc(o.reference)}</dd></div><div><dt>Placed</dt><dd>${esc(o.createdAt.slice(0, 10))}</dd></div>${o.digitalOnly ? "" : `<div><dt>Delivering to</dt><dd>${esc(o.shipTo.city)}, ${esc(o.shipTo.country)}</dd></div>`}</dl>
<ul class="ord">${items}</ul>
<div class="flow__totals"><div class="row"><span>Subtotal</span><span>${m(o.subtotalMinor)}</span></div>${(o.adjustments ?? []).map((a) => `<div class="row"><span>${esc(a.label)}</span><span>${m(a.amountMinor)}</span></div>`).join("")}<div class="row row--total"><span>Total (${esc(o.currency)})</span><strong>${m(o.totalMinor)}</strong></div></div>${timeline}${tracking}`;
}

export function confirmationMain(ctx: SiteContext, d: ConfirmationData): string {
  if (d.state === "paid" && d.order) {
    return `<div class="wrap flow flow--narrow" data-sf-confirmation="paid" data-sf-clear-cart><h1 class="flow__h">Thank you for your order</h1><p class="lede">Your payment has been received for order ${esc(d.order.reference)}.</p>${orderView(ctx, d.order)}${d.addonHtml ?? ""}<p><a class="btn btn--quiet" href="/order/${esc(encodeURIComponent(d.order.token))}">Open this order's page</a></p></div>`;
  }
  if (d.state === "pending") {
    return `<div class="wrap flow flow--narrow" data-sf-confirmation="pending"><h1 class="flow__h">Confirming your payment</h1><p class="lede" data-sf-confirmation-message role="status">We are waiting for your payment to be confirmed. Keep this page open.</p>
<div data-sf-confirmation-timeout hidden><p>You can look your order up on the <a href="/track">tracking page</a> with your order number and email, or <a href="/contact">contact us</a>.</p></div></div>`;
  }
  return `<div class="wrap flow flow--narrow" data-sf-confirmation="not_found"><h1 class="flow__h">We could not find that order</h1><p class="lede">Check the link, or look your order up with your order number and email.</p><p><a class="btn" href="/track">Track an order</a></p></div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tracking

const fieldRow = (id: string, name: string, label: string, input: string, hint = ""): string =>
  `<div class="frow"><label for="${id}">${esc(label)}</label>${hint ? `<p class="small muted" id="${id}-h">${esc(hint)}</p>` : ""}${input}<p class="ferr" id="${id}-e" data-sf-error="${name}" hidden></p></div>`;

export function trackFormMain(_ctx: SiteContext, d: TrackFormData): string {
  return `<div class="wrap flow flow--narrow"><h1 class="flow__h">Track your order</h1><p class="lede">Enter your order number and the email address you used at checkout.</p>
${d.error ? `<p class="alert" role="alert">${esc(d.error)}</p>` : ""}
<form class="form" method="post" action="/track" data-sf-track-form novalidate>
${fieldRow("tk-ref", "reference", "Order number", `<input class="field" id="tk-ref" name="reference" value="${esc(d.reference)}" required autocomplete="off" data-sf-field="reference" data-sf-required-message="Enter your order number." aria-describedby="tk-ref-e">`)}
${fieldRow("tk-email", "email", "Email address", `<input class="field" id="tk-email" name="email" type="email" required autocomplete="email" inputmode="email" data-sf-field="email" data-sf-required-message="Enter the email you used at checkout." aria-describedby="tk-email-e">`)}
<p class="sf-sr-only" data-sf-form-status role="status"></p>
<button class="btn" type="submit" data-sf-submit>Track order</button></form></div>`;
}

export function trackResultMain(ctx: SiteContext, o: OrderPublicView): string {
  return `<div class="wrap flow flow--narrow"><h1 class="flow__h">Order ${esc(o.reference)}</h1><p class="lede">Hello ${esc(o.customerFirstName)}.${o.emailMasked ? ` This order is under ${esc(o.emailMasked)}.` : ""}</p>${orderView(ctx, o)}<p><a href="/contact">Contact us about this order</a></p></div>`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Contact

export function contactMain(ctx: SiteContext, d: ContactData): string {
  const s = ctx.store;
  const facts = [
    s.supportEmail ? ["Email", `<a href="mailto:${esc(s.supportEmail)}">${esc(s.supportEmail)}</a>`] : null,
    s.phone ? ["Phone", esc(s.phone)] : null,
    s.businessAddress ? ["Address", esc(s.businessAddress)] : null,
    s.legalName ? ["Trading as", esc(s.legalName)] : null,
    s.abn ? ["Business number", esc(s.abn)] : null,
  ].filter((r): r is string[] => !!r);
  const aside = facts.length ? `<aside class="contact__aside" aria-label="Contact details"><dl class="plain-facts">${facts.map(([k, v]) => `<div><dt>${esc(k ?? "")}</dt><dd>${v}</dd></div>`).join("")}</dl></aside>` : "";
  const sent = `<div class="sent" data-sf-contact-sent${d.state === "sent" ? "" : " hidden"} tabindex="-1"><h2 class="flow__h2">Message sent</h2><p>Thank you. We have your message.</p><p><a href="/contact">Send another message</a></p></div>`;
  const form = d.state === "sent" ? "" : `<form class="form" method="post" action="/contact" data-sf-contact-form novalidate>
<div class="alert" data-sf-form-error role="alert"${d.state === "error" && d.errorMessage ? ">" + esc(d.errorMessage) : " hidden>"}</div>
${fieldRow("ct-name", "name", "Your name", `<input class="field" id="ct-name" name="name" required autocomplete="name" data-sf-field="name" aria-describedby="ct-name-e">`)}
${fieldRow("ct-email", "email", "Email address", `<input class="field" id="ct-email" name="email" type="email" required autocomplete="email" inputmode="email" data-sf-field="email" aria-describedby="ct-email-e">`)}
${fieldRow("ct-topic", "topic", "What is it about?", `<select class="field field--select" id="ct-topic" name="topic" required data-sf-field="topic" aria-describedby="ct-topic-e"><option value="">Choose a topic</option>${d.topics.map((t) => `<option value="${esc(t.value)}">${esc(t.label)}</option>`).join("")}</select>`)}
${fieldRow("ct-order", "order", "Order number (optional)", `<input class="field" id="ct-order" name="order" autocomplete="off" data-sf-field="order" aria-describedby="ct-order-e">`)}
${fieldRow("ct-msg", "message", "Message", `<textarea class="field" id="ct-msg" name="message" rows="6" required minlength="10" data-sf-field="message" aria-describedby="ct-msg-e"></textarea>`, "At least 10 characters.")}
<div class="sf-hp" aria-hidden="true"><label>Leave this empty<input name="website" tabindex="-1" autocomplete="off" data-sf-field="website"></label></div>
<p class="sf-sr-only" data-sf-form-status role="status"></p>
<button class="btn" type="submit" data-sf-submit>Send message</button></form>`;
  return `<div class="wrap flow"><h1 class="flow__h">Contact us</h1><div class="contact"><div class="contact__main">${sent}${form}</div>${aside}</div></div>`;
}
