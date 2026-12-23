// The storefront contract: every name a theme's markup and the shared scripts must agree on, in one place.
// docs/themes.md ("Storefront scripts and the DOM contract") explains each one with a markup example.
// Nothing here is a claim about the store: strings are mechanical interface text only. Claims (shipping, delivery, warranty,
// returns) come from the theme, which gets them from ctx.policy, and are passed to the scripts as data attributes.

/** Storage keys, all functional: the cart, the chosen currency, the owner's "do not count my visits" flag, the open checkout a code is held for, and the codes in use
 *  (that last one in sessionStorage). */
export const STORAGE = { cart: "sf:cart:v1", currency: "sf:currency", ignoreAnalytics: "sf:analytics-ignore", checkoutId: "sf:checkout", codes: "sf:codes" };

/** The engine's public endpoints the scripts use (packages/api/src/index.ts, public/api.ts, analytics/ingest.ts, services/*). */
export const API = {
  quote: "/api/cart/quote",
  checkout: "/api/checkout",
  orderStatus: "/api/order-status",
  contact: "/api/contact",
  signup: "/api/signup",
  beacon: "/api/t",
};

/** Document events. `sf:cart-add` goes in (detail: {variantId, quantity?, open?}); the others come out. */
export const EVENTS = {
  add: "sf:cart-add",
  added: "sf:cart-added",
  changed: "sf:cart-changed",
  sync: "sf:cart-sync",
};

/** The engine caps a cart at 20 lines (stripe/cart-metadata.ts) and a line at 10 units (services/checkout.ts). */
export const LIMITS = { maxLines: 20, maxQty: 10 };

/** Stripe.js is always loaded straight from Stripe (their PCI rule). The path matches the pinned API version (services/checkout.ts). */
export const STRIPE_JS = "https://js.stripe.com/endive/stripe.js";

/** Attribute names (the "data-sf-" family). `sel(name)` gives a CSS selector for one. */
export const ATTR = {
  page: "data-sf-page",
  currency: "data-sf-currency",
  symbol: "data-sf-symbol",
  mediaBase: "data-sf-media-base",
  live: "data-sf-live",
  menu: "data-sf-menu",
  cartRoot: "data-sf-cart-root",
  cartOpen: "data-sf-cart-open",
  cartCount: "data-sf-cart-count",
  cartClose: "data-sf-cart-close",
  addVariant: "data-sf-add-variant",
  currencySwitch: "data-sf-currency-switch",
  currencyOption: "data-sf-currency-option",
  product: "data-sf-product",
  productData: "data-sf-product-data",
  option: "data-sf-option",
  price: "data-sf-price",
  sku: "data-sf-sku",
  availability: "data-sf-availability",
  add: "data-sf-add",
  qty: "data-sf-qty",
  qtyStep: "data-sf-qty-step",
  status: "data-sf-status",
  gallery: "data-sf-gallery",
  media: "data-sf-media",
  embed: "data-sf-embed",
  youtube: "data-sf-youtube",
  collection: "data-sf-collection",
  sortForm: "data-sf-sort-form",
  autosubmit: "data-sf-autosubmit",
  grid: "data-sf-grid",
  more: "data-sf-more",
  loadMore: "data-sf-load-more",
  checkout: "data-sf-checkout",
  checkoutLines: "data-sf-checkout-lines",
  /** On lines about delivery and shipping at checkout: hidden while the cart holds only files. */
  posted: "data-sf-posted",
  checkoutTotals: "data-sf-checkout-totals",
  checkoutSubtotal: "data-sf-checkout-subtotal",
  /** Empty: the script draws the code field in it. Printed only when the engine sets `codes` on the checkout page's data. */
  checkoutCodes: "data-sf-checkout-codes",
  checkoutStatus: "data-sf-checkout-status",
  checkoutError: "data-sf-checkout-error",
  checkoutEmbed: "data-sf-checkout-embed",
  checkoutMount: "data-sf-checkout-mount",
  checkoutNote: "data-sf-checkout-note",
  confirmation: "data-sf-confirmation",
  clearCart: "data-sf-clear-cart",
  confirmationMessage: "data-sf-confirmation-message",
  confirmationTimeout: "data-sf-confirmation-timeout",
  trackForm: "data-sf-track-form",
  contactForm: "data-sf-contact-form",
  contactSent: "data-sf-contact-sent",
  signupForm: "data-sf-signup-form",
  form: "data-sf-form",
  field: "data-sf-field",
  error: "data-sf-error",
  formError: "data-sf-form-error",
  formStatus: "data-sf-form-status",
  submit: "data-sf-submit",
};

export const sel = (name) => `[${ATTR[name]}]`;

/** Interface text. Mechanical wording only: nothing here promises anything about delivery, returns, warranty or price. */
export const TEXT = {
  cartTitle: "Cart",
  cartClose: "Close cart",
  cartEmpty: "Your cart is empty.",
  cartBrowse: "Browse the shop",
  subtotal: "Subtotal",
  checkout: "Checkout",
  continueShopping: "Continue shopping",
  remove: "Remove",
  decrease: "Decrease quantity of",
  increase: "Increase quantity of",
  quantityOf: "Quantity of",
  each: "each",
  loadingItem: "Loading item",
  item: "Item",
  added: "Added to your cart.",
  addedCapped: (n) => `Added. You can buy up to ${n} of one item per order.`,
  cartFull: (n) => `Your cart is full (${n} different items). Remove something to add more.`,
  addFailed: "That item could not be added.",
  removed: "Removed from your cart.",
  quoteFailedTitle: "We could not check prices just now.",
  quoteFailedBody: "Your cart is saved, but prices and availability cannot be confirmed until this loads, so checkout is paused.",
  retry: "Try again",
  unavailableOne: "One item is no longer available.",
  unavailableMany: (n) => `${n} items are no longer available.`,
  removeToContinue: "Remove it to continue to checkout.",
  removeThemToContinue: "Remove them to continue to checkout.",
  reasonRemoved: "No longer available",
  reasonSoldOut: "Sold out",
  reasonPrice: (cur) => `Not available in ${cur}`,
  itemsCount: (n) => `${n} ${n === 1 ? "item" : "items"}`,
  cartButton: (n) => `Cart, ${n} ${n === 1 ? "item" : "items"}`,
  soldOut: "Sold out",
  inStock: "In stock",
  loadedMore: (n) => `Loaded ${n} more ${n === 1 ? "product" : "products"}.`,
  loadMoreFailed: "More products could not be loaded. Use the link to open the next page instead.",
  loading: "Loading",
  // checkout
  ckEmpty: "Your cart is empty.",
  ckChecking: "Checking prices and availability.",
  ckPaymentWaitEmpty: "Add something to your cart to pay.",
  ckPaymentWaitChecking: "Checking your cart.",
  ckPaymentWaitError: "The payment form appears once your cart can be checked.",
  ckPaymentWaitUnavailable: "The payment form appears once every item in your cart is available.",
  ckPaymentLoading: "Loading the secure payment form.",
  ckPaymentNotStarted: "The payment form could not be started.",
  ckPaymentNotLoaded: "The payment form could not be loaded.",
  ckPaymentOff: "Payment is not available yet.",
  ckStartFailed: "We could not start your payment.",
  ckStripeBlocked: "We could not load the secure payment form, and you have not been charged. Check your connection and any content blocker, then try again.",
  ckMountFailed: "Something went wrong showing the payment form, and you have not been charged. Reload the page and try again.",
  ckConfirmFailed: "The payment could not be completed, and you have not been charged. Try again, or reload the page if it keeps happening.",
  ckReload: "Reload the page",
  ckNotConfigured: (support) => `Checkout is not available yet. Please try again later${support ? ` or email ${support}` : ""}.`,
  // codes at checkout
  codeLabel: "Discount code or gift card",
  codeApply: "Apply",
  codeToPay: "To pay",
  codeApplied: "Code added.",
  codeRemoved: "Code removed.",
  codeEmpty: "Type a code first.",
  codeInUse: "That code is already in use here.",
  codeFailed: "That code did not work. Check it and try again.",
  codeTooMany: "Too many tries. Wait a few minutes and try again.",
  // confirmation
  cfStillConfirming: "Still confirming",
  cfSlow: "Your payment is taking longer than usual to confirm.",
  // forms
  fvRequired: "This field is required.",
  fvInvalid: "Check this field and try again.",
  fvEmail: "Enter a valid email address, like you@example.com.",
  fvMin: (n) => `Enter at least ${n} characters.`,
  fvSummaryOne: "There is 1 problem with the form. Please fix it and try again.",
  fvSummaryMany: (n) => `There are ${n} problems with the form. Please fix them and try again.`,
  sending: "Sending",
  contactSent: "Message sent. Thank you.",
  contactRate: "You have sent a few messages already. Please wait a little while and try again.",
  contactRejected: "Some of your details were not accepted. Please check the form and try again.",
  contactFailed: "Something went wrong and your message was not sent. Please try again in a moment.",
  signupOk: "Thanks. You are on the list.",
  signupErr: "That did not work. Check the address and try again.",
  trackLooking: "Looking up your order",
  network: "We could not reach the store. Check your connection and try again.",
};
