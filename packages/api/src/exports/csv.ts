// Minimal CSV writer (RFC 4180 quoting) with spreadsheet formula-injection protection. Pure, no I/O.
//
// Customer-supplied text (names, addresses) ends up in files that staff open in Excel or Sheets, where a cell
// starting with `=`, `@`, a tab or a carriage return is treated as a formula. We prefix such cells with a single
// quote. `+` and `-` are also formula starters, but phone numbers legitimately begin with `+`, and DSers needs the
// phone intact, so a leading `+`/`-` is left alone only when the whole cell looks like a phone number or number
// (digits, spaces, dots, parentheses and hyphens); anything else starting with them is prefixed.
// This follows OWASP's CSV-injection guidance as I know it; VERIFY against the current OWASP page before launch.

const NUMBERISH = /^[+-]?[0-9][0-9 ().-]*$/;

export function neutraliseCell(value: string): string {
  if (value === "") return value;
  const first = value[0]!;
  if (first === "=" || first === "@" || first === "\t" || first === "\r") return `'${value}`;
  if ((first === "+" || first === "-") && !NUMBERISH.test(value)) return `'${value}`;
  return value;
}

export function escapeCsvCell(value: string): string {
  const safe = neutraliseCell(value);
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Rows are arrays of strings, already in header order. Lines end with CRLF as RFC 4180 specifies. */
export function toCsv(headers: string[], rows: string[][]): string {
  const lines = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(","));
  return lines.join("\r\n") + "\r\n";
}
