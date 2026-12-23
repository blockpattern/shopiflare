// Settings > Backups. ADAPTER (docs/api-admin-operations.md, "Backups and restoring"): every step is a small request that can be sent again.
import { api } from "../lib/api.js";
import { clear, h } from "../lib/h.js";
import { icon } from "../lib/icons.js";
import { dateTime } from "../lib/format.js";
import { isOwner, state } from "../lib/state.js";
import { asyncClick, badge, button, checkbox, confirmDialog, copyButton, emptyState, extLink, field, input, modal, select, table, toast } from "../lib/ui.js";
import { notice } from "./ops-kit.js";
import { GROUPS, KINDS, NEVER, backupDate, count, fileName, fromPages, fromTables, groupLines, notes, patient, readFile, sizeText, writesWarning } from "./backups-model.js";

const BASE = "/api/admin/backup";
const callout = (tone, ...children) => h("div", { class: `callout ${tone}`, role: tone === "bad" ? "alert" : "note" }, icon(tone === "ok" ? "check" : "alert", 16), h("div", { class: "grow" }, ...children));

/** A bar with a line under it. `set(0..1, "text")`; the text is read out, the numbers are not. */
function progressBar(label) {
  const bar = h("progress", { max: 1, value: 0, "aria-label": label });
  const text = h("p", { class: "bk-prog", role: "status", "aria-live": "polite" });
  return { el: h("div", { class: "bk-bar" }, bar, text), set(v, t) { bar.value = v; if (t && text.textContent !== t) text.textContent = t; } };
}
function saveFile(name, parts) {
  const url = URL.createObjectURL(new Blob(parts, { type: "application/x-ndjson" }));
  const a = h("a", { href: url, download: name, hidden: true });
  document.body.append(a);
  a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 10_000);
}
const hash = async (blob) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())), (b) => b.toString(16).padStart(2, "0")).join("");

/** Makes one in private storage. Returns its id. */
async function makeStored(kind, onProgress) {
  const { id, next } = await patient(() => api.post(`${BASE}/stored`, { kind }));
  for (let at = next, done = false; !done; ) {
    const r = await patient(() => api.post(`${BASE}/stored/${id}/step`, { kind, at }));
    ({ done, next: at } = r);
    onProgress(r.progress);
  }
  return id;
}

/** Without private storage: the browser asks for the parts and puts the file together. */
async function makeFile(onProgress) {
  const { manifest, tables } = await patient(() => api.post(`${BASE}/live`, {}));
  const parts = [];
  for (const [i, t] of tables.entries()) {
    manifest.tables[t] = 0;
    for (let cursor = 0; cursor !== null; ) {
      const r = await patient(() => api.raw(`${BASE}/live/part`, { table: t, cursor }));
      const rows = Number(r.headers.get("x-rows"));
      if (rows) {
        manifest.parts.push({ table: t, rows, sha256: await hash(r.blob) });
        manifest.tables[t] += rows;
        parts.push(r.blob, "\n");
      }
      const next = r.headers.get("x-next");
      cursor = next ? Number(next) : null;
    }
    onProgress((i + 1) / tables.length);
  }
  saveFile(fileName(manifest.store.name, manifest.createdAt), [JSON.stringify(manifest), "\n", ...parts]);
}

async function downloadStored(b, onProgress) {
  const got = await patient(() => api.get(`${BASE}/stored/${b.id}`));
  const out = [];
  if (got.manifest) {
    const m = JSON.parse(got.manifest);
    out.push(got.manifest, "\n");
    for (let i = 0; i < m.parts.length; i++) {
      out.push((await patient(() => api.raw(`${BASE}/stored/${b.id}/parts/p${String(i).padStart(5, "0")}.json`))).blob, "\n");
      onProgress((i + 1) / m.parts.length);
    }
  } else out.push((await olderLines(b.id, got.pages, onProgress)).join("\n"));
  saveFile(fileName(state.store && state.store.name, b.createdAt), out);
}
async function olderLines(id, pages, onProgress) {
  const all = [];
  for (const [i, name] of pages.entries()) {
    all.push(JSON.parse(await (await patient(() => api.raw(`${BASE}/stored/${id}/parts/${name}`))).blob.text()));
    onProgress((i + 1) / pages.length);
  }
  const { tables, exportedAt } = fromPages(all);
  return fromTables(tables, exportedAt);
}

// ---------------------------------------------------------------- the page
export async function mountBackups(host, env) {
  env.setActions([]);
  env.setDirty(() => false);
  if (!isOwner()) { host.append(h("div", { class: "c-narrow" }, h("section", { class: "pn" }, h("h2", { class: "ph2" }, "Backups"), notice("Only the store owner can make and restore backups.", "info")))); return; }
  const page = h("div", { class: "c-narrow" });
  host.append(page);
  const [info, data] = await Promise.all([api.get(BASE), api.get(`${BASE}/stored`)]);
  const reload = async () => draw(info, await api.get(`${BASE}/stored`));
  const picker = h("input", { type: "file", class: "sr-only", tabindex: "-1", accept: ".jsonl,.json", "aria-label": "Backup file", onchange: (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) openRestore({ file: f, reload, keeps: info.r2 }); } });
  const busy = h("div", { class: "bk-busy" });
  draw(info, data);

  async function work(label, run) {
    const bar = progressBar(label);
    clear(busy).append(bar.el);
    bar.set(0, `${label}…`);
    try { await run((v) => bar.set(v)); } catch (err) { clear(busy).append(callout("bad", err.message)); return false; }
    clear(busy);
    return true;
  }

  function draw(i, d) {
    const waiting = d.restore && d.restore.status !== "done" ? d.restore : null;
    const make = button("Back up now", { primary: true, icon: "download", onClick: asyncClick(async () => {
      const ok = await work("Making a backup", (p) => (i.r2 ? makeStored("manual", p) : makeFile(p)));
      if (ok) { toast(i.r2 ? "Backup made" : "Backup downloaded"); if (i.r2) await reload(); }
    }) });
    clear(page).append(...[
      waiting && callout("warn", h("b", null, "A restore is waiting. "), `Backup of ${backupDate(waiting)}, started by ${waiting.createdBy}. Nothing has changed in your store yet.`,
        h("div", { class: "row" }, button("Go on", { small: true, primary: true, onClick: () => goOn(waiting) }), button("Cancel the restore", { small: true, onClick: asyncClick(async () => { await api.del(`${BASE}/restores/${waiting.id}`); toast("Restore cancelled"); await reload(); }) }))),
      d.last && callout("info", h("b", null, `Restored on ${dateTime(d.last.appliedAt)}: `), `${d.last.groups.map((g) => GROUPS[g].label).join(", ")}, from the backup of ${backupDate(d.last)}.`,
        h("div", { class: "row" }, button("Undo this restore", { small: true, onClick: asyncClick(() => undo(d.last)) }),
          button("Keep it and remove Undo", { small: true, onClick: asyncClick(async () => { if (await confirmDialog({ title: "Keep the store as it is now?", message: "The copy to go back to is deleted.", confirmLabel: "Keep it and remove Undo" })) { await api.del(`${BASE}/restores/${d.last.id}`); await reload(); } }) }))),
      h("section", { class: "pn", "aria-labelledby": "bk-h" },
        h("h2", { class: "ph2", id: "bk-h" }, "Backups"),
        h("p", null, "A backup holds your products, design, settings, orders and customers."),
        notice("Pictures, videos and files you sell are not in it. They stay in your storage.", "info"),
        h("div", { class: "row" }, make, button("Restore from a file", { icon: "upload", onClick: () => picker.click() }), picker), busy,
        i.r2 ? list(d) : h("p", { class: "hint mu" }, "Your store has no private storage yet, so a backup is a file you download. Keep it somewhere safe."),
        d.more ? h("p", { class: "hint mu" }, `${d.more} older ones are not shown.`) : null,
        h("p", { class: "hint mu" }, "Backups hold customers' names and addresses. Keep files private and delete old ones.")),
      i.r2 && weekly(d.settings),
      timeTravel(),
    ].filter(Boolean));
  }

  function list(d) {
    return table([
      { label: "Date", render: (b) => h("span", null, dateTime(b.createdAt), !b.complete && h("span", null, " ", badge(b.running ? "In progress" : "Not finished", b.running ? "bl" : "y"))) },
      { label: "Made by", render: (b) => KINDS[b.kind] || "You" },
      { label: "Holds", render: (b) => (b.products === null ? "–" : `${count(b.products, "products")}, ${count(b.orders, "orders")}`) },
      { label: "Size", align: "right", render: (b) => sizeText(b.bytes) },
      { label: "", render: (b) => h("div", { class: "row bk-acts" },
        b.complete && button("Restore", { small: true, ariaLabel: `Restore the backup of ${dateTime(b.createdAt)}`, onClick: () => openRestore({ stored: b, reload, keeps: true }) }),
        b.complete && button("Download", { small: true, ariaLabel: `Download the backup of ${dateTime(b.createdAt)}`, onClick: asyncClick(() => work("Downloading", (p) => downloadStored(b, p))) }),
        button("Delete", { small: true, ariaLabel: `Delete the backup of ${dateTime(b.createdAt)}`, onClick: asyncClick(async () => {
          if (!(await confirmDialog({ title: "Delete this backup?", message: `The backup of ${dateTime(b.createdAt)} is gone for good.`, confirmLabel: "Delete backup", danger: true }))) return;
          await api.del(`${BASE}/stored/${b.id}`);
          toast("Backup deleted");
          await reload();
        }) })) },
    ], d.items, { empty: emptyState("No backups yet", "Make one before a big change.") });
  }

  function weekly(s) {
    const save = async (next) => { try { Object.assign(s, await api.put(`${BASE}/settings`, next)); toast("Saved"); } catch (err) { toast(err.message, "error"); await reload(); } };
    return h("section", { class: "pn", "aria-labelledby": "bk-w" }, h("h2", { class: "ph2", id: "bk-w" }, "Every week"),
      checkbox(s.weekly, (on) => save({ weekly: on, keep: s.keep }), "Make a backup every week"),
      field("Keep the last", select([2, 4, 8, 12, 26].concat([2, 4, 8, 12, 26].includes(s.keep) ? [] : [s.keep]).sort((a, b) => a - b).map((n) => ({ value: n, label: `${n} backups` })), s.keep, (e) => save({ weekly: s.weekly, keep: Number(e.target.value) })), { hint: "Older weekly ones are deleted. The ones you make yourself stay." }),
      s.error && callout("bad", `The last one failed. ${s.error}`));
  }

  async function undo(job) {
    if (!(await confirmDialog({ title: "Undo this restore?", message: `${job.groups.map((g) => GROUPS[g].label).join(", ")}: everything goes back to how it was just before the restore, ${dateTime(job.appliedAt)}. Changes you made there since then are lost. New orders stay.`, confirmLabel: "Undo the restore", danger: true }))) return;
    await patient(() => api.post(`${BASE}/restores/${job.id}/undo`, {}));
    toast("Restore undone");
    await reload();
  }

  function goOn(job) {
    if (job.status === "loading" && job.source === "file" && job.missing.length) {
      toast("Choose the same file again to go on");
      picker.click();
    } else openRestore({ job, reload, keeps: info.r2 });
  }
}

function timeTravel() {
  const cmd = "npx wrangler d1 time-travel restore <database name> --timestamp=<time>";
  return h("section", { class: "pn", "aria-labelledby": "bk-t" }, h("h2", { class: "ph2", id: "bk-t" }, "If you need to go back a few minutes"),
    h("p", null, "Cloudflare also keeps every minute of your database: the last 7 days on the free plan, 30 on the paid one. Run this on your computer, in your store's folder:"),
    h("div", { class: "ob-cmd" }, h("code", { class: "cc" }, cmd), copyButton(cmd, "Copy the restore command")),
    notice([h("b", null, "It takes the whole store back. "), "Orders since that time disappear from the store, while the payments stay in Stripe. Make a backup first: afterwards you can bring those orders back from it here."], "warn"),
    h("p", { class: "hint mu" }, "Cloudflare's instructions: ", extLink("https://developers.cloudflare.com/d1/reference/time-travel/", "Time Travel")));
}

// ---------------------------------------------------------------- the restore dialog
function openRestore({ stored, file, job, reload, keeps }) {
  const body = h("div", { class: "bk-dlg" });
  const foot = h("div", { class: "row" });
  let closed = false;
  let writing = false;
  const dlg = modal({ title: "Restore a backup", body, actions: [foot], class: "wide", onClose: () => { closed = true; reload().catch(() => {}); },
    beforeClose: () => { if (writing) toast("One moment: this takes a few seconds"); return !writing; } });
  const show = (nodes, actions = []) => {
    clear(body).append(...nodes.filter(Boolean));
    clear(foot).append(...actions.filter(Boolean));
    const at = body.querySelector("h3");
    if (at) { at.tabIndex = -1; at.focus(); }
  };
  const close = button("Close", { onClick: () => dlg.close() });
  /** `known`: whether it is certain that nothing changed. Only then it says so. */
  const fail = (err, again, known = true) => show([h("h3", null, known ? "This did not work" : "We could not check"), callout("bad", known ? err.message : "We could not check. Reload this page to see whether it was done."), known && h("p", { class: "mu" }, "Your store has not changed.")], [close, again && button("Try again", { primary: true, onClick: again })]);
  load();

  async function load() {
    const bar = progressBar("Reading the backup");
    show([h("h3", null, "Reading the backup"), bar.el, h("p", { class: "mu" }, "Nothing changes in your store yet.")], [button("Close", { onClick: () => dlg.close() })]);
    try {
      let lines = null;
      if (!job) {
        if (file) lines = await readFile(await file.text());
        else if (stored.kind === "older") lines = await olderLines(stored.id, (await patient(() => api.get(`${BASE}/stored/${stored.id}`))).pages, (v) => bar.set(v / 3));
        job = await patient(() => api.post(`${BASE}/restores`, lines ? { header: lines[0] } : { backup: stored.id }));
      }
      if (job.status === "loading") {
        const all = job.total || 1;
        for (const [i, n] of job.missing.entries()) {
          if (closed) return;
          bar.set((all - job.missing.length + i) / all, `Part ${all - job.missing.length + i + 1} of ${all}`);
          await patient(() => api.upload(`${BASE}/restores/${job.id}/parts/${n}`, new Blob([lines ? lines[n + 1] : ""], { type: "text/plain" })));
        }
        bar.set(1, "Looking for your pictures");
        for (let after = "", done = false; !done && !closed; ) ({ done, after } = await patient(() => api.post(`${BASE}/restores/${job.id}/pictures`, { after })));
        if (closed) return;
      }
      bar.set(1, "Comparing it with your store");
      job = await patient(() => api.post(`${BASE}/restores/${job.id}/check`, {}));
      if (!closed) choose();
    } catch (err) {
      if (closed) return;
      // A damaged backup will not get better: leave nothing behind that says a restore is waiting.
      if (job && err.code === "backup_damaged") await api.del(`${BASE}/restores/${job.id}`).catch(() => {});
      const final = !err.status || err.status < 500;
      if (job && final) job = undefined;
      fail(err, final ? null : load);
    }
  }

  const picked = new Set();
  function choose() {
    const p = job.preview;
    const next = button("Continue", { primary: true, disabled: true, onClick: confirm });
    const warn = h("div", { "aria-live": "polite" });
    const update = () => {
      next.disabled = picked.size === 0;
      const text = writesWarning(p.groups.filter((g) => picked.has(g.id)).reduce((n, g) => n + g.writes, 0));
      clear(warn);
      if (text) warn.append(callout("warn", text));
    };
    const some = p.groups.some((g) => g.changes);
    show([
      h("h3", null, `Backup of ${backupDate(job)}`),
      ...notes(job).map(([tone, text, more]) => callout(tone, text, more && h("details", null, h("summary", null, "Which ones"), h("ul", null, more.map((k) => h("li", null, k)))))),
      h("p", null, some ? "What do you want to bring back?" : "Your store is the same as this backup. There is nothing to bring back."),
      h("div", { class: "bk-groups" }, p.groups.map((g) => {
        const lines = groupLines(g, p);
        const box = checkbox(picked.has(g.id), (on) => { on ? picked.add(g.id) : picked.delete(g.id); update(); }, h("b", null, GROUPS[g.id].label));
        const inp = box.querySelector("input");
        inp.disabled = !g.changes;
        inp.setAttribute("aria-describedby", `bk-g-${g.id}`);
        return h("div", { class: `bk-group${g.changes ? "" : " off"}` }, box, h("div", { id: `bk-g-${g.id}` }, h("p", { class: "mu" }, GROUPS[g.id].what),
          lines.length ? h("ul", null, lines.map((l) => h("li", null, l))) : h("p", { class: "mu" }, "Same as now."),
          GROUPS[g.id].also && h("p", { class: "mu" }, GROUPS[g.id].also)));
      })),
      warn,
      h("p", { class: "hint mu" }, NEVER),
    ], [button("Cancel", { onClick: cancel }), next]);
    update();
  }

  async function cancel() {
    try { await api.del(`${BASE}/restores/${job.id}`); } catch { /* it can be cancelled from the page */ }
    dlg.close();
  }

  function confirm() {
    const name = job.storeName;
    const typed = input({ autocomplete: "off", onInput: () => { go.disabled = same(typed.value) !== same(name); } });
    const same = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();
    const go = button("Restore", { danger: true, disabled: true, onClick: () => apply(typed.value) });
    typed.addEventListener("keydown", (e) => { if (e.key === "Enter" && !go.disabled) go.click(); });
    show([
      h("h3", null, "Bring this back?"),
      ...job.preview.groups.filter((g) => picked.has(g.id)).map((g) => h("div", null, h("b", null, GROUPS[g.id].label), h("ul", null, groupLines(g, job.preview).map((l) => h("li", null, l))))),
      h("p", null, "Your store stays open. It changes in one go, and you can undo it afterwards."),
      field(`Type ${name} to confirm`, typed),
    ], [button("Back", { onClick: choose }), go]);
    typed.focus();
  }

  async function apply(confirmed) {
    const bar = progressBar("Restoring");
    show([h("h3", null, "Restoring"), bar.el], []);
    writing = true;
    let sent = false;
    try {
      let before = null;
      if (keeps) {
        bar.set(0, "Making a backup of your store as it is now");
        before = await makeStored("before", (v) => bar.set(v * 0.8));
      }
      bar.set(0.9, "Bringing everything back");
      sent = true;
      const done = await patient(() => api.post(`${BASE}/restores/${job.id}/apply`, { groups: [...picked], confirm: confirmed, before }));
      writing = false;
      finished(done);
    } catch (err) {
      // The answer can be lost after the work was done, so ask before saying anything about the store.
      const outcome = !sent || ["restore_failed", "daily_limit", "confirm_mismatch"].includes(err.code) ? "same" : await whatHappened().catch(() => null);
      writing = false;
      if (outcome && outcome !== "same") finished(outcome);
      else fail(err, outcome === "same" ? () => apply(confirmed) : null, outcome === "same");
    }
  }

  /** "same", or the finished restore. Throws when nobody can say. */
  async function whatHappened() {
    const d = await patient(() => api.get(`${BASE}/stored`), { tries: 3 });
    if (d.last && d.last.id === job.id) return api.post(`${BASE}/restores/${job.id}/apply`, { groups: [...picked], confirm: job.storeName }).catch(() => ({ ...d.last, after: { noPrice: 0, noFiles: 0, countAgain: [] } }));
    if (d.restore && d.restore.id === job.id && d.restore.status === "ready") return "same";
    throw new Error("unknown");
  }

  function finished(done) {
    const missing = done.preview.pictures && (picked.has("products") || picked.has("design")) ? done.preview.pictures.missing : 0;
    show([
      h("h3", null, "Restored"),
      callout("ok", `${done.groups.map((g) => GROUPS[g].label).join(", ")}: as in the backup of ${backupDate(done)}. Visitors see it now.`),
      done.after.noFiles ? callout("warn", `${count(done.after.noFiles, "products")} came back as a draft: the files to download are gone. Upload them again, then publish.`) : null,
      done.after.noPrice ? callout("warn", `${count(done.after.noPrice, "product_variants")} on sale ${done.after.noPrice === 1 ? "has" : "have"} no price in one of your currencies. `, h("a", { href: "#/products/pricing" }, "Check your prices")) : null,
      done.after.countAgain.length ? callout("warn", "Count your stock again. These were sold on orders that came back, and your counts did not change:", h("ul", null, done.after.countAgain.map((v) => h("li", null, `${v.name}: ${v.sold}`)))) : null,
      missing ? callout("warn", `${missing === 1 ? "1 picture is" : `${missing} pictures are`} missing. Upload ${missing === 1 ? "it" : "them"} again in Files.`) : null,
      h("p", null, "Something wrong? Undo is on the Backups page for 30 days, or until your next restore."),
    ], [button("Done", { primary: true, onClick: () => dlg.close() })]);
  }
}
