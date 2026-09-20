import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * The token the public gate requires.
 *
 * mcp-gate reads this file on every request rather than holding the value, so
 * rotating it takes effect immediately with no restart — that is the whole
 * reason it is a file and not an environment variable.
 */

const HOME = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
const TOKEN_FILE = join(HOME, 'mcp-token');

export function gateTokenPath(): string {
  return TOKEN_FILE;
}

/** The current token, or null when none has been created yet. */
export function readGateToken(): string | null {
  try {
    const value = readFileSync(TOKEN_FILE, 'utf8').trim();
    return value === '' ? null : value;
  } catch {
    return null;
  }
}

/** A new token. Same shape as the gate's own `--init`, so the two agree. */
export function newGateToken(): string {
  return `ct_${randomBytes(24).toString('base64url')}`;
}

/**
 * Replace the token.
 *
 * Written via a temp file and a rename so a reader can never observe a partial
 * token — the gate parses this on every request, and a half-written value would
 * show up as a burst of 401s.
 */
export function rotateGateToken(): { token: string; replaced: string | null } {
  const replaced = readGateToken();
  const token = newGateToken();
  mkdirSync(dirname(TOKEN_FILE), { recursive: true, mode: 0o700 });
  const tmp = `${TOKEN_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    /* filesystems without POSIX perms */
  }
  renameSync(tmp, TOKEN_FILE);
  return { token, replaced };
}

/**
 * Compare a presented token against the current one.
 *
 * Constant-time: a caller timing many guesses against a per-character comparison
 * can recover a token one byte at a time.
 */
export function tokenMatches(presented: string): boolean {
  const expected = readGateToken();
  if (!expected) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Whether a token file exists, without reading the secret. */
export function gateTokenExists(): boolean {
  return existsSync(TOKEN_FILE);
}
