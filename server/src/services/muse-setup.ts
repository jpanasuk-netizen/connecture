import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { CONNECTURE_MCP_NAME, connectureMcpServer } from '../mcp/self-config.js';

/**
 * Wiring connecture into Muse's own configuration.
 *
 * Sessions connecture starts get connecture mounted through `session/start`,
 * but a Muse the user launched themselves never sees that. For those, the mount
 * has to live in the file Muse documents for adding MCP servers:
 *
 *   ${XDG_CONFIG_HOME:-$HOME/.config}/muse/settings.json  -> key `mcpServers`
 *
 * Two traps in that file are worth stating, because both are silent:
 *
 *   1. A legacy `mcp_servers` key next to `mcpServers` makes Muse drop the
 *      whole MCP member — every server stops loading while the rest of the
 *      settings still apply. So migrating it is part of installing, not a
 *      tidy-up.
 *   2. Only the exact registered name is honoured; a `connecture` server Muse
 *      already defines is left alone rather than overwritten.
 */

/** The name the remote (published) server registers under, distinct from the local one. */
export const CONNECTURE_REMOTE_NAME = 'connecture-remote';

/** Muse's entry shape, which differs from MSP's (`type`, not `transport`). */
export interface MuseMcpEntry {
  type: 'streamable-http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  mode?: 'optional' | 'required';
  [k: string]: unknown;
}

/** The `mcpServers.connecture` entry, derived from the same URL the MSP mount uses. */
export function museSettingsEntry(port: number): MuseMcpEntry {
  const cfg = connectureMcpServer({ port, transport: 'streamableHttp' });
  // The config type is a union, so narrow rather than trust the request: the
  // whole point of deriving the entry here is that there is exactly one source
  // for this URL.
  if (cfg.transport !== 'streamableHttp') {
    throw new Error('connectureMcpServer returned a non-HTTP transport for a streamableHttp request');
  }
  return { type: 'streamable-http', url: cfg.url, mode: 'optional' };
}

/**
 * The entry for the published endpoint, which has to carry the gate token.
 *
 * Unlike the loopback mount this one is not free: it is the public URL, so the
 * credential travels with the request.
 */
export function museRemoteEntry(url: string, token: string): MuseMcpEntry {
  return {
    type: 'streamable-http',
    url,
    headers: { Authorization: `Bearer ${token}` },
    mode: 'optional',
  };
}

export function museSettingsPath(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return join(base, 'muse', 'settings.json');
}

interface ReadResult {
  /** The parsed document, or null when absent/unusable. */
  doc: Record<string, unknown> | null;
  parseError: string | null;
}

function readSettings(path: string): ReadResult {
  if (!existsSync(path)) return { doc: null, parseError: null };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { doc: null, parseError: 'settings.json does not contain a JSON object' };
    }
    return { doc: parsed as Record<string, unknown>, parseError: null };
  } catch (err) {
    return { doc: null, parseError: err instanceof Error ? err.message : String(err) };
  }
}

function objectAt(doc: Record<string, unknown> | null, key: string): Record<string, unknown> {
  const value = doc?.[key];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

export interface MuseSettingsInspection {
  path: string;
  exists: boolean;
  /** Non-null when the file exists but cannot be parsed — we never overwrite it. */
  parseError: string | null;
  /** Muse ignores the whole `mcpServers` member when this legacy key is present. */
  legacyKeyPresent: boolean;
  /** Whether connecture is already registered there. */
  mounted: boolean;
  /** The registered entry, verbatim, when there is one. */
  entry: MuseMcpEntry | null;
  /** Names of every server already configured, so we can show we are additive. */
  servers: string[];
}

export function inspectMuseSettings(): MuseSettingsInspection {
  const path = museSettingsPath();
  const exists = existsSync(path);
  const { doc, parseError } = readSettings(path);
  const servers = objectAt(doc, 'mcpServers');
  const entry = servers[CONNECTURE_MCP_NAME];
  return {
    path,
    exists,
    parseError,
    legacyKeyPresent: doc !== null && 'mcp_servers' in doc,
    mounted: Boolean(entry),
    entry:
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry as MuseMcpEntry)
        : null,
    servers: Object.keys(servers),
  };
}

export interface MuseInstallResult {
  path: string;
  /** True when the file was (re)written by this call. */
  wrote: boolean;
  /** True when there was no settings.json and we created one. */
  created: boolean;
  /** True when an entry already existed and was left alone. */
  alreadyMounted: boolean;
  /** True when an existing entry was overwritten. Only rotation asks for this. */
  replaced: boolean;
  backup: string | null;
  /** Legacy entries rescued out of `mcp_servers`, which then had to go. */
  migratedLegacy: string[];
  entry: MuseMcpEntry;
  /** Set when the file is unusable; nothing was written. */
  refused: string | null;
}

/**
 * Register one MCP server in Muse's settings.json.
 *
 * Every other key is preserved, and the file is replaced atomically through a
 * temp file so an interrupted write cannot leave Muse with half a config.
 */
export function installMuseServer(
  name: string,
  entry: MuseMcpEntry,
  /**
   * `replace` overwrites an existing entry.
   *
   * The default refuses, because registering must never clobber a mount someone
   * set up by hand. Rotation is the exception: the entry holds a token that has
   * just been invalidated, so leaving it alone would knowingly write a mount
   * that can no longer authenticate.
   */
  opts: { replace?: boolean } = {},
): MuseInstallResult {
  const path = museSettingsPath();
  const exists = existsSync(path);
  const { doc, parseError } = readSettings(path);

  const base: MuseInstallResult = {
    path,
    wrote: false,
    created: false,
    alreadyMounted: false,
    replaced: false,
    backup: null,
    migratedLegacy: [],
    entry,
    refused: null,
  };

  if (exists && parseError) {
    // Rewriting a file we cannot read would throw away whatever is in it.
    return { ...base, refused: `not touching ${path}: ${parseError}` };
  }

  const document: Record<string, unknown> = doc ?? { schema_version: 1 };
  const servers = { ...objectAt(document, 'mcpServers') };

  const replacing = Boolean(servers[name]);
  if (replacing && opts.replace !== true) return { ...base, alreadyMounted: true };

  const migratedLegacy: string[] = [];
  if ('mcp_servers' in document) {
    for (const [name, def] of Object.entries(objectAt(document, 'mcp_servers'))) {
      // An existing camelCase entry is the newer of the two; keep it.
      if (!(name in servers)) {
        servers[name] = def;
        migratedLegacy.push(name);
      }
    }
    delete document.mcp_servers;
  }

  servers[name] = entry;
  document.mcpServers = servers;
  if (!('schema_version' in document)) document.schema_version = 1;

  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  let backup: string | null = null;
  if (exists) {
    backup = `${path}.bak-${Date.now()}`;
    copyFileSync(path, backup);
  }

  const tmp = join(dir, `.settings.json.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(document, null, 2)}\n`);
    // Writing through a fresh file resets the mode; Muse keeps this file 0600-ish
    // (it can hold tokens), so carry the original mode across the swap.
    if (exists) chmodSync(tmp, statSync(path).mode & 0o777);
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }

  return {
    ...base,
    wrote: true,
    created: !exists,
    replaced: replacing,
    backup,
    migratedLegacy,
  };
}

/** Register the loopback mount — the case almost every local user is in. */
export function installMuseMount(port: number): MuseInstallResult {
  return installMuseServer(CONNECTURE_MCP_NAME, museSettingsEntry(port));
}
