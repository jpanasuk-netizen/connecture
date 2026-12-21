import { createHash, createHmac, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Who is calling.
 *
 * Until now there was one secret with no name, so the only possible answer to
 * "who is using this" was "whoever holds the token". Every item on the product
 * roadmap — quotas, revocation, exposing the inbox, multi-tenant anything —
 * needs the answer to that question first, which is why this exists.
 *
 * Secrets are stored **hashed**. A token file is a credential store, and the
 * usual way one leaks is that it gets copied somewhere while being debugged;
 * storing `sha256(secret)` means a leaked file cannot be replayed.
 *
 * The legacy `mcp-token` file keeps working, as a token named `legacy` with
 * every scope: an upgrade must not silently 401 a working setup.
 *
 * The gate reads this same file (see mcp-gate.mjs, which repeats the hash
 * lookup in JavaScript). Two readers, one format — keep them in step.
 */

export interface TokenRecord {
  id: string;
  name: string;
  /** sha256 of the secret, hex. The secret itself is not stored. */
  hash: string;
  scopes: Scope[];
  /** Binds this token to one agent, for inbox access. Null means unbound. */
  agent: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  uses: number;
}

export interface TokenSummary extends Omit<TokenRecord, 'hash'> {
  /** True for the legacy file, which cannot be revoked from here. */
  legacy?: boolean;
}

/**
 * Scopes are paths, not roles: a token grants access to a surface.
 *
 * The vault is three scopes rather than one because the three acts are not
 * equally destructive: reading a note cannot change anything, capturing one
 * cannot overwrite anything, and editing one in place can throw its body away.
 * A credential that should only ever add notes does not need the scope that can
 * rewrite them.
 */
export const SCOPES = [
  'bus:read',
  'bus:write',
  'vault:read',
  'vault:write',
  'vault:edit',
  // Messages: read the floor and the chats the bound agent's tenant can see,
  // and post as that agent. Only meaningful on a token bound to an agent —
  // the binding is the identity, and without one the chat tools refuse.
  'chat',
  'mcp',
  'inbox',
] as const;
export type Scope = (typeof SCOPES)[number];

interface PersistedShape {
  version: number;
  tokens: TokenRecord[];
}

const HOME = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
const TOKENS_FILE = join(HOME, 'tokens.json');
const LEGACY_FILE = join(HOME, 'mcp-token');
const AUDIT_FILE = join(HOME, 'audit.jsonl');
/** Audit is append-only; past this it rotates rather than growing forever. */
const AUDIT_MAX_BYTES = 5 * 1024 * 1024;

export function tokensFilePath(): string {
  return TOKENS_FILE;
}
export function legacyTokenPath(): string {
  return LEGACY_FILE;
}
export function auditFilePath(): string {
  return AUDIT_FILE;
}

/** The stored form of a secret. Never write the secret itself. */
export function hashToken(secret: string): string {
  return createHash('sha256').update(secret.trim()).digest('hex');
}

export function newTokenSecret(): string {
  return `ct_${randomBytes(24).toString('base64url')}`;
}

export function newTokenId(): string {
  return `tok_${randomBytes(6).toString('hex')}`;
}

function load(): PersistedShape {
  try {
    if (!existsSync(TOKENS_FILE)) return { version: 1, tokens: [] };
    const parsed = JSON.parse(readFileSync(TOKENS_FILE, 'utf8')) as PersistedShape;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.tokens)) {
      return { version: 1, tokens: [] };
    }
    return { version: 1, tokens: parsed.tokens };
  } catch {
    // A corrupt token file must not take the server down; it also must not be
    // overwritten, so it is set aside for inspection.
    try {
      renameSync(TOKENS_FILE, `${TOKENS_FILE}.corrupt-${Date.now()}`);
    } catch {
      /* best effort */
    }
    return { version: 1, tokens: [] };
  }
}

function persist(data: PersistedShape): void {
  mkdirSync(dirname(TOKENS_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${TOKENS_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    /* filesystems without POSIX perms */
  }
  renameSync(tmp, TOKENS_FILE);
}

/** Every live token, plus the legacy one when its file is still present. */
export function listTokens(): TokenSummary[] {
  const data = load();
  const named: TokenSummary[] = data.tokens
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .map(({ hash: _hash, ...rest }) => rest);
  const legacy = readLegacy();
  return legacy ? [...named, { ...legacy, legacy: true }] : named;
}

/** The legacy file, presented as a token record so it flows through the same code. */
function readLegacy(): TokenRecord | null {
  try {
    const secret = readFileSync(LEGACY_FILE, 'utf8').trim();
    if (secret === '') return null;
    return {
      id: 'legacy',
      name: 'legacy (mcp-token file)',
      hash: hashToken(secret),
      scopes: [...SCOPES],
      agent: null,
      createdAt: statSync(LEGACY_FILE).mtime.toISOString(),
      lastUsedAt: null,
      revokedAt: null,
      uses: 0,
    };
  } catch {
    return null;
  }
}

/**
 * Create a token.
 *
 * The secret is returned exactly once, because it is not stored — a second
 * chance to see it would mean storing it.
 */
export function createToken(input: {
  name: string;
  scopes?: Scope[];
  agent?: string | null;
}): { token: string; record: TokenSummary } {
  const name = input.name.trim();
  if (name === '') throw new Error('name is required');
  const scopes = (input.scopes ?? ['bus:read', 'mcp']).filter((s) => SCOPES.includes(s));
  if (scopes.length === 0) throw new Error(`no recognised scopes; valid: ${SCOPES.join(', ')}`);

  const secret = newTokenSecret();
  const record: TokenRecord = {
    id: newTokenId(),
    name,
    hash: hashToken(secret),
    scopes,
    agent: input.agent?.trim() || null,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    revokedAt: null,
    uses: 0,
  };
  const data = load();
  data.tokens.push(record);
  persist(data);
  const { hash: _hash, ...summary } = record;
  return { token: secret, record: summary };
}

/** Revoke by id. The record is kept, so the audit trail still resolves the name. */
export function revokeToken(id: string): boolean {
  const data = load();
  const found = data.tokens.find((t) => t.id === id);
  if (!found || found.revokedAt) return false;
  found.revokedAt = new Date().toISOString();
  persist(data);
  return true;
}

/**
 * Identify a presented secret.
 *
 * Returns the record on success. Revoked tokens are reported as revoked rather
 * than as unknown, because "this token was turned off" is a different situation
 * from "this was never a token", and only one of them is worth chasing.
 */
export function verifyToken(secret: string): { ok: true; token: TokenRecord } | { ok: false; reason: 'unknown' | 'revoked' } {
  const presented = secret.trim();
  if (presented === '') return { ok: false, reason: 'unknown' };
  const hash = hashToken(presented);

  // The legacy file first: it is the one already in use, and comparing against
  // the stored hash rather than the plaintext keeps one path for both.
  const legacy = readLegacy();
  if (legacy && timingSafeEqualHex(legacy.hash, hash)) {
    return { ok: true, token: { ...legacy, uses: legacy.uses + 1, lastUsedAt: new Date().toISOString() } };
  }

  const data = load();
  const found = data.tokens.find((t) => timingSafeEqualHex(t.hash, hash));
  if (!found) return { ok: false, reason: 'unknown' };
  if (found.revokedAt) return { ok: false, reason: 'revoked' };
  return { ok: true, token: found };
}

/** Only an active, explicitly agent-bound chat credential can open Muse.
 * A name on a loopback URL, a token ID and an MCP session ID are public. */
export function museAgent(secret: string | undefined): string | null {
  if (!secret) return null;
  const result = verifyToken(secret);
  if (!result.ok) return null;
  const { agent, scopes } = result.token;
  return agent && scopes.includes('mcp') && scopes.includes('chat') ? agent : null;
}

export function gateMuseAgent(id?: string, agent?: string | null, proof?: string): string | null {
  if (!id || !agent || !proof || !/^\d{13}\.[a-f0-9]{64}$/.test(proof)) return null;
  const [time, signature] = proof.split('.');
  if (Math.abs(Date.now() - Number(time)) > 30_000) return null;
  const token = load().tokens.find((t) => t.id === id && t.agent === agent && !t.revokedAt);
  if (!token?.scopes.includes('mcp') || !token.scopes.includes('chat')) return null;
  const expected = createHmac('sha256', token.hash)
    .update(JSON.stringify(['muse', id, agent, Number(time)])).digest('hex');
  return timingSafeEqualHex(expected, signature) ? agent : null;
}

/** Compare two hex digests without leaking where they diverge. */
function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Record a successful use. Best effort: failing to log must not 500 a request. */
export function recordUse(id: string): void {
  if (id === 'legacy') return;
  try {
    const data = load();
    const found = data.tokens.find((t) => t.id === id);
    if (!found) return;
    found.uses += 1;
    found.lastUsedAt = new Date().toISOString();
    persist(data);
  } catch {
    /* never let bookkeeping break the request */
  }
}

export interface AuditEntry {
  ts: string;
  tokenId: string;
  tokenName: string;
  scope: string;
  status: number;
  ip: string;
}

/** Append one access record. Written by the gate, which is what sees the traffic. */
export function appendAudit(entry: AuditEntry): void {
  try {
    mkdirSync(dirname(AUDIT_FILE), { recursive: true, mode: 0o700 });
    if (existsSync(AUDIT_FILE) && statSync(AUDIT_FILE).size > AUDIT_MAX_BYTES) {
      renameSync(AUDIT_FILE, `${AUDIT_FILE}.1`);
    }
    appendFileSync(AUDIT_FILE, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    /* audit failure must not take the surface down */
  }
}

/** The most recent audit lines, newest last. */
export function readAudit(limit = 100): AuditEntry[] {
  try {
    const lines = readFileSync(AUDIT_FILE, 'utf8').split('\n').filter((line) => line.trim() !== '');
    return lines
      .slice(-Math.min(Math.max(limit, 1), 1000))
      .map((line) => JSON.parse(line) as AuditEntry);
  } catch {
    return [];
  }
}

/** A token's scopes as a sentence, for a UI that has to explain what it grants. */
export function describeScopes(scopes: readonly string[]): string {
  return scopes.length === 0 ? 'nothing' : scopes.join(', ');
}
