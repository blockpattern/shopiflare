// Settings > Google Shopping: sends active products to Google Merchant Center through the Merchant API and shows Google's verdict.
// Endpoints (packages/api/src/admin/routes/merchant.ts):
//   GET  /api/admin/merchant            -> { config, serviceAccount { configured, email, problem }, missing[], markets[{country,currency}], counts, offers[] }
//   PUT  /api/admin/merchant/settings   { enabled, merchantId, dataSource, contentLanguage, condition, feedBrand }   (owner)
//   POST /api/admin/merchant/data-source { displayName }  /  POST /register { developerEmail? }  /  POST /sync   (owner)
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { dateTime } from "../lib/format.js";
import { isOwner } from "../lib/state.js";
import { badge, button, codeChip, copyButton, extLink, field, input, select, table, toast, toggle } from "../lib/ui.js";
import { notice } from "./ops-kit.js";

const CONDITIONS = [
  { value: "NEW", label: "New" },
  { value: "REFURBISHED", label: "Refurbished" },
  { value: "USED", label: "Used" },
];

const STATE = { synced: ["Sent", "g"], pending: ["Waiting", "y"], blocked: ["Held back", "y"], error: ["Failed", "r"] };
const APPROVAL = { approved: ["Approved", "g"], pending: ["Google is checking", "y"], disapproved: ["Disapproved", "r"], unknown: ["Not checked yet", ""] };
const WRAP = { flexWrap: "wrap" };
const pill = (map, key) => { const [text, tone] = map[key] || [key, ""]; return badge(text, tone); };

const SETUP_STEPS = [
  "In Google Cloud, create a project (or pick one) and turn on the Merchant API for it.",
  "Create a service account in that project, then create a JSON key for it. Keep the file private.",
  "In Merchant Center go to Settings > Access and services > Add person, enter the service account's email (shown below once the key is added) and give it the Admin role.",
  "Add the whole key file as a Worker secret named GOOGLE_SERVICE_ACCOUNT_JSON (Cloudflare dashboard > the Worker > Settings > Variables and Secrets, or: wrangler secret put GOOGLE_SERVICE_ACCOUNT_JSON). Reload this page.",
  "Enter your Merchant Center ID below and save.",
  "Press Register with Google once. It tells Google which Cloud project is calling, and Google refuses everything else until it is done.",
  "Then press Create data source (or paste the ID of an API data source you already made).",
  "In Merchant Center, set up your shipping and returns (Settings > Shipping and returns). Google checks these, and this sync does not send them.",
  "Turn syncing on and press Sync now. After that it runs by itself every hour.",
];

export async function mountGoogle(host, env) {
  env.setDirty(() => false);
  const owner = isOwner();
  let data = await api.get("/api/admin/merchant");
  const form = { ...data.config };
  let busy = false;
  const progress = h("p", { class: "hint mu", role: "status", "aria-live": "polite" });

  env.setActions([button("Refresh", { onClick: () => reload() })]);

  async function reload() {
    data = await api.get("/api/admin/merchant");
    Object.assign(form, data.config);
    draw();
  }
  async function act(fn, done) {
    if (busy) return;
    busy = true;
    try { await fn(); if (done) toast(done); await reload(); } catch (err) { toast(err.message || "Something went wrong", "error"); busy = false; draw(); return; }
    busy = false;
    draw();
  }

  const save = () => act(() => api.put("/api/admin/merchant/settings", { enabled: !!form.enabled, merchantId: form.merchantId || null, dataSource: form.dataSource || null, contentLanguage: form.contentLanguage || "en", condition: form.condition || "NEW", feedBrand: form.feedBrand || null }), "Saved");
  const createSource = () => act(() => api.post("/api/admin/merchant/data-source", {}), "Data source created");
  const register = () => act(() => api.post("/api/admin/merchant/register", form.developerEmail && form.developerEmail.trim() ? { developerEmail: form.developerEmail.trim() } : {}), "Registered with Google");
  async function syncNow() {
    if (busy) return;
    busy = true;
    draw();
    const total = { pushed: 0, removed: 0, failed: 0 };
    let last = null;
    try {
      for (let i = 0; i < 12; i++) {
        progress.textContent = `Syncing… round ${i + 1}`;
        last = await api.post("/api/admin/merchant/sync");
        total.pushed += last.pushed; total.removed += last.removed; total.failed += last.failed;
        if (last.skipped || last.stopped || last.remaining === 0) break;
      }
      const more = last && last.remaining > 0 && !last.stopped;
      toast(last && last.stopped ? `Stopped: ${last.stopped}` : last && last.skipped ? last.message : `Sent ${total.pushed}, removed ${total.removed}${total.failed ? `, ${total.failed} failed` : ""}${more ? ". More to do: press Sync now again" : ""}`, last && (last.stopped || total.failed) ? "error" : "ok");
    } catch (err) {
      toast(err.message || "Sync failed", "error");
    }
    progress.textContent = "";
    busy = false;
    await reload();
  }

  const row = (k, v) => [h("dt", null, k), h("dd", null, v)];
  const c = () => data.config;
  const counts = () => data.counts;

  function statusPanel() {
    const sa = data.serviceAccount;
    const last = c().lastRunAt;
    return h("section", { class: "pn", "aria-labelledby": "gs-s" },
      h("h2", { class: "ph2", id: "gs-s" }, "Status"),
      h("dl", { class: "kv" },
        ...row("Service account key", sa.configured ? h("span", { class: "row", style: WRAP }, badge("Configured", "g"), codeChip(sa.email), copyButton(sa.email, "Copy service account email")) : h("span", null, badge("Missing", "r"), " ", h("span", { class: "mu" }, sa.problem || ""))),
        ...row("Merchant Center ID", c().merchantId ? codeChip(c().merchantId) : badge("Not set", "r")),
        ...row("Data source", c().dataSource ? codeChip(c().dataSource) : badge("Not set", "r")),
        ...row("Registered with Google", c().developerRegisteredAt ? h("span", null, badge("Yes", "g"), " ", dateTime(c().developerRegisteredAt)) : badge("Not yet", "y")),
        ...row("Syncing", c().enabled ? badge("On", "g") : badge("Off", "y")),
        ...row("Last run", last ? h("span", null, dateTime(last), " ", badge(c().lastRunStatus === "ok" ? "OK" : c().lastRunStatus === "partial" ? "Some failed" : "Stopped", c().lastRunStatus === "ok" ? "g" : c().lastRunStatus === "partial" ? "y" : "r"), c().lastRunMessage ? h("div", { class: "hint mu" }, c().lastRunMessage) : null) : h("span", { class: "mu" }, "Not run yet")),
        ...row("Markets", data.markets.length ? h("span", { class: "row", style: WRAP }, data.markets.map((m) => codeChip(`${m.country} · ${m.currency}`))) : h("span", { class: "mu" }, "None: enable a currency with a country in Settings > Markets")),
        ...row("Offers", counts().total === 0 ? h("span", { class: "mu" }, "None yet") : h("span", { class: "row", style: WRAP },
          badge(`${counts().approved} approved`, "g"),
          counts().approvalPending ? badge(`${counts().approvalPending} being checked`, "y") : null,
          counts().disapproved ? badge(`${counts().disapproved} disapproved`, "r") : null,
          counts().blocked ? badge(`${counts().blocked} held back`, "y") : null,
          counts().error ? badge(`${counts().error} failed`, "r") : null))),
      h("p", { class: "hint mu" }, "An offer is one product option in one country. Offers are only made for countries you ship to and that have an enabled currency. Google's approval can lag a sync by a few hours."));
  }

  function settingsPanel() {
    const dis = !owner || busy;
    const brand = input({ value: form.feedBrand || "", maxlength: 70, disabled: dis, placeholder: "Leave blank if not applicable", onInput: (e) => { form.feedBrand = e.target.value; } });
    const merchant = input({ value: form.merchantId || "", inputmode: "numeric", disabled: dis || data.counts.synced > 0, onInput: (e) => { form.merchantId = e.target.value; } });
    const source = input({ value: form.dataSource || "", disabled: dis || data.counts.synced > 0, placeholder: "Press Create data source, or paste an ID", onInput: (e) => { form.dataSource = e.target.value; } });
    const devEmail = input({ value: form.developerEmail || "", type: "email", disabled: dis, placeholder: "you@gmail.com", onInput: (e) => { form.developerEmail = e.target.value; } });
    const lang = input({ value: form.contentLanguage || "en", maxlength: 2, disabled: dis, onInput: (e) => { form.contentLanguage = e.target.value; } });
    const cond = select(CONDITIONS, form.condition || "NEW", (e) => { form.condition = e.target.value; }, { disabled: dis });
    const sw = toggle(!!form.enabled, (on) => { form.enabled = on; }, "Send my products to Google every hour");
    if (dis) sw.disabled = true;
    const norm = (v) => (v === null || v === undefined ? "" : String(v).trim());
    const unsaved = () => !!form.enabled !== !!c().enabled || ["merchantId", "dataSource", "contentLanguage", "condition", "feedBrand"].some((k) => norm(form[k]) !== norm(c()[k]) && !(k === "contentLanguage" && !norm(form[k])) && !(k === "condition" && !norm(form[k])));
    const syncBtn = button("Sync now", { disabled: dis || !c().enabled, onClick: syncNow });
    const note = h("p", { class: "hint", role: "status", style: { display: "none" } }, "You have unsaved changes. Press Save, then Sync now becomes available.");
    const refresh = () => {
      const dirty = unsaved();
      note.style.display = dirty ? "" : "none";
      syncBtn.disabled = dis || !c().enabled || dirty;
      syncBtn.title = !c().enabled ? "Turn syncing on and press Save first" : dirty ? "Save your changes first" : "";
    };
    const section = h("section", { class: "pn", "aria-labelledby": "gs-c" },
      h("h2", { class: "ph2", id: "gs-c" }, "Settings"),
      !owner ? notice("Only the store owner can change this. You can see the current state.", "info") : null,
      h("div", { class: "grid2" },
        field("Merchant Center ID", merchant, { hint: "The number in the top right of Merchant Center." }),
        field("Data source", source, { hint: "An API data source in Merchant Center. Locked once products are on Google." })),
      h("div", { class: "grid2" },
        field("Language", lang, { hint: "Two letters, for example en." }),
        field("Condition of every product", cond, { hint: "Sent for every product. Pick what is true: Google disapproves listings whose condition does not match the page." })),
      field("Developer contact email (for Register with Google)", devEmail, { hint: "Use the email of a person in Merchant Center Access and services (for example the owner's Google login). Any other address gets an invitation that must be accepted before registration counts. Leave blank to use your admin sign-in email." }),
      field("Brand (optional)", brand, { hint: "Sent for every product. Only fill this in if it is accurate for everything you sell." }),
      h("div", { class: "fld" }, sw),
      data.missing.length && !c().enabled ? h("p", { class: "hint mu" }, `Before syncing can be turned on: ${data.missing.join("; ")}.`) : null,
      h("div", { class: "row" },
        button("Save", { primary: true, disabled: dis, onClick: save }),
        button("Register with Google", { disabled: dis || !c().merchantId || !data.serviceAccount.configured, onClick: register }),
        button("Create data source", { disabled: dis || !!c().dataSource || !c().merchantId, title: c().merchantId ? "" : "Save the Merchant Center ID first", onClick: createSource }),
        syncBtn),
      note,
      progress);
    for (const ev of ["input", "change", "click"]) section.addEventListener(ev, () => setTimeout(refresh, 0));
    refresh();
    return section;
  }

  function offersPanel() {
    const rows = data.offers;
    return h("section", { class: "pn", "aria-labelledby": "gs-o" },
      h("h2", { class: "ph2", id: "gs-o" }, "Offers"),
      rows.length === 0 ? h("p", { class: "mu" }, "Nothing has been sent yet.") : table([
        { label: "Product", render: (o) => h("span", null, o.title, " ", codeChip(o.offerId)) },
        { label: "Country", render: (o) => codeChip(o.country) },
        { label: "Sync", render: (o) => h("span", null, pill(STATE, o.state), o.error ? h("div", { class: "hint mu" }, o.error) : null) },
        { label: "Google says", render: (o) => h("span", null, pill(APPROVAL, o.approval), ...o.issues.slice(0, 3).map((i) => h("div", { class: "hint mu" }, [i.description || i.code, " ", i.documentation ? extLink(i.documentation, "Google's help") : null]))) },
      ], rows),
      counts().total > rows.length ? h("p", { class: "hint mu" }, `Showing the ${rows.length} that need attention first, of ${counts().total}.`) : null);
  }

  const checklist = h("details", { class: "pn" },
    h("summary", null, h("strong", null, "One-time setup checklist")),
    h("ol", null, SETUP_STEPS.map((s) => h("li", null, s))),
    h("p", { class: "hint mu" }, "Google's own guide: developers.google.com/merchant/api/guides/quickstart"));

  const body = h("div", { class: "stack" });
  function draw() {
    clear(body).append(
      h("p", { class: "mu pg-sub" }, "Sends your active products to Google Merchant Center through the Merchant API and shows Google's verdict here. Nothing is sent until you switch it on."),
      statusPanel(), settingsPanel(), offersPanel(), checklist);
  }
  host.append(body);
  draw();
}
