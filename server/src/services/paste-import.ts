/**
 * Paste-file importers — one per connector that has a credentials bundle
 * sitting in the drop folder (`D:\Freebuff\copypaste\` from Windows).
 *
 * Every parser returns **only** keys the connector declares; the route filters
 * again against the registry. Values are never logged and never returned.
 */
import { CLOUDFLARE_PASTE_PATH, parseCloudflareBundle } from './cloudflare-import.js';

export interface PasteImporter {
  /** Default file to read when the caller does not pass one. */
  path: string;
  /** Human label, used in errors. */
  label: string;
  parse(text: string): Record<string, string>;
}

export const DARKBLOOM_PASTE_PATH =
  process.env.CONNECTURE_DB_PASTE ?? '/mnt/d/Freebuff/copypaste/darkbloom.txt';

/** Darkbloom's key format is `sk-db-<hex>`. */
const DARKBLOOM_KEY = /sk-db-[A-Za-z0-9]+/;

export function parseDarkbloomBundle(text: string): Record<string, string> {
  const out: Record<string, string> = {};

  const key = text.match(DARKBLOOM_KEY);
  if (key) out.DARKBLOOM_API_KEY = key[0];

  // The bundle mixes prose with a base URL; prefer the /v1 form if present.
  const base = text.match(/https:\/\/[a-z0-9.-]*darkbloom\.[a-z]+\/v1\b/i);
  if (base) out.DARKBLOOM_BASE_URL = base[0].replace(/\/+$/, '');

  return out;
}

export const BUS_PASTE_PATH =
  process.env.CONNECTURE_BUS_PASTE ?? '/mnt/d/Freebuff/copypaste/connecture-bus.txt';

/**
 * The bus bundle is prose with an endpoint table and a key. It lists both a
 * loopback and a LAN endpoint; prefer loopback so a connector on this box does
 * not depend on the LAN address still being current.
 */
export function parseBusBundle(text: string): Record<string, string> {
  const out: Record<string, string> = {};

  const key = text.match(/aibus_[A-Za-z0-9_-]+/);
  if (key) out.CONNECTURE_BUS_KEY = key[0];

  const loopback = text.match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+/);
  const anyUrl = text.match(/https?:\/\/[^\s"'|]+/);
  const url = loopback?.[0] ?? anyUrl?.[0];
  if (url) out.CONNECTURE_BUS_URL = url.replace(/\/+$/, '');

  return out;
}

/** Importers keyed by connector id. */
export const PASTE_IMPORTERS: Record<string, PasteImporter> = {
  cloudflare: {
    path: CLOUDFLARE_PASTE_PATH,
    label: 'Cloudflare',
    parse: parseCloudflareBundle,
  },
  darkbloom: {
    path: DARKBLOOM_PASTE_PATH,
    label: 'Darkbloom',
    parse: parseDarkbloomBundle,
  },
  'connecture_bus': {
    path: BUS_PASTE_PATH,
    label: 'Connecture Bus',
    parse: parseBusBundle,
  },
};
