import { getBrandId } from "@shopiflare/shared";
import { z } from "zod";
import type { Env } from "../env.ts";
import { ServiceError } from "../errors.ts";
import { Actor, assertNoMarkers, auditStatement, bumpVersionStatement, hasMarker, likeEscape, newId, notFound, placeholders, safeJson } from "./audit.ts";

// Pages (markdown). Policy pages are pages with kind 'policy'. Every change writes an `audit_log` row whose diff holds the full state
// AFTER the change (`snapshot`), so "last 10 versions" and "restore" come straight from the audit log. A page that still contains a
// `[CONFIRM` / `[TODO` marker can be saved as a draft (published = false) but never published.

export const MAX_PAGE_BODY = 200_000;
export const MAX_IMPORT_PAGES = 25;

const SlugSchema = z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,79}$/, "use lowercase letters, digits and hyphens (max 80)");
const KindSchema = z.enum(["page", "policy"]);

const NewPage = z.object({
  slug: SlugSchema,
  title: z.string().trim().min(1).max(200),
  kind: KindSchema.default("page"),
  bodyMd: z.string().max(MAX_PAGE_BODY),
  published: z.boolean().default(false),
});
export type NewPageInput = z.infer<typeof NewPage>;

const CreateInput = NewPage.extend({ actor: Actor }).strict();
const UpdateInput = z
  .object({
    actor: Actor,
    pageId: z.string().min(1).max(120),
    slug: SlugSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
    kind: KindSchema.optional(),
    bodyMd: z.string().max(MAX_PAGE_BODY).optional(),
    published: z.boolean().optional(),
  })
  .strict();
const ImportInput = z
  .object({
    actor: Actor,
    mode: z.enum(["create_only", "upsert"]).default("create_only"),
    pages: z.array(NewPage).min(1).max(MAX_IMPORT_PAGES),
  })
  .strict();
const RestoreInput = z.object({ actor: Actor, pageId: z.string().min(1).max(120), versionId: z.string().min(1).max(120), which: z.enum(["after", "before"]).default("after") }).strict();

export interface Page {
  id: string;
  slug: string;
  title: string;
  kind: "page" | "policy";
  bodyMd: string;
  published: boolean;
  updatedAt: string;
}

interface PageRow {
  id: string;
  slug: string;
  title: string;
  kind: string;
  body_md: string;
  published: number;
  updated_at: string;
}

type Snapshot = Pick<Page, "slug" | "title" | "kind" | "bodyMd" | "published">;

const toPage = (r: PageRow): Page => ({ id: r.id, slug: r.slug, title: r.title, kind: r.kind === "policy" ? "policy" : "page", bodyMd: r.body_md, published: r.published === 1, updatedAt: r.updated_at });
const snapshotOf = (p: Snapshot): Snapshot => ({ slug: p.slug, title: p.title, kind: p.kind, bodyMd: p.bodyMd, published: p.published });
const FIELDS: (keyof Snapshot)[] = ["slug", "title", "kind", "bodyMd", "published"];
const changedFields = (a: Snapshot, b: Snapshot): (keyof Snapshot)[] => FIELDS.filter((f) => a[f] !== b[f]);

async function loadRow(env: Env, pageId: string): Promise<PageRow | null> {
  return env.DB.prepare("SELECT id, slug, title, kind, body_md, published, updated_at FROM pages WHERE brand_id = ? AND id = ?").bind(getBrandId(env), pageId).first<PageRow>();
}

async function slugOwner(env: Env, slug: string): Promise<string | null> {
  return (await env.DB.prepare("SELECT id FROM pages WHERE brand_id = ? AND slug = ?").bind(getBrandId(env), slug).first<{ id: string }>())?.id ?? null;
}

function guard(s: Snapshot): void {
  if (s.published) assertNoMarkers({ title: s.title, bodyMd: s.bodyMd }, "page");
}

const VERSION_ACTIONS = ["page.create", "page.update", "page.restore", "page.import", "page.delete"];

export async function listPages(env: Env, rawInput: unknown) {
  const input = z
    .object({
      kind: KindSchema.optional(),
      published: z.boolean().optional(),
      q: z.string().trim().max(120).optional(),
      cursor: z.string().max(100).optional(),
      limit: z.number().int().min(1).max(100).default(50),
    })
    .parse(rawInput ?? {});
  const where = ["brand_id = ?"];
  const params: (string | number)[] = [getBrandId(env)];
  if (input.kind) (where.push("kind = ?"), params.push(input.kind));
  if (input.published !== undefined) (where.push("published = ?"), params.push(input.published ? 1 : 0));
  if (input.q) (where.push("(title LIKE ? ESCAPE '\\' OR slug LIKE ? ESCAPE '\\')"), params.push(`%${likeEscape(input.q)}%`, `%${likeEscape(input.q)}%`));
  if (input.cursor) (where.push("slug > ?"), params.push(input.cursor));
  const rows = (
    await env.DB.prepare(`SELECT id, slug, title, kind, published, updated_at, length(body_md) AS body_length FROM pages WHERE ${where.join(" AND ")} ORDER BY slug LIMIT ?`)
      .bind(...params, input.limit + 1)
      .all<{ id: string; slug: string; title: string; kind: string; published: number; updated_at: string; body_length: number }>()
  ).results;
  const page = rows.slice(0, input.limit);
  return {
    pages: page.map((r) => ({ id: r.id, slug: r.slug, title: r.title, kind: r.kind, published: r.published === 1, updatedAt: r.updated_at, bodyLength: r.body_length })),
    nextCursor: rows.length > input.limit ? page[page.length - 1]!.slug : null,
  };
}

export async function getPage(env: Env, pageId: string): Promise<{ page: Page }> {
  const row = await loadRow(env, pageId);
  if (!row) throw notFound("page");
  return { page: toPage(row) };
}

export async function createPage(env: Env, rawInput: unknown): Promise<{ page: Page }> {
  const input = CreateInput.parse(rawInput);
  const brandId = getBrandId(env);
  if (await slugOwner(env, input.slug)) throw new ServiceError("slug_taken", `a page with the slug "${input.slug}" already exists`, 409);
  const snap = snapshotOf(input);
  guard(snap);
  const id = newId("pg");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO pages (id, brand_id, slug, title, kind, body_md, published) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, brandId, snap.slug, snap.title, snap.kind, snap.bodyMd, snap.published ? 1 : 0),
    auditStatement(env, input.actor, "page.create", "pages", id, { changed: FIELDS, snapshot: snap }),
    ...(snap.published ? [bumpVersionStatement(env)] : []),
  ]);
  return getPage(env, id);
}

export async function updatePage(env: Env, rawInput: unknown): Promise<{ page: Page; changed: string[] }> {
  const input = UpdateInput.parse(rawInput);
  const brandId = getBrandId(env);
  const row = await loadRow(env, input.pageId);
  if (!row) throw notFound("page");
  const before = toPage(row);
  const next: Snapshot = {
    slug: input.slug ?? before.slug,
    title: input.title ?? before.title,
    kind: input.kind ?? before.kind,
    bodyMd: input.bodyMd ?? before.bodyMd,
    published: input.published ?? before.published,
  };
  const changed = changedFields(snapshotOf(before), next);
  if (changed.length === 0) return { page: before, changed: [] };
  if (next.slug !== before.slug) {
    const owner = await slugOwner(env, next.slug);
    if (owner && owner !== before.id) throw new ServiceError("slug_taken", `a page with the slug "${next.slug}" already exists`, 409);
  }
  guard(next);
  // A page that predates the audit log has no earlier version: keep its previous state once, so the first edit can be undone.
  const hasHistory = await env.DB.prepare(`SELECT 1 AS ok FROM audit_log WHERE brand_id = ? AND entity = 'pages' AND entity_id = ? AND action IN (${placeholders(VERSION_ACTIONS.length)}) LIMIT 1`)
    .bind(brandId, before.id, ...VERSION_ACTIONS)
    .first();
  await env.DB.batch([
    env.DB.prepare("UPDATE pages SET slug = ?, title = ?, kind = ?, body_md = ?, published = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(next.slug, next.title, next.kind, next.bodyMd, next.published ? 1 : 0, brandId, before.id),
    auditStatement(env, input.actor, "page.update", "pages", before.id, { changed, snapshot: next, ...(hasHistory ? {} : { before: snapshotOf(before) }) }),
    ...(before.published || next.published ? [bumpVersionStatement(env)] : []),
  ]);
  return { page: (await getPage(env, before.id)).page, changed };
}

export async function deletePage(env: Env, actor: string, pageId: string): Promise<{ ok: true }> {
  const row = await loadRow(env, pageId);
  if (!row) throw notFound("page");
  const page = toPage(row);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM pages WHERE brand_id = ? AND id = ?").bind(getBrandId(env), pageId),
    auditStatement(env, Actor.parse(actor), "page.delete", "pages", pageId, { changed: FIELDS, snapshot: snapshotOf(page) }),
    ...(page.published ? [bumpVersionStatement(env)] : []),
  ]);
  return { ok: true };
}

export async function pageVersions(env: Env, pageId: string) {
  const rows = (
    await env.DB.prepare(
      `SELECT id, action, actor, diff_json, created_at FROM audit_log WHERE brand_id = ? AND entity = 'pages' AND entity_id = ? AND action IN (${placeholders(VERSION_ACTIONS.length)}) ORDER BY created_at DESC, rowid DESC LIMIT 10`,
    )
      .bind(getBrandId(env), pageId, ...VERSION_ACTIONS)
      .all<{ id: string; action: string; actor: string; diff_json: string | null; created_at: string }>()
  ).results;
  return {
    versions: rows.map((r) => {
      const diff = (safeJson(r.diff_json) ?? {}) as { changed?: string[]; snapshot?: Snapshot; before?: Snapshot };
      return { id: r.id, action: r.action, actor: r.actor, createdAt: r.created_at, changed: diff.changed ?? [], snapshot: diff.snapshot ?? null, ...(diff.before ? { before: diff.before } : {}) };
    }),
  };
}

export async function restorePage(env: Env, rawInput: unknown): Promise<{ page: Page }> {
  const input = RestoreInput.parse(rawInput);
  const brandId = getBrandId(env);
  const entry = await env.DB.prepare("SELECT diff_json FROM audit_log WHERE brand_id = ? AND entity = 'pages' AND entity_id = ? AND id = ? AND action IN (" + placeholders(VERSION_ACTIONS.length) + ")")
    .bind(brandId, input.pageId, input.versionId, ...VERSION_ACTIONS)
    .first<{ diff_json: string | null }>();
  if (!entry) throw notFound("version");
  const diff = (safeJson(entry.diff_json) ?? {}) as { snapshot?: unknown; before?: unknown };
  const parsed = NewPage.safeParse(input.which === "before" ? diff.before : diff.snapshot);
  if (!parsed.success) throw new ServiceError("version_unavailable", "that version has no saved copy of the page", 409);
  const snap = snapshotOf(parsed.data);
  guard(snap);
  const existing = await loadRow(env, input.pageId);
  const owner = await slugOwner(env, snap.slug);
  if (owner && owner !== input.pageId) throw new ServiceError("slug_taken", `a page with the slug "${snap.slug}" already exists`, 409);
  const wasPublished = existing ? existing.published === 1 : false;
  await env.DB.batch([
    existing
      ? env.DB.prepare("UPDATE pages SET slug = ?, title = ?, kind = ?, body_md = ?, published = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(snap.slug, snap.title, snap.kind, snap.bodyMd, snap.published ? 1 : 0, brandId, input.pageId)
      : env.DB.prepare("INSERT INTO pages (id, brand_id, slug, title, kind, body_md, published) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(input.pageId, brandId, snap.slug, snap.title, snap.kind, snap.bodyMd, snap.published ? 1 : 0),
    auditStatement(env, input.actor, "page.restore", "pages", input.pageId, { changed: existing ? changedFields(snapshotOf(toPage(existing)), snap) : FIELDS, snapshot: snap, restoredFrom: input.versionId }),
    ...(wasPublished || snap.published ? [bumpVersionStatement(env)] : []),
  ]);
  return getPage(env, input.pageId);
}

export async function importPages(env: Env, rawInput: unknown) {
  const parsed = ImportInput.safeParse(rawInput);
  if (!parsed.success) throw parsed.error;
  const input = parsed.data;
  const brandId = getBrandId(env);

  const issues: string[] = [];
  const seen = new Set<string>();
  input.pages.forEach((p, i) => {
    if (seen.has(p.slug)) issues.push(`pages.${i}.slug: "${p.slug}" appears twice in this import`);
    seen.add(p.slug);
    if (p.published && (hasMarker(p.bodyMd) || hasMarker(p.title))) issues.push(`pages.${i}.bodyMd: published pages must not contain [CONFIRM or [TODO markers (save as unpublished or remove them)`);
  });
  if (issues.length > 0) throw new ServiceError("invalid_input", "the import was not applied", 400, { issues });

  const slugs = input.pages.map((p) => p.slug);
  const existing = (
    await env.DB.prepare(`SELECT id, slug, title, kind, body_md, published, updated_at FROM pages WHERE brand_id = ? AND slug IN (${placeholders(slugs.length)})`)
      .bind(brandId, ...slugs)
      .all<PageRow>()
  ).results;
  const bySlug = new Map(existing.map((r) => [r.slug, r]));

  const statements: D1PreparedStatement[] = [];
  const skipped: string[] = [];
  let created = 0;
  let updated = 0;
  let touchesPublic = false;
  for (const p of input.pages) {
    const snap = snapshotOf(p);
    const row = bySlug.get(p.slug);
    if (!row) {
      const id = newId("pg");
      statements.push(
        env.DB.prepare("INSERT INTO pages (id, brand_id, slug, title, kind, body_md, published) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(id, brandId, snap.slug, snap.title, snap.kind, snap.bodyMd, snap.published ? 1 : 0),
        auditStatement(env, input.actor, "page.create", "pages", id, { changed: FIELDS, snapshot: snap, via: "import" }),
      );
      created++;
      touchesPublic ||= snap.published;
    } else if (input.mode === "create_only") {
      skipped.push(p.slug);
    } else {
      const before = toPage(row);
      const changed = changedFields(snapshotOf(before), snap);
      if (changed.length === 0) {
        skipped.push(p.slug);
        continue;
      }
      statements.push(
        env.DB.prepare("UPDATE pages SET title = ?, kind = ?, body_md = ?, published = ?, updated_at = datetime('now') WHERE brand_id = ? AND id = ?").bind(snap.title, snap.kind, snap.bodyMd, snap.published ? 1 : 0, brandId, row.id),
        auditStatement(env, input.actor, "page.update", "pages", row.id, { changed, snapshot: snap, before: snapshotOf(before), via: "import" }),
      );
      updated++;
      touchesPublic ||= before.published || snap.published;
    }
  }
  if (statements.length > 0) {
    statements.push(auditStatement(env, input.actor, "page.import", "pages", null, { created, updated, skipped: skipped.length, mode: input.mode }));
    if (touchesPublic) statements.push(bumpVersionStatement(env));
    await env.DB.batch(statements);
  }
  return { created, updated, skipped };
}
