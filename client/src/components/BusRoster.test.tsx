import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BusRoster } from './BusRoster';
import type { BusRetiredName, BusRoster as BusRosterView, BusRosterEntry } from '../types';

vi.mock('../api', () => ({
  api: {
    busRoster: vi.fn(),
    retireBusAgent: vi.fn(),
    unretireBusAgent: vi.fn(),
  },
}));

// eslint-disable-next-line import/first
import { api } from '../api';

const busRoster = vi.mocked(api.busRoster);
const retireBusAgent = vi.mocked(api.retireBusAgent);
const unretireBusAgent = vi.mocked(api.unretireBusAgent);

function entry(agent: string, over: Partial<BusRosterEntry> = {}): BusRosterEntry {
  return {
    agent,
    activity: 'idle',
    lastSeenAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
    lastMessageId: 4,
    ...over,
  };
}

function retired(name: string, over: Partial<BusRetiredName> = {}): BusRetiredName {
  return { name, note: null, retiredAt: new Date().toISOString(), ...over };
}

function view(over: Partial<BusRosterView> = {}): BusRosterView {
  return {
    bus: 'hermes-aibus',
    endpoint: 'http://127.0.0.1:8788',
    agents: [],
    retired: [],
    events: 0,
    ...over,
  };
}

let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  user = userEvent.setup();
});

async function open(): Promise<void> {
  render(<BusRoster />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('BusRoster', () => {
  it('reads liveness off the bus timestamps rather than off presence', async () => {
    busRoster.mockResolvedValue(
      view({
        agents: [
          entry('Muse', { activity: 'live' }),
          entry('hermes', { activity: 'idle' }),
          entry('leo', { activity: 'stale', lastSeenAt: new Date(Date.now() - 2 * 86400_000).toISOString() }),
        ],
      }),
    );

    await open();

    expect(screen.getByText('live')).toBeInTheDocument();
    expect(screen.getByText('idle')).toBeInTheDocument();
    expect(screen.getByText('stale')).toBeInTheDocument();
    expect(screen.getByText('2d ago')).toBeInTheDocument();
  });

  it('will not offer to retire a name that is still working', async () => {
    busRoster.mockResolvedValue(
      view({ agents: [entry('Muse', { activity: 'live' }), entry('leo', { activity: 'stale' })] }),
    );

    await open();

    const liveRow = screen.getByText('Muse').closest('li') as HTMLElement;
    const staleRow = screen.getByText('leo').closest('li') as HTMLElement;

    const liveRetire = within(liveRow).getByRole('button', { name: 'Retire' });
    expect(liveRetire).toBeDisabled();
    expect(liveRetire).toHaveAttribute('title', 'still active — nothing to clean up');
    expect(within(staleRow).getByRole('button', { name: 'Retire' })).toBeEnabled();
  });

  it('asks for a reason before retiring, and does not act until confirmed', async () => {
    busRoster
      .mockResolvedValueOnce(view({ agents: [entry('leo', { activity: 'stale' })], events: 1 }))
      .mockResolvedValueOnce(
        view({ agents: [], retired: [retired('leo', { note: 'tried and abandoned' })], events: 1 }),
      );
    retireBusAgent.mockResolvedValue({
      ok: true,
      retired: retired('leo', { note: 'tried and abandoned' }),
      roster: [],
    });

    await open();

    await user.click(screen.getByRole('button', { name: 'Retire' }));
    expect(retireBusAgent).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByPlaceholderText('reason (optional)')).not.toBeInTheDocument();
    expect(retireBusAgent).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Retire' }));
    await user.type(screen.getByPlaceholderText('reason (optional)'), 'tried and abandoned');
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(retireBusAgent).toHaveBeenCalledWith('leo', 'tried and abandoned');
    // Reloaded from the server, so the view reflects what was actually stored.
    expect(busRoster).toHaveBeenCalledTimes(2);
    expect(screen.getByText('leo')).toBeInTheDocument();
    expect(screen.getByText('tried and abandoned')).toBeInTheDocument();
  });

  it('omits an empty reason rather than sending a blank note', async () => {
    busRoster.mockResolvedValue(view({ agents: [entry('leo', { activity: 'stale' })] }));
    retireBusAgent.mockResolvedValue({ ok: true, retired: retired('leo'), roster: [] });

    await open();
    await user.click(screen.getByRole('button', { name: 'Retire' }));
    await user.click(screen.getByRole('button', { name: 'Confirm' }));

    expect(retireBusAgent).toHaveBeenCalledWith('leo', undefined);
  });

  it('restores a retired name, because the bus never forgot it either', async () => {
    busRoster.mockResolvedValue(view({ retired: [retired('leo', { note: 'tried and abandoned' })] }));
    unretireBusAgent.mockResolvedValue({ ok: true, name: 'leo', roster: [] });

    await open();
    await user.click(screen.getByRole('button', { name: 'Restore' }));

    expect(unretireBusAgent).toHaveBeenCalledWith('leo');
  });

  it('does not offer a restore the store cannot perform', async () => {
    // Retired by the environment baseline, which is not this panel's to change.
    busRoster.mockResolvedValue(view({ retired: [retired('leo', { retiredAt: null })] }));

    await open();

    expect(screen.getByText('via CONNECTURE_ROSTER_HIDE')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restore' })).toBeDisabled();
  });

  it('counts what it republished, what it held back, and the raw records behind both', async () => {
    busRoster.mockResolvedValue(
      view({
        agents: [entry('Muse'), entry('hermes')],
        retired: [retired('leo')],
        events: 5,
      }),
    );

    await open();

    // Two duplicate registrations collapsed: 5 records, 3 names.
    expect(screen.getByText(/2 republished · 1 held back · 5 registration records/)).toBeInTheDocument();
  });

  it('reports a bus it cannot read instead of rendering an empty roster', async () => {
    busRoster.mockRejectedValue(new Error('hermes-aibus is not reachable at http://127.0.0.1:8788'));

    await open();

    expect(screen.getByText(/is not reachable/)).toBeInTheDocument();
    expect(screen.queryByText('Nobody is registered on the bus.')).not.toBeInTheDocument();
  });

  it('says so plainly when nobody is registered', async () => {
    busRoster.mockResolvedValue(view());

    await open();

    expect(screen.getByText('Nobody is registered on the bus.')).toBeInTheDocument();
  });
});
