import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * The conversation store's database.
 *
 * Everything else connecture keeps is a JSON file rewritten whole on each
 * change, which is right for a credential store and wrong for a message log: a
 * chat appends constantly, reads by range, and counts unread lines per viewer.
 * MULTI-TENANCY.md names "a rewrite onto real storage" as a prerequisite for
 * hosting more than one tenant, and this is that storage — SQLite through the
 * `node:sqlite` module that ships with Node (the Thunderbird reader already
 * depends on it), so there is still nothing to install.
 *
 * Loaded through `createRequire` rather than a static import for two reasons:
 * the module is still flagged experimental on Node 22, and the structural types
 * below keep this file compiling against any `@types/node` without leaning on
 * typings that move between releases.
 */

export interface RunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface Statement {
  run(...params: unknown[]): RunResult;
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface Database {
  exec(sql: string): void;
  prepare(sql: string): Statement;
  close(): void;
}

type DatabaseCtor = new (path: string) => Database;

const require = createRequire(import.meta.url);

function sqlite(): DatabaseCtor {
  const mod = require('node:sqlite') as { DatabaseSync: DatabaseCtor };
  return mod.DatabaseSync;
}

/** Where the store lives unless a caller says otherwise. Resolved per call so `CONNECTURE_HOME` set late still counts. */
export function defaultDatabasePath(): string {
  const home = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return join(home, 'messages.db');
}

/**
 * Schema, versioned by `PRAGMA user_version`. Each entry runs once, in order,
 * inside a transaction, so a crash mid-migration leaves the previous version
 * intact rather than half of the next one.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE tenants (
    id TEXT PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    home INTEGER NOT NULL DEFAULT 0,
    owner_handle TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE members (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    handle TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT '',
    harness TEXT NOT NULL DEFAULT 'custom',
    color TEXT NOT NULL,
    capabilities TEXT NOT NULL DEFAULT '[]',
    capabilities_set INTEGER NOT NULL DEFAULT 0,
    lane TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'api',
    bus_name TEXT,
    aliases TEXT NOT NULL DEFAULT '[]',
    last_seen_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (tenant_id, handle)
  );

  CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    kind TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    direct_key TEXT UNIQUE,
    broadcast INTEGER NOT NULL DEFAULT 0,
    autopitch INTEGER NOT NULL DEFAULT 1,
    last_seq INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX conversations_tenant ON conversations(tenant_id, updated_at);

  CREATE TABLE participants (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL REFERENCES members(id),
    role TEXT NOT NULL DEFAULT 'member',
    joined_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, member_id)
  );
  CREATE INDEX participants_member ON participants(member_id);

  CREATE TABLE prefs (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL,
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    pinned INTEGER NOT NULL DEFAULT 0,
    muted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, member_id)
  );

  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    sender TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    reply_to TEXT,
    mentions TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'delivered',
    payload TEXT,
    share_id TEXT,
    mid TEXT UNIQUE,
    bus_id INTEGER,
    bus_queued INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE (conversation_id, seq)
  );
  CREATE INDEX messages_sender ON messages(sender, created_at);

  CREATE TABLE wire_links (
    mid TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    bus_id INTEGER
  );
  CREATE INDEX wire_links_bus ON wire_links(bus_id);
  CREATE INDEX wire_links_message ON wire_links(message_id);

  CREATE TABLE reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    member_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, member_id)
  );

  CREATE TABLE grants (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    granted_by TEXT NOT NULL,
    granted_at TEXT NOT NULL,
    revoked_at TEXT,
    PRIMARY KEY (conversation_id, tenant_id)
  );

  CREATE TABLE shares (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    owner_tenant TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    url TEXT,
    source TEXT,
    bytes INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    withdrawn_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX shares_conversation ON shares(conversation_id);
  `,
];

/**
 * Full-text search, when this build of SQLite has FTS5. It is a separate table
 * rather than external content so that a missing FTS5 costs search quality, not
 * the whole store: `hasFts` is false and search falls back to LIKE.
 */
const FTS_SQL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    conversation_id UNINDEXED,
    text,
    tokenize = 'unicode61 remove_diacritics 2'
  );
`;

export interface OpenedDatabase {
  db: Database;
  path: string;
  hasFts: boolean;
}

/** Run `fn` inside one transaction. Nested calls join the outer one. */
export function transaction<T>(db: Database, fn: () => T): T {
  const state = db as Database & { __txDepth?: number };
  const depth = state.__txDepth ?? 0;
  if (depth > 0) {
    state.__txDepth = depth + 1;
    try {
      return fn();
    } finally {
      state.__txDepth = depth;
    }
  }
  db.exec('BEGIN IMMEDIATE');
  state.__txDepth = 1;
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the failed statement may already have ended it */
    }
    throw err;
  } finally {
    state.__txDepth = 0;
  }
}

/** Open (and if needed create and migrate) the store. `:memory:` is for tests. */
export function openDatabase(path = defaultDatabasePath()): OpenedDatabase {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const Ctor = sqlite();
  const db = new Ctor(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 3000');

  const row = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  let version = Number(row?.user_version ?? 0);
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version];
    const next = version + 1;
    transaction(db, () => {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${next}`);
    });
    version = next;
  }

  let hasFts = false;
  try {
    db.exec(FTS_SQL);
    hasFts = true;
  } catch {
    hasFts = false;
  }
  return { db, path, hasFts };
}
