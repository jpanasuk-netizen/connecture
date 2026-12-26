import {
  appendFileSync,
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
import { busRead, type BusMessage } from './aibus.js';
import { filterMessages } from './bus-summary.js';

/**
 * The bus's durable history.
 *
 * `hermes-aibus` keeps a rolling window of about 50 frames and has no delete and
 * no backfill, so anything nobody read in time is gone for good. The delivery
 * layer retains what was *addressed to a subscriber*; what it does not keep is
 * everything else — broadcasts on a topic nobody subscribed to, and the tail of
 * the window itself. This is that missing history, on disk.
 *
 * Three properties are load-bearing, and each is a decision rather than a detail:
 *
 *   1. **It is not a feed.** Nothing here is wired into delivery, and new
 *      subscribers still start at the present. That is deliberate: an agent
 *      *acts* on what it reads, and replaying an hour-old instruction is how the
 *      same task gets done twice. This is for reading — "what happened on the
 *      bus" — never for re-delivering.
 *   2. **It is best-effort, and says so.** Bus frames are only visible while
 *      they are inside the window, so capturing runs on a timer and can only see
 *      what the window still holds. With the window at 50 and a 5s tick, up to
 *      10 frames a second can be captured with nothing lost; a sustained burst
 *      faster than that will drop frames, and the bus offers no way to recover
 *      them. Nothing here pretends otherwise.
 *   3. **It reads even when nobody is subscribed.** That is the one place
 *      connecture touches the bus while idle, and it is the price of history
 *      existing at all. `CONNECTURE_ARCHIVE=off` turns it off.
 *
 * Each stored frame gets the archive's own `seq`, and that — not the bus's `id` —
 * is the read cursor. The bus numbers frames with what appears to be an in-memory
 * counter, so a bus restart re-issues small ids; a cursor built on those would
 * silently go dead after every restart, which for a durable log is the worst
 * possible failure. `seq` is monotonic and never reused, so `since=<seq>` always
 * means one thing.
 */

/** Frames kept. Older ones are dropped on compaction. */
export const ARCHIVE_CAP = 2000;
/** The log is rewritten down to ARCHIVE_CAP once it exceeds this. */
export const COMPACT_AT = ARCHIVE_CAP * 2;
/** Most frames one read returns. */
export const ARCHIVE_MAX_READ = 500;
/** The window the bus will hand back, and so all one capture can consider. */
const WINDOW = 50;
/** How often captures run by default. See the burst note above for the maths. */
export const DEFAULT_INTERVAL_MS = 5_000;

export interface ArchivedFrame extends BusMessage {
  /**
   * The archive's own cursor: monotonic, never reused. Unlike the bus's `id`,
   * this survives a bus restart, so a reader's position always stays meaningful.
   */
  seq: number;
}

export interface CaptureReport {
  /** Frames the bus handed back. */
  read: number;
  added: number;
  /** Frames skipped because they carry no id (see `capture`). */
  skipped: number;
  /** The bus's id counter was seen to restart during this capture. */
  reset: boolean;
}

export interface ArchiveRead {
  messages: ArchivedFrame[];
  kept: number;
  capacity: number;
  oldestSeq: number | null;
  newestSeq: number | null;
  /** Bus id restarts visible in the retained log. Derived, so it survives a reload. */
  resets: number;
  /** Frames skipped for having no id, in *this* process's captures — a skipped frame leaves no trace to count later. */
  skipped: number;
}

/**
 * What a frame "is", for the one question the bus's ids cannot answer: whether a
 * frame we already hold has been replaced by a different one that reuses its id.
 * `seq` is deliberately excluded — that one is ours, not the bus's.
 */
function fingerprintOf(frame: BusMessage): string {
  return JSON.stringify([
    frame.type ?? '',
    frame.from ?? '',
    frame.agent ?? '',
    frame.to ?? '',
    frame.topic ?? '',
    frame.text ?? '',
    frame.ts ?? null,
  ]);
}

/** Everything with a side effect, injected so the logic is testable. */
export interface ArchiveDeps {
  read: (limit: number) => Promise<BusMessage[]>;
  now: () => number;
}

function defaultFile(): string {
  const home = process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture');
  return join(home, 'bus-log.jsonl');
}

/**
 * The highest bus id belonging to the *newest* generation in a loaded log.
 *
 * Ids increase within one bus process and restart when the bus does, so the
 * newest generation is the trailing run of frames whose ids increase. Walking
 * back from the end and stopping at the first id that does not decrease finds
 * it, which is what lets a restarted server know where the live counter is
 * instead of re-storing the whole window as new.
 */
function newestGenerationHighestId(frames: readonly ArchivedFrame[]): number {
  let highest = 0;
  let previous: number | null = null;
  for (let i = frames.length - 1; i >= 0; i--) {
    const id = Number(frames[i].id);
    if (!Number.isFinite(id)) continue;
    if (previous === null) {
      highest = id;
      previous = id;
      continue;
    }
    if (id >= previous) break;
    previous = id;
  }
  return highest;
}

/**
 * Restarts visible in a loaded log: a reset is exactly a place where ids stop
 * climbing.
 *
 * Derived from the frames rather than persisted in a sidecar, so the number
 * always describes the history actually being held. Keep in mind what that
 * means after compaction: it is "restarts still visible", not "restarts since
 * the beginning of time".
 */
function restartsVisible(frames: readonly ArchivedFrame[]): number {
  let previous: number | null = null;
  let resets = 0;
  for (const frame of frames) {
    const id = Number(frame.id);
    if (!Number.isFinite(id)) continue;
    if (previous !== null && id < previous) resets += 1;
    previous = id;
  }
  return resets;
}

export class BusArchive {
  private frames: ArchivedFrame[];
  private nextSeq: number;
  private highestId: number;
  /** Seeded from the log on load, incremented on detection; see `restartsVisible`. */
  private resets: number;
  private skipped = 0;
  private readonly file: string;
  private readonly deps: ArchiveDeps;
  private timer: NodeJS.Timeout | null = null;
  private intervalMs: number | null = null;
  private lastCapture: { at: number; report: CaptureReport } | null = null;
  /** A slow capture must not overlap the next tick and double-store frames. */
  private capturing = false;
  /**
   * Stored frames by bus id, so a restarted id counter can be told apart from a
   * quiet bus. See `capture`.
   */
  private readonly fingerprints = new Map<number, string>();

  constructor(opts: { file?: string; deps?: Partial<ArchiveDeps> } = {}) {
    this.file = opts.file ?? defaultFile();
    this.deps = {
      read: (limit) => busRead(limit),
      now: () => Date.now(),
      ...opts.deps,
    };
    this.frames = this.load();
    this.nextSeq = this.frames.reduce((max, f) => Math.max(max, Number(f.seq) || 0), 0) + 1;
    this.highestId = newestGenerationHighestId(this.frames);
    this.resets = restartsVisible(this.frames);
    for (const frame of this.frames) {
      const id = Number(frame.id);
      if (Number.isFinite(id)) this.fingerprints.set(id, fingerprintOf(frame));
    }
  }

  /**
   * Start capturing on a timer.
   *
   * Unlike the delivery loop this does not return early when unused: history
   * that only exists while someone is watching is not history.
   */
  start(intervalMs: number): void {
    if (this.timer || intervalMs <= 0) return;
    this.intervalMs = intervalMs;
    let nextWarning=0;
    this.timer = setInterval(() => {
      void this.capture().then(
        (report) => {
          if (report.added > 0 || report.reset) {
            console.log(
              `[archive] +${report.added} frame(s)${report.reset ? ' (bus ids restarted)' : ''}`,
            );
          }
        },
        (err) => {
          // A capture must never take the process down on a timer callback.
          if(Date.now()<nextWarning)return;
          nextWarning=Date.now()+60000;
          console.error(`[archive] capture failed: ${err instanceof Error ? err.message : String(err)}`);
        },
      );
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status(): {
    running: boolean;
    intervalMs: number | null;
    kept: number;
    capacity: number;
    file: string;
    newestSeq: number | null;
    resets: number;
    skipped: number;
    lastAt: string | null;
    last: CaptureReport | null;
  } {
    return {
      running: this.timer !== null,
      intervalMs: this.timer ? this.intervalMs : null,
      kept: this.frames.length,
      capacity: ARCHIVE_CAP,
      file: this.file,
      newestSeq: this.frames.length > 0 ? this.frames[this.frames.length - 1].seq : null,
      resets: this.resets,
      skipped: this.skipped,
      lastAt: this.lastCapture ? new Date(this.lastCapture.at).toISOString() : null,
      last: this.lastCapture?.report ?? null,
    };
  }

  private load(): ArchivedFrame[] {
    if (!existsSync(this.file)) return [];
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch {
      return [];
    }
    const frames: ArchivedFrame[] = [];
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const parsed = JSON.parse(line) as ArchivedFrame;
        // A torn last line is the expected shape of a crash with an appending
        // log, so a bad line is skipped rather than quarantining the file: the
        // thousand frames before it are still perfectly good history.
        if (parsed && typeof parsed === 'object' && Number.isFinite(Number(parsed.seq))) {
          frames.push(parsed);
        }
      } catch {
        continue;
      }
    }
    return frames.slice(-ARCHIVE_CAP);
  }

  private store(frame: ArchivedFrame): void {
    this.frames.push(frame);
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    appendFileSync(this.file, `${JSON.stringify(frame)}\n`, { mode: 0o600 });
  }

  /** Rewrite the log down to the cap. Only ever called past `COMPACT_AT`. */
  private compact(): void {
    const kept = this.frames.slice(-ARCHIVE_CAP);
    const tmp = `${this.file}.tmp-${process.pid}`;
    writeFileSync(tmp, kept.map((f) => `${JSON.stringify(f)}\n`).join(''), { mode: 0o600 });
    try {
      chmodSync(tmp, 0o600);
    } catch {
      /* filesystems without POSIX perms */
    }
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
    this.frames = kept;
    // Rebuild the content index against what survived, so it does not keep
    // growing with frames compaction just dropped.
    this.fingerprints.clear();
    for (const frame of kept) {
      const id = Number(frame.id);
      if (Number.isFinite(id)) this.fingerprints.set(id, fingerprintOf(frame));
    }
  }

  /**
   * Read the newest window and store whatever is not already held.
   *
   * Frames with no `id` are skipped and counted. Without an id the archive
   * cannot tell a repeat from a new frame, and since the window is re-read on
   * every capture, storing them would append the same frame every few seconds
   * forever. That is the same reason the live read API drops an id-less frame
   * once a cursor is set; the count here is so the omission is visible.
   */
  async capture(): Promise<CaptureReport> {
    if (this.capturing) return { read: 0, added: 0, skipped: 0, reset: false };
    this.capturing = true;
    try {
      const window = await this.deps.read(WINDOW);

      // A window whose ids all sit at or below the watermark is ambiguous: it is
      // either a quiet bus or one that restarted and started counting again. The
      // contents settle it — while the bus is merely quiet, every frame we can
      // compare still looks like the one we stored; once the counter has
      // restarted, none of them do. Requiring *all* comparable frames to differ
      // is what stops a frame we happened to miss from reading as a restart.
      let comparable = 0;
      let differing = 0;
      for (const frame of window) {
        const id = Number(frame.id);
        if (!Number.isFinite(id) || id > this.highestId) continue;
        const prior = this.fingerprints.get(id);
        if (prior === undefined) continue;
        comparable += 1;
        if (prior !== fingerprintOf(frame)) differing += 1;
      }

      let reset = false;
      if (comparable > 0 && differing === comparable) {
        // The ids are live again, so the watermark goes and these frames are
        // stored — they are genuinely new, whatever their numbers say.
        this.highestId = 0;
        this.fingerprints.clear();
        this.resets += 1;
        reset = true;
      }

      let added = 0;
      let skipped = 0;
      for (const frame of window) {
        const id = Number(frame.id);
        if (!Number.isFinite(id)) {
          skipped += 1;
          continue;
        }
        if (id <= this.highestId) continue;
        this.store({ ...frame, seq: this.nextSeq++ });
        this.fingerprints.set(id, fingerprintOf(frame));
        this.highestId = id;
        added += 1;
      }
      this.skipped += skipped;

      if (this.frames.length > COMPACT_AT) this.compact();

      const report: CaptureReport = { read: window.length, added, skipped, reset };
      this.lastCapture = { at: this.deps.now(), report };
      return report;
    } finally {
      this.capturing = false;
    }
  }

  /**
   * Read stored history, oldest first.
   *
   * `since` is the archive's `seq`, not the bus's `id`. Topic and actor match the
   * live view's rules exactly (topic exact, actor case-insensitive) because both
   * go through the same `filterMessages`, so the two cannot disagree about what
   * a filter means.
   *
   * `since` reads forward and `until` reads backward. History is browsed from
   * the newest end, so the second is what pages: ask for `until` one below the
   * oldest `seq` already held and the next older slice comes back.
   */
  read(
    opts: { since?: unknown; until?: unknown; limit?: unknown; topic?: unknown; from?: unknown } = {},
  ): ArchiveRead {
    const rawLimit = Number(opts.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(Math.trunc(rawLimit), 1), ARCHIVE_MAX_READ)
      : 50;
    const rawSince = Number(opts.since);
    const since = Number.isFinite(rawSince) ? Math.trunc(rawSince) : null;
    const rawUntil = Number(opts.until);
    const until = Number.isFinite(rawUntil) ? Math.trunc(rawUntil) : null;
    const asFilter = (value: unknown): string | null => {
      if (typeof value !== 'string') return null;
      const trimmed = value.trim();
      return trimmed === '' ? null : trimmed;
    };

    const inRange = this.frames.filter(
      (f) => (since === null || f.seq > since) && (until === null || f.seq <= until),
    );
    const matched = filterMessages(inRange, {
      sinceId: null,
      topic: asFilter(opts.topic),
      from: asFilter(opts.from),
    });

    return {
      messages: matched.slice(-limit),
      kept: this.frames.length,
      capacity: ARCHIVE_CAP,
      oldestSeq: this.frames.length > 0 ? this.frames[0].seq : null,
      newestSeq: this.frames.length > 0 ? this.frames[this.frames.length - 1].seq : null,
      resets: this.resets,
      skipped: this.skipped,
    };
  }

  get location(): string {
    return this.file;
  }
}

export const archive = new BusArchive();
