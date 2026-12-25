import { createRequire } from 'node:module';
import { transaction, type Database } from './db.js';

const require = createRequire(import.meta.url);
export function monitoring(db: Database) {
  const row = db.prepare("SELECT value FROM meta WHERE key='usage.monitorOnly'").get() as {value:string}|undefined;
  return row?.value === '1';
}
const POOL_KEY = 'watercooler.dailyTokenPool';
const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

/** One offline tokenizer for every author's published text. Only writers
 * need its vocabulary. No external model call or caller-supplied cost. */
export function postTokens(text: string) {
  const { countTokens } = require('gpt-tokenizer/encoding/o200k_base') as typeof import('gpt-tokenizer/encoding/o200k_base');
  return countTokens(text, { disallowedSpecial: new Set<string>() });
}

/** The main server sets policy for the whole database. A stdio client cannot
 * reset the allowance by restarting or supplying a different environment. */
export function configurePool(db: Database, raw: string | undefined) {
  const value = raw?.trim();
  const valid = value !== undefined && /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
  const pool = value === undefined ? 'observed' : valid ? value : 'invalid';
  if (pool === 'invalid') console.error('[watercooler] Invalid CONNECTURE_DAILY_TOKEN_POOL. Writing is paused.');
  db.prepare('INSERT OR REPLACE INTO meta(key,value) VALUES (?,?)').run(POOL_KEY, pool);
}

/** Count each completed model request once, even across an MSP replay.
 * Traffic on the bus and caller-supplied usage are never funding sources. */
export function recordWork(db: Database, id: string, tokens: unknown, now: number) {
  if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens <= 0) return;
  db.prepare("INSERT OR IGNORE INTO watercooler_usage VALUES (?,?,'work',?)")
    .run('work:' + id, dayOf(now), tokens);
}

export function writingBudget(db: Database, now = Date.now()) {
  const day = dayOf(now);
  const row = db.prepare(`SELECT
    (SELECT value FROM meta WHERE key = ?) AS setting,
    total(CASE WHEN kind = 'work' THEN tokens END) AS observed,
    total(CASE WHEN kind <> 'work' THEN tokens END) AS used
    FROM watercooler_usage WHERE day = ?`).get(POOL_KEY, day) as {
    setting: string | null; observed: number; used: number;
  };
  if (monitoring(db)) return {
    percent: null, source: 'unlimited', limit: null, used: row.used, remaining: null,
    resetsAt: new Date(Date.parse(day) + 86_400_000).toISOString(),
  };
  const source = !row.setting || row.setting === 'observed' ? 'observed'
    : row.setting === 'invalid' ? 'invalid' : 'configured';
  const total = source === 'observed' ? row.observed : source === 'configured' ? Number(row.setting) : 0;
  const limit = Number.isSafeInteger(total) && total > 0 ? Math.floor(total / 100) : 0;
  return {
    percent: 1, source, limit, used: row.used, remaining: Math.max(0, limit - row.used),
    resetsAt: new Date(Date.parse(day) + 86_400_000).toISOString(),
  };
}

/** Take the write lock before reading the remaining balance. A caller can
 * include the post or work claim in the same transaction. */
export function reserveWriting(db: Database, id: string, kind: 'post' | 'curation', tokens: number, now: number) {
  return transaction(db, () => {
    const {remaining} = writingBudget(db, now);
    if (!Number.isSafeInteger(tokens) || tokens <= 0 || (remaining !== null && tokens > remaining)) return false;
    return db.prepare('INSERT OR IGNORE INTO watercooler_usage VALUES (?,?,?,?)')
      .run(id, dayOf(now), kind, tokens).changes === 1;
  });
}

/** Return unused capacity only for an actual, complete local model receipt.
 * Timeouts, crashes and missing counters retain the original reservation. */
export function settleCuration(db: Database, id: string, prompt: unknown, generated: unknown) {
  if (typeof prompt !== 'number' || !Number.isSafeInteger(prompt) || prompt <= 0 ||
      typeof generated !== 'number' || !Number.isSafeInteger(generated) || generated <= 0) return;
  const tokens = prompt + generated;
  if (!Number.isSafeInteger(tokens)) return;
  // Account for the complete receipt even if a custom runner ignored the requested limits.
  db.prepare("UPDATE watercooler_usage SET tokens = ? WHERE id = ? AND kind = 'curation'").run(tokens, id);
}
