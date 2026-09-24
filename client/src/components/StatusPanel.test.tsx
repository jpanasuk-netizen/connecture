import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StatusPanel } from './StatusPanel';
import type { BusRoster as BusRosterView, SystemView } from '../types';

vi.mock('../api', () => ({
  api: {
    system: vi.fn(),
    systemControl: vi.fn(),
    busRegister: vi.fn(),
    busRoster: vi.fn(),
    retireBusAgent: vi.fn(),
    unretireBusAgent: vi.fn(),
  },
}));

// eslint-disable-next-line import/first
import { api } from '../api';

const system = vi.mocked(api.system);
const systemControl = vi.mocked(api.systemControl);
const busRegister = vi.mocked(api.busRegister);
const busRoster = vi.mocked(api.busRoster);

function rosterView(): BusRosterView {
  return { bus: 'hermes-aibus', endpoint: null, agents: [], retired: [], events: 0 };
}

function view(over: Partial<SystemView> = {}): SystemView {
  return {
    verdict: {
      ok: true,
      headline: 'Everything that should be running is running.',
      detail: '3 helpers can talk to each other right now.',
    },
    app: { port: 8765, uptimeSeconds: 120 },
    bus: {
      state: 'up',
      detail: 'hermes-aibus is answering on port 8787.',
      command: 'python3 /home/x/aibus/bus_server.py',
      canStart: true,
      canStop: true,
      blockedBy: null,
      pid: 100,
      url: 'http://127.0.0.1:8787',
      keyPresent: true,
      agents: 3,
    },
    gate: {
      state: 'up',
      detail: 'something is listening on port 8790.',
      command: 'node mcp-gate.mjs',
      canStart: true,
      canStop: false,
      blockedBy: null,
      pid: null,
      port: 8790,
      upstream: 'http://127.0.0.1:8765',
      tokenPresent: true,
    },
    tunnel: { publicUrl: null, reachable: null },
    delivery: { running: true, intervalMs: 5000, pending: 0 },
    archive: { running: true, kept: 12, capacity: 5000 },
    mcp: { url: 'http://127.0.0.1:8765/api/mcp', stdioReady: true },
    muse: { mounted: true, path: '/home/x/.config/muse/settings.json' },
    ...over,
  };
}

let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  user = userEvent.setup();
  busRoster.mockResolvedValue(rosterView());
});

async function open(next: SystemView = view()): Promise<void> {
  system.mockResolvedValue(next);
  render(<StatusPanel />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** One card, found by its heading. */
function card(name: string): HTMLElement {
  const section = screen.getByRole('region', { name });
  return section as HTMLElement;
}

describe('StatusPanel', () => {
  it('explains every part in ordinary words, not jargon', async () => {
    await open();

    // The one-liners are the promise of this page: readable with no glossary.
    expect(
      screen.getByText(/A shared noticeboard\. Your helpers leave notes here/),
    ).toBeInTheDocument();
    expect(screen.getByText(/A locked door for the internet/)).toBeInTheDocument();
    expect(screen.getByText(/It saves a copy of notes for helpers that were asleep/)).toBeInTheDocument();
    expect(screen.getByText(/A notebook that copies notes off the bus before the bus forgets/)).toBeInTheDocument();
    expect(
      within(card('This App')).getByText(/The toolbox itself/),
    ).toBeInTheDocument();
  });

  it('shows the probe sentence rather than prose, so it cannot claim a healthy state it did not read', async () => {
    await open(
      view({
        bus: {
          ...view().bus,
          state: 'down',
          detail: 'no bus listening at http://127.0.0.1:8787 — is hermes-aibus running?',
        },
      }),
    );

    expect(screen.getByText(/no bus listening at http:\/\/127\.0\.0\.1:8787/)).toBeInTheDocument();
    expect(within(card('The Bus')).getByText('Not working')).toBeInTheDocument();
  });

  it('says out loud what breaks when the bus is off', async () => {
    await open();
    const bus = card('The Bus');
    // Folded away, so a reader who understands is not made to scroll past it.
    expect(within(bus).getByText('What does this do?')).toBeInTheDocument();
    expect(
      within(bus).getByText(/your helpers cannot see each other at all/i),
    ).toBeInTheDocument();
  });

  it('offers Turn it on for a bus that is down, and starts it', async () => {
    systemControl.mockResolvedValue({
      ok: true,
      action: 'start',
      message: 'the bus started as process 999 and is answering on port 8787.',
      view: view(),
    });

    await open(
      view({
        bus: { ...view().bus, state: 'down', detail: 'nothing is listening.' },
        verdict: { ok: false, headline: 'One thing needs your help.', detail: 'The bus is not working.' },
      }),
    );

    await user.click(within(card('The Bus')).getByRole('button', { name: 'Turn it on' }));

    expect(systemControl).toHaveBeenCalledWith('bus', 'start');
    // The message the server returned replaces the guess about what happened.
    expect(await screen.findByText(/started as process 999/)).toBeInTheDocument();
  });

  it('offers Restart and Turn it off when the bus is up', async () => {
    systemControl.mockResolvedValue({
      ok: true,
      action: 'restart',
      message: 'the bus started as process 1000 and is answering on port 8787.',
      view: view(),
    });

    await open();

    const bus = card('The Bus');
    await user.click(within(bus).getByRole('button', { name: 'Restart it' }));
    expect(systemControl).toHaveBeenCalledWith('bus', 'restart');
  });

  it('will not offer to stop something connecture did not start, and says why', async () => {
    await open();

    // The gate is running but was started outside connecture, so it is not ours
    // to kill — the button is present but inert, with the reason in its title.
    const gate = card('The Gate');
    const stop = within(gate).getByRole('button', { name: 'Turn it off' });
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute('title', 'connecture did not start it, so it will not stop it');

    // The bus, which connecture did start, can be stopped.
    expect(within(card('The Bus')).getByRole('button', { name: 'Turn it off' })).toBeEnabled();
  });

  it('offers no control at all when it could not tell whether a part is up', async () => {
    // Starting on a guess could launch a second copy that dies on the port the
    // first one is already holding, so an unreadable probe gets no buttons.
    await open(
      view({
        gate: {
          ...view().gate,
          state: 'unknown',
          detail: 'could not tell whether anything is listening on port 8790 just now.',
        },
      }),
    );

    const gate = card('The Gate');
    expect(within(gate).getByText('Not sure')).toBeInTheDocument();
    expect(within(gate).queryByRole('button', { name: 'Turn it on' })).not.toBeInTheDocument();
    expect(within(gate).queryByRole('button', { name: 'Restart it' })).not.toBeInTheDocument();
    expect(within(gate).getByText(/Could not check just now/)).toBeInTheDocument();
  });

  it('explains a bus it cannot start instead of offering a button that cannot work', async () => {
    await open(
      view({
        bus: {
          ...view().bus,
          state: 'down',
          canStart: false,
          blockedBy: 'connecture does not know how to start the bus on this machine.',
        },
      }),
    );

    expect(within(card('The Bus')).getByRole('button', { name: 'Turn it on' })).toBeDisabled();
    expect(
      screen.getByText(/does not know how to start the bus on this machine/),
    ).toBeInTheDocument();
  });

  it('tells a reader that a missing front door is fine when only local helpers are used', async () => {
    await open();
    expect(within(card('The Front Door')).getByText('Off')).toBeInTheDocument();
    expect(
      within(card('The Front Door')).getByText(/you do not need this at all/i),
    ).toBeInTheDocument();
  });

  it('blames the chain, not the wire, when a published address does not answer', async () => {
    await open(
      view({
        tunnel: { publicUrl: 'https://connecture.example.com', reachable: false },
        verdict: { ok: false, headline: 'One thing needs your help.', detail: 'The gate is not working.' },
      }),
    );

    const door = card('The Front Door');
    expect(within(door).getByText('Not working')).toBeInTheDocument();
    expect(within(door).getByText(/did not answer/)).toBeInTheDocument();
  });

  it('reports the roster count from the bus, not from the verdict text', async () => {
    await open(view({ bus: { ...view().bus, agents: 7 } }));
    expect(within(card('The Bus')).getByText('7 on the list')).toBeInTheDocument();
  });

  it('says the key is missing rather than the count when the bus cannot be read', async () => {
    await open(view({ bus: { ...view().bus, agents: null, keyPresent: false } }));
    expect(within(card('The Bus')).getByText(/no key stored yet/)).toBeInTheDocument();
  });

  it('registers a helper on the bus and reloads the roster', async () => {
    busRegister.mockResolvedValue({ ok: true, agent: 'hermes-leo', endpoint: null });

    await open();
    const roster = card('Who Is On The Bus');
    await user.type(within(roster).getByLabelText('helper name'), 'hermes-leo');
    await user.click(within(roster).getByRole('button', { name: 'Add' }));

    expect(busRegister).toHaveBeenCalledWith({ name: 'hermes-leo' });
    expect(await screen.findByText(/“hermes-leo” is on the bus now/)).toBeInTheDocument();
    // Remounted through its key, which is how the roster picks the new name up.
    expect(busRoster).toHaveBeenCalledTimes(2);
  });

  it('will not register an unnamed helper', async () => {
    await open();
    await user.click(within(card('Who Is On The Bus')).getByRole('button', { name: 'Add' }));
    expect(busRegister).not.toHaveBeenCalled();
    expect(screen.getByText(/give the helper a name first/)).toBeInTheDocument();
  });

  it('carries the glossary, because every other page assumes these words', async () => {
    await open();
    expect(screen.getByText('Words we use, in plain English')).toBeInTheDocument();
    expect(screen.getByText('The bus')).toBeInTheDocument();
    expect(
      screen.getByText(/A shared noticeboard your helpers use to message each other/),
    ).toBeInTheDocument();
    expect(screen.getByText(/This computer only/)).toBeInTheDocument();
  });

  it('reports a board it cannot read instead of rendering an empty one', async () => {
    system.mockRejectedValue(new Error('500 Internal Server Error'));
    render(<StatusPanel />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText(/Could not read the status: 500/)).toBeInTheDocument();
  });
});
