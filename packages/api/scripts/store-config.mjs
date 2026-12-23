// Reads and changes the few values in a store's wrangler.jsonc that the scripts own, leaving its comments and layout alone.
export const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
export const AUD_TAG = /^[0-9a-f]{64}$/i;
export const TEAM = /^(https:\/\/)?[a-z0-9-]+(\.cloudflareaccess\.com\/?)?$/i;

const get = (text, key) => new RegExp(`^\\s*"${key}":\\s*"([^"]*)"`, "m").exec(text)?.[1] ?? /** on one line with others */ new RegExp(`[{,]\\s*"${key}":\\s*"([^"]*)"`).exec(text)?.[1] ?? "";

export function readConfig(text) {
  const out = {};
  for (const k of ["ADMIN_HOSTNAME", "CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "STRIPE_PUBLISHABLE_KEY", "EMAIL_FROM", "account_id", "database_id", "database_name", "bucket_name"]) out[k] = get(text, k);
  return out;
}

/** The key must already be in the file. */
export function setConfig(text, key, value) {
  const re = new RegExp(`("${key}":\\s*)"[^"]*"`);
  if (!re.test(text)) throw new Error(`wrangler.jsonc has no "${key}"`);
  return text.replace(re, (_, k) => `${k}${JSON.stringify(value)}`);
}

/** Like setConfig, for a value that may not be in the file yet: it is added on a line of its own under `after`, a key that is there. */
export function addConfig(text, key, value, after) {
  if (get(text, key) || new RegExp(`"${key}":\\s*"`).test(text)) return setConfig(text, key, value);
  const m = new RegExp(`^([ \\t]*)"${after}":\\s*"[^"]*"(,?)`, "m").exec(text);
  if (!m) throw new Error(`wrangler.jsonc has no "${after}" on a line of its own`);
  const end = m.index + m[0].length;
  return `${text.slice(0, end)}${m[2] ? "" : ","}\n${m[1]}${JSON.stringify(key)}: ${JSON.stringify(value)}${m[2]}${text.slice(end)}`;
}

/** "My Shop <orders@mail.myshop.com>" or only the address. */
export const SENDER = /^(?:[^<>"\\\u0000-\u001f]{1,80} <[^\s@<>"'\\]+@(?:[a-z0-9-]+\.)+[a-z]{2,}>|[^\s@<>"'\\]+@(?:[a-z0-9-]+\.)+[a-z]{2,})$/i;

/** The address people also try: www for a plain domain, the plain domain for www. "" for a name such as shop.myshop.com, where nobody does. */
export function twin(domain) {
  if (domain.startsWith("www.")) return domain.slice(4);
  const n = domain.split(".").length;
  return n === 2 || (n === 3 && /\.(com?|net|org|gov|edu|ac|id)\.[a-z]{2}$/.test(domain)) ? `www.${domain}` : "";
}
