// The "Digital product" section of the product editor: the switch, and the files buyers get. The switch is saved with the product; files are
// saved as soon as they are uploaded. ADAPTER: GET and POST /products/:id/files, PATCH and DELETE /product-files/:id (docs/api-admin-catalogue.md).
import { api } from "../lib/api.js";
import { fileSize, sendProductFile } from "../lib/file-upload.js";
import { plural } from "../lib/format.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { isOwner } from "../lib/state.js";
import { button, confirmDialog, select, spinner, toast, toggle } from "../lib/ui.js";

const enc = encodeURIComponent;

/**
 * -> { el, render(), busy(), stop() }. `getDraft()` is the editor's draft (id, status, digital, variants); `onSwitch(on)` changes `digital`;
 * `onGift(on)` changes `giftCard` (and with it `digital`);
 * `onFiles()` is called after the saved files changed.
 */
export function digitalSection({ getDraft, onSwitch, onGift, onFiles }) {
  const body = h("div", { class: "pf" });
  const switchHost = h("div", { class: "pf-sw" });
  const said = h("p", { class: "sr-only", role: "status" });
  let data = null; // the server's answer
  let error = "";
  let loading = false;
  let jobs = []; // { key, name, size, done: 0..1, send, error, replaces }
  let n = 0;

  const canChange = () => getDraft().status === "draft" || isOwner();
  const named = () => getDraft().variants.filter((v) => v.id);

  async function load() {
    const { id } = getDraft();
    if (!id || loading) return;
    loading = true;
    try { data = await api.get(`/api/admin/products/${enc(id)}/files`); error = ""; } catch (err) { error = err.message; } finally { loading = false; }
    render();
  }

  // ---------------------------------------------------------------- uploads: one at a time, in the order they were chosen
  function add(files, replaces) {
    const max = (data && data.maxBytes) || Infinity;
    for (const file of files) {
      const job = { key: `u${++n}`, file, name: file.name, size: file.size, done: 0, send: null, error: "", replaces };
      if (file.size === 0) job.error = "This file is empty.";
      else if (file.size > max) job.error = `This file is ${fileSize(file.size)}. The most is ${fileSize(max)}.`;
      jobs.push(job);
    }
    render();
    next();
  }
  async function next() {
    if (jobs.some((j) => j.send)) return;
    const job = jobs.find((j) => !j.error && !j.send);
    if (!job) return;
    const { id } = getDraft();
    job.send = sendProductFile(id, job.file, { ...(job.replaces ? { replaces: job.replaces } : {}), onProgress: (p) => { job.done = p; paint(job); } });
    render();
    try {
      await job.send.promise;
      jobs = jobs.filter((j) => j !== job);
      said.textContent = `${job.name} ${job.replaces ? "replaced" : "added"}`; // the list shows it; a toast would sit on the Save button
      await load();
      onFiles();
    } catch (err) {
      if (err.name === "AbortError") jobs = jobs.filter((j) => j !== job);
      else { job.error = `Not uploaded. ${err.message}`; job.send = null; }
      render();
    }
    next();
  }
  function paint(job) {
    const el = body.querySelector(`[data-job="${job.key}"]`);
    if (!el) return;
    const pct = Math.floor(job.done * 100);
    el.querySelector("progress").value = pct;
    el.querySelector(".pf-pct").textContent = pct >= 100 ? "Finishing" : `${pct}% of ${fileSize(job.size)}`;
  }

  // ---------------------------------------------------------------- one file
  async function run(fn) {
    try { await fn(); await load(); onFiles(); } catch (err) { toast(err.message, "error"); await load(); }
  }
  async function remove(f) {
    const ok = await confirmDialog({
      title: `Remove ${f.name}?`, confirmLabel: "Remove", danger: true,
      message: f.sold ? `New buyers won't get it. The ${plural(f.sold, "order")} that already ${f.sold === 1 ? "has" : "have"} it can still download it.` : "It is deleted from your storage.",
    });
    if (ok) await run(async () => { await api.del(`/api/admin/product-files/${enc(f.id)}`); toast("File removed"); });
  }
  const pick = (label, onFilesChosen, multiple) => h("input", { type: "file", class: "sr-only", tabindex: "-1", multiple, "aria-label": label, onchange: (e) => { const list = [...e.target.files]; e.target.value = ""; if (list.length) onFilesChosen(list); } });
  function fileRow(f) {
    const vs = named();
    const chooser = pick(`Choose a file to replace ${f.name}`, async ([file]) => {
      if (f.sold && !(await confirmDialog({ title: `Replace ${f.name}?`, message: `The ${plural(f.sold, "order")} that already ${f.sold === 1 ? "has" : "have"} it will get the new file too.`, confirmLabel: "Replace" }))) return;
      add([file], f.id);
    }, false);
    const locked = canChange() ? undefined : "Only the owner can change the files of a published product";
    return h("li", { class: "pf-row" },
      h("span", { class: "th", "aria-hidden": "true" }, icon("download", 18)),
      h("div", { class: "pf-t" }, h("b", null, f.name), h("small", { class: "mu" }, [fileSize(f.sizeBytes), f.sold ? `in ${plural(f.sold, "order")}` : ""].filter(Boolean).join(" · "))),
      vs.length > 1 || f.variantId ? select([{ value: "", label: "Every variant" }, ...vs.map((v) => ({ value: v.id, label: v.title || v.sku }))], f.variantId || "", (e) => run(() => api.patch(`/api/admin/product-files/${enc(f.id)}`, { variantId: e.target.value || null })), { ariaLabel: `Who gets ${f.name}` }) : null,
      h("div", { class: "pf-act" }, chooser,
        button("Replace", { small: true, disabled: !!locked, title: locked, ariaLabel: `Replace ${f.name}`, onClick: () => chooser.click() }),
        h("button", { type: "button", class: "b s", disabled: !!locked, title: locked, "aria-label": `Remove ${f.name}`, onclick: () => remove(f) }, icon("trash", 14))));
  }
  function jobRow(j) {
    const pct = Math.floor(j.done * 100);
    return h("li", { class: "pf-row" + (j.error ? " err" : ""), "data-job": j.key },
      h("span", { class: "th", "aria-hidden": "true" }, icon("upload", 18)),
      h("div", { class: "pf-t" }, h("b", null, j.name),
        j.error ? h("small", { role: "alert", class: "pr-bad" }, j.error)
          : [h("progress", { max: 100, value: pct, "aria-label": `Uploading ${j.name}` }), h("small", { class: "mu pf-pct" }, j.send ? `${pct}% of ${fileSize(j.size)}` : "Waiting")]),
      h("div", { class: "pf-act" },
        j.error && j.size > 0 && j.size <= ((data && data.maxBytes) || Infinity) ? button("Try again", { small: true, onClick: () => { j.error = ""; j.done = 0; render(); next(); } }) : null,
        button(j.error ? "Dismiss" : "Stop", { small: true, ariaLabel: `${j.error ? "Dismiss" : "Stop"} ${j.name}`, onClick: () => { if (j.send) j.send.stop(); else { jobs = jobs.filter((x) => x !== j); render(); } } })));
  }

  // ---------------------------------------------------------------- draw
  const sw = toggle(getDraft().digital, (on) => { onSwitch(on); render(); }, "This is a file, not something you post");
  const giftSw = toggle(getDraft().giftCard, (on) => { onGift(on); render(); }, "This is a gift card");
  giftSw.dataset.at = "gift-card";
  function render() {
    const d = getDraft();
    giftSw.setAttribute("aria-checked", String(!!d.giftCard));
    giftSw.classList.toggle("on", !!d.giftCard);
    giftSw.disabled = !canChange();
    sw.hidden = !!d.giftCard;
    sw.setAttribute("aria-checked", String(!!d.digital));
    sw.classList.toggle("on", !!d.digital);
    sw.disabled = !canChange();
    switchHost.replaceChildren(sw, giftSw, ...(sw.disabled ? [h("p", { class: "hint mu" }, "Only the owner can change this on a published product.")] : []));
    clear(body);
    if (d.giftCard) {
      body.append(h("p", { class: "mu" }, "Each variant is an amount, such as 25 or 50. For each one they buy, people get a code worth what they paid, on the order page and by email. Type the prices yourself in every currency, so the amounts are round."));
      return;
    }
    if (!d.digital) return;
    if (!d.id) { body.append(h("p", { class: "mu" }, "Save the product first, then add its files.")); return; }
    if (error) { body.append(h("div", { class: "errbox", role: "alert" }, h("p", null, `The files could not be loaded. ${error}`), button("Try again", { small: true, onClick: () => { error = ""; load(); render(); } }))); return; }
    if (!data) { body.append(spinner("Loading files…")); load(); return; }
    if (!data.storage.ready) body.append(h("div", { class: "callout warn" }, icon("alert", 16), h("span", null, data.storage.message)));
    const rows = [...data.files.map(fileRow), ...jobs.map(jobRow)];
    body.append(rows.length ? h("ul", { class: "pf-list", "aria-label": "Files" }, rows) : h("p", { class: "mu" }, "No files yet. Buyers get every file you add here."));
    const chooser = pick("Choose files", (list) => add(list), true);
    const full = data.files.length + jobs.filter((j) => !j.replaces).length >= data.maxFiles;
    body.append(chooser,
      h("div", null, button("Add files", { icon: "plus", disabled: !data.storage.ready || full, onClick: () => chooser.click() })),
      h("p", { class: "hint mu" }, `Up to ${fileSize(data.maxBytes)} each, ${data.maxFiles} files. Saved as soon as they are uploaded. How often they can be downloaded is in `, h("a", { href: "#/settings/checkout?at=downloads-per-file" }, "Settings, Checkout"), "."));
  }
  const busy = () => jobs.some((j) => j.send);
  const leave = () => jobs.forEach((j) => j.send && j.send.leave());
  return {
    el: h("div", { class: "pf-sec" }, switchHost, body, said),
    render,
    busy,
    /** Stops every upload, before the editor is left. */
    stop: () => { jobs.forEach((j) => j.send && j.send.stop()); jobs = []; },
    onPageHide: leave,
  };
}
