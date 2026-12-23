import type { DsersVariantState, ImportCandidate, ImportPreviewResponse, ImportPreviewRow, ImportRowIn } from "./types.ts";
import { productRowSignature } from "./templates.ts";

// Pure helpers for the DSers products hand-off: the sent / changed / mapped state of a source, SKU normalisation, and the matching of
// rows of a DSers `import_products` file to the variants we already have. No database access and no I/O here, so everything is unit tested.
// CPU: a Worker on the Free plan has 10 ms per request, so exact matches and the hash signals (same SKU without punctuation, same supplier
// link, same supplier SKU) are O(1) lookups and the expensive pair-by-pair comparison (contains / Levenshtein) runs only for rows that
// found no exact match, under a fixed work budget (`FUZZY_PAIR_BUDGET`). When the budget is spent the remaining rows still get the hash
// signals and a note says the close comparison was skipped.

// ------------------------------------------------------------------ state of a source

export type DsersSourceState = Exclude<DsersVariantState, "no_source">;

export interface DsersStateInput {
  /** The product's current slug (used as product_id until the first export freezes dsers_product_id). */
  productSlug: string;
  sku: string;
  dsersProductId: string | null;
  supplierUrl: string | null;
  supplierSku: string | null;
  sentAt: string | null;
  sentSig: string | null;
  mappedAt: string | null;
}

/** The product_id DSers has (frozen at the first export), else the one the next export would send. */
export const plannedProductId = (s: Pick<DsersStateInput, "dsersProductId" | "productSlug">): string => s.dsersProductId ?? s.productSlug;

/** unsent: never sent. changed: sent, but one of the four values differs from what was sent. sent: sent, not yet mapped. mapped: owner ticked it. */
export function dsersSourceState(s: DsersStateInput): DsersSourceState {
  if (!s.sentAt) return "unsent";
  const now = productRowSignature({ productId: plannedProductId(s), sku: s.sku, supplierUrl: s.supplierUrl, supplierSku: s.supplierSku });
  if (s.sentSig !== now) return "changed";
  return s.mappedAt ? "mapped" : "sent";
}

// ------------------------------------------------------------------ normalisation

/** Exact-match key: trim, Unicode NFKC (full-width letters and ligatures fold to plain ones), upper case, runs of whitespace become one space. */
export function normaliseSku(text: string): string {
  return text.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase();
}

/** Like normaliseSku with every character that is not a letter or digit removed ("rm go-max" and "RMGOMAX" are the same). */
export function squashSku(text: string): string {
  return normaliseSku(text).replace(/[^\p{L}\p{N}]+/gu, "");
}

/** host + path of a link, query and fragment ignored, "www." and a trailing slash dropped, lower case. null when it is not a usable link. */
export function urlKey(text: string | null | undefined): string | null {
  const t = (text ?? "").trim();
  if (!t) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (!host.includes(".")) return null;
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the raw path
  }
  path = path.replace(/\/+$/, "").toLowerCase();
  return `${host}${path}`;
}

/** Two links are "the same" for matching when host + path are equal; when either cannot be parsed, a trimmed text compare is used. */
export function sameUrl(a: string | null | undefined, b: string | null | undefined): boolean {
  const ka = urlKey(a);
  const kb = urlKey(b);
  if (ka !== null && kb !== null) return ka === kb;
  return (a ?? "").trim() === (b ?? "").trim();
}

// ------------------------------------------------------------------ distance

/** Plain Levenshtein edit distance (insert, delete, replace). */
export function levenshtein(a: string, b: string): number {
  return levenshteinBounded(a, b, Math.max(a.length, b.length)).distance;
}

/**
 * Levenshtein with a ceiling: returns `distance > max` (exactly max + 1) as soon as it is certain the distance exceeds `max`.
 * Only the band of width 2*max+1 around the diagonal is filled. `cells` is the work done (for the CPU budget).
 */
export function levenshteinBounded(a: string, b: string, max: number): { distance: number; cells: number } {
  const la = a.length;
  const lb = b.length;
  if (a === b) return { distance: 0, cells: 0 };
  if (Math.abs(la - lb) > max) return { distance: max + 1, cells: 0 };
  if (la === 0 || lb === 0) return { distance: Math.max(la, lb) > max ? max + 1 : Math.max(la, lb), cells: 0 };
  const big = max + 1;
  let prev = new Array<number>(lb + 1).fill(big);
  let cur = new Array<number>(lb + 1).fill(big);
  for (let j = 0; j <= Math.min(lb, max); j++) prev[j] = j;
  let cells = 0;
  for (let i = 1; i <= la; i++) {
    const from = Math.max(1, i - max);
    const to = Math.min(lb, i + max);
    cur.fill(big);
    if (from === 1) cur[0] = i <= max ? i : big;
    let rowMin = cur[0]!;
    for (let j = from; j <= to; j++) {
      cells++;
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      const v = Math.min((prev[j - 1] ?? big) + cost, (prev[j] ?? big) + 1, (cur[j - 1] ?? big) + 1);
      cur[j] = v > big ? big : v;
      if (cur[j]! < rowMin) rowMin = cur[j]!;
    }
    if (rowMin > max) return { distance: big, cells };
    [prev, cur] = [cur, prev];
  }
  const d = prev[lb] ?? big;
  return { distance: d > max ? big : d, cells };
}

/** 1 - distance / longer length. 1 for equal strings (including two empty ones), 0 when nothing is shared. */
export function similarity(a: string, b: string): number {
  const longest = Math.max(a.length, b.length);
  if (longest === 0) return 1;
  return 1 - levenshtein(a, b) / longest;
}

// ------------------------------------------------------------------ matching

/** What matching needs to know about a variant that already exists. `supplier*` and `dsersProductId` come from its primary DSers source. */
export interface VariantRef {
  variantId: string;
  sku: string;
  productTitle: string;
  variantTitle: string;
  productSlug: string;
  supplierUrl: string | null;
  supplierSku: string | null;
  dsersProductId: string | null;
  /** True when the variant has a DSers source (used for `notInFile`). */
  hasDsersSource: boolean;
}

export const MIN_CANDIDATE_SCORE = 0.6;
export const MAX_CANDIDATES = 5;
/** Pair comparisons (contains / Levenshtein) allowed per preview before the close comparison is skipped for the remaining rows. */
export const FUZZY_PAIR_BUDGET = 200_000;
/** Dynamic-programming cells allowed per preview. */
export const FUZZY_CELL_BUDGET = 400_000;

interface Scored {
  ref: VariantRef;
  score: number;
  reasons: string[];
  /** Similarity of the SKUs, to order candidates with equal scores. */
  skuSim: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const trim = (s: string | null | undefined): string => (s ?? "").trim();
const pct = (n: number): string => `${Math.round(n * 100)}%`;

function push(list: string[], text: string): void {
  if (!list.includes(text)) list.push(text);
}

/** Current value vs incoming, for the three fields a file can fill. Empty incoming values never change anything. */
export function computeChanges(row: Pick<ImportRowIn, "productId" | "supplierUrl" | "supplierSku">, target: Pick<VariantRef, "supplierUrl" | "supplierSku" | "dsersProductId">): { changes: ImportPreviewRow["changes"]; conflicts: boolean } {
  const changes: ImportPreviewRow["changes"] = [];
  let conflicts = false;
  const fields: { field: "supplierUrl" | "supplierSku" | "dsersProductId"; current: string | null; incoming: string; same: boolean }[] = [
    { field: "supplierUrl", current: target.supplierUrl, incoming: trim(row.supplierUrl), same: sameUrl(target.supplierUrl, row.supplierUrl) },
    { field: "supplierSku", current: target.supplierSku, incoming: trim(row.supplierSku), same: trim(target.supplierSku) === trim(row.supplierSku) },
    { field: "dsersProductId", current: target.dsersProductId, incoming: trim(row.productId), same: trim(target.dsersProductId) === trim(row.productId) },
  ];
  for (const f of fields) {
    if (f.incoming === "" || f.same) continue;
    changes.push({ field: f.field, current: f.current, incoming: f.incoming });
    if (trim(f.current) !== "") conflicts = true;
  }
  return { changes, conflicts };
}

export function matchRows(rows: ImportRowIn[], variants: VariantRef[]): ImportPreviewResponse {
  // Indexes over the store's variants (built once).
  const byNorm = new Map<string, VariantRef[]>();
  const bySquash = new Map<string, VariantRef[]>();
  const byUrl = new Map<string, VariantRef[]>();
  const bySupplierSku = new Map<string, VariantRef[]>();
  const byProduct = new Map<string, VariantRef[]>();
  const add = (m: Map<string, VariantRef[]>, key: string | null, v: VariantRef): void => {
    if (!key) return;
    const list = m.get(key);
    if (list) list.push(v);
    else m.set(key, [v]);
  };
  const prepared = variants.map((v) => {
    const norm = normaliseSku(v.sku);
    const squash = squashSku(v.sku);
    add(byNorm, norm, v);
    add(bySquash, squash, v);
    add(byUrl, urlKey(v.supplierUrl), v);
    add(bySupplierSku, normaliseSku(trim(v.supplierSku)) || null, v);
    for (const k of new Set([v.productSlug, v.productTitle, v.dsersProductId ?? ""].map((x) => normaliseSku(x)))) add(byProduct, k || null, v);
    return { ref: v, norm, squash };
  });

  // The same SKU twice in the file: both rows are `duplicate` and neither is applied by default.
  const rowsByNorm = new Map<string, number[]>();
  for (const r of rows) {
    const n = normaliseSku(r.sku);
    if (!n) continue;
    const list = rowsByNorm.get(n);
    if (list) list.push(r.index);
    else rowsByNorm.set(n, [r.index]);
  }

  let pairBudget = FUZZY_PAIR_BUDGET;
  let cellBudget = FUZZY_CELL_BUDGET;
  const counts = { exact: 0, suggested: 0, none: 0, duplicate: 0, unchanged: 0, conflicts: 0 };
  const mentioned = new Set<string>();
  const outRows: ImportPreviewRow[] = [];

  for (const row of rows) {
    const sku = trim(row.sku);
    const norm = normaliseSku(row.sku);
    const squash = squashSku(row.sku);
    const dupOf = norm ? (rowsByNorm.get(norm) ?? []).filter((i) => i !== row.index) : [];
    let note: string | null = null;
    let candidates: Scored[] = [];

    // ---- 1. exact normalised SKU
    const exactList = norm ? (byNorm.get(norm) ?? []) : [];
    let exact: VariantRef | null = null;
    if (exactList.length === 1) exact = exactList[0]!;
    else if (exactList.length > 1) {
      // Two store SKUs that differ only by capitals or spacing: an exact (trimmed, case-sensitive) hit wins, otherwise the owner chooses.
      const identical = exactList.filter((v) => v.sku.trim() === sku);
      if (identical.length === 1) exact = identical[0]!;
      else note = "More than one variant has this SKU apart from capitals or spacing: choose the right one.";
    }

    if (exact) {
      candidates = [{ ref: exact, score: 1, reasons: [exact.sku.trim() === sku ? "Same SKU" : "Same SKU apart from capitals or spacing"], skuSim: 1 }];
    } else {
      const found = new Map<string, Scored>();
      const hit = (v: VariantRef, score: number, reason: string, skuSim?: number): void => {
        const cur = found.get(v.variantId);
        if (cur) {
          cur.score = Math.max(cur.score, score);
          push(cur.reasons, reason);
        } else found.set(v.variantId, { ref: v, score, reasons: [reason], skuSim: skuSim ?? 0 });
      };
      const simOf = (v: VariantRef): number => (norm ? similarity(norm, normaliseSku(v.sku)) : 0);

      for (const v of exactList) hit(v, 0.95, "Same SKU apart from capitals or spacing", 1);
      if (squash) for (const v of bySquash.get(squash) ?? []) hit(v, 0.95, "Same SKU apart from punctuation or spaces", 1);
      const key = urlKey(row.supplierUrl);
      const supplierSku = normaliseSku(trim(row.supplierSku));
      if (key) for (const v of byUrl.get(key) ?? []) hit(v, 0.9, "Same supplier link already on this variant", simOf(v));
      if (supplierSku) for (const v of bySupplierSku.get(supplierSku) ?? []) hit(v, 0.85, "Same supplier SKU already on this variant", simOf(v));
      // Link and supplier SKU on the same variant: a much stronger sign than either alone (variants of one product share the link).
      for (const f of found.values()) {
        if (f.reasons.includes("Same supplier link already on this variant") && f.reasons.includes("Same supplier SKU already on this variant")) {
          f.score = Math.max(f.score, 0.95);
          push(f.reasons, "Same supplier link and supplier SKU");
        }
      }
      // Same product named in the file, and a SKU that is at least somewhat like ours.
      const productKey = normaliseSku(row.productId);
      if (productKey && norm) {
        for (const v of byProduct.get(productKey) ?? []) {
          const s = similarity(norm, normaliseSku(v.sku));
          if (s >= 0.5) hit(v, 0.85, `Same product (${trim(row.productId)}) and a similar SKU`, s);
        }
      }

      // Close comparison, only for rows without an exact hit, under the work budget.
      if (norm) {
        if (pairBudget < prepared.length || cellBudget <= 0) note = note ?? "Too many rows to compare closely: only exact and link-based matches were looked for.";
        else {
          pairBudget -= prepared.length;
          for (const p of prepared) {
            if (p.norm === norm) continue;
            const shortLen = Math.min(squash.length, p.squash.length);
            const longLen = Math.max(squash.length, p.squash.length);
            if (squash && shortLen >= 3 && shortLen / longLen >= 0.6 && (p.squash.includes(squash) || squash.includes(p.squash))) {
              hit(p.ref, 0.8, "One SKU contains the other", simOf(p.ref));
            }
            const longest = Math.max(norm.length, p.norm.length);
            const max = Math.floor(longest * 0.25);
            if (Math.abs(norm.length - p.norm.length) <= max) {
              const { distance, cells } = levenshteinBounded(norm, p.norm, max);
              cellBudget -= cells;
              if (distance <= max) {
                const s = 1 - distance / longest;
                if (s >= 0.75) hit(p.ref, s * 0.8, `SKU is very similar (${pct(s)} the same)`, s);
              }
            }
          }
        }
      }

      candidates = [...found.values()]
        .map((c) => ({ ...c, score: round2(c.score) }))
        .filter((c) => c.score >= MIN_CANDIDATE_SCORE)
        .sort((a, b) => b.score - a.score || b.skuSim - a.skuSim || (a.ref.sku < b.ref.sku ? -1 : a.ref.sku > b.ref.sku ? 1 : a.ref.variantId < b.ref.variantId ? -1 : 1))
        .slice(0, MAX_CANDIDATES);
    }

    const best = candidates[0];
    let match: ImportPreviewRow["match"];
    if (dupOf.length > 0) {
      match = "duplicate";
      note = `Same SKU as ${dupOf.length === 1 ? "row" : "rows"} ${dupOf.join(", ")} in this file: only one row can be applied.`;
    } else if (exact) match = "exact";
    else if (best && best.score >= MIN_CANDIDATE_SCORE) match = "suggested";
    else {
      match = "none";
      if (!norm && !best) note = note ?? "This row has no SKU.";
      else note = note ?? "No variant looks like this row. Nothing is created from a file.";
    }

    let changes: ImportPreviewRow["changes"] = [];
    let conflicts = false;
    if (best && match !== "none") {
      ({ changes, conflicts } = computeChanges(row, best.ref));
      mentioned.add(best.ref.variantId);
    }
    if (match === "exact" || match === "suggested") {
      if (changes.length === 0) counts.unchanged++;
      if (conflicts) counts.conflicts++;
    }
    counts[match]++;

    outRows.push({
      index: row.index,
      in: row,
      match,
      candidates: candidates.map((c): ImportCandidate => ({ variantId: c.ref.variantId, sku: c.ref.sku, productTitle: c.ref.productTitle, variantTitle: c.ref.variantTitle, score: c.score, reasons: c.reasons })),
      changes,
      conflicts,
      note,
    });
  }

  // Variants with a DSers source whose SKU is not in the file (a variant that a row was matched or suggested to counts as in the file).
  const fileSkus = new Set(rows.map((r) => normaliseSku(r.sku)).filter(Boolean));
  let notInFile = 0;
  for (const v of variants) if (v.hasDsersSource && !fileSkus.has(normaliseSku(v.sku)) && !mentioned.has(v.variantId)) notInFile++;

  return { rows: outRows, counts, notInFile };
}
