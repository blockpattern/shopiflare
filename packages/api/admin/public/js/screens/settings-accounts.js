// Settings > Customer accounts.
// GET /settings/accounts -> { accounts: { enabled, dailyEmails, missing: ["RESEND_API_KEY", "EMAIL_FROM"], terminal, sentToday, maxDailyEmails, safeDailyEmails: n | null, count } }; PUT (owner) { enabled, dailyEmails }
import { api } from "../lib/api.js";
import { plural } from "../lib/format.js";
import { append, clear, h } from "../lib/h.js";
import { isOwner } from "../lib/state.js";
import { codeChip, field, input, toggle } from "../lib/ui.js";
import { notice, problemsBox } from "./ops-kit.js";
import { saveFlow } from "./settings-tabs.js";

export async function mountAccounts(host, env) {
  let { accounts: s } = await api.get("/api/admin/settings/accounts");
  const owner = isOwner();
  let d = { enabled: s.enabled, dailyEmails: s.dailyEmails };
  const snap = () => ({ enabled: d.enabled, dailyEmails: Number(d.dailyEmails) });
  const problems = problemsBox([]);
  const form = h("section", { class: "pn", "aria-labelledby": "ca-set" });
  const flow = saveFlow({
    env, problems, label: "Customer accounts", readOnly: !owner, getSnap: snap, setSaved: (v) => { d = v; draw(); },
    problemsFn: () => (Number.isInteger(snap().dailyEmails) && snap().dailyEmails >= 1 && snap().dailyEmails <= s.maxDailyEmails ? [] : [`Sign-in emails a day: use a whole number from 1 to ${s.maxDailyEmails}.`]),
    send: async () => { s = (await api.put("/api/admin/settings/accounts", snap())).accounts; draw(); },
  });
  const warning = h("p", { class: "fld-warn", role: "status" });
  const warn = () => { warning.textContent = s.safeDailyEmails !== null && Number(d.dailyEmails) > s.safeDailyEmails ? `Above ${s.safeDailyEmails}, order emails can run out on Resend's free plan. Only do this on a bigger plan.` : ""; };
  function draw() {
    warn();
    const blocked = s.missing.length > 0;
    const sw = toggle(d.enabled, (on) => { d.enabled = on; flow.touch(); }, "Let customers have an account");
    sw.disabled = !owner || (blocked && !d.enabled);
    append(clear(form), [
      h("div", { class: "pn-h" }, h("h2", { class: "ph2", id: "ca-set" }, "Customer accounts")),
      !owner && notice("Only the store owner can change this. You can see the current settings.", "info"),
      blocked && notice([h("b", null, s.enabled ? "Accounts are not working now. " : "Set up email first. "), "Customers sign in with a code by email. Still missing: ", ...s.missing.flatMap((m, i) => [i ? " and " : "", codeChip(m)]), ". ", h("a", { href: "#/settings/emails" }, "Go to Emails")], "warn"),
      s.terminal && notice("This store runs on your computer without an email service, so sign-in codes appear in the terminal.", "info"),
      h("div", { class: "fld" }, sw, h("p", { class: "hint mu" }, "Customers see their orders in one place and check out faster. They sign in with a code by email, without a password. Everybody can still buy without an account.")),
      field("Sign-in emails a day", input({ type: "number", value: d.dailyEmails, min: 1, max: s.maxDailyEmails, inputmode: "numeric", disabled: !owner, onInput: (e) => { d.dailyEmails = e.target.value; warn(); flow.touch(); } }), { hint: `${s.sentToday} sent today. Resend's free plan sends 100 emails a day in all, so keep 20 there. Add-ons get fewer when this is higher.` }), warning,
      h("p", { class: "mu" }, s.count ? h("a", { href: "#/customers?show=accounts" }, plural(s.count, "account")) : "No accounts yet", s.count > 0 && !d.enabled && ". They are kept while this is off."),
    ]);
  }
  host.append(problems, h("div", { class: "c-narrow" }, form));
  draw(); flow.init(snap()); flow.touch();
}
