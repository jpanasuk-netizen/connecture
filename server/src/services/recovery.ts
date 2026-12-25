import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const magic = Buffer.from('CQDB01');
function key(password: string, salt: Buffer) {
  if (password.length < 16) throw Error('Provide at least 16 characters through stdin');
  return scryptSync(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 });
}
export function recovery(mode: string, input: string, output: string | undefined, password: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cq-recovery-'));
  const path = join(dir, 'snapshot.db');
  try {
    if (mode === 'backup' && output) {
      const db = new DatabaseSync(input, { readOnly: true });
      try {
        db.prepare('VACUUM INTO ?').run(path);
      } finally {
        db.close();
      }
      const salt = randomBytes(16),
        iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key(password, salt), iv);
      const ciphertext = Buffer.concat([cipher.update(readFileSync(path)), cipher.final()]);
      writeFileSync(output, Buffer.concat([magic, salt, iv, cipher.getAuthTag(), ciphertext]), {
        mode: 0o600,
        flag: 'wx',
      });
      return;
    }
    if (mode !== 'verify' && !(mode === 'restore' && output))
      throw Error('Expected backup source destination, verify archive, or restore archive new-file');
    const archive = readFileSync(input);
    if (!archive.subarray(0, 6).equals(magic)) throw Error('Unknown archive');
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key(password, archive.subarray(6, 22)),
      archive.subarray(22, 34),
    );
    decipher.setAuthTag(archive.subarray(34, 50));
    const bytes = Buffer.concat([decipher.update(archive.subarray(50)), decipher.final()]);
    writeFileSync(path, bytes, { mode: 0o600, flag: 'wx' });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare('PRAGMA integrity_check').all();
      if (rows.length !== 1 || rows[0].integrity_check !== 'ok') throw Error('SQLite integrity check failed');
    } finally {
      db.close();
    }
    if (mode === 'restore' && output) writeFileSync(output, bytes, { mode: 0o600, flag: 'wx' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.stdin.isTTY) throw Error('Pipe the password from a hidden prompt');
  recovery(process.argv[2], process.argv[3], process.argv[4], readFileSync(0, 'utf8').replace(/\r?\n$/, ''));
  console.log('Completed ' + process.argv[2]);
}
