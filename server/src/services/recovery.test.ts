import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { recovery } from './recovery.js';
it('backs up a live SQLite file, validates and restores without overwriting', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cq-test-'));
  const path = join(dir, 'source'),
    archive = join(dir, 'archive'),
    copy = join(dir, 'restored'),
    pass = 'sample test phrase only';
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode=WAL;CREATE TABLE t (v);INSERT INTO t VALUES(42)');
    recovery('backup', path, archive, pass);
    recovery('verify', archive, undefined, pass);
    recovery('restore', archive, copy, pass);
    const restored = new DatabaseSync(copy);
    try {
      expect(restored.prepare('SELECT v FROM t').get()?.v).toBe(42);
    } finally {
      restored.close();
    }
    expect(() => recovery('restore', archive, path, pass)).toThrow(/EEXIST/);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20000);
