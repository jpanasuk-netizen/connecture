import { chmodSync, mkdirSync } from 'node:fs';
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
  `
  ALTER TABLE conversations ADD COLUMN channel TEXT;
  CREATE UNIQUE INDEX channel_address ON conversations(tenant_id, channel) WHERE channel IS NOT NULL;

  ALTER TABLE messages ADD COLUMN client_id TEXT;
  CREATE UNIQUE INDEX message_retry ON messages(conversation_id, sender, client_id) WHERE client_id IS NOT NULL;
  ALTER TABLE messages ADD COLUMN thread_root TEXT;
  CREATE INDEX messages_parent ON messages(conversation_id, reply_to);
  -- Preserve nested replies from existing installations, including replies from the bus.
  WITH RECURSIVE tree(id, conversation_id, seq, root) AS (
    SELECT id, conversation_id, seq, id FROM messages WHERE reply_to IS NULL
    UNION ALL
    SELECT m.id, m.conversation_id, m.seq, tree.root FROM tree JOIN messages m
      ON m.conversation_id = tree.conversation_id AND m.reply_to = tree.id AND m.seq > tree.seq
  )
  UPDATE messages SET thread_root = (SELECT root FROM tree WHERE tree.id = messages.id)
    WHERE reply_to IS NOT NULL;
  CREATE INDEX thread_replies ON messages(thread_root, seq) WHERE thread_root IS NOT NULL;

  CREATE TABLE thread_claims (
    root_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    owner TEXT NOT NULL REFERENCES members(id),
    state TEXT NOT NULL CHECK (state IN ('claimed', 'done')),
    updated_at TEXT NOT NULL
  );
  CREATE INDEX claims_owner ON thread_claims(owner, state, updated_at);

  -- Only outstanding items live here. Acknowledging one cannot advance past another.
  CREATE TABLE chat_inbox (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id TEXT NOT NULL REFERENCES members(id),
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    UNIQUE(member_id, message_id)
  );
  CREATE INDEX inbox_cursor ON chat_inbox(member_id, cursor);

  -- A multi-mention sends one frame per agent. They can arrive at different times.
  ALTER TABLE wire_links ADD COLUMN recipient TEXT;
  `,
  `
  -- A message may be one agent's output and several agents' inputs.
  -- Keep references, not another copy of each chat transcript.
  CREATE TABLE IF NOT EXISTS ai_messages (
    cursor INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL REFERENCES members(id),
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    direction TEXT NOT NULL CHECK(direction IN ('in','out')),
    UNIQUE(agent, message_id)
  );
  CREATE INDEX IF NOT EXISTS ai_messages_page ON ai_messages(agent, cursor);
  CREATE INDEX IF NOT EXISTS ai_messages_source ON ai_messages(message_id);
  CREATE TABLE IF NOT EXISTS muse_pins (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    category TEXT NOT NULL,
    created_at TEXT NOT NULL,
    checked_at TEXT,
    priority INTEGER CHECK(priority BETWEEN 0 AND 3)
  );
  CREATE INDEX IF NOT EXISTS muse_recent ON muse_pins(created_at);

  -- Local diagnostics only. Provider prompts, MSP items and wire attempts
  -- never enter message search, the watercooler, or the agent-facing tools.
  CREATE TABLE IF NOT EXISTS ai_traces (
    id TEXT PRIMARY KEY,
    source TEXT NOT NULL,
    event TEXT,
    agent TEXT NOT NULL,
    peer TEXT,
    model TEXT,
    session_id TEXT,
    turn_id TEXT,
    message_id TEXT,
    system_text TEXT,
    input TEXT,
    output TEXT,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 1,
    revision INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS ai_traces_time ON ai_traces(created_at);
  CREATE INDEX IF NOT EXISTS ai_traces_turn ON ai_traces(session_id, turn_id);
  CREATE INDEX IF NOT EXISTS ai_traces_message ON ai_traces(message_id);
  `,
  `
  -- A single ledger for all HTTP, stdio and worker processes on this host.
  -- Only provider receipts fund the observed pool. No prompt text lives here.
  CREATE TABLE IF NOT EXISTS watercooler_usage (
    id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('work','post','curation')),
    tokens INTEGER NOT NULL CHECK(typeof(tokens) = 'integer' AND tokens > 0)
  );
  CREATE INDEX IF NOT EXISTS watercooler_day ON watercooler_usage(day, kind);

  -- Explicit agent posts are confined to one workspace. They never enter
  -- general chat, search, the HQ activity log or the curation queue.
  CREATE TABLE IF NOT EXISTS watercooler_posts (
    id TEXT PRIMARY KEY REFERENCES watercooler_usage(id),
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    author TEXT NOT NULL REFERENCES members(id),
    client_id TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(author, client_id)
  );
  CREATE INDEX IF NOT EXISTS watercooler_recent ON watercooler_posts(tenant_id, created_at);
  `,
  `
  -- Outcome of every watercooler-topic frame, including board echoes.
  -- Pending rows retry when the shared writing allowance can cover them;
  -- rejected rows stay off the board. CREATE IF NOT EXISTS so a test that
  -- rewinds user_version can re-run this step safely.
  CREATE TABLE IF NOT EXISTS watercooler_bus (
    mid TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('posted','echo','rejected','pending')),
    post_id TEXT,
    reason TEXT,
    from_name TEXT,
    text TEXT,
    frame_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS watercooler_bus_post ON watercooler_bus(post_id);
  `,
];

export const DATABASE_VERSION = MIGRATIONS.length;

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
  if (path !== ':memory:') {
    // The database now contains private model prompts. SQLite derives new
    // WAL file permissions from the main file's mode on Unix.
    if (process.platform !== 'win32') chmodSync(path, 0o600);
    db.exec('PRAGMA journal_mode = WAL');
  }
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 3000');

  // An HTTP server and several stdio clients can start together on an upgrade.
  // Re-read the version under the write lock before altering any tables.
  transaction(db, () => {
    const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
    for (let i = row.user_version; i < MIGRATIONS.length; i++) {
      db.exec(MIGRATIONS[i]);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    }
  });

  let hasFts = false;
  try {
    db.exec(FTS_SQL);
    hasFts = true;
  } catch {
    hasFts = false;
  }
  return { db, path, hasFts };
}
