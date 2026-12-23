import { ServiceError } from "../../errors.ts";
import { auditFilters, getAuditEntry, listAudit } from "../../services/audit.ts";
import { addonsOf } from "../../addons/runtime.ts";
import { ensureTables } from "../../addons/tables.ts";
import { backupOverview, exportBackupPage } from "../../services/backup.ts";
import { accountSettings, deleteAccount, listAccounts, signOutAccount, updateAccountSettings } from "../../services/accounts-admin.ts";
import { getContentBlock, listContentBlocks, resetContentBlock, saveContentBlock } from "../../services/content.ts";
import { addOrderNote, exportOrdersCsv, getCustomer, globalSearch, listCustomers, listOrderNotes, orderCounts, parseOrderFilter, searchOrders } from "../../services/customers-orders.ts";
import { getDashboard, sidebarBadges } from "../../services/dashboard.ts";
import { emailConfigured, resendOrderConfirmation } from "../../services/email.ts";
import { addMissingFiles, allowMoreDownloads } from "../../services/order-files.ts";
import { findRecords } from "../../services/find.ts";
import { deleteMessage, deleteSignup, exportSignupsCsv, getMessage, listMessages, listSignups, setMessageStatus } from "../../services/inbox.ts";
import { getNavigation, saveNavigation } from "../../services/navigation.ts";
import { createPage, deletePage, getPage, importPages, listPages, pageVersions, restorePage, updatePage } from "../../services/pages.ts";
import { createRefund, listRefunds } from "../../services/refunds.ts";
import {
  addStaff, getSettings, integrationStatus, listStaff, removeStaff, setStaffRole, taxPreview, updateBrandSettings, updateCheckoutSettings,
  updateDownloadSettings, updateEmailTemplates, updateMarkets, updateTax,
} from "../../services/settings.ts";
import { type AdminRequest, type AdminRoute, JSON_HEADERS, bigBody } from "../router.ts";

// Operations admin routes (dashboard, orders extras, customers, content, pages, navigation, settings, staff, inbox, audit, backup).
// Handlers stay thin: read the request, call a service in packages/api/src/services, return the result. Documented in docs/api-admin-operations.md.

/** Query string to an object: names in `numbers` become numbers, names in `bools` become booleans ("1"/"true"), the rest stay strings. Empty values are dropped. */
function query(r: AdminRequest, numbers: string[] = [], bools: string[] = []): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of r.url.searchParams) {
    if (v === "") continue;
    out[k] = numbers.includes(k) ? Number(v) : bools.includes(k) ? v === "1" || v === "true" : v;
  }
  return out;
}

const file = (body: string, type: string, name: string, extra: Record<string, string> = {}): Response =>
  new Response(body, { status: 200, headers: { "content-type": `${type}; charset=utf-8`, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", ...extra } });

const need = (r: AdminRequest, name: string): string => {
  const v = r.url.searchParams.get(name);
  if (!v) throw new ServiceError("invalid_input", `${name} is required`, 400, { issues: [`${name}: required`] });
  return v;
};

const today = (): string => new Date().toISOString().slice(0, 10);

/** Tables of add-ons that are ready. One that is broken must not keep the owner from their backup. */
const addonTables = async (r: AdminRequest): Promise<string[]> => (await ensureTables(r.env, addonsOf(r.themes))).flatMap((a) => a.tables?.names ?? []);

export const opsRoutes: AdminRoute[] = [
  // Dashboard, badges, search
  { method: "GET", path: "/api/admin/dashboard", handler: (r) => getDashboard(r.env) },
  { method: "GET", path: "/api/admin/badges", handler: (r) => sidebarBadges(r.env) },
  { method: "GET", path: "/api/admin/find", handler: (r) => findRecords(r.env, r.url.searchParams.get("q") ?? "") },
  { method: "GET", path: "/api/admin/search", handler: (r) => globalSearch(r.env, r.url.searchParams.get("q") ?? "") },

  // Orders extras
  { method: "GET", path: "/api/admin/order-search", handler: (r) => searchOrders(r.env, parseOrderFilter(r.url.searchParams)) },
  { method: "GET", path: "/api/admin/order-counts", handler: (r) => orderCounts(r.env) },
  {
    method: "GET",
    path: "/api/admin/order-export",
    async handler(r) {
      const out = await exportOrdersCsv(r.env, parseOrderFilter(r.url.searchParams), r.user.email);
      return file(out.csv, "text/csv", `orders-${today()}.csv`, out.truncated ? { "x-export-truncated": "1" } : {});
    },
  },
  { method: "GET", path: "/api/admin/orders/:id/notes", handler: (r) => listOrderNotes(r.env, r.params["id"]!) },
  { method: "POST", path: "/api/admin/orders/:id/notes", async handler(r) { return addOrderNote(r.env, { ...(await r.body()), actor: r.user.email, orderId: r.params["id"] }); } },
  { method: "GET", path: "/api/admin/orders/:id/refunds", handler: (r) => listRefunds(r.env, r.params["id"]!) },
  { method: "POST", path: "/api/admin/orders/:id/refunds", role: "owner", async handler(r) { return createRefund(r.env, { ...(await r.body()), actor: r.user.email, orderId: r.params["id"] }, r.fetchImpl ? { fetchImpl: r.fetchImpl } : {}); } },
  { method: "POST", path: "/api/admin/orders/:id/resend-confirmation", async handler(r) { return resendOrderConfirmation(r.env, { actor: r.user.email, orderId: r.params["id"]!, ...(r.fetchImpl ? { fetchImpl: r.fetchImpl } : {}) }); } },
  { method: "POST", path: "/api/admin/orders/:id/files/allow", async handler(r) { return allowMoreDownloads(r.env, { actor: r.user.email, orderId: r.params["id"], isOwner: r.user.role === "owner" }); } },
  {
    // Adds files that are on the product now and not on the order, then sends the confirmation email with the links again.
    method: "POST",
    path: "/api/admin/orders/:id/files/send",
    async handler(r) {
      const orderId = r.params["id"]!;
      const view = await addMissingFiles(r.env, { actor: r.user.email, orderId });
      if (!emailConfigured(r.env)) return { ...view, email: null };
      return { ...view, ...(await resendOrderConfirmation(r.env, { actor: r.user.email, orderId, ...(r.fetchImpl ? { fetchImpl: r.fetchImpl } : {}) })) };
    },
  },

  // Customers
  { method: "GET", path: "/api/admin/customers", handler: (r) => listCustomers(r.env, query(r, ["cursor", "limit"])) },
  { method: "GET", path: "/api/admin/customer", handler: (r) => getCustomer(r.env, query(r, ["cursor", "limit"])) },

  { method: "GET", path: "/api/admin/customer-accounts", handler: (r) => listAccounts(r.env, query(r, ["cursor", "limit"])) },
  { method: "POST", path: "/api/admin/customer-accounts/:id/sign-out", role: "owner", handler: (r) => signOutAccount(r.env, { actor: r.user.email, id: r.params["id"] }) },
  { method: "DELETE", path: "/api/admin/customer-accounts/:id", role: "owner", handler: (r) => deleteAccount(r.env, { actor: r.user.email, id: r.params["id"] }) },
  { method: "GET", path: "/api/admin/settings/accounts", handler: (r) => accountSettings(r.env) },
  { method: "PUT", path: "/api/admin/settings/accounts", role: "owner", async handler(r) { return updateAccountSettings(r.env, { ...(await r.body()), actor: r.user.email }); } },

  // Content blocks
  { method: "GET", path: "/api/admin/content", handler: (r) => listContentBlocks(r.env) },
  { method: "GET", path: "/api/admin/content/:key", handler: (r) => getContentBlock(r.env, r.params["key"]!) },
  { method: "PUT", path: "/api/admin/content/:key", async handler(r) { return saveContentBlock(r.env, r.params["key"]!, { ...(await bigBody(r)), actor: r.user.email }); } },
  { method: "DELETE", path: "/api/admin/content/:key", handler: (r) => resetContentBlock(r.env, r.params["key"]!, r.user.email) },

  // Pages
  { method: "GET", path: "/api/admin/pages", handler: (r) => listPages(r.env, query(r, ["limit"], ["published"])) },
  { method: "POST", path: "/api/admin/pages/import", async handler(r) { return importPages(r.env, { ...(await bigBody(r)), actor: r.user.email }); } },
  { method: "GET", path: "/api/admin/pages/:id", handler: (r) => getPage(r.env, r.params["id"]!) },
  { method: "POST", path: "/api/admin/pages", async handler(r) { return createPage(r.env, { ...(await bigBody(r)), actor: r.user.email }); } },
  { method: "PUT", path: "/api/admin/pages/:id", async handler(r) { return updatePage(r.env, { ...(await bigBody(r)), actor: r.user.email, pageId: r.params["id"] }); } },
  { method: "DELETE", path: "/api/admin/pages/:id", handler: (r) => deletePage(r.env, r.user.email, r.params["id"]!) },
  { method: "GET", path: "/api/admin/pages/:id/versions", handler: (r) => pageVersions(r.env, r.params["id"]!) },
  { method: "POST", path: "/api/admin/pages/:id/restore", async handler(r) { return restorePage(r.env, { ...(await r.body()), actor: r.user.email, pageId: r.params["id"] }); } },

  // Navigation
  { method: "GET", path: "/api/admin/navigation", handler: (r) => getNavigation(r.env) },
  { method: "PUT", path: "/api/admin/navigation", async handler(r) { return saveNavigation(r.env, { ...(await r.body()), actor: r.user.email }); } },

  // Settings
  { method: "GET", path: "/api/admin/settings", handler: (r) => getSettings(r.env) },
  { method: "GET", path: "/api/admin/settings/status", handler: (r) => integrationStatus(r.env) },
  { method: "GET", path: "/api/admin/settings/tax-preview", async handler(r) { return taxPreview(query(r, ["rateBp", "priceMinor"])); } },
  { method: "PUT", path: "/api/admin/settings/brand", async handler(r) { return updateBrandSettings(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "PUT", path: "/api/admin/settings/markets", role: "owner", async handler(r) { return updateMarkets(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "PUT", path: "/api/admin/settings/tax", role: "owner", async handler(r) { return updateTax(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "PUT", path: "/api/admin/settings/checkout", async handler(r) { return updateCheckoutSettings(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "PUT", path: "/api/admin/settings/downloads", role: "owner", async handler(r) { return updateDownloadSettings(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "PUT", path: "/api/admin/settings/emails", async handler(r) { return updateEmailTemplates(r.env, { ...(await r.body()), actor: r.user.email }); } },

  // Staff
  { method: "GET", path: "/api/admin/staff", async handler(r) { return { ...(await listStaff(r.env)), me: { email: r.user.email, role: r.user.role } }; } },
  { method: "POST", path: "/api/admin/staff", role: "owner", async handler(r) { return addStaff(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "PATCH", path: "/api/admin/staff", role: "owner", async handler(r) { return setStaffRole(r.env, { ...(await r.body()), actor: r.user.email }); } },
  { method: "DELETE", path: "/api/admin/staff", role: "owner", async handler(r) { return removeStaff(r.env, { actor: r.user.email, email: need(r, "email") }); } },

  // Inbox
  { method: "GET", path: "/api/admin/inbox/messages", handler: (r) => listMessages(r.env, query(r, ["limit"])) },
  { method: "GET", path: "/api/admin/inbox/messages/:id", handler: (r) => getMessage(r.env, r.params["id"]!) },
  { method: "POST", path: "/api/admin/inbox/messages/:id/status", async handler(r) { return setMessageStatus(r.env, { ...(await r.body()), actor: r.user.email, id: r.params["id"] }); } },
  { method: "DELETE", path: "/api/admin/inbox/messages/:id", role: "owner", handler: (r) => deleteMessage(r.env, r.user.email, r.params["id"]!) },
  { method: "GET", path: "/api/admin/inbox/signups", handler: (r) => listSignups(r.env, query(r, ["limit"])) },
  {
    method: "GET",
    path: "/api/admin/inbox/signups/export",
    async handler(r) {
      const out = await exportSignupsCsv(r.env, query(r, ["limit"]), r.user.email);
      return file(out.csv, "text/csv", `signups-${today()}.csv`, out.nextCursor ? { "x-next-cursor": out.nextCursor } : {});
    },
  },
  { method: "DELETE", path: "/api/admin/inbox/signups/:id", handler: (r) => deleteSignup(r.env, r.user.email, r.params["id"]!) },

  // Audit
  { method: "GET", path: "/api/admin/audit", handler: (r) => listAudit(r.env, query(r, ["limit"])) },
  { method: "GET", path: "/api/admin/audit/filters", handler: (r) => auditFilters(r.env) },
  { method: "GET", path: "/api/admin/audit/:id", handler: (r) => getAuditEntry(r.env, r.params["id"]!) },

  // Backup (owner only)
  { method: "GET", path: "/api/admin/backup", role: "owner", handler: async (r) => backupOverview(r.env, await addonTables(r)) },
  {
    method: "GET",
    path: "/api/admin/backup/export",
    role: "owner",
    async handler(r) {
      const q = query(r, ["cursor", "limit"], ["r2", "download"]);
      const out = await exportBackupPage(r.env, { ...q, download: undefined, actor: r.user.email }, await addonTables(r));
      const headers: Record<string, string> = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
      if (q["download"] === true) headers["content-disposition"] = `attachment; filename="${out.table}-${q["cursor"] ?? 0}.json"`;
      return new Response(out.body, { status: 200, headers });
    },
  },
];

