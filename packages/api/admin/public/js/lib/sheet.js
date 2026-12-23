// Dependency-free spreadsheet reader/writer for the admin SPA (.xlsx and .csv). Runs in browsers and in Node 22 (vitest).
// Reading never converts numbers: numeric cells come back as the raw text stored in the file ("0412345678" typed as text
// stays intact; a number-typed cell returns its stored digits). Writing makes every cell text so SKUs, phone numbers and long
// ids are never changed by Excel or DSers.

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 20000;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024; // uncompressed size cap for one zip entry (zip-bomb guard)

export class SheetError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "SheetError";
    this.code = code;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Headers
// ---------------------------------------------------------------------------------------------------------------------

/** "SKU（your product SKU）" -> "skuyourproductsku". NFKC folds full-width brackets/letters; then only letters and digits stay. */
export function normHeader(text) {
  return String(text ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * Index of the first header matching a candidate, or -1. Candidates are tried in priority order. A string candidate matches
 * normHeader(header) exactly or as a prefix (an exact match is preferred over a prefix match for the same candidate);
 * a RegExp is tested against normHeader(header).
 */
export function findColumn(headers, candidates) {
  const norm = (headers || []).map(normHeader);
  for (const cand of candidates || []) {
    if (cand instanceof RegExp) {
      for (let i = 0; i < norm.length; i++) {
        cand.lastIndex = 0;
        if (cand.test(norm[i])) return i;
      }
      continue;
    }
    const c = normHeader(cand);
    if (!c) continue;
    const exact = norm.indexOf(c);
    if (exact !== -1) return exact;
    for (let i = 0; i < norm.length; i++) if (norm[i].startsWith(c)) return i;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading: entry point
// ---------------------------------------------------------------------------------------------------------------------

const UNSUPPORTED_HELP = "Open it in Excel, Numbers or Google Sheets and save/export it as .xlsx or .csv, then try again.";

/** -> { format: "xlsx"|"csv", sheetName: string|null, headers: string[], rows: string[][] } */
export async function readSheet(source, fileName) {
  const size = source && (source.size ?? source.byteLength);
  if (typeof size !== "number") throw new SheetError("corrupt_file", "No file was given.");
  if (size > MAX_BYTES) throw new SheetError("too_large", "This file is larger than 5 MB. Split it into smaller files.");
  const name = String((source && typeof source.name === "string" && source.name) || fileName || "");
  const mime = String((source && typeof source.type === "string" && source.type) || "").toLowerCase();
  let bytes;
  try {
    bytes = await toBytes(source);
  } catch {
    throw new SheetError("corrupt_file", "The file could not be read.");
  }
  const format = pickFormat(name, mime, bytes);
  const t = format === "xlsx" ? await readXlsxTable(bytes) : { sheetName: null, table: readCsvTable(bytes) };
  return { format, ...shape(t.table, t.sheetName) };
}

async function toBytes(source) {
  if (source instanceof Uint8Array) return source;
  if (ArrayBuffer.isView(source)) return new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
  if (source instanceof ArrayBuffer) return new Uint8Array(source);
  if (typeof source.arrayBuffer === "function") return new Uint8Array(await source.arrayBuffer());
  throw new TypeError("unsupported source");
}

const isZip = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const isOle = (b) => b.length >= 4 && b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;

function pickFormat(name, mime, bytes) {
  const ext = (/\.([A-Za-z0-9]+)$/.exec(name) || [])[1]?.toLowerCase() || "";
  let format;
  if (ext === "xlsx" || ext === "xlsm") format = "xlsx";
  else if (ext === "csv" || ext === "tsv" || ext === "txt") format = "csv";
  else if (ext) {
    throw new SheetError("unsupported_format", `".${ext}" files cannot be read here. ${UNSUPPORTED_HELP}`);
  } else if (mime.includes("spreadsheetml")) format = "xlsx";
  else if (mime.includes("csv")) format = "csv";
  else format = isZip(bytes) ? "xlsx" : isOle(bytes) ? "xls" : "csv";
  if (isOle(bytes)) {
    throw new SheetError("unsupported_format", `This looks like an old Excel (.xls) or password-protected workbook. ${UNSUPPORTED_HELP}`);
  }
  if (format === "csv" && isZip(bytes)) format = "xlsx"; // an .xlsx saved with the wrong extension
  return format;
}

/** Raw rows -> { headers, rows } (see readSheet). Throws empty_sheet / too_large. */
function shape(table, sheetName) {
  let h = -1;
  for (let i = 0; i < table.length; i++) {
    if (table[i].some((v) => v.trim() !== "")) {
      h = i;
      break;
    }
  }
  if (h < 0) throw new SheetError("empty_sheet", "The file has no data. The first row must hold the column headings.");
  const headers = Array.from(table[h], (v) => (v ?? "").trim()); // Array.from fills holes of sparse rows
  while (headers.length && headers[headers.length - 1] === "") headers.pop();
  const n = headers.length;
  const rows = [];
  for (let i = h + 1; i < table.length; i++) {
    const r = table[i];
    const out = new Array(n);
    let any = false;
    for (let j = 0; j < n; j++) {
      const v = (r[j] ?? "").trim();
      if (v !== "") any = true;
      out[j] = v;
    }
    if (!any) continue;
    if (rows.length >= MAX_ROWS) throw new SheetError("too_large", `This file has more than ${MAX_ROWS.toLocaleString("en")} rows. Split it into smaller files.`);
    rows.push(out);
  }
  return { sheetName: sheetName ?? null, headers, rows };
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading: CSV
// ---------------------------------------------------------------------------------------------------------------------

function decodeText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const head = bytes.subarray(0, 8192);
  if (head.includes(0)) throw new SheetError("corrupt_file", "This file does not look like a text/CSV file.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes); // strips a UTF-8 BOM
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function readCsvTable(bytes) {
  let text = decodeText(bytes);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let delim = null;
  const sep = /^sep=(.)\r?\n/i.exec(text); // Excel's "sep=;" hint line
  if (sep) {
    delim = sep[1];
    text = text.slice(sep[0].length);
  }
  if (!delim) delim = detectDelimiter(text);
  return parseCsv(text, delim);
}

function detectDelimiter(text) {
  const firstLine = text.slice(0, Math.max(0, text.search(/[\r\n]/)) || undefined);
  const count = (d) => parseCsv(firstLine, d)[0]?.length ?? 0;
  if (count(",") > 1) return ",";
  let best = ",";
  let bestN = 1;
  for (const d of [";", "\t"]) {
    const n = count(d);
    if (n > bestN) {
      best = d;
      bestN = n;
    }
  }
  return best;
}

/** RFC 4180 parser. Tolerant: an unterminated quote runs to the end; a stray quote inside an unquoted field is literal. */
function parseCsv(text, delim) {
  const d = delim.charCodeAt(0);
  const len = text.length;
  const table = [];
  let row = [];
  let nonEmpty = 0;
  let i = 0;
  const endRow = () => {
    // A line with a single empty field is a blank line.
    if (!(row.length === 1 && row[0] === "")) {
      table.push(row);
      if (row.some((v) => v.trim() !== "") && ++nonEmpty > MAX_ROWS + 1) {
        throw new SheetError("too_large", `This file has more than ${MAX_ROWS.toLocaleString("en")} rows. Split it into smaller files.`);
      }
    }
    row = [];
  };
  while (i < len) {
    let field;
    if (text.charCodeAt(i) === 34) {
      // quoted field
      i++;
      let out = "";
      for (;;) {
        const q = text.indexOf('"', i);
        if (q === -1) {
          out += text.slice(i);
          i = len;
          break;
        }
        out += text.slice(i, q);
        if (text.charCodeAt(q + 1) === 34) {
          out += '"';
          i = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
      // anything between the closing quote and the delimiter is kept literally
      let tail = "";
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === d || c === 10 || c === 13) break;
        tail += text[i++];
      }
      field = out + tail;
    } else {
      const start = i;
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === d || c === 10 || c === 13) break;
        i++;
      }
      field = text.slice(start, i);
    }
    row.push(field);
    if (i >= len) break;
    const c = text.charCodeAt(i);
    if (c === d) {
      i++;
      if (i >= len) row.push(""); // trailing delimiter at EOF
    } else {
      // line break: CRLF, LF or CR
      i += c === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
      endRow();
    }
  }
  if (row.length) endRow();
  return table;
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading: XLSX (zip + XML scanner)
// ---------------------------------------------------------------------------------------------------------------------

const textDecoder = new TextDecoder("utf-8");
const corrupt = (why) => new SheetError("corrupt_file", `This file is damaged or is not a real .xlsx workbook (${why}). Re-save it from Excel as .xlsx or .csv.`);

async function readXlsxTable(bytes) {
  const zip = readZipDirectory(bytes);
  const read = async (path) => {
    const e = zip.get(path);
    return e ? textDecoder.decode(await extractEntry(bytes, e)) : null;
  };

  const wbXml = await read("xl/workbook.xml");
  let sheets = []; // [{ name, path }]
  if (wbXml) {
    const relsXml = await read("xl/_rels/workbook.xml.rels");
    const rels = new Map();
    for (const m of (relsXml || "").matchAll(/<Relationship(?=[\s/>])([^>]*?)\/?>/g)) {
      const a = attrs(m[1]);
      if (a.Id && a.Target && (!a.Type || /\/worksheet$/.test(a.Type))) rels.set(a.Id, resolvePath("xl/", a.Target));
    }
    for (const m of wbXml.matchAll(/<sheet(?=[\s/>])([^>]*?)\/?>/g)) {
      const a = attrs(m[1]);
      const rid = a["r:id"] ?? a.id;
      const path = rels.get(rid);
      if (path && zip.has(path)) sheets.push({ name: a.name ?? null, path });
    }
  }
  if (!sheets.length) {
    // No usable workbook.xml/rels: fall back to sheet1.xml, then any worksheet part.
    const paths = zip.has("xl/worksheets/sheet1.xml")
      ? ["xl/worksheets/sheet1.xml"]
      : [...zip.keys()].filter((p) => /^xl\/worksheets\/[^/]+\.xml$/.test(p)).sort();
    if (!paths.length) throw corrupt("no worksheet found");
    sheets = paths.map((path) => ({ name: null, path }));
  }

  const sstXml = await read("xl/sharedStrings.xml");
  const shared = sstXml ? parseSharedStrings(sstXml) : [];
  for (const s of sheets) {
    const table = scanSheet(await read(s.path), shared);
    if (table.some((r) => r.some((v) => v.trim() !== ""))) return { sheetName: s.name, table };
  }
  throw new SheetError("empty_sheet", "The workbook has no data. The first row must hold the column headings.");
}

function attrs(s) {
  const out = {};
  for (const m of s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = unescapeXml(m[2] ?? m[3]);
  return out;
}

function resolvePath(base, target) {
  const parts = (target.startsWith("/") ? target.slice(1) : base + target).split("/");
  const out = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return out.join("/");
}

const ENTITY = /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);|_x([0-9a-fA-F]{4})_/g;
const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** XML entities plus Excel's _xHHHH_ escapes (control characters; "_x005F_" is a literal underscore). */
function unescapeXml(s) {
  if (!s || (s.indexOf("&") === -1 && s.indexOf("_x") === -1)) return s;
  return s.replace(ENTITY, (all, ent, hex) => {
    if (hex !== undefined) return String.fromCharCode(parseInt(hex, 16));
    if (ent[0] !== "#") return NAMED[ent];
    const cp = ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : all;
  });
}

/** Concatenated text of an <si> / <is> body: every <t>, including rich-text runs; phonetic <rPh> parts are ignored. */
function textOf(body) {
  if (body.indexOf("<rPh") !== -1) body = body.replace(/<rPh(?=[\s>])[\s\S]*?<\/rPh>/g, "");
  let out = "";
  for (const m of body.matchAll(/<t(?=[\s/>])[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) out += m[1] ?? "";
  return unescapeXml(stripCdata(out));
}
const stripCdata = (s) => (s.indexOf("<![CDATA[") === -1 ? s : s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, t) => t.replace(/&/g, "&amp;")));

function parseSharedStrings(xml) {
  const out = [];
  for (const m of xml.matchAll(/<si(?=[\s/>])[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) out.push(m[1] ? textOf(m[1]) : "");
  return out;
}

function colIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) & 31);
  return n - 1;
}

/** Worksheet XML -> array of rows (arrays indexed by column; gaps are holes). Rows without cells are skipped. */
function scanSheet(xml, shared) {
  const table = [];
  if (!xml) return table;
  let nonEmpty = 0;
  for (const rm of xml.matchAll(/<row(?=[\s/>])[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const body = rm[1];
    if (!body) continue;
    const row = [];
    let col = 0;
    let any = false;
    for (const cm of body.matchAll(/<c(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = /\br="([A-Za-z]+)\d*"/.exec(cm[1]);
      if (ref) col = colIndex(ref[1]);
      const inner = cm[2];
      if (inner) {
        const v = cellValue(cm[1], inner, shared);
        if (v !== "") {
          row[col] = v;
          if (!any && v.trim() !== "") any = true;
        }
      }
      col++;
    }
    if (!row.length) continue;
    if (any && ++nonEmpty > MAX_ROWS + 1) {
      throw new SheetError("too_large", `This file has more than ${MAX_ROWS.toLocaleString("en")} rows. Split it into smaller files.`);
    }
    table.push(row);
  }
  return table;
}

function cellValue(attrText, inner, shared) {
  const t = /\bt="([^"]*)"/.exec(attrText)?.[1] ?? "n";
  if (t === "inlineStr") {
    const is = /<is(?=[\s>])[^>]*>([\s\S]*?)<\/is>/.exec(inner);
    if (is) return textOf(is[1]);
  }
  const vm = /<v(?=[\s/>])[^>]*?(?:\/>|>([\s\S]*?)<\/v>)/.exec(inner);
  if (!vm || vm[1] === undefined) return "";
  const raw = vm[1];
  if (t === "s") return shared[parseInt(raw, 10)] ?? "";
  if (t === "b") return raw.trim() === "1" ? "TRUE" : "FALSE";
  if (t === "n") return raw;
  return unescapeXml(stripCdata(raw));
}

// ---- zip reader -----------------------------------------------------------------------------------------------------

function readZipDirectory(bytes) {
  const len = bytes.length;
  if (len < 22 || !isZip(bytes)) throw corrupt("not a zip file");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, len);
  let eocd = -1;
  for (let i = len - 22; i >= Math.max(0, len - 22 - 65535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw corrupt("zip directory not found");
  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw corrupt("zip64 is not supported");
  if (cdOffset + cdSize > eocd) throw corrupt("bad zip directory");
  const entries = new Map();
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > len || dv.getUint32(p, true) !== 0x02014b50) throw corrupt("bad zip directory entry");
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    if (p + 46 + nameLen > len) throw corrupt("bad zip directory entry");
    const name = textDecoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (flags & 1) throw corrupt("encrypted entries are not supported");
    if (csize === 0xffffffff || usize === 0xffffffff || offset === 0xffffffff) throw corrupt("zip64 is not supported");
    if (!name.endsWith("/")) entries.set(name, { method, crc, csize, usize, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function extractEntry(bytes, e) {
  if (e.usize > MAX_ENTRY_BYTES) throw new SheetError("too_large", "This workbook expands to too much data.");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (e.offset + 30 > bytes.length || dv.getUint32(e.offset, true) !== 0x04034b50) throw corrupt("bad zip entry");
  const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
  if (start + e.csize > bytes.length) throw corrupt("truncated zip entry");
  const data = bytes.subarray(start, start + e.csize);
  let out;
  if (e.method === 0) out = data;
  else if (e.method === 8) out = await inflateRaw(data);
  else throw corrupt(`unsupported zip compression method ${e.method}`);
  if (out.length !== e.usize || crc32(out) !== e.crc) throw corrupt("zip entry checksum mismatch");
  return out;
}

async function inflateRaw(data) {
  if (typeof DecompressionStream === "undefined") {
    throw new SheetError("unsupported_format", "This browser cannot open .xlsx files. Save the file as .csv instead.");
  }
  try {
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_ENTRY_BYTES) {
        await reader.cancel();
        throw new SheetError("too_large", "This workbook expands to too much data.");
      }
      chunks.push(value);
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total);
    let o = 0;
    for (const c of chunks) {
      out.set(c, o);
      o += c.length;
    }
    return out;
  } catch (err) {
    if (err instanceof SheetError) throw err;
    throw corrupt("compressed data is damaged");
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing: shared helpers
// ---------------------------------------------------------------------------------------------------------------------

let crcTable;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const str = (v) => (v === null || v === undefined ? "" : String(v));

// ---------------------------------------------------------------------------------------------------------------------
// Writing: CSV
// ---------------------------------------------------------------------------------------------------------------------

/** RFC 4180 CSV, CRLF line ends, UTF-8 (BOM by default). Values are written as given (no formula-injection prefixes). */
export function writeCsv({ headers, rows, bom = true }) {
  const field = (v) => {
    const s = str(v);
    return /[",\r\n]/.test(s) || s.startsWith(" ") || s.endsWith(" ") ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(field).join(",")];
  for (const r of rows) lines.push(r.map(field).join(","));
  return new Blob([(bom ? "﻿" : "") + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
}

// ---------------------------------------------------------------------------------------------------------------------
// Writing: XLSX
// ---------------------------------------------------------------------------------------------------------------------

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

// Characters illegal in XML 1.0 (control characters except tab/LF/CR, U+FFFE/FFFF) and unpaired surrogates are dropped.
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;
const SURROGATE = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;
const cleanXml = (s) => s.replace(ILLEGAL, "").replace(SURROGATE, (m) => (m.length === 2 ? m : ""));

function escText(s) {
  return cleanXml(s)
    .replace(/_x(?=[0-9A-Fa-f]{4}_)/g, "_x005F_x") // keep a literal "_x0041_" from being read back as "A"
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\r/g, "&#13;");
}
const escAttr = (s) => cleanXml(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colLetters(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function safeSheetName(name) {
  let s = String(name ?? "").replace(/[\][:*?/\\]/g, " ").trim().replace(/^'+|'+$/g, "");
  s = Array.from(s).slice(0, 31).join("").trim();
  return s || "Sheet1";
}

/** Every cell is a text cell (inline string, text number format) so nothing is ever converted. Header row is bold. */
export function writeXlsx({ sheetName = "Sheet1", headers, rows }) {
  const hdr = headers.map(str);
  const body = rows.map((r) => r.map(str));
  let ncols = Math.max(hdr.length, 1);
  for (const r of body) if (r.length > ncols) ncols = r.length;

  const widths = new Array(ncols).fill(0);
  for (const r of [hdr, ...body]) {
    for (let j = 0; j < r.length; j++) {
      const w = lineWidth(r[j]);
      if (w > widths[j]) widths[j] = w;
    }
  }

  const cell = (ref, v, style) => {
    if (v === "") return "";
    const preserve = /^\s|\s$|[\n\t]/.test(v) ? ' xml:space="preserve"' : "";
    return `<c r="${ref}" s="${style}" t="inlineStr"><is><t${preserve}>${escText(v)}</t></is></c>`;
  };
  const rowXml = (vals, rowNo, style) => {
    let cells = "";
    for (let j = 0; j < vals.length; j++) cells += cell(colLetters(j) + rowNo, vals[j], style);
    return cells ? `<row r="${rowNo}">${cells}</row>` : `<row r="${rowNo}"/>`;
  };

  const parts = [
    XML_HEAD,
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`,
    `<dimension ref="A1:${colLetters(ncols - 1)}${body.length + 1}"/>`,
    '<sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>',
    "<cols>",
  ];
  for (let j = 0; j < ncols; j++) {
    const w = Math.min(50, Math.max(10, Math.ceil(widths[j] * 1.1) + 2));
    parts.push(`<col min="${j + 1}" max="${j + 1}" width="${w}" style="1" customWidth="1"/>`);
  }
  parts.push("</cols><sheetData>", rowXml(hdr, 1, 2));
  for (let i = 0; i < body.length; i++) parts.push(rowXml(body[i], i + 2, 1));
  parts.push("</sheetData></worksheet>");

  const files = [
    ["[Content_Types].xml", `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ["_rels/.rels", `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${XML_HEAD}<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets><sheet name="${escAttr(safeSheetName(sheetName))}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${XML_HEAD}<Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", STYLES_XML()],
    ["xl/worksheets/sheet1.xml", parts.join("")],
  ];
  return new Blob(zipStored(files), { type: XLSX_MIME });
}

/** Display width of a cell (longest line; wide CJK/emoji count double). */
function lineWidth(s) {
  let best = 0;
  for (const line of s.split("\n")) {
    let w = 0;
    for (const ch of line) w += ch.codePointAt(0) >= 0x2e80 ? 2 : 1;
    if (w > best) best = w;
  }
  return best;
}

// cellXfs: 0 = default, 1 = text (numFmtId 49 "@"), 2 = bold text
function STYLES_XML() {
  return (
    `${XML_HEAD}<styleSheet xmlns="${NS_MAIN}">` +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
    '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
    '<xf numFmtId="49" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/></cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    "</styleSheet>"
  );
}

// ---- zip writer (stored, no compression) ----------------------------------------------------------------------------

/** [[name, string|Uint8Array]] -> array of Uint8Array parts forming a zip archive. */
function zipStored(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = enc.encode(name);
    const data = typeof content === "string" ? enc.encode(content) : content;
    const crc = crc32(data);
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, 0, true); // stored
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lh.set(nameBytes, 30);
    parts.push(lh, data);

    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true); // version made by
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);
    central.push(ch);
    offset += lh.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return [...parts, ...central, end];
}

// ---------------------------------------------------------------------------------------------------------------------
// Download
// ---------------------------------------------------------------------------------------------------------------------

/** Browser: starts a download. Without a document (Node, workers) it just returns the blob. */
export function saveBlob(blob, fileName) {
  if (typeof document === "undefined" || typeof URL === "undefined" || !URL.createObjectURL) return blob;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
