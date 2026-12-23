// Order detail (board: OrderDetail). Status stepper with the allowed next actions, tracking entry, needs-review banner,
// items, payment and refunds (owner only), internal notes, timeline, copyable address, packing-slip print view.
import { fetchSummary } from "./dsers-api.js";
import { moneyBack } from "./dsers-orders-model.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { fileSize } from "../lib/file-upload.js";
import { date, dateTime, minorToInput, money, number } from "../lib/format.js";
import { navigate, route } from "../lib/router.js";
import { isOwner, state, usesDsers } from "../lib/state.js";
import { badge, button, checkbox, codeChip, confirmDialog, copyButton, emptyState, extLink, field, input, select, textarea, toast } from "../lib/ui.js";
import { addNote, allowDownloads, createRefund, fetchNotes, fetchOrder, fetchRefunds, refreshBadges, refundToGiftCard, resendConfirmation, resolveReview, sendFiles, switchGiftCard, transitionOrder } from "./orders-api.js";
import {
  FULFILMENT_LABELS, addressLines, addressText, countryName, dsersNextStep, eventTone, exportBatchText, fileClosed, fileUse, isSystemNote, itemMarginPct, remainingRefundable,
  reviewReason, statusPhrase, stepperSteps, supplierSkuChanged, timelineOrder, transitionOptions, validateSplitRefund,
} from "./orders-model.js";
import { restockChoice, restockModal, restockOrder } from "./stock.js";
import { restockByDefault, returnable } from "./stock-logic.js";
import { stateInfo } from "./dsers-model.js";
import { errorState, formModal, fulfilmentBadgeEl, moneyOf, paymentBadgeEl, refOf, reviewBadgeEl, trackingModal } from "./orders-ui.js";


const REFUND_REASONS = [
  { value: "requested_by_customer", label: "Requested by customer" },
  { value: "duplicate", label: "Duplicate order" },
  { value: "fraudulent", label: "Fraudulent" },
];
const CANNOT_REFUND = {
  no_payment_reference: "This order has no payment reference, so it cannot be refunded here. Refund it in the payment provider's dashboard.",
  fully_refunded: "The payment is fully refunded.",
  nothing_paid: "Nothing was paid by card, so there is nothing to send back that way.",
  stripe_not_configured: "The payment provider keys are not configured, so refunds are unavailable.",
};
const REFUND_ERRORS = {
  amount_exceeds_refundable: "That is more than the remaining refundable amount.",
  fully_refunded: "This order is fully refunded already.",
  no_payment_reference: CANNOT_REFUND.no_payment_reference,
  refund_in_progress: "An identical refund is still being processed. Wait a moment, then reload the order.",
  disputed: "The payment provider reports this charge as disputed, so it cannot be refunded here.",
  already_refunded: "The payment provider says this charge is already refunded. The order updates on the next webhook.",
  stripe_not_configured: CANNOT_REFUND.stripe_not_configured,
  stripe_unreachable: "The payment provider could not be reached and the outcome is unknown. Press Refund again to retry: the retry is safe because it uses the same idempotency key.",
};

route("/orders/:id", async (ctx) => {
  const id = ctx.params.id;
  const owner = isOwner();
  let data;
  const root = h("div", { class: "od", style: { display: "grid", gap: "20px" } });

  async function load() {
    const [d, notes, refunds] = await Promise.all([fetchOrder(id), fetchNotes(id), owner ? fetchRefunds(id).catch(() => null) : Promise.resolve(null)]);
    data = { ...d, notes, refunds };
  }
  async function reload() {
    await load();
    render();
    refreshBadges();
  }
  /** Runs an action, then refreshes. Errors become toasts. */
  const act = (fn) => async (e) => {
    const b = e && e.currentTarget;
    if (b) b.disabled = true;
    try { await fn(); } catch (err) { toast(err.message || "Something went wrong", "error"); } finally { if (b) b.disabled = false; }
  };

  try {
    await load();
  } catch (err) {
    if (err.status === 404) return h("div", null, emptyState("Order not found", "It may have been removed, or the link is wrong.", h("a", { class: "b", href: "#/orders" }, "Back to orders")));
    return errorState(err, () => navigate(`/orders/${encodeURIComponent(id)}`));
  }

  // Whether orders go out in a supplier file or are placed by hand, as on the Fulfilment page.
  const hasSupplier = await fetchSummary().then((s) => Boolean(s.dsersSupplier), () => null);

  // ---------- actions ----------
  async function resendConfirm(o) {
    const ok = await confirmDialog({ title: "Resend confirmation?", message: `A confirmation email for ${refOf(o)} will be sent to ${o.customerEmail || "the customer"}.`, confirmLabel: "Send email" });
    if (!ok) return;
    const r = await resendConfirmation(id);
    if (r.status === "sent") toast("Confirmation email sent");
    else toast(r.error ? `Email not sent: ${r.error}` : "Email queued and will be retried", "error");
    await reload();
  }
  const shipModal = (o) => trackingModal(o, async () => { toast("Marked as shipped"); await reload(); });

  async function moveForward(o, opt) {
    if (opt.to === "shipped" && (opt.needsTracking || !o.trackingNumber)) return shipModal(o);
    await transitionOrder(id, { to: opt.to });
    toast(`Marked as ${statusPhrase(opt.to)}`);
    await reload();
  }
  async function moveBackward(o, to, label) {
    const ok = await confirmDialog({ title: label, message: `${refOf(o)} goes back from ${FULFILMENT_LABELS[o.fulfillmentStatus]} to ${FULFILMENT_LABELS[to]}. This is logged in the timeline and the audit log.`, confirmLabel: label, danger: true });
    if (!ok) return;
    await transitionOrder(id, { to, allowBackward: true });
    toast(`Moved back to ${FULFILMENT_LABELS[to]}`);
    await reload();
  }
  async function cancelOrder(o) {
    const paid = o.paymentStatus === "paid" || o.paymentStatus === "partially_refunded";
    const message = paid ? "Cancelling does not refund the customer. Use Refund for that (owners only). The order stays in the list as Cancelled." : "The order stays in the list as Cancelled.";
    const choice = restockChoice(data.items, restockByDefault(o));
    const go = async () => {
      await transitionOrder(id, { to: "cancelled", allowBackward: owner, ...(choice && choice.on ? { restock: true } : {}) });
      toast(choice && choice.on ? "Order cancelled, items back in stock" : "Order cancelled");
      await reload();
    };
    if (choice) return void formModal({ title: `Cancel ${refOf(o)}?`, submitLabel: "Cancel order", danger: true, body: [h("p", null, message), choice.el], onSubmit: go });
    if (await confirmDialog({ title: `Cancel ${refOf(o)}?`, message, confirmLabel: "Cancel order", danger: true })) await go();
  }
  async function reopen(o) {
    const ok = await confirmDialog({ title: `Reopen ${refOf(o)}?`, message: `The order goes back to Unfulfilled.${data.items.some((i) => i.stockReturned > 0) ? " Items that went back in stock are taken off again." : ""} This is logged in the timeline and the audit log.`, confirmLabel: "Reopen order", danger: true });
    if (!ok) return;
    await transitionOrder(id, { to: "unfulfilled", allowBackward: true });
    toast("Order reopened");
    await reload();
  }

  async function reopenFiles(o) {
    const ok = await confirmDialog({ title: `Reopen ${refOf(o)}?`, message: "The customer can download the files again.", confirmLabel: "Reopen order" });
    if (!ok) return;
    await transitionOrder(id, { to: "delivered", allowBackward: true });
    toast("Order reopened");
    await reload();
  }
  async function emailFiles(o) {
    const ok = await confirmDialog({ title: "Send the files again?", message: `${o.customerEmail || "The customer"} gets the confirmation email with the download links. Files you added to the product since the sale are included.`, confirmLabel: "Send files" });
    if (!ok) return;
    const r = await sendFiles(id);
    if (!r.email) toast("Email is not set up, so nothing was sent. The files are on the customer's order page.", "error");
    else if (r.email.status === "sent") toast("Files sent");
    else toast(r.email.error ? `Email not sent: ${r.email.error}` : "The email is queued and will be tried again", "error");
    await reload();
  }
  async function moreDownloads(o) {
    const disputed = o.paymentStatus === "disputed";
    const ok = await confirmDialog({ title: "Allow more downloads?", message: `Every file of this order gets a fresh set of downloads and days, as in Settings, Checkout.${disputed ? " The payment is disputed: this opens the files again anyway." : ""}`, confirmLabel: "Allow more", danger: disputed });
    if (!ok) return;
    await allowDownloads(id);
    toast("More downloads allowed");
    await reload();
  }

  function resolveModal(o) {
    const note = textarea({ rows: 3, maxlength: 500, placeholder: "e.g. Checked the address with the customer; shipping is fine." });
    formModal({
      title: "Approve and continue",
      submitLabel: "Approve",
      body: [
        h("p", { class: "mu" }, "This clears the review flag so the order can move on. A note saying what you checked is required and is saved on the timeline."),
        field("What did you check?", note, { id: "rv-note", required: true }),
      ],
      onSubmit: async () => {
        const text = note.value.trim();
        if (!text) throw new Error("Write what you checked (a short note is required)");
        await resolveReview(id, text);
        toast("Review cleared");
        await reload();
      },
    });
  }

  /** Cards this order sold that can still be spent: refunding the order would otherwise give the money away twice. */
  const openSold = () => ((data.giftCards && data.giftCards.sold) || []).filter((c) => (c.active && c.balanceMinor > 0) || c.heldMinor > 0);
  const giftLeft = () => (data.refunds && data.refunds.giftCardRefundableMinor) || 0;
  const canRefundAny = () => Boolean(data.refunds && (data.refunds.canRefund || giftLeft() > 0));

  /** Switches the cards off. When money of them may still pay for an open checkout, the owner decides whether the refund goes out. */
  async function switchOff(sold, o) {
    for (const c of sold) {
      if (c.done) continue;
      const { stillOpen } = await switchGiftCard(c.id, { active: false, reason: `Refund of ${refOf(o)}` });
      if (stillOpen) {
        const { paidMinor, unknownMinor } = stillOpen;
        const ok = await confirmDialog({
          title: "Refund anyway?", confirmLabel: "Refund anyway", danger: true,
          message: [
            `The gift card ending ${c.last4} is off.`,
            paidMinor > 0 && `But ${moneyOf(paidMinor, c.currency)} of it was just spent on another order, which will show up in a moment.`,
            unknownMinor > 0 && `But we could not check a checkout that uses ${moneyOf(unknownMinor, c.currency)} of it, so that may still be spent. You can wait a few minutes and try again.`,
            "If you refund now, you may give that money away twice.",
          ].filter(Boolean).join(" "),
        });
        if (!ok) return false;
      }
      c.done = true;
    }
    return true;
  }

  async function putBack(v, note) {
    const body = { amountMinor: v.gift, note };
    try { return await refundToGiftCard(id, body); } catch (e) {
      if (e.code !== "needs_confirmation") throw e;
      const ok = await confirmDialog({ title: "Put the money back on the gift card?", message: `${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}.`, confirmLabel: "Put it back", danger: true });
      if (!ok) throw new Error(`The gift card part was not put back.${v.card > 0 ? " The card payment was refunded." : ""}`);
      return refundToGiftCard(id, { ...body, confirm: true });
    }
  }

  function refundModal(o) {
    const refundable = data.refunds && !data.refunds.canRefund ? 0 : data.refunds ? data.refunds.refundableMinor : remainingRefundable(o);
    const gift = giftLeft();
    const amount = input({ value: minorToInput(refundable), inputmode: "decimal" });
    const back = input({ value: minorToInput(gift), inputmode: "decimal" });
    const reason = select(REFUND_REASONS, "requested_by_customer", () => {});
    const note = textarea({ rows: 2, maxlength: 500, placeholder: "Optional internal note" });
    const choice = restockChoice(data.items, restockByDefault(o));
    // A refund of everything left suggests that the items come back too.
    if (choice) for (const el of [amount, back]) el.addEventListener("input", () => { const v = validateSplitRefund(refundable > 0 ? amount.value : "", gift > 0 ? back.value : "", refundable, gift); choice.suggest(restockByDefault(o, v.ok && v.card === refundable && v.gift === gift)); });
    const sold = openSold();
    const inCheckout = sold.reduce((n, c) => n + (c.heldMinor || 0), 0);
    // On from the start when gift cards are all this order was; otherwise the refund may well be for something else.
    let off = sold.length > 0 && data.items.every((i) => i.giftCard);
    formModal({
      title: `Refund ${refOf(o)}`,
      submitLabel: "Refund",
      danger: true,
      body: [
        h("p", { class: "mu" }, gift > 0
          ? `${refundable > 0 ? "Part of this order was paid by card and part with a gift card. For a partial refund, give the card payment back first, then the gift card. " : o.totalMinor > 0 ? "Only the gift card part can be refunded here now. " : "This order was paid with a gift card. "}A refund does not cancel the order.`
          : `Up to ${moneyOf(refundable, o.currency)} can still be refunded to the original payment method. A refund cannot be undone. It does not cancel the order or change its fulfilment status.`),
        sold.length > 0 && h("div", { class: "callout warn" }, icon("alert", 16), h("div", null,
          `This order sold ${sold.length === 1 ? "a gift card" : `${sold.length} gift cards`} with ${moneyOf(sold.reduce((n, c) => n + c.balanceMinor, 0), o.currency)} left to spend.`,
          inCheckout > 0 && ` ${moneyOf(inCheckout, o.currency)} of it is in a checkout that is open right now. Switching the card off closes that checkout.`,
          h("div", { style: { marginTop: "8px" } }, checkbox(off, (v) => { off = v; }, sold.length === 1 ? "Switch the gift card off" : "Switch the gift cards off")))),
        (refundable > 0 || gift === 0) && field(gift > 0 ? `Back to their card (${o.currency})` : `Amount (${o.currency})`, amount, { id: "rf-amount", required: gift === 0, hint: gift > 0 ? `Up to ${moneyOf(refundable, o.currency)}. This cannot be undone.` : "Leave as is to refund everything that is left." }),
        gift > 0 && field(`Back on the gift card (${o.currency})`, back, { id: "rf-gift", hint: `Up to ${moneyOf(gift, o.currency)}. They can spend it again right away.` }),
        refundable > 0 && field("Reason", reason, { id: "rf-reason" }),
        field("Note", note, { id: "rf-note" }),
        choice && choice.el,
      ],
      onSubmit: async () => {
        const v = validateSplitRefund(refundable > 0 ? amount.value : "", gift > 0 ? back.value : "", refundable, gift);
        if (!v.ok) throw new Error(gift > 0 ? v.error : v.error.replace(/^Card payment: ./, (c) => c.slice(-1).toUpperCase()));
        const text = note.value.trim() || undefined;
        try {
          // The gift card first, so it cannot be spent while the money is on its way back.
          if (off && !(await switchOff(sold, o))) throw new Error("Nothing was refunded. The gift card is off.");
          if (v.card > 0) { await createRefund(id, { amountMinor: v.card, reason: reason.value, note: text }); amount.value = ""; }
          if (v.gift > 0) await putBack(v, text);
        } catch (e) {
          throw new Error(REFUND_ERRORS[e.code] || e.message);
        }
        toast("Refund sent");
        // The money is on its way whatever happens here, so a problem with the stock must not look like a failed refund.
        if (choice && choice.on) await restockOrder(id).catch((e) => toast(`The items are not back in stock: ${e.message}. Use Put back in stock under Items.`, "error"));
        await reload();
      },
    });
  }

  // ---------- pieces ----------
  const panelH = (title, ...extra) => h("div", { class: "pn-h" }, h("h2", { class: "ph2" }, title), ...extra);

  function banners(o) {
    const out = [];
    if (o.needsReview) {
      const reason = reviewReason(o);
      out.push(h("div", { class: "od-banner", role: "region", "aria-label": "Needs review" },
        icon("alert", 18),
        h("div", { class: "grow" }, h("b", null, "This order needs a review before it moves on."), reason && h("span", null, " ", reason.charAt(0).toUpperCase() + reason.slice(1), reason.endsWith(".") ? "" : ".")),
        button("Approve and continue", { small: true, onClick: () => resolveModal(o) }),
        owner && canRefundAny() && button("Refund order", { small: true, danger: true, onClick: () => refundModal(o) })));
    }
    if (o.fulfillmentStatus === "cancelled") {
      out.push(h("div", { class: "od-banner red", role: "status" }, icon("alert", 18), h("div", { class: "grow" }, h("b", null, "This order is cancelled."), o.paymentStatus === "paid" ? " The payment has not been refunded." : "")));
    }
    if (o.paymentStatus === "disputed") {
      out.push(h("div", { class: "od-banner red", role: "status" }, icon("alert", 18), h("div", { class: "grow" }, h("b", null, "The customer has disputed this payment."), " Respond in the payment provider's dashboard.")));
    }
    return out;
  }

  function fulfilmentPanel(o) {
    const opts = transitionOptions(o.fulfillmentStatus, { owner, hasTracking: !!o.trackingNumber });
    const steps = stepperSteps(o.fulfillmentStatus);
    const cancelled = o.fulfillmentStatus === "cancelled";
    // An unfulfilled order is sent through the DSers screen (check, then send); marking it by hand stays under "Other actions".
    const hold = ["unfulfilled", "exported"].includes(o.fulfillmentStatus) && moneyBack(o);
    const dsersStep = hold ? null : dsersNextStep(o, hasSupplier);
    const byHand = o.fulfillmentStatus === "unfulfilled" && opts.forward.find((f) => f.to === "ordered");
    const primary = dsersStep || hold ? null : byHand || opts.forward[0];
    const more = [...opts.forward.filter((f) => f !== primary).map((f) => ({ label: f.label + (f.to === "shipped" && (f.needsTracking || !o.trackingNumber) ? "…" : ""), run: () => moveForward(o, f) })), ...opts.backward.map((b) => ({ label: b.label, run: () => moveBackward(o, b.to, b.label) })), opts.cancel && { label: opts.cancel.label, run: () => cancelOrder(o), danger: true }, opts.reopen && { label: opts.reopen.label, run: () => reopen(o), danger: true }].filter(Boolean);
    return h("section", { class: "pn", "aria-labelledby": "fp-h" },
      panelH("Fulfilment", fulfilmentBadgeEl(o.fulfillmentStatus)),
      h("ol", { class: "stp" + (cancelled ? " off" : ""), "aria-label": "Fulfilment progress" }, steps.map((s, i) => h("li", { class: s.state, ...(s.state === "current" ? { "aria-current": "step" } : {}) },
        h("span", { class: "sd", "aria-hidden": "true" }, s.state === "done" ? icon("check", 14) : String(i + 1)), s.label, h("span", { class: "sr" }, s.state === "done" ? " (done)" : s.state === "current" ? " (current)" : " (not yet)")))),
      o.exportBatch && h("p", { class: "od-batch" }, exportBatchText(o.exportBatch, dateTime), " · ", h("a", { href: "#/orders/fulfilment/files" }, "See it in Supplier files")),
      dsersStep
        ? h("div", { class: "od-act" }, h("a", { class: "b p", href: dsersStep.to }, dsersStep.label))
        : primary
          ? h("div", { class: "od-act" }, h("button", { type: "button", class: "b p", onclick: act(() => moveForward(o, primary)) }, primary.label + (primary.to === "shipped" && (primary.needsTracking || !o.trackingNumber) ? "…" : "")))
          : hold ? h("p", { class: "mu" }, "Do not order this: the payment was refunded or is disputed.") : !cancelled && h("p", { class: "mu" }, "This order is complete."),
      o.needsReview && opts.forward.length > 0 && h("p", { class: "hint-line" }, "This order still needs a review. Approve it first, unless you are sure it can move on."),
      more.length > 0 && h("details", { class: "od-more" }, h("summary", null, "Other actions", icon("chevron", 14)), h("div", { class: "od-act", style: { marginTop: "10px" } }, more.map((m) => h("button", { type: "button", class: "b" + (m.danger ? " d" : ""), onclick: act(m.run) }, m.label)))),
      !owner && !cancelled && h("p", { class: "hint-line" }, "Moving an order backward or reopening a cancelled one is limited to the owner."));
  }

  /** What the customer can download, and what the owner can do about it. For an order of files this takes the place of the fulfilment panel. */
  function filesPanel(o) {
    const { files, missing } = data.files;
    const shut = o.paymentStatus === "refunded" || o.fulfillmentStatus === "cancelled";
    const held = o.paymentStatus === "disputed" && !owner;
    const cancelled = o.fulfillmentStatus === "cancelled";
    const more = o.requiresShipping || !owner ? null : cancelled ? { label: "Reopen order", run: () => reopenFiles(o) } : { label: "Cancel order", run: () => cancelOrder(o), danger: true };
    return h("section", { class: "pn", "aria-labelledby": "fl-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "fl-h" }, "Files")),
      missing.length > 0 && h("div", { class: "callout warn" }, icon("alert", 16), h("span", null, `Nothing to download for ${missing.join(", ")}. Add a file to the product, then press Send files.`)),
      files.length > 0 && h("ul", { class: "of-list" }, files.map((f) => h("li", null,
        h("div", { class: "of-t" }, h("b", null, f.name), h("small", { class: "mu" }, `${fileSize(f.sizeBytes)} · ${fileUse(f, date)}`)),
        fileClosed(f) && badge(fileClosed(f), "y")))),
      shut ? h("p", { class: "mu" }, cancelled ? "The order is cancelled, so the files are closed." : "The payment was refunded, so the files are closed.")
        : h("div", { class: "od-act" },
            h("button", { type: "button", class: "b", onclick: act(() => emailFiles(o)) }, "Send files"),
            files.length > 0 && h("button", { type: "button", class: "b", disabled: held, title: held ? "The payment is disputed. Only the owner can open the files again." : undefined, onclick: act(() => moreDownloads(o)) }, "Allow more downloads")),
      more && h("details", { class: "od-more" }, h("summary", null, "Other actions", icon("chevron", 14)), h("div", { class: "od-act", style: { marginTop: "10px" } }, h("button", { type: "button", class: "b" + (more.danger ? " d" : ""), onclick: act(more.run) }, more.label))));
  }

  /** The gift cards this order paid with, and the ones it sold. */
  function giftCardsPanel(o) {
    const { used, sold } = data.giftCards;
    const row = (c, text) => h("li", null, h("div", { class: "row between", style: { gap: "8px" } }, h("a", { href: `#/marketing/gift-cards/${encodeURIComponent(c.id)}` }, `Ending ${c.last4}`), !c.active && badge("Off", "")), h("small", { class: "num" }, text));
    return h("section", { class: "pn", "aria-labelledby": "gc-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "gc-h" }, "Gift cards")),
      used.length > 0 && h("ul", { class: "notes", "aria-label": "Paid with" }, used.map((c) => row(c, `Paid ${moneyOf(c.amountMinor, c.currency)}${c.refundedMinor > 0 ? `, ${moneyOf(c.refundedMinor, c.currency)} put back` : ""}`))),
      sold.length > 0 && h("ul", { class: "notes", "aria-label": "Sold with this order" }, sold.map((c) => row(c, `Sold for ${moneyOf(c.initialMinor, c.currency)}, ${moneyOf(c.balanceMinor, c.currency)} left${(c.spentOn || []).length > 0 ? `. Paid for ${c.spentOn.map((x) => `order ${x.number}`).join(", ")}` : ""}`))),
      sold.length > 0 && h("p", { class: "hint mu" }, "The customer has the codes on their order page and in the confirmation email."));
  }

  /** The supplier details for one item: what to click and copy to place the order by hand. Uses the variant's CURRENT primary source. */
  function supplierBlock(i) {
    const sp = i.supplier;
    if (!sp) {
      return h("div", { class: "sup" }, h("b", { class: "sup-h" }, "Supplier"),
        h("p", { class: "mu" }, "No supplier linked. ", i.productId ? h("a", { href: `#/products/${encodeURIComponent(i.productId)}` }, "Link one in the product editor") : null));
    }
    const link = extLink(sp.supplierUrl);
    const st = usesDsers() && sp.dsersState ? stateInfo(sp.dsersState) : null;
    const value = (text, label) => (text ? h("span", { class: "cp-row" }, codeChip(text), copyButton(text, label)) : h("span", { class: "mu" }, "Not set"));
    return h("div", { class: "sup" },
      h("div", { class: "sup-top" }, h("b", { class: "sup-h" }, "Supplier"), st && badge(st.label, st.tone)),
      h("dl", { class: "sup-kv" },
        h("dt", null, "Supplier"), h("dd", null, sp.supplierName || "–"),
        h("dt", null, "Supplier link"), h("dd", null, link || h("span", { class: "mu" }, "Not set")),
        h("dt", null, "Supplier SKU"), h("dd", null, value(sp.supplierSku, `Copy supplier SKU for ${i.productTitle}`)),
        usesDsers() && [h("dt", null, "DSers product id"), h("dd", null, value(sp.dsersProductId, `Copy DSers product id for ${i.productTitle}`))]),
      supplierSkuChanged(i) && h("p", { class: "hint-line" }, icon("alert", 14), ` Supplier SKU changed since purchase (it was ${i.supplierSkuAtPurchase}).`));
  }

  function itemsPanel(o) {
    const hasCost = data.items.some((i) => i.unitCostUsdMinor !== null && i.unitCostUsdMinor !== undefined);
    const showMargin = hasCost && o.currency === "USD";
    const cols = ["Product", "Qty", "Price", ...(hasCost ? ["Cost (USD)"] : []), ...(showMargin ? ["Margin"] : []), "Total"];
    const shipping = o.subtotalMinor === null ? null : o.totalMinor - o.subtotalMinor + o.discountMinor + o.giftCardMinor;
    return h("section", { class: "pn flush", "aria-labelledby": "it-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "it-h" }, "Items"), returnable(data.items).length > 0 && h("button", { type: "button", class: "b s", onclick: () => restockModal(id, data.items, reload) }, "Put back in stock\u2026")),
      data.items.length
        ? h("div", { class: "tbw" }, h("table", { class: "tb" },
            h("thead", null, h("tr", null, cols.map((c) => h("th", { scope: "col", class: c === "Product" ? "" : "r" }, c)))),
            h("tbody", null, data.items.map((i) => {
              const m = itemMarginPct(i, o.currency);
              return [h("tr", null,
                h("td", null, h("div", { class: "item" }, h("span", { class: "th", "aria-hidden": "true" }, icon("media", 18)), h("div", null, h("b", null, i.productTitle), h("small", null, [i.variantTitle, i.sku && `SKU ${i.sku}`, i.giftCard ? "Gift card" : !i.requiresShipping && "Digital"].filter(Boolean).join(" · "))))),
                h("td", { class: "r num" }, String(i.quantity)),
                h("td", { class: "r num" }, moneyOf(i.unitPriceMinor, o.currency)),
                hasCost && h("td", { class: "r mu num" }, i.unitCostUsdMinor === null ? "–" : money(i.unitCostUsdMinor, "US$")),
                showMargin && h("td", { class: "r" }, m === null ? "–" : h("b", null, `${m}%`)),
                h("td", { class: "r num" }, moneyOf(i.unitPriceMinor * i.quantity, o.currency))),
              i.requiresShipping && h("tr", { class: "sup-row" }, h("td", { colspan: cols.length }, supplierBlock(i)))];
            }))))
        : h("p", { class: "fq-empty" }, "No items are recorded on this order."),
      h("div", { class: "tot" },
        o.subtotalMinor !== null && h("div", null, h("span", { class: "mu" }, "Subtotal"), h("span", { class: "num" }, moneyOf(o.subtotalMinor, o.currency))),
        o.discountMinor > 0 && h("div", null, h("span", { class: "mu" }, `Discount${o.discountCode ? ` (${o.discountCode})` : ""}`), h("span", { class: "num" }, `−${moneyOf(o.discountMinor, o.currency)}`)),
        o.giftCardMinor > 0 && h("div", null, h("span", { class: "mu" }, "Paid with gift card"), h("span", { class: "num" }, `−${moneyOf(o.giftCardMinor, o.currency)}`)),
        shipping !== null && (o.requiresShipping || shipping !== 0) && h("div", null, h("span", { class: "mu" }, "Shipping and other"), h("span", { class: "num" }, shipping === 0 ? "Included" : moneyOf(shipping, o.currency))),
        h("div", { class: "grand" }, h("span", null, `Total (${o.currency})`), h("span", { class: "num" }, moneyOf(o.totalMinor, o.currency))),
        o.refundedMinor > 0 && h("div", null, h("span", { class: "mu" }, "Refunded"), h("span", { class: "num" }, `−${moneyOf(o.refundedMinor, o.currency)}`))));
  }

  function timelinePanel() {
    const events = timelineOrder(data.events.filter((e) => e.type !== "note"));
    return h("section", { class: "pn", "aria-labelledby": "tl-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "tl-h" }, "Timeline")),
      events.length
        ? h("ol", { class: "tl" }, events.map((e, i) => h("li", null,
            h("div", { class: "rail" }, h("span", { class: "pt", style: { background: eventTone(e.type) }, "aria-hidden": "true" }), i < events.length - 1 && h("span", { class: "ln", "aria-hidden": "true" })),
            h("div", { class: "bd-b" }, h("div", { class: "t" }, e.message || e.type), h("div", { class: "m" }, `${dateTime(e.createdAt)} · ${e.actor || "system"}`)))))
        : h("p", { class: "mu" }, "No events yet."));
  }

  function customerPanel(o) {
    return h("section", { class: "pn", "aria-labelledby": "cu-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "cu-h" }, "Customer")),
      h("div", { class: "kv-lite" }, h("b", null, o.customerName || "–"),
        o.customerEmail && h("a", { href: `mailto:${o.customerEmail}`, class: "mu" }, o.customerEmail),
        o.customerPhone && h("span", { class: "mu" }, o.customerPhone)),
      o.customerEmail && h("a", { class: "b s", style: { justifySelf: "start" }, href: `#/customers/${encodeURIComponent(o.customerEmail)}` }, "View customer"));
  }

  function addressPanel(o) {
    const lines = addressLines(o);
    return h("section", { class: "pn", "aria-labelledby": "ad-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ad-h" }, "Shipping address"),
        copyButton(addressText(o), "Copy shipping address")),
      lines.length ? h("address", { class: "addr" }, lines.join("\n")) : h("p", { class: "mu" }, "No address recorded."),
      state.store && state.store.allowedCountries && o.shipCountry && !state.store.allowedCountries.includes(o.shipCountry) && h("p", { class: "hint-line" }, `${countryName(o.shipCountry)} is not one of the countries you currently ship to.`));
  }

  function trackingPanel(o) {
    const canShip = o.fulfillmentStatus !== "shipped" && o.fulfillmentStatus !== "delivered" && o.fulfillmentStatus !== "cancelled";
    return h("section", { class: "pn", "aria-labelledby": "tr-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "tr-h" }, "Tracking")),
      o.trackingNumber
        ? h("div", { class: "kv-lite" },
            o.trackingCarrier && h("span", { class: "mu" }, o.trackingCarrier),
            h("span", { class: "cp-row" }, codeChip(o.trackingNumber), copyButton(o.trackingNumber, "Copy tracking number")),
            o.shippedAt && h("span", { class: "mu" }, `Shipped ${dateTime(o.shippedAt)}`))
        : h("p", { class: "mu" }, "No tracking yet. It is saved when you mark the order as shipped."),
      !o.trackingNumber && canShip && h("button", { type: "button", class: "b s", style: { justifySelf: "start" }, onclick: () => shipModal(o) }, "Add tracking and mark as shipped"));
  }

  function paymentPanel(o) {
    const r = data.refunds;
    const refundable = r ? r.refundableMinor : remainingRefundable(o);
    return h("section", { class: "pn", "aria-labelledby": "pm-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "pm-h" }, "Payment and refunds"), paymentBadgeEl(o.paymentStatus)),
      h("dl", { class: "kv", style: { gridTemplateColumns: "120px 1fr" } },
        h("dt", null, o.giftCardMinor > 0 ? "Paid by card" : "Paid"), h("dd", { class: "num" }, moneyOf(o.totalMinor, o.currency)),
        h("dt", null, "Refunded"), h("dd", { class: "num" }, moneyOf(o.refundedMinor, o.currency)),
        h("dt", null, "Refundable"), h("dd", { class: "num" }, moneyOf(refundable, o.currency)),
        o.giftCardMinor > 0 && [h("dt", null, "Gift card"), h("dd", { class: "num" }, `${moneyOf(o.giftCardMinor, o.currency)}${o.giftCardRefundedMinor > 0 ? `, ${moneyOf(o.giftCardRefundedMinor, o.currency)} put back` : ""}`)],
        o.stripePaymentIntentId && [h("dt", null, "Payment ref"), h("dd", null, codeChip(o.stripePaymentIntentId))]),
      r && r.refunds.length > 0 && h("ul", { class: "notes", "aria-label": "Refund history" }, r.refunds.map((x) => h("li", null,
        h("div", { class: "row between", style: { gap: "8px" } }, h("b", { class: "num" }, moneyOf(x.amountMinor, x.currency || o.currency)), badge(x.status === "succeeded" ? "Succeeded" : x.status === "failed" ? "Failed" : "Pending", x.status === "succeeded" ? "g" : x.status === "failed" ? "r" : "y")),
        h("small", null, `${dateTime(x.createdAt)} · ${x.actor}${x.reason ? ` · ${String(x.reason).replace(/_/g, " ")}` : ""}`)))),
      r && ((r.canRefund && refundable > 0) || giftLeft() > 0)
        ? h("button", { type: "button", class: "b d", style: { justifySelf: "start" }, onclick: () => refundModal(o) }, "Refund…")
        : h("p", { class: "mu" }, r ? CANNOT_REFUND[r.cannotRefundReason] || "" : "Refund details could not be loaded."));
  }

  function notesPanel(o) {
    const text = textarea({ rows: 3, maxlength: 1000, placeholder: "Add a private note (never shown to the customer)" });
    text.setAttribute("aria-label", "New internal note");
    const legacy = o.note && !isSystemNote(o.note) ? o.note : "";
    const addBtn = h("button", { type: "button", class: "b s p", style: { justifySelf: "start" }, onclick: async (e) => {
      const v = text.value.trim();
      if (!v) { toast("Write a note first", "error"); text.focus(); return; }
      const btn = e.currentTarget;
      btn.disabled = true;
      try { await addNote(id, v); toast("Note added"); await reload(); } catch (err) { toast(err.message || "Could not save the note", "error"); btn.disabled = false; }
    } }, "Add note");
    return h("section", { class: "pn od-note", "aria-labelledby": "nt-h" },
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "nt-h" }, "Internal notes")),
      (data.notes.length || legacy) ? h("ul", { class: "notes" }, legacy && h("li", null, h("p", null, legacy), h("small", null, "Note saved with the order")), data.notes.map((n) => h("li", null, h("p", null, n.message), h("small", null, `${dateTime(n.createdAt)} · ${n.actor}`)))) : null,
      text, addBtn);
  }

  function slip(o) {
    const posted = data.items.filter((i) => i.requiresShipping);
    const lines = addressLines(o);
    return h("div", { class: "slip", "aria-hidden": "true" },
      h("h1", null, "Packing slip"),
      h("div", null, `${state.store ? state.store.name : ""} · ${refOf(o)} · ${dateTime(o.createdAt)}`),
      h("div", { class: "sl-row" },
        h("div", null, h("div", { class: "sl-k" }, "Ship to"), h("address", null, lines.join("\n")), o.customerPhone && h("div", null, o.customerPhone)),
        h("div", null, h("div", { class: "sl-k" }, "Order"), h("div", null, refOf(o)), h("div", { class: "sl-k", style: { marginTop: "8pt" } }, "Date"), h("div", null, dateTime(o.createdAt)))),
      h("table", null, h("thead", null, h("tr", null, h("th", null, "Qty"), h("th", null, "Item"), h("th", null, "SKU"))),
        h("tbody", null, posted.map((i) => h("tr", null, h("td", null, String(i.quantity)), h("td", null, i.productTitle, i.variantTitle ? ` (${i.variantTitle})` : ""), h("td", null, i.sku))))),
      h("p", { style: { marginTop: "16pt" } }, `Total items: ${number(posted.reduce((t, i) => t + i.quantity, 0))}`));
  }

  // ---------- render ----------
  function render() {
    const o = data.order;
    const ref = refOf(o);
    ctx.setTitle(ref);
    ctx.setActions([
      paymentBadgeEl(o.paymentStatus),
      o.needsReview && reviewBadgeEl(),
      o.requiresShipping && h("button", { type: "button", class: "b", onclick: () => window.print() }, "Print packing slip"),
      h("button", { type: "button", class: "b", onclick: act(() => resendConfirm(o)) }, "Resend confirmation"),
      owner && canRefundAny() && button("Refund", { danger: true, onClick: () => refundModal(o) }),
    ]);
    clear(root).append(...[
      h("div", { class: "od-screen", style: { display: "grid", gap: "20px" } },
        banners(o),
        h("div", null, h("p", { class: "mu" }, `${dateTime(o.createdAt)}${o.shipCountry ? ` · ${o.requiresShipping ? "Ships to" : "Paid from"} ${countryName(o.shipCountry)}` : ""}`)),
        h("div", { class: "od-grid" },
          h("div", { class: "od-col" }, o.requiresShipping && fulfilmentPanel(o), data.files && filesPanel(o), itemsPanel(o), timelinePanel()),
          h("div", { class: "od-col" }, customerPanel(o), o.requiresShipping && addressPanel(o), o.requiresShipping && trackingPanel(o), owner && paymentPanel(o), data.giftCards && giftCardsPanel(o), notesPanel(o)))),
      o.requiresShipping && slip(o)].filter(Boolean));
  }

  render();
  return root;
});
