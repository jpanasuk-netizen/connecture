import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Fresh module per test: the paths are resolved at import time. */
async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'tokens-'));
  process.env.CONNECTURE_HOME = dir;
  vi.resetModules();
  const tokens = await import('./tokens.js');
  return { tokens, dir };
}

/** Write the pre-existing single-token file, as an upgraded install would have. */
function seedLegacy(dir: string, secret: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'mcp-token'), `${secret}\n`, { mode: 0o600 });
}

const ORIGINAL = process.env.CONNECTURE_HOME;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.CONNECTURE_HOME;
  else process.env.CONNECTURE_HOME = ORIGINAL;
});

describe('creating a token', () => {
  it('returns the secret once and never stores it', async () => {
    const { tokens, dir } = await fresh();
    const { token } = tokens.createToken({ name: 'Muse on the web' });
    expect(token).toMatch(/^ct_[A-Za-z0-9_-]{32}$/);

    const raw = readFileSync(join(dir, 'tokens.json'), 'utf8');
    // A token file is a credential store; leaking it must not leak the secret.
    expect(raw).not.toContain(token);
    expect(raw).toContain(tokens.hashToken(token));
  });

  it('writes the file 0600', async () => {
    const { tokens, dir } = await fresh();
    tokens.createToken({ name: 'a' });
    expect(statSync(join(dir, 'tokens.json')).mode & 0o777).toBe(0o600);
  });

  it('records a name, scopes, and a creation time, so a use is attributable', async () => {
    const { tokens } = await fresh();
    const { record } = tokens.createToken({ name: 'Buffy', scopes: ['bus:read', 'inbox'], agent: 'Buffy' });
    expect(record.name).toBe('Buffy');
    expect(record.scopes).toEqual(['bus:read', 'inbox']);
    expect(record.agent).toBe('Buffy');
    expect(record.revokedAt).toBeNull();
    expect(Date.parse(record.createdAt)).not.toBeNaN();
  });

  it('defaults to read-only, not to everything', async () => {
    const { tokens } = await fresh();
    const { record } = tokens.createToken({ name: 'reader' });
    expect(record.scopes).toEqual(['bus:read', 'mcp']);
    expect(record.scopes).not.toContain('bus:write');
  });

  it('drops unrecognised scopes rather than granting them', async () => {
    const { tokens } = await fresh();
    const { record } = tokens.createToken({ name: 'x', scopes: ['bus:read', 'root' as never] });
    expect(record.scopes).toEqual(['bus:read']);
  });

  it('refuses a nameless token and a token with no valid scope', async () => {
    const { tokens } = await fresh();
    expect(() => tokens.createToken({ name: '  ' })).toThrow(/name is required/);
    expect(() => tokens.createToken({ name: 'x', scopes: [] })).toThrow(/no recognised scopes/);
  });
});

describe('verifying a token', () => {
  it('accepts the secret it issued and rejects anything else', async () => {
    const { tokens } = await fresh();
    const { token } = tokens.createToken({ name: 'Muse' });
    expect(tokens.verifyToken(token)).toMatchObject({ ok: true });
    expect(tokens.verifyToken('ct_nope')).toEqual({ ok: false, reason: 'unknown' });
    expect(tokens.verifyToken('')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('is not fooled by a near miss', async () => {
    const { tokens } = await fresh();
    const { token } = tokens.createToken({ name: 'Muse' });
    expect(tokens.verifyToken(token.slice(0, -1)).ok).toBe(false);
    expect(tokens.verifyToken(`${token}x`).ok).toBe(false);
  });

  it('tells a revoked token apart from an unknown one', async () => {
    const { tokens } = await fresh();
    const { token, record } = tokens.createToken({ name: 'old laptop' });
    expect(tokens.revokeToken(record.id)).toBe(true);
    // "Turned off" is a different situation from "never existed", and only one
    // of them is worth chasing.
    expect(tokens.verifyToken(token)).toEqual({ ok: false, reason: 'revoked' });
    expect(tokens.revokeToken(record.id)).toBe(false);
  });

  it('keeps the revoked record so the audit trail still resolves a name', async () => {
    const { tokens } = await fresh();
    const { record } = tokens.createToken({ name: 'old laptop' });
    tokens.revokeToken(record.id);
    const listed = tokens.listTokens().find((t) => t.id === record.id);
    expect(listed?.name).toBe('old laptop');
    expect(listed?.revokedAt).not.toBeNull();
  });

  it('revoking one token leaves the others working', async () => {
    const { tokens } = await fresh();
    const a = tokens.createToken({ name: 'a' });
    const b = tokens.createToken({ name: 'b' });
    tokens.revokeToken(a.record.id);
    expect(tokens.verifyToken(a.token).ok).toBe(false);
    expect(tokens.verifyToken(b.token).ok).toBe(true);
  });
});

describe('the existing single token keeps working', () => {
  it('accepts the legacy mcp-token with every scope, so an upgrade is not a lockout', async () => {
    const { tokens, dir } = await fresh();
    seedLegacy(dir, 'ct_LegacyValueThatAlreadyWorks');
    const result = tokens.verifyToken('ct_LegacyValueThatAlreadyWorks');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.token.id).toBe('legacy');
      expect(result.token.scopes).toEqual([...tokens.SCOPES]);
    }
  });

  it('still rejects a wrong legacy value', async () => {
    const { tokens, dir } = await fresh();
    seedLegacy(dir, 'ct_LegacyValueThatAlreadyWorks');
    expect(tokens.verifyToken('ct_somethingElse').ok).toBe(false);
  });

  it('lists it, marked so a UI can say it cannot be revoked from here', async () => {
    const { tokens, dir } = await fresh();
    seedLegacy(dir, 'ct_Legacy');
    const listed = tokens.listTokens();
    expect(listed).toHaveLength(1);
    expect(listed[0].legacy).toBe(true);
    expect(listed[0].id).toBe('legacy');
  });

  it('lists nothing when neither file exists — not an error', async () => {
    const { tokens } = await fresh();
    expect(tokens.listTokens()).toEqual([]);
  });
});

describe('audit', () => {
  it('appends one line per access, so use is attributable', async () => {
    const { tokens, dir } = await fresh();
    tokens.appendAudit({
      ts: '2026-01-01T00:00:00.000Z',
      tokenId: 'tok_1',
      tokenName: 'Muse',
      scope: 'bus:read',
      status: 200,
      ip: '203.0.113.9',
    });
    const lines = readFileSync(join(dir, 'audit.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ tokenId: 'tok_1', status: 200, ip: '203.0.113.9' });
  });

  it('reads back the newest entries last', async () => {
    const { tokens } = await fresh();
    for (let i = 1; i <= 3; i += 1) {
      tokens.appendAudit({ ts: `t${i}`, tokenId: `tok_${i}`, tokenName: 'x', scope: 'mcp', status: 200, ip: 'i' });
    }
    const read = tokens.readAudit(2);
    expect(read.map((e) => e.tokenId)).toEqual(['tok_2', 'tok_3']);
  });

  it('returns nothing rather than throwing when there is no log', async () => {
    const { tokens } = await fresh();
    expect(tokens.readAudit()).toEqual([]);
  });
});
