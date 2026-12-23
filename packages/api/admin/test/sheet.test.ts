import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain browser JS module
import { findColumn, normHeader, readSheet, saveBlob, SheetError, writeCsv, writeXlsx } from "../public/js/lib/sheet.js";

const fx = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const utf8 = (s: string) => new TextEncoder().encode(s);
const failCode = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(SheetError);
    return (e as { code: string }).code;
  }
  throw new Error("expected SheetError");
};

/** Copy of a zip with a few bytes of one entry's data flipped (found via its local header). */
function damageEntry(zip: Uint8Array, name: string): Uint8Array {
  const out = zip.slice();
  const dv = new DataView(out.buffer);
  const nameBytes = utf8(name);
  for (let i = 0; i + 30 < out.length; i++) {
    if (dv.getUint32(i, true) !== 0x04034b50 || dv.getUint16(i + 26, true) !== nameBytes.length) continue;
    if (new TextDecoder().decode(out.subarray(i + 30, i + 30 + nameBytes.length)) !== name) continue;
    const start = i + 30 + nameBytes.length + dv.getUint16(i + 28, true);
    const size = Math.min(dv.getUint32(i + 18, true), 12);
    for (let k = 0; k < size; k++) out[start + 4 + k] ^= 0x5a;
    return out;
  }
  throw new Error("entry not found");
}

describe("DSers template fixtures", () => {
  it("reads the 4 product columns (full-width brackets kept)", async () => {
    const r = await readSheet(fx("dsers-import_products.xlsx"), "dsers-import_products.xlsx");
    expect(r.format).toBe("xlsx");
    expect(r.headers).toEqual(["product_id", "SKU（your product SKU）", "Supplier_url（Optional）", "SKU（Supplier SKU）（Optional）"]);
    expect(r.rows).toEqual([]);
  });
  it("reads the 24 order columns, whatever the cell number format", async () => {
    const r = await readSheet(fx("dsers-import_orders.xlsx"), "dsers-import_orders.xlsx");
    expect(r.sheetName).toBe("import_orders_demo (1)");
    expect(r.headers).toEqual([
      "Order_number", "Date", "Country(Short Name of Country)", "Product_id", "Sku", "Product_count", "Order_memo", "Contact_person",
      "Mobile_no", "Email(Optional)", "Address", "Address2", "Province", "City", "ZIP", "RUT(Chile; Optional)",
      "Personal Clearance ID(Korea, Oman; Optional)", "Passport/Alien registration Card Number(Korea, Oman; Optional)",
      "CPF(Brazil; Optional)", "Turkish ID Number(Turkey; Optional)", "Passport Number(Turkey; Optional)", "RUC(Peru; Optional)",
      "RFC/CURP(Mexico; Optional)", "Birthday(Brazil; Optional)example:DDMMYYYY",
    ]);
    expect(r.headers).toHaveLength(24);
    expect(r.rows).toEqual([]);
  });
  it("works from a Blob/File, with the name deciding the format", async () => {
    const blob = new Blob([fx("dsers-import_products.xlsx")]);
    expect((await readSheet(blob, "x.XLSX")).headers).toHaveLength(4);
    const file = new File([fx("dsers-import_products.xlsx")], "tpl.xlsx");
    expect((await readSheet(file)).format).toBe("xlsx");
    expect((await readSheet(fx("dsers-import_products.xlsx").buffer.slice(0) as ArrayBuffer, "a.xlsx")).headers).toHaveLength(4);
  });
});

describe("xlsx variants", () => {
  it("reads an openpyxl workbook with shared strings, numbers, rich text and gaps", async () => {
    const r = await readSheet(fx("sheet-openpyxl-shared.xlsx"), "a.xlsx");
    expect(r.sheetName).toBe("Products");
    expect(r.headers).toEqual(["product_id", "SKU（your product SKU）", "Qty", "Note"]);
    expect(r.rows).toEqual([
      ["p-1", "SKU-001", "3", "plain"],
      ["p-2", "00123", "7.5", "leading zeros kept as text"],
      ["p-3", "SKU-003", "", "Rich bold text & <more>"],
      ["p-4", "日本語 émoji 😀", "", "padded"],
    ]);
  });
  it.each(["sheet-handbuilt-deflated.xlsx", "sheet-handbuilt-mixed.xlsx"])("reads %s (deflate/stored, rels, gaps, entities, raw numbers)", async (name) => {
    const r = await readSheet(fx(name), name);
    expect(r.sheetName).toBe("Data & more"); // first sheet is empty, the second has data
    expect(r.headers).toEqual(["", "Order", "", "Rich Header", "", "Inline"]);
    expect(r.rows).toEqual([
      ["", "412345678", "", "Tom & Jerry <3 \"q\" 'a' 😀 A", "TRUE", "#N/A"],
      ["formula text", "1E+15", "123456789012345678", "a\rb _x0041_", "", ""],
    ]);
  });
  it("actually contains both stored and deflated entries in the mixed fixture", () => {
    const b = fx("sheet-handbuilt-mixed.xlsx");
    const dv = new DataView(b.buffer, b.byteOffset, b.length);
    const methods = new Set<number>();
    for (let i = 0; i + 30 < b.length; i++) if (dv.getUint32(i, true) === 0x04034b50) methods.add(dv.getUint16(i + 8, true));
    expect([...methods].sort()).toEqual([0, 8]);
  });
});

describe("xlsx writer", () => {
  const tricky = [
    ["quote \" and, comma", "line1\nline2", "crlf\r\nend"],
    ["emoji 😀 café ñ 日本", "0412345678", "+61 412 345 678"],
    ["+61412345678", "00012", "12345678901234567890123"],
    ["<tag> & &amp; \"x\" 'y'", "_x0041_ literal", "tab\there"],
    ["", "x", ""],
    ["ctrl\u0001\u0008\u000b\u001fstripped", "a\u0000b", "lone\ud800surrogate"],
  ];
  it("round-trips tricky values as text", async () => {
    const blob = writeXlsx({ sheetName: "My Sheet", headers: ["SKU（a）", "Phone", "Notes"], rows: tricky });
    expect(blob.type).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    const r = await readSheet(blob, "out.xlsx");
    expect(r.sheetName).toBe("My Sheet");
    expect(r.headers).toEqual(["SKU（a）", "Phone", "Notes"]);
    expect(r.rows).toEqual([
      ["quote \" and, comma", "line1\nline2", "crlf\r\nend"],
      ["emoji 😀 café ñ 日本", "0412345678", "+61 412 345 678"],
      ["+61412345678", "00012", "12345678901234567890123"],
      ["<tag> & &amp; \"x\" 'y'", "_x0041_ literal", "tab\there"],
      ["", "x", ""],
      ["ctrlstripped", "ab", "lonesurrogate"],
    ]);
  });
  it("trims on read but keeps inner spacing; sanitises the sheet name", async () => {
    const r = await readSheet(writeXlsx({ sheetName: "a/b:c*d?[e]'", headers: [" H "], rows: [["  x  y  "]] }), "o.xlsx");
    expect(r.headers).toEqual(["H"]);
    expect(r.rows).toEqual([["x  y"]]);
    expect(r.sheetName).toBe("a b c d  e");
    expect((await readSheet(writeXlsx({ sheetName: "", headers: ["h"], rows: [] }), "o.xlsx")).sheetName).toBe("Sheet1");
    expect((await readSheet(writeXlsx({ sheetName: "x".repeat(50), headers: ["h"], rows: [] }), "o.xlsx")).sheetName).toHaveLength(31);
  });
  it("round-trips 3000 rows x 24 columns quickly", async () => {
    const headers = Array.from({ length: 24 }, (_, i) => `Col ${i + 1}`);
    const rows = Array.from({ length: 3000 }, (_, i) => headers.map((_, j) => (j === 0 ? `+6140000${String(i).padStart(5, "0")}` : j === 1 ? `0${i}` : `v${i}-${j} "q", é`)));
    const t0 = performance.now();
    const blob = writeXlsx({ headers, rows });
    const r = await readSheet(blob, "big.xlsx");
    const ms = performance.now() - t0;
    expect(r.rows).toEqual(rows);
    expect(r.headers).toEqual(headers);
    expect(ms).toBeLessThan(1500);
  });
  it("writes a package with every required part and text-format styles", async () => {
    const b = await bytesOf(writeXlsx({ headers: ["a"], rows: [["1"]] }));
    const s = new TextDecoder().decode(b);
    for (const part of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml", "xl/styles.xml"]) {
      expect(s).toContain(part);
    }
    expect(s).toContain('numFmtId="49"');
    expect(s).toContain('t="inlineStr"');
    expect(b[0]).toBe(0x50);
  });
  it("sets column widths from content within 10..50", async () => {
    const s = new TextDecoder().decode(await bytesOf(writeXlsx({ headers: ["a", "b".repeat(200), "c".repeat(20)], rows: [] })));
    const widths = [...s.matchAll(/<col [^>]*width="(\d+)"/g)].map((m) => Number(m[1]));
    expect(widths[0]).toBe(10);
    expect(widths[1]).toBe(50);
    expect(widths[2]).toBeGreaterThan(10);
    expect(widths[2]).toBeLessThan(50);
  });
  it("handles empty row sets and ragged rows", async () => {
    expect((await readSheet(writeXlsx({ headers: ["a", "b"], rows: [] }), "x.xlsx")).rows).toEqual([]);
    const r = await readSheet(writeXlsx({ headers: ["a", "b"], rows: [["1"], ["1", "2", "extra"]] }), "x.xlsx");
    expect(r.rows).toEqual([["1", ""], ["1", "2"]]);
  });
});

describe("csv reader", () => {
  const read = (text: string | Uint8Array, name = "t.csv") => readSheet(typeof text === "string" ? utf8(text) : text, name);
  it("handles quotes, doubled quotes, embedded newlines, CRLF/LF/CR and the BOM", async () => {
    const text = '﻿a,b,c\r\n"x, y","say ""hi""","l1\nl2"\r\n1,2,3\n4,5,6\r7,8,9\n';
    const r = await read(text);
    expect(r.format).toBe("csv");
    expect(r.sheetName).toBeNull();
    expect(r.headers).toEqual(["a", "b", "c"]);
    expect(r.rows).toEqual([["x, y", 'say "hi"', "l1\nl2"], ["1", "2", "3"], ["4", "5", "6"], ["7", "8", "9"]]);
  });
  it("skips leading blank lines, pads/truncates rows, drops empty rows, keeps empty fields", async () => {
    const r = await read("\n\n a , b ,c\n1,2\n,,\n\n1,2,3,4\n,x,\n");
    expect(r.headers).toEqual(["a", "b", "c"]);
    expect(r.rows).toEqual([["1", "2", ""], ["1", "2", "3"], ["", "x", ""]]);
  });
  it("detects ; and tab delimiters, and Excel's sep= line", async () => {
    expect((await read("a;b;c\n1;2;3")).rows).toEqual([["1", "2", "3"]]);
    expect((await read("a\tb\tc\n1\t2\t3")).rows).toEqual([["1", "2", "3"]]);
    expect((await read("sep=|\na|b\n1|2")).headers).toEqual(["a", "b"]);
    expect((await read('a;b\n"1,5";2')).rows).toEqual([["1,5", "2"]]);
    expect((await read("only\n1\n2")).rows).toEqual([["1"], ["2"]]);
  });
  it("decodes UTF-8, falls back to windows-1252, reads UTF-16", async () => {
    expect((await read(utf8("n,v\ncafé,😀"))).rows).toEqual([["café", "😀"]]);
    expect((await read(new Uint8Array([...utf8("n,v\ncaf"), 0xe9, 0x2c, 0x80]))).rows).toEqual([["café", "€"]]);
    const u16 = new Uint8Array([0xff, 0xfe, ...[..."a\tb\n1\tü"].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]);
    expect((await read(u16)).rows).toEqual([["1", "ü"]]);
  });
  it("tolerates a stray quote, an unterminated quote and a trailing delimiter", async () => {
    expect((await read('a,b\n5" pipe,2')).rows).toEqual([['5" pipe', "2"]]);
    expect((await read('a,b\n"open,2\n3')).rows).toEqual([["open,2\n3", ""]]);
    expect((await read("a,b,\n1,2,")).headers).toEqual(["a", "b"]);
  });
  it("accepts a Blob with a name via fileName, mime text/csv or no name at all", async () => {
    const blob = new Blob(["a,b\n1,2"], { type: "text/csv" });
    expect((await readSheet(blob)).rows).toEqual([["1", "2"]]);
    expect((await readSheet(new Blob(["a,b\n1,2"]), "x.CSV")).rows).toEqual([["1", "2"]]);
    expect((await readSheet(utf8("a,b\n1,2"))).rows).toEqual([["1", "2"]]);
  });
  it("parses 5,000 rows well under a second", async () => {
    const lines = ["sku,name,qty"];
    for (let i = 0; i < 5000; i++) lines.push(`SKU-${i},"Name, ${i}",${i}`);
    const t0 = performance.now();
    const r = await read(lines.join("\r\n"));
    expect(performance.now() - t0).toBeLessThan(500);
    expect(r.rows).toHaveLength(5000);
    expect(r.rows[4999]).toEqual(["SKU-4999", "Name, 4999", "4999"]);
  });
});

describe("csv writer", () => {
  const text = async (b: Blob) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await bytesOf(b));
  it("writes RFC 4180 with CRLF and a BOM", async () => {
    const b = writeCsv({ headers: ["a", "b b"], rows: [["x, y", 'q"q'], [" lead", "trail "], ["l1\nl2", "l3\rl4"], ["=SUM(A1)", "+61412345678"], ["", "é😀"]] });
    expect(b.type).toBe("text/csv;charset=utf-8");
    expect(await text(b)).toBe(
      '﻿a,b b\r\n"x, y","q""q"\r\n" lead","trail "\r\n"l1\nl2","l3\rl4"\r\n=SUM(A1),+61412345678\r\n,é😀\r\n',
    );
  });
  it("omits the BOM when asked, and round-trips through the reader", async () => {
    const rows = [["a,b", 'c"d', "e\nf"], ["00123", "+61 4", " x "], ["😀", "é", ""]];
    expect((await text(writeCsv({ headers: ["h1", "h2", "h3"], rows, bom: false }))).startsWith("h1")).toBe(true);
    for (const bom of [true, false]) {
      const r = await readSheet(writeCsv({ headers: ["h1", "h2", "h3"], rows, bom }), "x.csv");
      expect(r.headers).toEqual(["h1", "h2", "h3"]);
      expect(r.rows).toEqual(rows.map((row) => row.map((v) => v.trim())));
    }
  });
});

describe("errors", () => {
  it("refuses .xls, .numbers and other extensions with advice", async () => {
    for (const n of ["a.xls", "a.numbers", "a.ods", "a.pdf"]) {
      const e = await readSheet(utf8("whatever"), n).catch((x) => x);
      expect(e).toBeInstanceOf(SheetError);
      expect(e.code).toBe("unsupported_format");
      expect(e.message).toMatch(/\.xlsx or \.csv/);
    }
  });
  it("recognises OLE2 (.xls / protected) content even under an .xlsx name", async () => {
    const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    expect(await failCode(readSheet(ole, "a.xlsx"))).toBe("unsupported_format");
    expect(await failCode(readSheet(ole))).toBe("unsupported_format");
  });
  it("reports corrupt files", async () => {
    expect(await failCode(readSheet(utf8("this is not a zip"), "a.xlsx"))).toBe("corrupt_file");
    const good = fx("dsers-import_products.xlsx");
    expect(await failCode(readSheet(good.slice(0, good.length - 40), "a.xlsx"))).toBe("corrupt_file"); // truncated: no directory
    expect(await failCode(readSheet(good.slice(0, 600), "a.xlsx"))).toBe("corrupt_file");
    expect(await failCode(readSheet(damageEntry(good, "xl/worksheets/sheet1.xml"), "a.xlsx"))).toBe("corrupt_file"); // deflated data
    expect(await failCode(readSheet(damageEntry(await bytesOf(writeXlsx({ headers: ["a"], rows: [["b"]] })), "xl/worksheets/sheet1.xml"), "a.xlsx"))).toBe("corrupt_file"); // stored: CRC
    expect(await failCode(readSheet(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), "a.xlsx"))).toBe("corrupt_file");
    expect(await failCode(readSheet(new Uint8Array([1, 2, 0, 3, 0, 0]), "a.csv"))).toBe("corrupt_file"); // binary in a .csv
    expect(await failCode(readSheet(new Uint8Array(0), "a.xlsx"))).toBe("corrupt_file");
  });
  it("rejects encrypted and zip64 entries", async () => {
    const enc = (await bytesOf(writeXlsx({ headers: ["a"], rows: [] }))).slice();
    const dv = new DataView(enc.buffer);
    for (let i = 0; i + 46 < enc.length; i++) if (dv.getUint32(i, true) === 0x02014b50) dv.setUint16(i + 8, dv.getUint16(i + 8, true) | 1, true);
    expect(await failCode(readSheet(enc, "a.xlsx"))).toBe("corrupt_file");
    const z64 = (await bytesOf(writeXlsx({ headers: ["a"], rows: [] }))).slice();
    const dv2 = new DataView(z64.buffer);
    for (let i = z64.length - 22; i >= 0; i--) if (dv2.getUint32(i, true) === 0x06054b50) { dv2.setUint32(i + 16, 0xffffffff, true); break; }
    expect(await failCode(readSheet(z64, "a.xlsx"))).toBe("corrupt_file");
  });
  it("reports empty sheets", async () => {
    expect(await failCode(readSheet(utf8(""), "a.csv"))).toBe("empty_sheet");
    expect(await failCode(readSheet(utf8("\r\n  \r\n,,\r\n"), "a.csv"))).toBe("empty_sheet");
    expect(await failCode(readSheet(writeXlsx({ headers: [], rows: [] }), "a.xlsx"))).toBe("empty_sheet");
    expect(await failCode(readSheet(writeXlsx({ headers: ["", ""], rows: [["", ""]] }), "a.xlsx"))).toBe("empty_sheet");
  });
  it("reports files that are too large (5 MB or 20,000 rows)", async () => {
    expect(await failCode(readSheet(new Uint8Array(5 * 1024 * 1024 + 1), "a.csv"))).toBe("too_large");
    expect(await failCode(readSheet(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]), "a.xlsx"))).toBe("too_large");
    const make = (n: number) => ["h", ...Array.from({ length: n }, (_, i) => String(i))].join("\n");
    expect((await readSheet(utf8(make(20000)), "a.csv")).rows).toHaveLength(20000);
    expect(await failCode(readSheet(utf8(make(20001)), "a.csv"))).toBe("too_large");
    const rows = Array.from({ length: 20001 }, (_, i) => [String(i)]);
    expect(await failCode(readSheet(writeXlsx({ headers: ["h"], rows }), "a.xlsx"))).toBe("too_large");
    expect((await readSheet(writeXlsx({ headers: ["h"], rows: rows.slice(0, 20000) }), "a.xlsx")).rows).toHaveLength(20000);
  });
});

describe("header matching", () => {
  it.each([
    ["SKU（your product SKU）", "skuyourproductsku"],
    ["Country(Short Name of Country)", "countryshortnameofcountry"],
    ["  Order_number ", "ordernumber"],
    ["ＳＫＵ　ｉｄ", "skuid"],
    ["Passport/Alien registration Card Number(Korea, Oman; Optional)", "passportalienregistrationcardnumberkoreaomanoptional"],
    ["Product ID #2", "productid2"],
    ["日本語 ヘッダー", "日本語ヘッダー"],
    ["", ""],
  ])("normHeader(%j) = %j", (input, out) => {
    expect(normHeader(input)).toBe(out);
  });
  it("tolerates non-strings", () => {
    expect(normHeader(null)).toBe("");
    expect(normHeader(undefined)).toBe("");
    expect(normHeader(42)).toBe("42");
  });
  const headers = ["Order_number", "SKU（Supplier SKU）（Optional）", "SKU（your product SKU）", "Country(Short Name of Country)", "Sku", "Tracking No."];
  it.each([
    [["order number"], 0],
    [["skuyourproductsku"], 2],
    [["sku"], 4], // exact match beats the earlier prefix matches
    [["supplier sku"], -1], // not a prefix of "skusuppliersku..."
    [["supplier sku", "sku"], 4],
    [["skusuppliersku"], 1],
    [["nope", "country"], 3],
    [["country", "order_number"], 3], // candidate priority beats header order
    [[/^tracking/, "sku"], 5],
    [[/supplier/, "sku"], 1],
    [[/^nothing$/], -1],
    [[], -1],
    [[""], -1],
  ])("findColumn(%j) = %i", (cands, idx) => {
    expect(findColumn(headers, cands)).toBe(idx);
  });
  it("is stable with global regexes and empty header lists", () => {
    const re = /sku/g;
    expect(findColumn(["SKU", "SKU"], [re])).toBe(0);
    expect(findColumn(["SKU", "SKU"], [re])).toBe(0);
    expect(findColumn([], ["a"])).toBe(-1);
  });
});

describe("saveBlob", () => {
  it("returns the blob when there is no document (Node)", () => {
    const b = new Blob(["x"]);
    expect(saveBlob(b, "x.csv")).toBe(b);
  });
});
