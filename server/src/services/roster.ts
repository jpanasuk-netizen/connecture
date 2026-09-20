import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * Roster controls: the lever the bus does not have.
 *
 * `hermes-aibus` can register an agent and can never unregister one. Asked for
 * its surface it reports `POST /v1/messages`, `GET /v1/messages` and
 * `POST /v1/register`; `DELETE` answers 501. So a name that ever registered is
 * in its roster permanently — including one someone tried and abandoned — and
 * the record cannot be deleted at the source. That is a property of the bus, and
 * nothing here pretends otherwise.
 *
 * The one lever available is to stop *republishing* the name, and this makes
 * that lever durable and reversible. It supersedes the older
 * `CONNECTURE_ROSTER_HIDE` environment variable (which still works, and is still
 * read as a baseline), with the two differences that matter: a retirement
 * survives a restart, and a name can be restored without one.
 *
 * It is deliberately not called an unregister. The bus still holds the name;
 * connecture declines to put it back on the roster it publishes, and reports how
 * many names it is holding back rather than quietly dropping them — a reader who
 * is told three names are retired knows the bus knows more agents than the
 * roster shows.
 */

export interface Retirement {
  /** The name as it was written when retired, kept for display. */
  name: string;
  /** Why it was retired. Free text, usually "abandoned name". */
  note: string | null;
  /** When it was retired, ISO 8601. */
  retiredAt: string;
}

interface PersistedShape {
  version: number;
  /** Keyed by lowercased name, since names are written both ways. */
  retired: Record<string, Retirement>;
}

const EMPTY: PersistedShape = { version: 1, retired: {} };

/** Same base directory as everything else, so CONNECTURE_HOME relocates it. */
function defaultFile(): string {
  const home = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return join(home, 'roster.json');
}

/** Names are matched case-insensitively everywhere on the bus; so are these. */
function keyOf(name: string): string {
  return name.trim().toLowerCase();
}

export class Roster {
  private data: PersistedShape;
  private readonly file: string;

  constructor(opts: { file?: string } = {}) {
    this.file = opts.file ?? defaultFile();
    this.data = this.load();
  }

  private load(): PersistedShape {
    try {
      if (!existsSync(this.file)) return structuredClone(EMPTY);
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as PersistedShape;
      if (!parsed || typeof parsed !== 'object') return structuredClone(EMPTY);
      return {
        version: 1,
        retired: parsed.retired && typeof parsed.retired === 'object' ? parsed.retired : {},
      };
    } catch {
      // A corrupt file must not take the server down, and it must not be
      // silently overwritten before someone can look at it, so it is renamed.
      try {
        renameSync(this.file, `${this.file}.corrupt-${Date.now()}`);
      } catch {
        /* best effort */
      }
      return structuredClone(EMPTY);
    }
  }

  private persist(): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      /* filesystems without POSIX perms */
    }
    // Atomic swap: a crash mid-write must not leave a half-written roster.
    try {
      renameSync(tmp, this.file);
    } catch (err) {
      try {
        unlinkSync(tmp);
      } catch {
        /* best effort */
      }
      throw err;
    }
  }

  /**
   * Stop republishing a name.
   *
   * Idempotent in the way that matters: retiring a name that is already retired
   * keeps the original `retiredAt` (so the record does not read as if it were
   * retired again) and only changes the note when a new one is given. Retiring a
   * name that was never registered is allowed on purpose — the wish to not see
   * it is known now, and the bus may remember it after all.
   */
  retire(name: string, note?: string): Retirement {
    const display = name.trim();
    if (display === '') throw new Error('a name is required to retire');

    const key = keyOf(display);
    const existing = this.data.retired[key];
    const record: Retirement = {
      // Once retired, the name is kept as it was first written. Re-retiring with
      // a different casing should not rewrite the record's identity.
      name: existing?.name ?? display,
      note:
        note !== undefined
          ? note.trim() === ''
            ? null
            : note.trim()
          : (existing?.note ?? null),
      retiredAt: existing?.retiredAt ?? new Date().toISOString(),
    };
    this.data.retired[key] = record;
    this.persist();
    return record;
  }

  /** Restore a name to the published roster. False when it was not retired. */
  unretire(name: string): boolean {
    const key = keyOf(name);
    if (!(key in this.data.retired)) return false;
    delete this.data.retired[key];
    this.persist();
    return true;
  }

  isRetired(name: string): boolean {
    return keyOf(name) in this.data.retired;
  }

  /** Every retirement, sorted case-insensitively. */
  list(): Retirement[] {
    return Object.values(this.data.retired).sort((a, b) =>
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
    );
  }

  /** The names only, which is what the roster filter needs. */
  names(): string[] {
    return this.list().map((entry) => entry.name);
  }

  get location(): string {
    return this.file;
  }
}

export const roster = new Roster();
