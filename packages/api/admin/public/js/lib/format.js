const nf = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
/** Integer minor units + currency symbol -> "A$25.99". Two-decimal currencies only (the platform's supported set). */
export function money(minor, symbol = "$") {
  if (minor === null || minor === undefined) return "–";
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(minor));
  return `${sign}${symbol}${nf(Math.floor(abs / 100))}.${String(abs % 100).padStart(2, "0")}`;
}
/** "25.99" (user input) -> 2599, or null when invalid. Never uses floats for the stored value. */
export function parseMoney(text) {
  const m = /^\s*(\d{1,9})(?:[.,](\d{1,2}))?\s*$/.exec(String(text));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0") || 0);
}
export function minorToInput(minor) {
  if (minor === null || minor === undefined) return "";
  const abs = Math.abs(Math.trunc(minor));
  return `${minor < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}
const dtf = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const df = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
/** D1 timestamps are UTC text without a zone ("2026-12-01 22:48:00"); treat them as UTC. */
export function parseTs(ts) {
  if (!ts) return null;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(ts) ? ts : ts.replace(" ", "T") + "Z";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
export const dateTime = (ts) => (parseTs(ts) ? dtf.format(parseTs(ts)) : "–");
export const date = (ts) => (parseTs(ts) ? df.format(parseTs(ts)) : "–");
export function relative(ts) {
  const d = parseTs(ts);
  if (!d) return "–";
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 14) return `${Math.floor(s / 86400)} d ago`;
  return df.format(d);
}
export const plural = (n, one, many = one + "s") => `${nf(n)} ${n === 1 ? one : many}`;
export const number = nf;
