import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { DATABASE_VERSION, defaultDatabasePath } from './server/dist/messages/db.js';

const local = 'http://127.0.0.1:8765';
const page = 'http://localhost:8765/#watercooler';
const mode = process.argv[2];

async function available() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', error => error.code === 'EADDRINUSE' ? resolve(false) : reject(error));
    probe.listen(8765, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

async function get(path) {
  const res = await fetch(local + path, { redirect: 'error', signal: AbortSignal.timeout(2000) });
  if (!res.ok) return null;
  return res.json();
}

async function running() {
  try {
    if ((await get('/api/health'))?.service !== 'connecture') return 'busy';
    const view = await get('/api/stayple/watercooler');
    if (!Array.isArray(view?.clients) || !view.budget) return 'older';
    const board = await get('/api/stayple/muse/board');
    return board?.locked === true ? 'ready' : 'busy';
  } catch {
    return 'busy';
  }
}

// Take a consistent SQLite snapshot, including committed data still in the
// write-ahead log, before the server upgrades an older store for the first time.
function backupBeforeUpgrade() {
  const path = defaultDatabasePath();
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version > DATABASE_VERSION) throw new Error('Your Connecture database is newer than this build. Use your newer installation.');
    if (version === DATABASE_VERSION) return;
    const folder = join(dirname(path), 'backups');
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const file = join(folder, `messages-before-muse-${randomUUID()}.db`);
    db.exec('PRAGMA busy_timeout = 3000');
    db.prepare('VACUUM INTO ?').run(file);
    chmodSync(file, 0o600);
    const copy = new DatabaseSync(file, { readOnly: true });
    try {
      if (copy.prepare('PRAGMA quick_check(1)').get().quick_check !== 'ok') {
        throw new Error('Database backup verification failed. The upgrade was skipped.');
      }
    } finally { copy.close(); }
    console.log('Saved a private backup before upgrading your message history.', file);
  } finally { db.close(); }
}

function openPage() {
  console.log('AI Watercooler is ready. Open', page);
  // Windows opens the local page. Never pass an agent secret to the browser.
  execFile('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', `Start-Process -FilePath '${page}'`,
  ], { timeout: 12_000 }, error => {
    if (error) console.log('If your browser did not open, use the address above.');
  });
}

async function main() {
  if (mode === 'start') {
    if (!(await available())) {
      const current = await running();
      if (current === 'ready') return openPage();
      if (current !== 'older') throw new Error('Port 8765 is already in use. No other program was stopped.');
      console.log('An older Connecture server is still running. Stop it in its own terminal first.');
      if (!process.stdin.isTTY) throw new Error('Run the AI Watercooler shortcut again after it stops.');
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      try { await prompt.question('Press Enter once you have stopped the old server. '); }
      finally { prompt.close(); }
      if (!(await available())) throw new Error('Port 8765 is still in use. No other program was stopped.');
    }
    backupBeforeUpgrade();
    console.log('Starting local Connecture. Keep this window open. Press Ctrl+C to stop it.');
    await import('./server/dist/index.js');
  }
  for (let i = 0; i < 60; i++) {
    if (await running() === 'ready') return openPage();
    await delay(500);
  }
  throw new Error('Connecture did not confirm the Watercooler page. Check the server window and try again.');
}

main().catch(error => {
  console.error('AI Watercooler could not open.', error.message);
  // Never leave our own server running after a failed readiness check.
  process.exit(1);
});
