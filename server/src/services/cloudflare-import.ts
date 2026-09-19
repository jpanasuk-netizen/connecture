/**
 * Parses a Cloudflare credential bundle (the kind the dashboard "copy" button
 * produces, dropped into the paste folder).
 *
 * The layout is label-then-value, e.g.
 *     Account ID
 *     55ea94c97776ee32025441aadbe89322
 *
 * Values are never logged and never returned to the client.
 */

export const CLOUDFLARE_PASTE_PATH =
  process.env.CONNECTURE_CF_PASTE ?? '/mnt/d/Freebuff/copypaste/cloudflarekey.txt';

const HEX32 = /^[0-9a-f]{32}$/i;

export function parseCloudflareBundle(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Label-following pairs.
  for (let i = 0; i < lines.length - 1; i += 1) {
    const label = lines[i].toLowerCase();
    const value = lines[i + 1];
    if (/account\s*id/.test(label) && HEX32.test(value)) out.CLOUDFLARE_ACCOUNT_ID = value;
    if (/access\s*key/.test(label) && !/secret/i.test(label) && /^[A-Za-z0-9]{16,64}$/.test(value)) {
      out.R2_ACCESS_KEY_ID = value;
    }
    if (/secret\s*access/.test(label) && value.length >= 32) out.R2_SECRET_ACCESS_KEY = value;
  }

  // A scoped API token is preferred over the global key / user token.
  const apiToken = text.match(/cfat_[A-Za-z0-9_-]+/);
  if (apiToken) out.CLOUDFLARE_API_TOKEN = apiToken[0];

  const endpoint = text.match(/https:\/\/[a-z0-9-]+\.r2\.cloudflarestorage\.com/i);
  if (endpoint) out.R2_ENDPOINT = endpoint[0];

  // Fallback: the account id is the bare 32-hex line when no label precedes it.
  if (!out.CLOUDFLARE_ACCOUNT_ID) {
    const bare = lines.find((l) => HEX32.test(l));
    if (bare) out.CLOUDFLARE_ACCOUNT_ID = bare;
  }

  return out;
}
