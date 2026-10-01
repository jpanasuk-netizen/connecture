import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BotDesk } from './BotDesk';
import type { BusArchiveView, BusWindow, MeshView, StaypleView } from '../types';

vi.mock('../api', () => ({
  api: {
    stayple: vi.fn(),
    mesh: vi.fn(),
    busArchive: vi.fn(),
    busMessages: vi.fn(),
    busRoster: vi.fn(),
    meshDm: vi.fn(),
  },
}));

// eslint-disable-next-line import/first
import { api } from '../api';

const stayple = vi.mocked(api.stayple);
const mesh = vi.mocked(api.mesh);
const busArchive = vi.mocked(api.busArchive);
const busMessages = vi.mocked(api.busMessages);
const busRoster = vi.mocked(api.busRoster);
const meshDm = vi.mocked(api.meshDm);

function house(): StaypleView {
  return {
    company: { name: 'Stayple', motto: '', mission: '', foundedAt: '', departments: [] },
    goals: [],
    employees: [
      {
        id: 'e1',
        name: 'Hermes',
        harness: 'hermes',
        role: 'Coding partner',
        department: 'Engineering',
        busName: 'hermes-bot',
        reportsTo: null,
        status: 'active',
        hiredAt: '',
        notes: '',
      },
    ],
    tickets: [],
    log: [],
    counts: { employees: 1, parked: 0, open: 0, done: 0, gated: 0 },
    wire: {
      source: 'archive',
      liveWindowMs: 600_000,
      seats: [
        { employeeId: 'e1', busName: 'hermes-bot', pulse: 'live', lastSeenAt: null, listening: true },
      ],
    },
  };
}

function meshView(): MeshView {
  return {
    link: { state: 'up', lastOkAt: null, lastError: null, outbox: { queued: 0, oldestQueuedAt: null }, features: [] },
    seats: [
      { agent: 'hermes-bot', role: 'Coding partner', harness: 'hermes', subscribed: true, pending: 0, implicit: false },
    ],
    inbox: { loop: { running: true, intervalMs: 5000 }, subscriptions: 1 },
  };
}

beforeEach(() => {
  stayple.mockResolvedValue(house());
  mesh.mockResolvedValue(meshView());
  busArchive.mockResolvedValue({ messages: [] } as unknown as BusArchiveView);
  busMessages.mockResolvedValue({ messages: [] } as unknown as BusWindow);
  busRoster.mockResolvedValue({ bus: 'hermes-aibus', endpoint: null, agents: [], retired: [], events: 0 });
  meshDm.mockResolvedValue({ ok: true, queued: false, delivered: true, id: 4 });
});

describe('BotDesk', () => {
  it('opens a chat when a bot is clicked', async () => {
    const onSelectBot = vi.fn();
    render(<BotDesk bot={null} onSelectBot={onSelectBot} onOpenTab={vi.fn()} />);
    const section = await screen.findByRole('button', { name: 'Hermes' });
    await userEvent.click(section);
    expect(onSelectBot).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole('button', { name: /talk to hermes/i }));
    expect(onSelectBot).toHaveBeenCalledWith('hermes-bot');
  });

  it('expands the people under an agent before opening a chat', async () => {
    const lead = house().employees[0];
    stayple.mockResolvedValue({
      ...house(),
      employees: [
        { ...lead, id: 'leo', name: 'Leo-Bot', busName: 'leo', reportsTo: null },
        { ...lead, id: 'cy', name: 'Cynthia-Res', busName: 'cynthia-res', reportsTo: 'leo' },
      ],
    });
    const onSelectBot = vi.fn();
    render(<BotDesk bot={null} onSelectBot={onSelectBot} onOpenTab={vi.fn()} />);
    const leo = await screen.findByRole('button', { name: 'grokbot - leo' });
    expect(screen.queryByRole('button', { name: /talk to cynthia/i })).not.toBeInTheDocument();
    await userEvent.click(leo);
    expect(onSelectBot).not.toHaveBeenCalled();
    expect(await screen.findByRole('button', { name: /talk to leo-bot/i })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: /talk to cynthia-res/i }));
    expect(onSelectBot).toHaveBeenCalledWith('cynthia-res');
  });

  it('shows the thread and sends a direct message', async () => {
    busArchive.mockResolvedValue({
      messages: [{ id: 3, from: 'hermes-bot', to: 'desk', text: 'ready when you are', ts: 1_700_000_100 }],
    } as unknown as BusArchiveView);
    render(<BotDesk bot="hermes-bot" onSelectBot={vi.fn()} onOpenTab={vi.fn()} />);
    expect(await screen.findByText('ready when you are')).toBeInTheDocument();
    const box = screen.getByRole('textbox', { name: /message hermes/i });
    await userEvent.type(box, 'ship the desk');
    await userEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(meshDm).toHaveBeenCalledWith({
      from: 'desk',
      to: 'hermes-bot',
      text: 'ship the desk',
      topic: 'talk',
    });
    expect(await screen.findByText('ship the desk')).toBeInTheDocument();
  });
});
