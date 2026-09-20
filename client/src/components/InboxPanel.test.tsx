import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { InboxPanel } from './InboxPanel';
import type { InboxAgent, InboxMessage, InboxSubscription, InboxView } from '../types';

vi.mock('../api', () => ({
  api: {
    inbox: vi.fn(),
    inboxRead: vi.fn(),
    inboxSubscribe: vi.fn(),
    inboxUnsubscribe: vi.fn(),
    inboxTick: vi.fn(),
    inboxAck: vi.fn(),
  },
}));

// eslint-disable-next-line import/first
import { api } from '../api';

const inbox = vi.mocked(api.inbox);
const inboxRead = vi.mocked(api.inboxRead);
const inboxSubscribe = vi.mocked(api.inboxSubscribe);
const inboxUnsubscribe = vi.mocked(api.inboxUnsubscribe);
const inboxTick = vi.mocked(api.inboxTick);
const inboxAck = vi.mocked(api.inboxAck);

function agent(name: string, over: Partial<InboxAgent> = {}): InboxAgent {
  return { agent: name, aliases: [], pending: 0, cursor: 10, channels: [], ...over };
}

function subscription(name: string, over: Partial<InboxSubscription> = {}): InboxSubscription {
  return {
    agent: name,
    aliases: [],
    topics: [],
    broadcasts: true,
    createdAt: new Date().toISOString(),
    ...over,
  };
}

function mail(busId: number, over: Partial<InboxMessage> = {}): InboxMessage {
  return {
    busId,
    from: 'Muse',
    to: '*',
    topic: null,
    text: `mail ${busId}`,
    ts: 1_758_300_000 + busId,
    receivedAt: new Date().toISOString(),
    delivery: { attempts: 0, lastError: null, deliveredAt: null, nextAttemptAt: null },
    ...over,
  };
}

function view(over: Partial<InboxView> = {}): InboxView {
  return {
    loop: { running: true, intervalMs: 5000, lastAt: null, last: null },
    agents: [],
    subscriptions: [],
    ...over,
  };
}

let user: ReturnType<typeof userEvent.setup>;
beforeEach(() => {
  user = userEvent.setup();
});

/**
 * The panel reads the overview, then reads the selected agent's mail from an
 * effect — several promise turns before the first assertion is fair.
 */
async function flush(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function open(): Promise<void> {
  render(<InboxPanel />);
  await flush();
}

describe('InboxPanel', () => {
  it('reports the loop, not a bus: this is addressed mail, not a feed', async () => {
    inbox.mockResolvedValue(
      view({
        loop: { running: true, intervalMs: 5000, lastAt: new Date().toISOString(), last: { read: 4, added: 2, pushed: 1, failed: 0, notes: [] } },
        agents: [agent('hermes', { pending: 2 })],
        subscriptions: [subscription('hermes')],
      }),
    );

    await open();

    expect(screen.getByText('delivering')).toBeInTheDocument();
    expect(screen.getByText('1 subscribed · 2 pending')).toBeInTheDocument();
    expect(screen.getByText(/Last tick: read 4 · 2 new · 1 pushed/)).toBeInTheDocument();
    expect(screen.getByText(/never this/)).toBeInTheDocument();
  });

  it('says nothing is being filed rather than showing an empty list as if it were fine', async () => {
    inbox.mockResolvedValue(view());

    await open();

    expect(screen.getByText(/Nobody is subscribed/)).toBeInTheDocument();
    // No agent to read, so no inbox panel either.
    expect(screen.queryByText(/Pending for/)).not.toBeInTheDocument();
  });

  it('reads the first subscriber and shows its mail oldest first, with the route', async () => {
    inbox.mockResolvedValue(
      view({ agents: [agent('hermes', { pending: 2 })], subscriptions: [subscription('hermes', { aliases: ['freebuff'], topics: ['task/x'] })] }),
    );
    inboxRead.mockResolvedValue({ agent: 'hermes', count: 2, messages: [mail(3), mail(7, { to: 'hermes', topic: 'task/x', payload: { a: 1 } })] });

    await open();

    expect(inboxRead).toHaveBeenCalledWith('hermes');
    expect(screen.getByText(/Pending for/)).toBeInTheDocument();
    expect(screen.getByText('2 messages')).toBeInTheDocument();
    expect(screen.getByText(/also/)).toBeInTheDocument();

    // The subscriber list renders rows too, so pick the mail rows by their body.
    const rows = screen.getAllByRole('listitem').filter((li) => li.textContent?.includes('mail '));
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('#3');
    expect(rows[1].textContent).toContain('#7');
    expect(within(rows[1]).getByText('→ hermes')).toBeInTheDocument();
    expect(within(rows[1]).getByText('task/x')).toBeInTheDocument();
    expect(within(rows[1]).getByText('payload')).toBeInTheDocument();
  });

  it('says that reading is not taking, and that taking is final', async () => {
    inbox.mockResolvedValue(view({ agents: [agent('hermes', { pending: 1 })], subscriptions: [subscription('hermes')] }));
    inboxRead.mockResolvedValue({ agent: 'hermes', count: 1, messages: [mail(3)] });

    await open();

    expect(screen.getByText(/Reading here consumes nothing/)).toBeInTheDocument();
    expect(screen.getByText(/removes for good/)).toBeInTheDocument();
  });

  it('takes up to one message, which drops it and everything older', async () => {
    inbox.mockResolvedValue(view({ agents: [agent('hermes', { pending: 2 })], subscriptions: [subscription('hermes')] }));
    inboxRead.mockResolvedValueOnce({ agent: 'hermes', count: 2, messages: [mail(3), mail(7)] });
    inboxRead.mockResolvedValueOnce({ agent: 'hermes', count: 1, messages: [mail(7)] });
    inboxAck.mockResolvedValue({ ok: true, agent: 'hermes', removed: 1, remaining: 1 });

    await open();
    // The oldest row is first, so `Take to here` on it is the narrowest take.
    await user.click(screen.getAllByRole('button', { name: 'Take to here' })[0]);
    await flush();

    expect(inboxAck).toHaveBeenCalledWith('hermes', 3);
    expect(screen.getByText(/Took 1 message for hermes; 1 left/)).toBeInTheDocument();
    expect(screen.getByText('#7')).toBeInTheDocument();
    expect(screen.queryByText('#3')).not.toBeInTheDocument();
  });

  it('can empty the queue in one move, without naming a cut-off point', async () => {
    inbox.mockResolvedValue(view({ agents: [agent('hermes', { pending: 1 })], subscriptions: [subscription('hermes')] }));
    inboxRead.mockResolvedValueOnce({ agent: 'hermes', count: 2, messages: [mail(3), mail(7)] });
    inboxRead.mockResolvedValueOnce({ agent: 'hermes', count: 0, messages: [] });
    inboxAck.mockResolvedValue({ ok: true, agent: 'hermes', removed: 2, remaining: 0 });

    await open();
    await user.click(screen.getByRole('button', { name: 'Mark all taken' }));
    await flush();

    expect(inboxAck).toHaveBeenCalledWith('hermes', undefined);
    expect(screen.getByText(/Nothing pending for hermes/)).toBeInTheDocument();
    // And it explains why the inbox is empty rather than looking broken.
    expect(screen.getByText(/starts at the present/)).toBeInTheDocument();
  });

  it('runs a tick on demand and says what it did', async () => {
    inbox.mockResolvedValue(view({ agents: [agent('hermes')], subscriptions: [subscription('hermes')] }));
    inboxRead.mockResolvedValue({ agent: 'hermes', count: 0, messages: [] });
    inboxTick.mockResolvedValue({ read: 6, added: 3, pushed: 2, failed: 1, notes: [] });

    await open();
    await user.click(screen.getByRole('button', { name: 'Run a tick' }));
    await flush();

    expect(inboxTick).toHaveBeenCalled();
    expect(screen.getByText(/read 6 · 3 new · 2 pushed · 1 failed/)).toBeInTheDocument();
  });

  it('unsubscribes without deleting anything retained', async () => {
    inbox.mockResolvedValue(view({ agents: [agent('hermes')], subscriptions: [subscription('hermes')] }));
    inboxRead.mockResolvedValue({ agent: 'hermes', count: 0, messages: [] });
    inboxUnsubscribe.mockResolvedValue({ ok: true, agent: 'hermes' });

    await open();
    await user.click(screen.getByRole('button', { name: 'Unsubscribe' }));
    await flush();

    expect(inboxUnsubscribe).toHaveBeenCalledWith('hermes');
    expect(screen.getByText(/Nothing retained was deleted/)).toBeInTheDocument();
  });

  it('refuses a subscription with no name, since mail is filed per agent', async () => {
    inbox.mockResolvedValue(view());

    await open();
    await user.click(screen.getByRole('button', { name: 'Subscribe' }));
    await flush();

    expect(inboxSubscribe).not.toHaveBeenCalled();
    expect(screen.getByText(/an agent name is required/)).toBeInTheDocument();
  });

  it('subscribes starting at the present, and says so', async () => {
    inbox.mockResolvedValue(view());
    inboxSubscribe.mockResolvedValue({ subscription: subscription('hermes', { aliases: ['freebuff'] }), cursor: 42 });

    await open();
    await user.type(screen.getByPlaceholderText('agent name'), 'hermes');
    await user.type(screen.getByPlaceholderText('aliases, comma separated'), 'freebuff, buffy');
    await user.type(screen.getByPlaceholderText('topics, comma separated'), 'task/x');
    await user.click(screen.getByRole('button', { name: 'Subscribe' }));
    await flush();

    expect(inboxSubscribe).toHaveBeenCalledWith({
      agent: 'hermes',
      aliases: ['freebuff', 'buffy'],
      topics: ['task/x'],
      broadcasts: true,
      history: 'none',
    });
    expect(screen.getByText(/starting at bus id 42 so nothing old is replayed/)).toBeInTheDocument();
  });

  it('makes back-filling an explicit choice, and explains why it is off', async () => {
    inbox.mockResolvedValue(view());
    inboxSubscribe.mockResolvedValue({ subscription: subscription('hermes'), cursor: 42 });

    await open();
    expect(screen.queryByText(/same task gets done twice/)).not.toBeInTheDocument();

    await user.click(screen.getByLabelText('back-fill from the bus window'));
    expect(screen.getByText(/same task gets done twice/)).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('agent name'), 'hermes');
    await user.click(screen.getByRole('button', { name: 'Subscribe' }));
    await flush();

    expect(inboxSubscribe).toHaveBeenCalledWith({ agent: 'hermes', broadcasts: true, history: 'window' });
  });

  it('can leave broadcasts out, which the server reads as direct mail only', async () => {
    inbox.mockResolvedValue(view());
    inboxSubscribe.mockResolvedValue({ subscription: subscription('hermes'), cursor: 1 });

    await open();
    await user.click(screen.getByLabelText('include broadcasts'));
    await user.type(screen.getByPlaceholderText('agent name'), 'hermes');
    await user.click(screen.getByRole('button', { name: 'Subscribe' }));
    await flush();

    expect(inboxSubscribe).toHaveBeenCalledWith({ agent: 'hermes', broadcasts: false, history: 'none' });
  });

  it('warns that a command is shelled, before anyone relies on it', async () => {
    inbox.mockResolvedValue(view());

    await open();
    expect(screen.queryByText(/run through a shell/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'add a channel' }));
    expect(screen.getByText(/run through a shell/)).toBeInTheDocument();
    expect(screen.getByText(/not sandboxed/)).toBeInTheDocument();
  });

  it('passes a channel on when one is given', async () => {
    inbox.mockResolvedValue(view());
    inboxSubscribe.mockResolvedValue({ subscription: subscription('hermes'), cursor: 1 });

    await open();
    await user.type(screen.getByPlaceholderText('agent name'), 'hermes');
    await user.click(screen.getByRole('button', { name: 'add a channel' }));
    await user.type(screen.getByPlaceholderText('webhook URL, POSTed per message'), 'http://127.0.0.1:9000/hook');
    await user.type(screen.getByPlaceholderText(/^command, run per message/), 'hermes-hook');
    await user.click(screen.getByRole('button', { name: 'Subscribe' }));
    await flush();

    expect(inboxSubscribe).toHaveBeenCalledWith({
      agent: 'hermes',
      webhook: 'http://127.0.0.1:9000/hook',
      command: 'hermes-hook',
      broadcasts: true,
      history: 'none',
    });
  });

  it('shows a push that failed, because the message is still readable here', async () => {
    inbox.mockResolvedValue(view({ agents: [agent('hermes', { pending: 1 })], subscriptions: [subscription('hermes')] }));
    inboxRead.mockResolvedValue({
      agent: 'hermes',
      count: 1,
      messages: [
        mail(3, { delivery: { attempts: 3, lastError: 'webhook answered HTTP 500', deliveredAt: null, nextAttemptAt: null } }),
      ],
    });

    await open();

    expect(screen.getByText(/push failed 3× — webhook answered HTTP 500/)).toBeInTheDocument();
  });

  it('reports a mail read that failed without pretending the inbox is empty', async () => {
    inbox.mockResolvedValue(view({ agents: [agent('hermes')], subscriptions: [subscription('hermes')] }));
    inboxRead.mockRejectedValue(new Error('not subscribed: hermes'));

    await open();

    expect(screen.getByText('not subscribed: hermes')).toBeInTheDocument();
    expect(screen.queryByText(/Nothing pending for/)).not.toBeInTheDocument();
  });

  it('reports a delivery layer it cannot read, and offers no controls for it', async () => {
    inbox.mockRejectedValue(new Error('delivery is not running'));

    await open();

    expect(screen.getByText('not reading')).toBeInTheDocument();
    expect(screen.getByText('delivery is not running')).toBeInTheDocument();
    // Nothing to list and nothing to select, so no agent row and no mail view.
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByText(/Pending for/)).not.toBeInTheDocument();
  });
});
