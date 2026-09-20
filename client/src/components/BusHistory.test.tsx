import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BusHistory } from './BusHistory';
import type { ArchivedFrame, BusArchiveView } from '../types';

vi.mock('../api', () => ({ api: { busArchive: vi.fn() } }));

// eslint-disable-next-line import/first
import { api } from '../api';

const busArchive = vi.mocked(api.busArchive);

/** Frames per page, mirrored from the view. A short page means "no more". */
const PAGE = 100;

function archived(seq: number, over: Partial<ArchivedFrame> = {}): ArchivedFrame {
  return { seq, id: seq, from: 'Muse', text: `frame ${seq}`, ts: 1_758_300_000 + seq, ...over };
}

/**
 * A registration frame. The bus emits these with `agent` and **no `from`**, so
 * this helper deliberately does not inherit the message default.
 */
function joined(seq: number, agent: string): ArchivedFrame {
  return { seq, id: seq, type: 'register', agent, ts: 1_758_300_000 + seq };
}

/** A page of `count` consecutive frames ending at `end`. */
function page(end: number, count: number): ArchivedFrame[] {
  return Array.from({ length: count }, (_, i) => archived(end - count + 1 + i));
}

function view(messages: ArchivedFrame[], over: Partial<BusArchiveView> = {}): BusArchiveView {
  return {
    messages,
    kept: messages.length,
    capacity: 2000,
    oldestSeq: messages[0]?.seq ?? null,
    newestSeq: messages[messages.length - 1]?.seq ?? null,
    resets: 0,
    skipped: 0,
    archive: {
      running: true,
      intervalMs: 5000,
      kept: messages.length,
      capacity: 2000,
      file: '/home/someone/.connecture/bus-log.jsonl',
      newestSeq: messages[messages.length - 1]?.seq ?? null,
      resets: 0,
      skipped: 0,
      lastAt: new Date().toISOString(),
      last: null,
    },
    ...over,
  };
}

let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  user = userEvent.setup();
});

/** Render and let the one read it makes on mount settle. */
async function open(): Promise<void> {
  render(<BusHistory />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('BusHistory', () => {
  it('reads the newest page on open and shows it newest first', async () => {
    busArchive.mockResolvedValue(view([archived(1), archived(2), archived(3)]));

    await open();

    expect(busArchive).toHaveBeenCalledWith({ limit: PAGE });
    expect(screen.getByText('3 of 2000 frames kept')).toBeInTheDocument();
    expect(screen.getByText('/home/someone/.connecture/bus-log.jsonl')).toBeInTheDocument();

    // Oldest at the bottom, newest at the top.
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(rows[0]).toContain('seq 3');
    expect(rows[2]).toContain('seq 1');
  });

  it('pages backwards on the archive seq, not on the bus id', async () => {
    // A restarted bus re-issues ids, so the two numbers diverge on purpose here.
    busArchive
      .mockResolvedValueOnce(view(page(200, PAGE).map((f) => ({ ...f, id: f.seq - 190 }))))
      .mockResolvedValueOnce(view(page(100, PAGE)));

    await open();
    expect(screen.getByRole('button', { name: 'Older' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Older' }));
    await screen.findByText(/seq 100/);

    // `until` is inclusive, and we asked for one below the oldest held.
    expect(busArchive).toHaveBeenLastCalledWith({ until: 100, limit: PAGE });
    expect(screen.getAllByRole('listitem')).toHaveLength(200);
  });

  it('stops at the start of history rather than paging forever', async () => {
    busArchive.mockResolvedValue(view([archived(1), archived(2)]));

    await open();

    // A short page is the signal that the retained log ran out.
    const older = screen.getByRole('button', { name: 'Start of history' });
    expect(older).toBeDisabled();
  });

  it('does not double up a frame the archive returns twice', async () => {
    busArchive
      .mockResolvedValueOnce(view(page(200, PAGE)))
      .mockResolvedValueOnce(view([archived(200), archived(199), archived(50)]));

    await open();
    await user.click(screen.getByRole('button', { name: 'Older' }));
    await screen.findByText('seq 50');

    expect(screen.getAllByRole('listitem')).toHaveLength(PAGE + 1);
    expect(screen.getAllByText('seq 200')).toHaveLength(1);
  });

  it('explains the rolling id when the log spans a bus restart', async () => {
    busArchive.mockResolvedValue(view([archived(1)], { resets: 2 }));

    await open();

    expect(screen.getByText(/2 bus restarts seen/)).toBeInTheDocument();
  });

  it('says how many frames it refused to store, and why', async () => {
    busArchive.mockResolvedValue(view([archived(1)], { skipped: 3 }));

    await open();

    expect(screen.getByText(/3 frames skipped for having no id/)).toBeInTheDocument();
  });

  it('applies the same filter rules as the live view', async () => {
    busArchive.mockResolvedValue(
      view([
        archived(1, { from: 'Muse', topic: 'task/x' }),
        archived(2, { from: 'hermes', topic: 'task/xy' }),
        joined(3, 'Leo'),
      ]),
    );

    await open();

    await user.type(screen.getByLabelText('from'), 'LEO');
    expect(screen.getByText('1 of 3 shown')).toBeInTheDocument();
    expect(screen.getByText('joined')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('from'));
    await user.type(screen.getByLabelText('topic'), 'task/x');
    // Exact, so `task/x` must not match `task/xy`.
    expect(screen.getByText('1 of 3 shown')).toBeInTheDocument();
    expect(screen.queryByText('seq 2')).not.toBeInTheDocument();
  });

  it('says nothing was captured yet rather than looking broken', async () => {
    busArchive.mockResolvedValue(view([]));

    await open();

    expect(screen.getByText(/Nothing captured yet/)).toBeInTheDocument();
  });

  it('reports a failed read without showing stale frames as if they were current', async () => {
    busArchive.mockRejectedValue(new Error('archive is not running'));

    await open();

    expect(screen.getByText('archive is not running')).toBeInTheDocument();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
});
