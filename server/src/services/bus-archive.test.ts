import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ARCHIVE_CAP,
  ARCHIVE_MAX_READ,
  BusArchive,
  COMPACT_AT,
  type ArchivedFrame,
} from './bus-archive.js';
import type { BusMessage } from './aibus.js';

/**
 * Durable history is only worth anything if it survives the two ways it can
 * break: a restart, and the bus's own id counter starting over. Those get the
 * most attention here, along with the rule that an id-less frame cannot be
 * stored without duplicating forever.
 */

const NOW = 1_700_000_000_000;

let dir: string;
let file: string;
/** What the fake bus hands back. Mutated between captures. */
let window: BusMessage[];
let reads = 0;

function make(): BusArchive {
  return new BusArchive({
    file,
    deps: {
      read: async () => {
        reads += 1;
        return window;
      },
      now: () => NOW,
    },
  });
}

function lines(): ArchivedFrame[] {
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as ArchivedFrame);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'connecture-archive-'));
  file = join(dir, 'bus-log.jsonl');
  window = [];
  reads = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('BusArchive capture', () => {
  it('stores the window and gives every frame a monotonic seq', async () => {
    const archive = make();
    window = [
      { id: 10, type: 'message', from: 'Muse', text: 'one' },
      { id: 11, type: 'message', from: 'hermes', text: 'two' },
    ];
    const report = await archive.capture();
    expect(report).toEqual({ read: 2, added: 2, skipped: 0, reset: false });
    expect(archive.read().messages.map((m) => m.seq)).toEqual([1, 2]);
    expect(archive.read().messages.map((m) => m.id)).toEqual([10, 11]);
  });

  it('stores each frame once, however often the window is re-read', async () => {
    const archive = make();
    // The bus hands back its whole window every time, so re-capturing is normal.
    window = [
      { id: 10, type: 'message', from: 'Muse', text: 'one' },
      { id: 11, type: 'message', from: 'hermes', text: 'two' },
    ];
    await archive.capture();
    window = [
      { id: 10, type: 'message', from: 'Muse', text: 'one' },
      { id: 11, type: 'message', from: 'hermes', text: 'two' },
      { id: 12, type: 'message', from: 'Muse', text: 'three' },
    ];
    const report = await archive.capture();
    expect(report.added).toBe(1);
    expect(archive.read().messages.map((m) => m.id)).toEqual([10, 11, 12]);
  });

  it('skips id-less frames and counts them, since it cannot tell a repeat from a new one', async () => {
    const archive = make();
    // Without an id, storing these would append the same frame every capture.
    window = [
      { type: 'message', from: 'anonymous', text: 'no id' },
      { id: 7, type: 'message', from: 'Muse', text: 'has an id' },
    ];
    const first = await archive.capture();
    expect(first).toEqual({ read: 2, added: 1, skipped: 1, reset: false });
    const second = await archive.capture();
    expect(second.added).toBe(0);
    expect(second.skipped).toBe(1);
    expect(archive.status().skipped).toBe(2);
    expect(archive.read().messages.map((m) => m.from)).toEqual(['Muse']);
  });

  it('treats a window whose ids all went backwards as a bus restart', async () => {
    const archive = make();
    window = [
      { id: 1, type: 'message', from: 'Muse', text: 'first life' },
      { id: 2, type: 'message', from: 'Muse', text: 'first life' },
    ];
    await archive.capture();

    // The bus came back and numbered from 1 again. Those are new frames, and
    // id-based dedupe would have thrown every one of them away.
    window = [
      { id: 1, type: 'message', from: 'buffy', text: 'second life' },
      { id: 2, type: 'message', from: 'buffy', text: 'second life' },
    ];
    const report = await archive.capture();
    expect(report.reset).toBe(true);
    expect(report.added).toBe(2);
    expect(archive.status().resets).toBe(1);
    // Both generations are kept, and the reader's cursor is still monotonic.
    expect(archive.read().messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(archive.read().messages.map((m) => m.from)).toEqual(['Muse', 'Muse', 'buffy', 'buffy']);
  });

  it('does not mistake a slow bus for a restart', async () => {
    const archive = make();
    window = [{ id: 40, type: 'message', from: 'Muse', text: 'a' }];
    await archive.capture();
    // One new frame in the window, and the old one still there: ids still climb.
    window = [
      { id: 40, type: 'message', from: 'Muse', text: 'a' },
      { id: 41, type: 'message', from: 'Muse', text: 'b' },
    ];
    const report = await archive.capture();
    expect(report.reset).toBe(false);
    expect(archive.status().resets).toBe(0);
  });
});

describe('BusArchive durability', () => {
  it('reloads from disk and does not re-store what it already has', async () => {
    const first = make();
    window = [
      { id: 10, type: 'message', from: 'Muse', text: 'one' },
      { id: 11, type: 'message', from: 'hermes', text: 'two' },
    ];
    await first.capture();

    // A restart is a new instance over the same file.
    const second = make();
    expect(second.status().kept).toBe(2);
    expect(second.read().messages.map((m) => m.seq)).toEqual([1, 2]);

    const report = await second.capture();
    expect(report.added).toBe(0);
    expect(lines()).toHaveLength(2);
  });

  it('continues the seq after a restart rather than reusing numbers', async () => {
    const first = make();
    window = [{ id: 1, type: 'message', from: 'Muse', text: 'a' }];
    await first.capture();

    const second = make();
    window = [
      { id: 1, type: 'message', from: 'Muse', text: 'a' },
      { id: 2, type: 'message', from: 'Muse', text: 'b' },
    ];
    await second.capture();
    expect(second.read().messages.map((m) => m.seq)).toEqual([1, 2]);
  });

  it('finds the live counter from a log that already spans a restart', async () => {
    const first = make();
    window = [
      { id: 1, type: 'message', from: 'Muse', text: 'first life' },
      { id: 2, type: 'message', from: 'Muse', text: 'first life' },
    ];
    await first.capture();
    window = [
      { id: 1, type: 'message', from: 'buffy', text: 'second life' },
      { id: 2, type: 'message', from: 'buffy', text: 'second life' },
    ];
    await first.capture();

    // On reload the newest generation is the trailing run, so the same second
    // window is not stored twice.
    const second = make();
    const report = await second.capture();
    expect(report.added).toBe(0);
    expect(second.status().kept).toBe(4);
    // The restart count is read back out of the log rather than remembered in
    // memory, so a reload does not claim it has never seen one.
    expect(second.status().resets).toBe(1);
  });

  it('derives no restarts from a log whose ids only ever climb', async () => {
    const first = make();
    window = [
      { id: 10, type: 'message', from: 'Muse', text: 'a' },
      { id: 11, type: 'message', from: 'Muse', text: 'b' },
    ];
    await first.capture();
    expect(make().status().resets).toBe(0);
  });

  it('keeps the frames before a torn last line, which is how a crash looks', async () => {
    writeFileSync(
      file,
      [
        JSON.stringify({ seq: 1, id: 1, type: 'message', from: 'Muse', text: 'good' }),
        '{"seq":2,"id":2,"ty',
      ].join('\n') + '\n',
    );
    const archive = make();
    expect(archive.status().kept).toBe(1);
    expect(archive.read().messages[0].text).toBe('good');
  });

  it('writes the log owner-only, on creation and after compaction', async () => {
    const archive = make();
    window = [{ id: 1, type: 'message', from: 'Muse', text: 'a' }];
    await archive.capture();
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const big = Array.from({ length: COMPACT_AT + 10 }, (_, i) => ({
      id: i + 1,
      type: 'message',
      from: 'Muse',
      text: `m${i}`,
    }));
    window = big;
    await archive.capture();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('rewrites the log down to the cap once it passes the compaction point', async () => {
    const archive = make();
    // One window larger than the threshold is the cheapest way to reach it; the
    // default bus read would never hand back this many, which is why the tick
    // matters in production rather than any single capture.
    const big = Array.from({ length: COMPACT_AT + 10 }, (_, i) => ({
      id: i + 1,
      type: 'message',
      from: 'Muse',
      text: `m${i}`,
    }));
    window = big;
    await archive.capture();

    expect(archive.status().kept).toBe(ARCHIVE_CAP);
    expect(lines()).toHaveLength(ARCHIVE_CAP);
    // The oldest went, the newest stayed.
    expect(lines()[0].text).toBe(`m${big.length - ARCHIVE_CAP}`);
    expect(lines()[ARCHIVE_CAP - 1].text).toBe(`m${big.length - 1}`);
    // Compaction leaves no temp file behind.
    expect(readdirSync(dir).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });
});

describe('BusArchive read', () => {
  async function seeded(): Promise<BusArchive> {
    const archive = make();
    window = [
      { id: 10, type: 'message', from: 'Muse', topic: 'status', text: 'a' },
      { id: 11, type: 'message', from: 'hermes', topic: 'task/x', text: 'b' },
      { id: 12, type: 'message', from: 'Muse', topic: 'status', text: 'c' },
    ];
    await archive.capture();
    return archive;
  }

  it('never touches the bus, so history reads with the bus down', async () => {
    const archive = await seeded();
    reads = 0;
    const view = archive.read();
    expect(reads).toBe(0);
    expect(view.kept).toBe(3);
    expect(view.oldestSeq).toBe(1);
    expect(view.newestSeq).toBe(3);
    expect(view.capacity).toBe(ARCHIVE_CAP);
  });

  it('uses seq as the cursor, not the bus id', async () => {
    const archive = await seeded();
    expect(archive.read({ since: 1 }).messages.map((m) => m.seq)).toEqual([2, 3]);
    expect(archive.read({ since: 3 }).messages).toEqual([]);
    // A cursor expressed as a bus id happens to mean something different, which
    // is exactly why the archive publishes its own.
    expect(archive.read({ since: 10 }).messages).toEqual([]);
    expect(archive.read({ since: 0 }).messages.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it('clamps the limit instead of rejecting it', async () => {
    const archive = await seeded();
    expect(archive.read({ limit: 1 }).messages.map((m) => m.seq)).toEqual([3]);
    expect(archive.read({ limit: 0 }).messages).toHaveLength(1);
    expect(archive.read({ limit: 'abc' }).messages).toHaveLength(3);
    expect(archive.read({ limit: 9999 }).messages).toHaveLength(3);
    expect(ARCHIVE_MAX_READ).toBeGreaterThan(50);
  });

  it('matches topic exactly and the actor case-insensitively, like the live view', async () => {
    const archive = await seeded();
    expect(archive.read({ topic: 'task' }).messages).toEqual([]);
    expect(archive.read({ topic: 'task/x' }).messages.map((m) => m.id)).toEqual([11]);
    expect(archive.read({ from: 'MUSE' }).messages.map((m) => m.id)).toEqual([10, 12]);
    expect(archive.read({ from: '   ' }).messages).toHaveLength(3);
  });

  it('returns oldest first within a read', async () => {
    const archive = await seeded();
    const seqs = archive.read({ limit: 2 }).messages.map((m) => m.seq);
    expect(seqs).toEqual([2, 3]);
  });

  it('pages backwards with until, which is how history is browsed', async () => {
    const archive = await seeded();
    // Newest slice first, then one below the oldest seq already held.
    const newest = archive.read({ limit: 2 });
    expect(newest.messages.map((m) => m.seq)).toEqual([2, 3]);
    const older = archive.read({ until: newest.messages[0].seq - 1, limit: 2 });
    expect(older.messages.map((m) => m.seq)).toEqual([1]);
    // And running off the start is an empty slice, not an error.
    expect(archive.read({ until: 0, limit: 2 }).messages).toEqual([]);
  });

  it('treats since and until as an inclusive range when both are given', async () => {
    const archive = await seeded();
    expect(archive.read({ since: 1, until: 2 }).messages.map((m) => m.seq)).toEqual([2]);
    expect(archive.read({ since: 2, until: 2 }).messages).toEqual([]);
  });

  it('applies filters inside the range, not after it', async () => {
    const archive = await seeded();
    // The task/x frame is seq 2; the range keeps it out, so the filter is moot.
    expect(archive.read({ until: 1, topic: 'task/x' }).messages).toEqual([]);
    expect(archive.read({ until: 2, topic: 'task/x' }).messages.map((m) => m.seq)).toEqual([2]);
  });
});

describe('BusArchive status and timer', () => {
  it('reports what it is doing without exposing frame contents', async () => {
    const archive = make();
    expect(archive.status()).toMatchObject({
      running: false,
      intervalMs: null,
      kept: 0,
      capacity: ARCHIVE_CAP,
      resets: 0,
      skipped: 0,
      last: null,
      file,
    });
    window = [{ id: 1, type: 'message', from: 'Muse', text: 'secret' }];
    await archive.capture();
    const status = archive.status();
    expect(status.kept).toBe(1);
    expect(status.newestSeq).toBe(1);
    expect(JSON.stringify(status)).not.toContain('secret');
  });

  it('starts and stops, and treats a non-positive interval as off', () => {
    const archive = make();
    archive.start(0);
    expect(archive.status().running).toBe(false);
    archive.start(10);
    expect(archive.status().running).toBe(true);
    expect(archive.status().intervalMs).toBe(10);
    archive.stop();
    expect(archive.status().running).toBe(false);
  });
});
