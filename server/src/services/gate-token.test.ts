import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The module resolves its path at import time from CONNECTURE_HOME, so each
 * test gets a fresh module instance pointed at a temp directory.
 */
async function freshModule() {
  const dir = mkdtempSync(join(tmpdir(), 'gate-token-'));
  process.env.CONNECTURE_HOME = dir;
  vi.resetModules();
  const mod = await import('./gate-token.js');
  return { mod, dir, file: join(dir, 'mcp-token') };
}

const ORIGINAL = process.env.CONNECTURE_HOME;

afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.CONNECTURE_HOME;
  else process.env.CONNECTURE_HOME = ORIGINAL;
});

describe('gate token', () => {
  it('reports no token rather than throwing when the file is absent', async () => {
    const { mod } = await freshModule();
    expect(mod.readGateToken()).toBeNull();
    expect(mod.gateTokenExists()).toBe(false);
  });

  it('creates a token with the same shape the gate would', async () => {
    const { mod, file } = await freshModule();
    const { token } = mod.rotateGateToken();
    expect(token).toMatch(/^ct_[A-Za-z0-9_-]{32}$/);
    expect(mod.readGateToken()).toBe(token);
    expect(mod.gateTokenExists()).toBe(true);
    expect(readFileSync(file, 'utf8').trim()).toBe(token);
  });

  it('writes it 0600, since it is the whole protection on the public endpoint', async () => {
    const { mod, file } = await freshModule();
    mod.rotateGateToken();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('replaces the existing token and hands back what it replaced', async () => {
    const { mod } = await freshModule();
    const first = mod.rotateGateToken().token;
    const second = mod.rotateGateToken();
    expect(second.token).not.toBe(first);
    expect(second.replaced).toBe(first);
    // The old value must be gone, not merely superseded somewhere else.
    expect(mod.readGateToken()).toBe(second.token);
    expect(readFileSync(mod.gateTokenPath(), 'utf8')).not.toContain(first);
  });

  it('matches only the current token', async () => {
    const { mod } = await freshModule();
    const old = mod.rotateGateToken().token;
    expect(mod.tokenMatches(old)).toBe(true);
    const current = mod.rotateGateToken().token;
    expect(mod.tokenMatches(old)).toBe(false);
    expect(mod.tokenMatches(current)).toBe(true);
  });

  it('refuses to match anything when no token exists', async () => {
    const { mod } = await freshModule();
    expect(mod.tokenMatches('')).toBe(false);
    expect(mod.tokenMatches('ct_anything')).toBe(false);
  });

  it('refuses a prefix, a suffix, and a same-length near miss', async () => {
    const { mod } = await freshModule();
    const token = mod.rotateGateToken().token;
    expect(mod.tokenMatches(token.slice(0, -1))).toBe(false);
    expect(mod.tokenMatches(`${token}x`)).toBe(false);
    expect(mod.tokenMatches(`${token.slice(0, -1)}${token.at(-1) === 'A' ? 'B' : 'A'}`)).toBe(false);
  });

  it('reports the path it uses, so the UI never has to guess it', async () => {
    const { mod, file } = await freshModule();
    expect(mod.gateTokenPath()).toBe(file);
  });
});
