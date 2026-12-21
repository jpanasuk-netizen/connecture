import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readGateToken } from './gate-token.js';

/**
 * The published API key, kept on the Windows desktop.
 *
 * Muse and the other desks read this file. The gate token is the key the front
 * door requires, so this is that token and nothing else. Boot and token
 * rotation both rewrite it, and a matching file is left alone.
 */

export const DESKTOP_KEY_NAME = 'muse.api.key';

/** `C:\Users\me\Desktop` as WSL sees it, or the path unchanged when it is already local. */
export function toLocalPath(raw: string): string {
  const trimmed = raw.replace(/\r/g, '').trim();
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(trimmed);
  if (drive && existsSync('/mnt')) {
    const rest = drive[2].split(/[\\/]/).filter((part) => part !== '');
    return join('/mnt', drive[1].toLowerCase(), ...rest);
  }
  return trimmed;
}

function desktopFromShell(): string | null {
  try {
    const raw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-Command', "[Environment]::GetFolderPath('Desktop')"],
      { encoding: 'utf8', timeout: 8_000, windowsHide: true },
    );
    const local = toLocalPath(raw);
    return local !== '' && existsSync(local) ? local : null;
  } catch {
    return null;
  }
}

/** The desktop directory. `CONNECTURE_DESKTOP` wins so a test never touches the real one. */
export function desktopDir(): string | null {
  if (process.env.CONNECTURE_DESKTOP_KEY === 'off') return null;
  const override = process.env.CONNECTURE_DESKTOP?.trim();
  if (override) return override;
  return desktopFromShell();
}

export function desktopKeyPath(): string | null {
  const dir = desktopDir();
  return dir ? join(dir, DESKTOP_KEY_NAME) : null;
}

export interface DesktopKeyPublish {
  wrote: boolean;
  path: string | null;
  reason: 'written' | 'unchanged' | 'no-token' | 'no-desktop';
}

/**
 * Write the current gate token to `muse.api.key`.
 *
 * The file is the token and a trailing newline. Callers log the path, never
 * the body.
 */
export function publishDesktopKey(token: string | null = readGateToken()): DesktopKeyPublish {
  const path = desktopKeyPath();
  if (!path) return { wrote: false, path: null, reason: 'no-desktop' };
  const value = token?.trim() ?? '';
  if (value === '') return { wrote: false, path, reason: 'no-token' };
  const body = `${value}\n`;
  try {
    if (existsSync(path) && readFileSync(path, 'utf8') === body) {
      return { wrote: false, path, reason: 'unchanged' };
    }
  } catch {
    /* a file we cannot read is a file we should replace */
  }
  writeFileSync(path, body);
  return { wrote: true, path, reason: 'written' };
}
