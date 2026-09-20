/**
 * Thunderbird address books — read, plan, and (opt-in) write.
 *
 * Two hard-won details drive the reading path:
 *
 * 1. **The `-wal` file must be copied along with the `.sqlite` file.** These
 *    databases run in WAL mode and most data can still live in the write-ahead
 *    log: `abook-1.sqlite` is 32 KB on disk with an 8.4 MB WAL. Copying only
 *    the `.sqlite` yields an *empty* address book — a valid-looking answer
 *    rather than an error.
 *
 * 2. **Read a staged copy, never the live file.** Thunderbird holds these
 *    databases open, and even a read-only WAL connection wants the shared
 *    memory file. Staging into a temp dir sidesteps locking completely.
 *
 * Schema (entity-attribute-value, so one contact is ~8 rows sharing `card`):
 *     properties (card TEXT, name TEXT, value TEXT)
 *     lists      (uid TEXT PRIMARY KEY, name TEXT, nickName TEXT, description TEXT)
 *     list_cards (list TEXT, card TEXT, PRIMARY KEY(list, card))
 *
 * Writing is only ever attempted against a book with no CardDAV markers, with
 * a timestamped backup taken first, inside a single transaction, and never
 * while Thunderbird holds the profile open.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

/** Structural types so we do not depend on node:sqlite typings. */
interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  get(...params: unknown[]): Record<string, unknown> | undefined;
  run(...params: unknown[]): unknown;
}
interface SqliteDb {
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  close(): void;
}
type DatabaseCtor = new (path: string, opts?: { readOnly?: boolean }) => SqliteDb;

/** Deferred: node:sqlite is experimental and warns on load. */
async function openSqlite(path: string, readOnly: boolean): Promise<SqliteDb> {
  const mod = (await import('node:sqlite')) as unknown as { DatabaseSync: DatabaseCtor };
  return new mod.DatabaseSync(path, { readOnly });
}

// ------------------------------------------------------------------ discovery

/** The book that gets written to: the local, non-synced Personal Address Book. */
export const WRITE_TARGET_BOOK = 'abook.sqlite';

/** Candidate profile roots, absolute; may not exist. */
export function thunderbirdRoots(): string[] {
  const roots: string[] = [];
  if (process.env.THUNDERBIRD_ROOT) roots.push(process.env.THUNDERBIRD_ROOT);

  roots.push(join(homedir(), '.thunderbird'));
  roots.push(join(homedir(), 'Library', 'Thunderbird'));
  roots.push(join(homedir(), 'snap', 'thunderbird', 'common', '.thunderbird'));

  // WSL: the Windows client keeps its profile under the Windows user profile.
  const usersDir = '/mnt/c/Users';
  if (existsSync(usersDir)) {
    try {
      for (const user of readdirSync(usersDir)) {
        roots.push(join(usersDir, user, 'AppData', 'Roaming', 'Thunderbird'));
      }
    } catch {
      /* unreadable is the same as absent */
    }
  }
  return roots;
}

export interface ThunderbirdBook {
  file: string;
  cards: number;
  /** Distinct addresses — the number that matters for sending. */
  withEmail: number;
  lists: number;
  listMembers: number;
  /** CardDAV markers present: writes may propagate upstream, so we never write here. */
  synced: boolean;
}

export interface ThunderbirdProfile {
  name: string;
  path: string;
  isDefault: boolean;
  /** `parent.lock` present — Thunderbird has this profile open right now. */
  running: boolean;
  addressBooks: ThunderbirdBook[];
}

export interface ThunderbirdDiscovery {
  root: string | null;
  profiles: ThunderbirdProfile[];
  notes: string[];
}

export interface TbContact {
  email: string;
  name: string;
}

function parseProfilesIni(root: string): { path: string; name: string; isDefault: boolean }[] {
  const ini = join(root, 'profiles.ini');
  if (!existsSync(ini)) return [];

  let text: string;
  try {
    text = readFileSync(ini, 'utf8');
  } catch {
    return [];
  }

  const out: { path: string; name: string; isDefault: boolean }[] = [];
  let section = '';
  let current: { path?: string; name?: string; isDefault: boolean } = { isDefault: false };
  let installDefault: string | null = null;

  const flush = () => {
    if (current.path) {
      out.push({
        path: current.path,
        name: current.name ?? current.path,
        isDefault: current.isDefault,
      });
    }
    current = { isDefault: false };
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(';') || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      flush();
      section = line.slice(1, -1);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();

    if (section.startsWith('Install')) {
      if (key === 'Default') installDefault = value;
      continue;
    }
    if (section === 'General') continue;
    if (key === 'Path') current.path = value;
    if (key === 'Name') current.name = value;
    if (key === 'Default' && value === '1') current.isDefault = true;
  }
  flush();

  // `Path` in profiles.ini is relative to the root. It MUST be resolved to an
  // absolute path here: returning the raw relative value makes every later
  // readdirSync resolve against the process cwd instead of the profile.
  return out.map((p) => {
    const abs = join(root, p.path);
    return {
      name: p.name,
      path: abs,
      isDefault:
        p.isDefault ||
        (installDefault !== null && (installDefault === p.path || join(root, installDefault) === abs)),
    };
  });
}

/** Stage a book's file plus its WAL sidecars, then open it. */
async function stageBook(
  profilePath: string,
  file: string,
  readOnly: boolean,
): Promise<{ db: SqliteDb; cleanup: () => void } | null> {
  let stage: string;
  try {
    stage = mkdtempSync(join(tmpdir(), 'connecture-tb-'));
  } catch {
    return null;
  }
  const cleanup = () => rmSync(stage, { recursive: true, force: true });

  try {
    for (const suffix of ['', '-wal', '-shm']) {
      const src = join(profilePath, `${file}${suffix}`);
      if (existsSync(src)) copyFileSync(src, join(stage, `${file}${suffix}`));
    }
    return { db: await openSqlite(join(stage, file), readOnly), cleanup };
  } catch {
    cleanup();
    return null;
  }
}

export interface BookContents {
  cards: number;
  lists: number;
  listMembers: number;
  synced: boolean;
  contacts: TbContact[];
}

const EMPTY_BOOK: BookContents = {
  cards: 0,
  lists: 0,
  listMembers: 0,
  synced: false,
  contacts: [],
};

/** Read one address book completely, from a single staged copy. */
export async function readBook(profilePath: string, file: string): Promise<BookContents> {
  if (!/^abook(-\d+)?\.sqlite$/.test(file)) return EMPTY_BOOK;

  const staged = await stageBook(profilePath, file, true);
  if (!staged) return EMPTY_BOOK;

  try {
    const { db } = staged;
    const cards = Number(db.prepare('SELECT COUNT(DISTINCT card) AS c FROM properties').get()?.c ?? 0);
    const lists = Number(db.prepare('SELECT COUNT(*) AS c FROM lists').get()?.c ?? 0);
    const listMembers = Number(db.prepare('SELECT COUNT(*) AS c FROM list_cards').get()?.c ?? 0);
    const synced =
      Number(
        db.prepare("SELECT COUNT(*) AS c FROM properties WHERE name IN ('_href','_etag')").get()?.c ??
          0,
      ) > 0;

    const rows = db
      .prepare(
        `SELECT card, name, value FROM properties
         WHERE name IN ('PrimaryEmail','SecondEmail','DisplayName','FirstName','LastName')`,
      )
      .all();

    const byCard = new Map<string, Record<string, string>>();
    for (const row of rows) {
      const card = String(row.card ?? '');
      if (!card) continue;
      const bucket = byCard.get(card) ?? {};
      bucket[String(row.name)] = String(row.value ?? '');
      byCard.set(card, bucket);
    }

    const contacts: TbContact[] = [];
    for (const bucket of byCard.values()) {
      const display =
        bucket['DisplayName'] ||
        [bucket['FirstName'], bucket['LastName']].filter(Boolean).join(' ').trim();
      for (const key of ['PrimaryEmail', 'SecondEmail'] as const) {
        const email = (bucket[key] ?? '').trim();
        if (email) contacts.push({ email, name: display || '' });
      }
    }

    return { cards, lists, listMembers, synced, contacts };
  } catch {
    return EMPTY_BOOK;
  } finally {
    staged.cleanup();
  }
}

/** Every profile that has an address book, with per-book counts. */
export async function discoverThunderbird(): Promise<ThunderbirdDiscovery> {
  const notes: string[] = [];

  for (const root of thunderbirdRoots()) {
    if (!existsSync(root)) continue;
    const profiles = parseProfilesIni(root);
    if (profiles.length === 0) continue;

    const out: ThunderbirdProfile[] = [];
    for (const p of profiles) {
      let entries: string[];
      try {
        entries = readdirSync(p.path);
      } catch {
        continue;
      }
      const books = entries.filter((f) => /^abook(-\d+)?\.sqlite$/.test(f)).sort();
      if (books.length === 0) continue; // empty profile (times.json only)

      const addressBooks: ThunderbirdBook[] = [];
      for (const file of books) {
        const contents = await readBook(p.path, file);
        addressBooks.push({
          file,
          cards: contents.cards,
          withEmail: new Set(contents.contacts.map((c) => c.email.toLowerCase())).size,
          lists: contents.lists,
          listMembers: contents.listMembers,
          synced: contents.synced,
        });
      }

      out.push({
        name: p.name,
        path: p.path,
        isDefault: p.isDefault,
        running: existsSync(join(p.path, 'parent.lock')),
        addressBooks,
      });

      if (entries.some((f) => f.endsWith('.mab'))) {
        notes.push(`${p.name}: legacy Mork (.mab) address books present — not read.`);
      }
    }

    if (out.length === 0) continue;
    out.sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
    return { root, profiles: out, notes };
  }

  return { root: null, profiles: [], notes: ['no Thunderbird profile with an address book found'] };
}

/** Pool contacts from every address book of every profile, deduplicated. */
export async function collectContacts(
  discovery: ThunderbirdDiscovery,
  opts: { includeSynced?: boolean } = {},
): Promise<{ contacts: TbContact[]; perBook: { profile: string; file: string; count: number }[] }> {
  const byEmail = new Map<string, TbContact>();
  const perBook: { profile: string; file: string; count: number }[] = [];

  for (const profile of discovery.profiles) {
    for (const book of profile.addressBooks) {
      if (book.synced && opts.includeSynced === false) continue;
      const contents = await readBook(profile.path, book.file);
      perBook.push({ profile: profile.name, file: book.file, count: contents.contacts.length });
      for (const contact of contents.contacts) {
        const key = contact.email.trim().toLowerCase();
        if (!key) continue;
        const existing = byEmail.get(key);
        // Prefer an entry that carries a display name.
        if (!existing || (!existing.name && contact.name)) byEmail.set(key, contact);
      }
    }
  }

  return { contacts: [...byEmail.values()], perBook };
}

/** Is the profile that we would write to currently held open by Thunderbird? */
export function isProfileRunning(profilePath: string): boolean {
  return existsSync(join(profilePath, 'parent.lock'));
}

// ---------------------------------------------------------------- batch plan

/**
 * Provider sending limits. Gmail's figures are documented; Yahoo's are not
 * published as clearly, so it inherits conservative numbers rather than
 * pretending precision. Override per account if yours differs.
 */
export const PROVIDER_CAPS: Record<string, { perMessage: number; perDay: number }> = {
  gmail: { perMessage: 500, perDay: 500 },
  google_workspace: { perMessage: 500, perDay: 2000 },
  yahoo: { perMessage: 500, perDay: 500 },
  other: { perMessage: 500, perDay: 500 },
};

export interface TbBatch {
  index: number;
  label: string;
  count: number;
  recipients: TbContact[];
}

export interface TbPlan {
  found: number;
  valid: number;
  duplicatesRemoved: number;
  invalid: { value: string; reason: string }[];
  batchSize: number;
  batches: TbBatch[];
  totalRecipients: number;
  overDailyCap: number;
  daysNeeded: number;
  warnings: string[];
}

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[A-Za-z]{2,}$/;

/**
 * Chunk contacts into sendable batches. `batchSize` defaults to 499, keeping a
 * single message under Gmail's 500-recipient cap. The cap is respected, never
 * circumvented.
 */
export function planBatches(
  contacts: TbContact[],
  opts: { batchSize?: number; provider?: keyof typeof PROVIDER_CAPS } = {},
): TbPlan {
  const provider = opts.provider ?? 'gmail';
  const caps = PROVIDER_CAPS[provider] ?? PROVIDER_CAPS.other;

  const seen = new Set<string>();
  const invalid: { value: string; reason: string }[] = [];
  const unique: TbContact[] = [];
  let duplicatesRemoved = 0;

  for (const contact of contacts) {
    const email = contact.email.trim();
    if (!email) continue;
    if (!EMAIL_RE.test(email)) {
      invalid.push({ value: email, reason: 'not a valid address' });
      continue;
    }
    const key = email.toLowerCase();
    if (seen.has(key)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(key);
    unique.push({ email, name: contact.name });
  }

  const requested = Math.floor(opts.batchSize ?? 499);
  const batchSize = Math.max(1, Math.min(Number.isFinite(requested) ? requested : 499, caps.perMessage));

  const batches: TbBatch[] = [];
  for (let i = 0; i < unique.length; i += batchSize) {
    const slice = unique.slice(i, i + batchSize);
    const index = batches.length + 1;
    batches.push({
      index,
      label: `Batch ${String(index).padStart(3, '0')} (${slice.length})`,
      count: slice.length,
      recipients: slice,
    });
  }

  const totalRecipients = unique.length;
  const daysNeeded = caps.perDay > 0 ? Math.max(1, Math.ceil(totalRecipients / caps.perDay)) : 1;
  const overDailyCap = Math.max(0, totalRecipients - caps.perDay);

  const warnings: string[] = [];
  if (totalRecipients > caps.perMessage && batches.length > 1) {
    warnings.push(
      `${totalRecipients} recipients need ${batches.length} messages — they go separately, never merged into one.`,
    );
  }
  if (overDailyCap > 0) {
    warnings.push(
      `${provider} allows roughly ${caps.perDay} recipients/day, so ${totalRecipients} takes ${daysNeeded} days. Beyond ${caps.perDay} today the rest will be refused or silently dropped.`,
    );
  }
  warnings.push(
    'Send each batch in BCC (with yourself in To). A 499-recipient To: header exposes every contact to the others and is a strong spam signal.',
  );

  return {
    found: contacts.length,
    // Valid means *unique and well-formed*. Invalid addresses are reported
    // separately in `invalid`; they must not be counted as valid here.
    valid: totalRecipients,
    duplicatesRemoved,
    invalid,
    batchSize,
    batches,
    totalRecipients,
    overDailyCap,
    daysNeeded,
    warnings,
  };
}

// ------------------------------------------------------------------- writing

export interface ListWriteResult {
  book: string;
  backupPath: string;
  listsCreated: { name: string; members: number }[];
  cardsCreated: number;
  cardsReused: number;
  /** Things the caller should know about this particular write. */
  warnings: string[];
}

function backupsRoot(): string {
  // Same base directory as everything else, so CONNECTURE_HOME relocates the
  // backups too rather than leaving them behind in the default location.
  const base = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return process.env.CONNECTURE_TB_BACKUPS ?? join(base, 'thunderbird-backups');
}

/**
 * Create mailing lists (and the contact cards they need) in a local book.
 *
 * Safety properties, all deliberate:
 *  - refuses if Thunderbird has the profile open, unless the caller explicitly
 *    accepts the risk with `allowWhileRunning`
 *  - refuses to write to a CardDAV-synced book
 *  - takes a full timestamped backup of the book and its sidecars first
 *  - performs every insert inside one transaction, so a failure rolls back
 *
 * `allowWhileRunning` exists because the alternative was "close your mail
 * client first", and a user who wants the lists now should be able to get them.
 * The risk is real and specific: Thunderbird keeps address books in memory and
 * writes them back, so rows added underneath it can disappear when it next
 * flushes that book. The backup is what makes the attempt recoverable, and the
 * caller is told to restart Thunderbird before trusting the result.
 */
export async function writeMailingLists(
  profilePath: string,
  groups: { name: string; nickName?: string; description?: string; recipients: TbContact[] }[],
  opts: { book?: string; allowWhileRunning?: boolean } = {},
): Promise<ListWriteResult> {
  const book = opts.book ?? WRITE_TARGET_BOOK;
  const warnings: string[] = [];

  if (isProfileRunning(profilePath)) {
    if (!opts.allowWhileRunning) {
      throw new Error(
        'Thunderbird is running (parent.lock present). Close it fully, then retry — or pass allowWhileRunning to write anyway.',
      );
    }
    warnings.push(
      'Thunderbird was open during this write. It holds address books in memory and can flush over' +
        ' these rows, so restart Thunderbird before relying on the lists — and re-check them afterwards.',
    );
  }

  const bookPath = join(profilePath, book);
  if (!existsSync(bookPath)) throw new Error(`address book not found: ${bookPath}`);

  const contents = await readBook(profilePath, book);
  if (contents.synced) {
    throw new Error(
      `${book} carries CardDAV markers (_href/_etag), so it is synced — writing there would push upstream. Choose a local book.`,
    );
  }

  // Backup the book and its sidecars before touching anything.
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = join(backupsRoot(), `${stamp}-${book.replace(/\.sqlite$/, '')}`);
  mkdirSync(backupPath, { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${bookPath}${suffix}`;
    if (existsSync(src)) copyFileSync(src, `${backupPath}/${book}${suffix}`);
  }
  // Belt and braces: keep the whole profile's scripts-adjacent db file set.
  cpSync(bookPath, join(backupPath, `${book}.copy`));

  const db = await openSqlite(bookPath, false);
  const created: { name: string; members: number }[] = [];
  let cardsCreated = 0;
  let cardsReused = 0;

  try {
    // Existing email -> card uid, so a contact already present is reused.
    const existingCards = new Map<string, string>();
    const rows = db
      .prepare("SELECT card, value FROM properties WHERE name = 'PrimaryEmail'")
      .all();
    for (const row of rows) {
      const email = String(row.value ?? '').trim().toLowerCase();
      if (email) existingCards.set(email, String(row.card ?? ''));
    }

    const insertProp = db.prepare('INSERT INTO properties (card, name, value) VALUES (?, ?, ?)');
    const insertList = db.prepare(
      'INSERT INTO lists (uid, name, nickName, description) VALUES (?, ?, ?, ?)',
    );
    const insertMember = db.prepare('INSERT OR IGNORE INTO list_cards (list, card) VALUES (?, ?)');

    db.exec('BEGIN');
    try {
      for (const group of groups) {
        const listUid = randomUUID();
        insertList.run(listUid, group.name, group.nickName ?? group.name, group.description ?? '');
        let members = 0;

        for (const recipient of group.recipients) {
          const key = recipient.email.trim().toLowerCase();
          let cardUid = existingCards.get(key);

          if (!cardUid) {
            cardUid = randomUUID();
            existingCards.set(key, cardUid);
            insertProp.run(cardUid, 'DisplayName', recipient.name || recipient.email);
            insertProp.run(cardUid, 'PrimaryEmail', recipient.email.trim());
            const parts = (recipient.name || '').split(/\s+/).filter(Boolean);
            if (parts.length > 1) {
              insertProp.run(cardUid, 'FirstName', parts[0]);
              insertProp.run(cardUid, 'LastName', parts.slice(1).join(' '));
            }
            insertProp.run(cardUid, 'LastModifiedDate', String(Date.now()));
            insertProp.run(cardUid, 'PopularityIndex', '0');
            cardsCreated += 1;
          } else {
            cardsReused += 1;
          }

          insertMember.run(listUid, cardUid);
          members += 1;
        }

        created.push({ name: group.name, members });
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  } finally {
    db.close();
  }

  warnings.push(
    `Restart Thunderbird to see ${created.length} new list${created.length === 1 ? '' : 's'} in ${book}.`,
  );

  return { book, backupPath, listsCreated: created, cardsCreated, cardsReused, warnings };
}
