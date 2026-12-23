import { addonsOf } from "../../addons/runtime.ts";
import { ensureTables } from "../../addons/tables.ts";
import { ServiceError } from "../../errors.ts";
import { auditStatement } from "../../services/audit.ts";
import { BACKUP_TABLES } from "../../services/backup.ts";
import { backupSettings, backupStep, deleteStored, listStored, newBackupId, newManifest, openStored, readPart, saveBackupSettings, startBackup, storedPart } from "../../services/backup-store.ts";
import { MAX_PART_CHARS, addPart, applyRestore, checkPictures, checkRestore, closeRestore, currentRestore, lastRestore, startRestore, undoRestore } from "../../services/restore.ts";
import { type AdminRequest, type AdminRoute, bigBody } from "../router.ts";

// Backups and restoring them. Owner only, every route: a backup holds customers' names and addresses. docs/backups.md explains the steps.

const usable = async (r: AdminRequest) => ensureTables(r.env, addonsOf(r.themes));
const addonTables = async (r: AdminRequest): Promise<string[]> => (await usable(r)).flatMap((a) => a.tables?.names ?? []);
/** Only the tables an installed add-on says may be added back. */
const restorable = async (r: AdminRequest): Promise<string[]> => (await usable(r)).flatMap((a) => (a.tables?.restore ?? []).filter((t) => a.tables!.names.includes(t)));

const PRIVATE = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const route = (method: AdminRoute["method"], path: string, handler: AdminRoute["handler"]): AdminRoute => ({ method, path: `/api/admin/backup/${path}`, role: "owner", handler });
const id = (r: AdminRequest): string => r.params["id"]!;

export const backupRoutes: AdminRoute[] = [
  route("GET", "stored", async (r) => {
    const tables = await restorable(r);
    const [stored, settings, current, last] = await Promise.all([listStored(r.env), backupSettings(r.env), currentRestore(r.env, tables), lastRestore(r.env, tables)]);
    return { ...stored, settings, restore: current, last };
  }),
  route("POST", "stored", async (r) => startBackup(r.env, r.user.email, (await r.body())["kind"] === "before" ? "before" : "manual")),
  route("POST", "stored/:id/step", async (r) => {
    const b = await r.body();
    return backupStep(r.env, id(r), b["kind"] === "before" ? "before" : "manual", b["at"], await addonTables(r));
  }),
  route("GET", "stored/:id", (r) => openStored(r.env, r.user.email, id(r))),
  route("GET", "stored/:id/parts/:name", async (r) => new Response((await storedPart(r.env, id(r), r.params["name"]!)).body, { headers: PRIVATE })),
  route("DELETE", "stored/:id", (r) => deleteStored(r.env, r.user.email, id(r))),
  route("PUT", "settings", async (r) => saveBackupSettings(r.env, { ...(await r.body()), actor: r.user.email })),

  // Without a private bucket: the browser puts the file together from these.
  route("POST", "live", async (r) => {
    const m = await newManifest(r.env, "download", newBackupId());
    await auditStatement(r.env, r.user.email, "backup.download", "backup", m.id, {}).run();
    return { manifest: m, tables: [...BACKUP_TABLES, ...(await addonTables(r))] };
  }),
  route("GET", "live/part", async (r) => {
    const p = await readPart(r.env, r.url.searchParams.get("table") ?? "", r.queryNumber("cursor") ?? 0, await addonTables(r));
    return new Response(p.text, { headers: { ...PRIVATE, "x-rows": String(p.rows), "x-next": p.next === null ? "" : String(p.next) } });
  }),

  route("POST", "restores", async (r) => startRestore(r.env, { ...(await bigBody(r)), actor: r.user.email }, await restorable(r))),
  route("POST", "restores/:id/parts/:n", async (r) => {
    if (Number(r.request.headers.get("content-length") ?? 0) > MAX_PART_CHARS * 4) throw new ServiceError("body_too_large", "This part of the backup is too large.", 413);
    return addPart(r.env, id(r), /^\d{1,5}$/.test(r.params["n"]!) ? Number(r.params["n"]) : -1, await r.request.text(), await restorable(r));
  }),
  route("POST", "restores/:id/pictures", async (r) => checkPictures(r.env, id(r), String((await r.body())["after"] ?? ""))),
  route("POST", "restores/:id/check", async (r) => checkRestore(r.env, id(r), await restorable(r))),
  route("POST", "restores/:id/apply", async (r) => applyRestore(r.env, id(r), { ...(await r.body()), actor: r.user.email }, await restorable(r))),
  route("POST", "restores/:id/undo", async (r) => undoRestore(r.env, r.user.email, id(r), await restorable(r))),
  route("DELETE", "restores/:id", (r) => closeRestore(r.env, r.user.email, id(r))),
];
