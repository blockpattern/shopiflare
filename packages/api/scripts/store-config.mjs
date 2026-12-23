// Reads and changes the few values in a store's wrangler.jsonc that the scripts own, leaving its comments and layout alone.
export const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
export const AUD_TAG = /^[0-9a-f]{64}$/i;
export const TEAM = /^(https:\/\/)?[a-z0-9-]+(\.cloudflareaccess\.com\/?)?$/i;

const get = (text, key) => new RegExp(`^\\s*"${key}":\\s*"([^"]*)"`, "m").exec(text)?.[1] ?? /** on one line with others */ new RegExp(`[{,]\\s*"${key}":\\s*"([^"]*)"`).exec(text)?.[1] ?? "";

export function readConfig(text) {
  const out = {};
  for (const k of ["ADMIN_HOSTNAME", "CF_ACCESS_TEAM_DOMAIN", "CF_ACCESS_AUD", "STRIPE_PUBLISHABLE_KEY", "database_id", "database_name", "bucket_name"]) out[k] = get(text, k);
  return out;
}

/** The key must already be in the file. */
export function setConfig(text, key, value) {
  const re = new RegExp(`("${key}":\\s*)"[^"]*"`);
  if (!re.test(text)) throw new Error(`wrangler.jsonc has no "${key}"`);
  return text.replace(re, (_, k) => `${k}${JSON.stringify(value)}`);
}
