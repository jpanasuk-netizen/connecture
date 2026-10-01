import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BusTraffic } from './BusTraffic';
import type { BusMessage, BusWindow } from '../types';

vi.mock('../api', () => ({ api: { busMessages: vi.fn() } }));

// eslint-disable-next-line import/first
import { api } from '../api';

const busMessages = vi.mocked(api.busMessages);

const POLL_MS = 3000;

/** The bus's rolling window, as the read API returns it. */
function windowOf(messages: BusMessage[]): BusWindow {
  return {
    bus: 'hermes-aibus',
    endpoint: 'http://127.0.0.1:8788',
    agents: [],
    messages,
    retired: [],
    events: 0,
  };
}

function frame(id: number, over: Partial<BusMessage> = {}): BusMessage {
  return { id, from: 'Muse', text: `message ${id}`, ts: 1_758_300_000 + id, ...over };
}

/**
 * A registration frame. The bus emits these with `agent` and **no `from`**, so
 * this helper deliberately does not inherit the message default.
 */
function joined(agent: string, id: number, over: Partial<BusMessage> = {}): BusMessage {
  return { id, type: 'register', agent, ts: 1_758_300_000 + id, ...over };
}

/** Let a resolved poll's state update land inside an act() scope. */
async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Render and let the initial read settle. */
async function open(): Promise<void> {
  render(<BusTraffic />);
  await flush();
}

/** Run one scheduled poll, then let it settle. */
async function tick(): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(POLL_MS);
  });
  await flush();
}

/** Every rendered row, newest first — the order the view promises. */
function rowTexts(): string[] {
  return screen.getAllByRole('listitem').map((li) => li.textContent ?? '');
}

/**
 * userEvent for the typing tests, which run on real timers. The tests that drive
 * the poll with fake timers use `fireEvent` instead: userEvent awaits its own
 * inter-event delay, and a clock that only moves when a test says so is a good
 * way to turn an assertion into a timeout.
 */
let user: ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  user = userEvent.setup();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('BusTraffic', () => {
  it('reads the whole window first, oldest-to-newest, then shows it newest first', async () => {
    busMessages.mockResolvedValue(windowOf([frame(1), frame(2), frame(3)]));

    await open();

    // The first read has no cursor: everything the bus still holds is fair game.
    expect(busMessages).toHaveBeenCalledWith({ limit: 50 });
    // The pill also carries the last-read clock, so match the count, not the whole line.
    expect(screen.getByText(/3 frames buffered/)).toBeInTheDocument();

    const rows = rowTexts();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('#3');
    expect(rows[2]).toContain('#1');
  });

  it('advances the cursor to the newest id and asks only for what is newer', async () => {
    vi.useFakeTimers();
    busMessages
      .mockResolvedValueOnce(windowOf([frame(4), frame(5)]))
      .mockResolvedValueOnce(windowOf([frame(6)]));

    await open();
    await tick();

    expect(busMessages).toHaveBeenLastCalledWith({ limit: 50, since: 5 });
    expect(screen.getByText('#6')).toBeInTheDocument();
    // Appended, not replaced — the window would have dropped the older frames.
    expect(screen.getByText('#4')).toBeInTheDocument();
  });

  it('does not double-append a frame it already holds', async () => {
    vi.useFakeTimers();
    busMessages
      .mockResolvedValueOnce(windowOf([frame(4), frame(5)]))
      .mockResolvedValueOnce(windowOf([frame(5), frame(6)]));

    await open();
    await tick();

    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    expect(screen.getByText('#5')).toBeInTheDocument();
    expect(screen.getAllByText('#5')).toHaveLength(1);
  });

  it('keeps an id-less frame, since nothing can prove it is a repeat', async () => {
    vi.useFakeTimers();
    busMessages
      .mockResolvedValueOnce(windowOf([{ from: 'Muse', text: 'unlisted' } as BusMessage]))
      .mockResolvedValueOnce(windowOf([frame(9)]));

    await open();
    await tick();

    expect(screen.getByText('#—')).toBeInTheDocument();
    expect(screen.getByText('#9')).toBeInTheDocument();
  });

  it('reloads the window from scratch, cursor and all', async () => {
    vi.useFakeTimers();
    busMessages.mockResolvedValue(windowOf([frame(4)]));

    await open();
    await tick();
    expect(busMessages).toHaveBeenLastCalledWith({ limit: 50, since: 4 });

    fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
    await flush();

    // Back to an uncursored read, so a frame the bus renumbered is not skipped.
    expect(busMessages).toHaveBeenLastCalledWith({ limit: 50 });
  });

  it('filters locally, case-insensitively by actor and exactly by topic', async () => {
    busMessages.mockResolvedValue(
      windowOf([
        frame(1, { from: 'Muse', topic: 'task/x' }),
        frame(2, { from: 'hermes', topic: 'task/xy' }),
        joined('Leo', 3),
      ]),
    );

    await open();

    // Actor: case does not matter, and a registration frame's `agent` counts.
    await user.type(screen.getByLabelText('from'), 'muse');
    expect(screen.getByText('1 of 3 shown')).toBeInTheDocument();
    expect(screen.getByText('#1')).toBeInTheDocument();

    await user.clear(screen.getByLabelText('from'));
    await user.type(screen.getByLabelText('from'), 'LEO');
    // The register frame renders as its own agent, not as "?".
    expect(screen.getByText('1 of 3 shown')).toBeInTheDocument();
    expect(within(screen.getByRole('listitem')).getByText('from: Leo')).toBeInTheDocument();
    expect(screen.getByText('joined')).toBeInTheDocument();

    // Topic: exact, so `task/x` must not match `task/xy`.
    await user.clear(screen.getByLabelText('from'));
    await user.type(screen.getByLabelText('topic'), 'task/x');
    expect(screen.getByText('1 of 3 shown')).toBeInTheDocument();
    expect(screen.getByText('#1')).toBeInTheDocument();
    expect(screen.queryByText('#2')).not.toBeInTheDocument();
  });

  it('says which of the two empties it is showing, and can clear the filter', async () => {
    busMessages.mockResolvedValue(windowOf([frame(1, { from: 'Muse' })]));

    await open();
    await user.type(screen.getByLabelText('topic'), 'nothing-here');

    expect(screen.getByText('No frames match this filter.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.getByText('#1')).toBeInTheDocument();
  });

  it('reports quiet rather than broken when the bus has nothing on it', async () => {
    busMessages.mockResolvedValue(windowOf([]));

    await open();

    expect(
      screen.getByText(/Nothing on the bus yet/),
    ).toBeInTheDocument();
  });

  it('pause stops the polling without hiding what was read', async () => {
    vi.useFakeTimers();
    busMessages.mockResolvedValue(windowOf([frame(1)]));

    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));

    expect(screen.getByText('paused')).toBeInTheDocument();
    await tick();
    await tick();

    expect(busMessages).toHaveBeenCalledTimes(1);
    expect(screen.getByText('#1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await tick();
    expect(busMessages).toHaveBeenCalledTimes(2);
  });

  it('shows a failed read as a state to fix, and keeps the frames already read', async () => {
    vi.useFakeTimers();
    busMessages
      .mockResolvedValueOnce(windowOf([frame(1)]))
      .mockRejectedValueOnce(new Error('hermes-aibus is not reachable at http://127.0.0.1:8788'));

    await open();
    await tick();

    expect(screen.getByText('not reading')).toBeInTheDocument();
    expect(screen.getByText(/is not reachable/)).toBeInTheDocument();
    // A bus that went down must not erase the traffic you were reading.
    expect(screen.getByText('#1')).toBeInTheDocument();
  });
});
