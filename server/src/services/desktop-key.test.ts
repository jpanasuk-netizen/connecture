import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DESKTOP_KEY_NAME, publishDesktopKey, toLocalPath } from './desktop-key.js';

const desks: string[] = [];

afterEach(() => {
  delete process.env.CONNECTURE_DESKTOP;
  delete process.env.CONNECTURE_DESKTOP_KEY;
  for (const dir of desks.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function desk(): string {
  const dir = mkdtempSync(join(tmpdir(), 'desktop-key-'));
  desks.push(dir);
  process.env.CONNECTURE_DESKTOP = dir;
  return dir;
}

describe('toLocalPath', () => {
  it('maps a Windows desktop onto /mnt when WSL is the host', () => {
    const mapped = toLocalPath('C:\\Users\\jpana\\OneDrive\\Desktop');
    if (mapped.startsWith('/mnt/')) {
      expect(mapped).toBe('/mnt/c/Users/jpana/OneDrive/Desktop');
    } else {
      expect(mapped).toBe('C:\\Users\\jpana\\OneDrive\\Desktop');
    }
  });
});

describe('publishDesktopKey', () => {
  it('keeps credentials off the desktop when launched from the Watercooler shortcut', () => {
    const dir = desk();
    process.env.CONNECTURE_DESKTOP_KEY = 'off';
    expect(publishDesktopKey('ct_fixture')).toEqual({ wrote: false, path: null, reason: 'no-desktop' });
    expect(existsSync(join(dir, DESKTOP_KEY_NAME))).toBe(false);
  });

  it('writes the token as muse.api.key and skips a second identical write', () => {
    const dir = desk();
    const first = publishDesktopKey('ct_desktop_key');
    expect(first).toEqual({ wrote: true, path: join(dir, DESKTOP_KEY_NAME), reason: 'written' });
    expect(readFileSync(first.path!, 'utf8')).toBe('ct_desktop_key\n');

    const second = publishDesktopKey('ct_desktop_key');
    expect(second.wrote).toBe(false);
    expect(second.reason).toBe('unchanged');
  });

  it('replaces the file when the token rotates', () => {
    const dir = desk();
    publishDesktopKey('ct_old');
    const next = publishDesktopKey('ct_new');
    expect(next.wrote).toBe(true);
    expect(readFileSync(join(dir, DESKTOP_KEY_NAME), 'utf8')).toBe('ct_new\n');
  });

  it('does not create a file when there is no token', () => {
    const dir = desk();
    const result = publishDesktopKey(null);
    expect(result.reason).toBe('no-token');
    expect(result.path).toBe(join(dir, DESKTOP_KEY_NAME));
    expect(existsSync(result.path!)).toBe(false);
    writeFileSync(join(dir, 'marker'), 'keep');
    expect(readFileSync(join(dir, 'marker'), 'utf8')).toBe('keep');
  });
});
