import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AuthField, CustomConnectorDef, ConnectorCategory } from './types.js';
import { CONNECTORS } from './registry.js';

/**
 * Connectors the user adds at runtime, as data.
 *
 * The builtins in `registry.ts` are compiled in, which is right for things this
 * repo knows about in advance (Muse, Obsidian, Cloudflare). Anything that
 * already exists as an MCP server or a documented API does not need a code
 * change to be useful, so those live here instead.
 *
 * Definitions and credentials are deliberately in separate files: this one is
 * safe to read, paste and hand-edit, while credentials stay in `state.json`
 * beside every other connector's.
 */

const STATE_DIR = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
const FILE = join(STATE_DIR, 'connectors.json');

interface Persisted {
  version: number;
  connectors: CustomConnectorDef[];
}

const EMPTY: Persisted = { version: 1, connectors: [] };

/** Ids end up in MCP tool names and shell-free headers, so keep them boring. */
const ID_PATTERN = /^[a-z0-9_]+$/;

/**
 * Builtin ids are never handed out to an added connector.
 *
 * A custom connector with the id `muse` would shadow the builtin in every
 * lookup, since both live in one namespace and are addressed by the same id.
 */
const BUILTIN_IDS = new Set(CONNECTORS.map((c) => c.id));

export function slugifyId(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return slug || 'connector';
}

export class CustomConnectorStore {
  private data: Persisted;

  constructor() {
    this.data = this.load();
  }

  private load(): Persisted {
    try {
      if (!existsSync(FILE)) return structuredClone(EMPTY);
      const parsed = JSON.parse(readFileSync(FILE, 'utf8')) as Persisted;
      if (!parsed || !Array.isArray(parsed.connectors)) return structuredClone(EMPTY);
      return { version: parsed.version ?? 1, connectors: parsed.connectors };
    } catch {
      // A corrupt file must never take the server down; it is user-editable.
      return structuredClone(EMPTY);
    }
  }

  private persist(): void {
    if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(FILE, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    try {
      chmodSync(FILE, 0o600);
    } catch {
      /* best effort on filesystems without POSIX perms */
    }
  }

  list(): CustomConnectorDef[] {
    return this.data.connectors.map((c) => structuredClone(c));
  }

  get(id: string): CustomConnectorDef | undefined {
    const found = this.data.connectors.find((c) => c.id === id);
    return found ? structuredClone(found) : undefined;
  }

  has(id: string): boolean {
    return this.data.connectors.some((c) => c.id === id);
  }

  /** Whether this id is taken by a builtin or an already-added connector. */
  isTaken(id: string): boolean {
    return this.has(id) || BUILTIN_IDS.has(id);
  }

  ids(): string[] {
    return this.data.connectors.map((c) => c.id);
  }

  /**
   * Insert a connector, choosing a free id.
   *
   * A generated id rather than a rejection, because the caller is usually a GUI
   * that would otherwise have to explain slug collisions for no benefit.
   */
  create(input: Omit<CustomConnectorDef, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }): CustomConnectorDef {
    const base = slugifyId(input.id || input.name);
    if (!ID_PATTERN.test(base)) throw new Error(`id must match ${ID_PATTERN}`);
    let id = base;
    let n = 2;
    while (this.isTaken(id)) id = `${base}_${n++}`;

    const now = new Date().toISOString();
    const def: CustomConnectorDef = { ...input, id, createdAt: now, updatedAt: now };
    this.data.connectors.push(def);
    this.persist();
    return def;
  }

  update(id: string, patch: Partial<Omit<CustomConnectorDef, 'id' | 'createdAt'>>): CustomConnectorDef {
    const index = this.data.connectors.findIndex((c) => c.id === id);
    if (index === -1) throw new Error(`unknown connector: ${id}`);
    const next: CustomConnectorDef = {
      ...this.data.connectors[index],
      ...patch,
      id,
      createdAt: this.data.connectors[index].createdAt,
      updatedAt: new Date().toISOString(),
    };
    this.data.connectors[index] = next;
    this.persist();
    return structuredClone(next);
  }

  remove(id: string): boolean {
    const before = this.data.connectors.length;
    this.data.connectors = this.data.connectors.filter((c) => c.id !== id);
    const removed = this.data.connectors.length !== before;
    if (removed) this.persist();
    return removed;
  }

  get location(): string {
    return FILE;
  }
}

export const customStore = new CustomConnectorStore();

// ------------------------------------------------------------------ creds

export interface CredentialField {
  key: string;
  label: string;
  kind: 'password' | 'text';
}

/**
 * Where the API's secret is stored.
 *
 * One definition, because the form that collects a credential and the request
 * that sends it must agree on the key name or the connector silently sends no
 * auth at all. The default differs per scheme so the stored key reads like what
 * it is: an API key, a password, or a bare token.
 */
export function secretKey(def: CustomConnectorDef): string {
  const api = def.api;
  if (api?.tokenKey) return api.tokenKey;
  switch (api?.auth.scheme) {
    case 'apiKey':
      return 'API_KEY';
    case 'basic':
      return 'API_PASSWORD';
    default:
      return 'API_TOKEN';
  }
}

/**
 * Which credentials a custom connector needs.
 *
 * One place decides this, so the credential form, the "is it configured?"
 * status, and the request builders can never disagree about a key name.
 */
export function credentialFields(def: CustomConnectorDef): CredentialField[] {
  if (def.kind === 'mcp') {
    return def.mcp?.authHeader ? [{ key: 'MCP_TOKEN', label: 'Access token', kind: 'password' }] : [];
  }
  const auth = def.api?.auth ?? { scheme: 'none' as const };
  switch (auth.scheme) {
    case 'bearer':
      return [{ key: secretKey(def), label: 'Access token', kind: 'password' }];
    case 'apiKey':
      return [{ key: secretKey(def), label: 'API key', kind: 'password' }];
    case 'basic':
      return [
        { key: def.api?.usernameKey ?? 'API_USERNAME', label: 'Username', kind: 'text' },
        { key: secretKey(def), label: 'Password', kind: 'password' },
      ];
    default:
      return [];
  }
}

/** The `AuthSpec` shape the GUI renders credential forms from. */
export function authFieldsFor(def: CustomConnectorDef): AuthField[] {
  return credentialFields(def).map((f) => ({
    key: f.key,
    label: f.label,
    kind: f.kind,
  }));
}

/** Auth headers for any HTTP request this connector makes. */
export function authHeadersFor(
  def: CustomConnectorDef,
  credentials: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (def.kind === 'mcp') {
    if (def.mcp?.authHeader) {
      const token = credentials['MCP_TOKEN'];
      if (token) headers['Authorization'] = `Bearer ${token}`;
    }
    return { ...(def.mcp?.headers ?? {}), ...headers };
  }

  const auth = def.api?.auth ?? { scheme: 'none' as const };
  const token = credentials[secretKey(def)] ?? '';
  switch (auth.scheme) {
    case 'bearer':
      if (token) headers['Authorization'] = `Bearer ${token}`;
      break;
    case 'apiKey': {
      // `in: 'query'` is applied by the caller, which owns the URL.
      if (token && (auth.in ?? 'header') === 'header') {
        headers[auth.name || 'X-API-Key'] = token;
      }
      break;
    }
    case 'basic': {
      const user = credentials[def.api?.usernameKey ?? 'API_USERNAME'] ?? '';
      const pass = credentials[secretKey(def)] ?? '';
      if (user || pass) {
        headers['Authorization'] = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
      }
      break;
    }
    default:
      break;
  }
  return headers;
}

/** A query parameter the caller must append, for `in: 'query'` API keys. */
export function authQueryFor(
  def: CustomConnectorDef,
  credentials: Record<string, string>,
): Record<string, string> {
  const auth = def.api?.auth;
  if (!auth || auth.scheme !== 'apiKey' || (auth.in ?? 'header') !== 'query') return {};
  const token = credentials[secretKey(def)] ?? '';
  return token ? { [auth.name || 'api_key']: token } : {};
}

// -------------------------------------------------------------- validation

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

/** Reject a definition that could never work, before it is stored. */
export function validateCustomConnector(
  input: Partial<CustomConnectorDef>,
): ValidationResult {
  const errors: string[] = [];
  if (!input.name?.trim()) errors.push('name is required');
  if (input.kind !== 'mcp' && input.kind !== 'api') errors.push("kind must be 'mcp' or 'api'");

  if (input.kind === 'mcp') {
    const mcp = input.mcp;
    if (!mcp) errors.push('mcp config is required for an mcp connector');
    else if (mcp.transport === 'streamableHttp') {
      if (!mcp.url?.trim()) errors.push('mcp.url is required for the streamableHttp transport');
      else if (!/^https?:\/\//.test(mcp.url)) errors.push('mcp.url must start with http:// or https://');
    } else if (mcp.transport === 'stdio') {
      if (!mcp.command?.trim()) errors.push('mcp.command is required for the stdio transport');
    } else {
      errors.push("mcp.transport must be 'streamableHttp' or 'stdio'");
    }
  }

  if (input.kind === 'api') {
    const api = input.api;
    if (!api) errors.push('api config is required for an api connector');
    else {
      if (!api.baseUrl?.trim()) errors.push('api.baseUrl is required');
      else if (!/^https?:\/\//.test(api.baseUrl)) errors.push('api.baseUrl must start with http:// or https://');
      if (api.specUrl && !/^https?:\/\//.test(api.specUrl)) {
        errors.push('api.specUrl must start with http:// or https://');
      }
      if (!api.specUrl && !api.spec) {
        errors.push('provide an OpenAPI spec URL, or paste a spec document');
      }
    }
  }

  const category = input.category;
  const categories: ConnectorCategory[] = ['agent', 'knowledge', 'inference', 'platform'];
  if (category && !categories.includes(category)) {
    errors.push(`category must be one of ${categories.join(', ')}`);
  }

  return { ok: errors.length === 0, errors };
}
