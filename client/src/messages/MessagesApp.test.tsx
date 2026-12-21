import { act, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversation, member, message, VIEWER } from './fixtures';
import type { ConversationDetail, StreamEvent, Tenant } from './types';

/**
 * The screen, end to end, against a mocked API: what a person sees when they
 * open Messages, open a chat, send a line, and when a line arrives.
 */

const stream = vi.hoisted(() => ({ emit: (_event: unknown) => undefined as void }));

vi.mock('./api', () => ({
  messagesApi: {
    tenants: vi.fn(),
    members: vi.fn(),
    conversations: vi.fn(),
    inbox: vi.fn(),
    claims: vi.fn(),
    thread: vi.fn(),
    acknowledge: vi.fn(),
    claim: vi.fn(),
    createChannel: vi.fn(),
    addParticipant: vi.fn(),
    removeParticipant: vi.fn(),
    conversation: vi.fn(),
    messages: vi.fn(),
    send: vi.fn(),
    react: vi.fn(),
    markRead: vi.fn(),
    setTyping: vi.fn(),
    pulse: vi.fn(),
    search: vi.fn(),
  },
  openStream: (_tenant: string, onEvent: (event: unknown) => void, onState: (state: string) => void) => {
    stream.emit = onEvent;
    onState('open');
    return () => undefined;
  },
}));

import { messagesApi } from './api';
import { MessagesApp } from './MessagesApp';

const api = vi.mocked(messagesApi);

const HOUSE: Tenant = { id: 't_house', slug: 'house', name: 'House', color: '#0a84ff', home: true, owner: VIEWER, memberCount: 3, createdAt: '' };
const leoChat = conversation({
  lastMessage: { id: 'm-1', seq: 1, sender: 'house/leo', kind: 'text', text: 'ready when you are', createdAt: '2026-12-11T15:00:00.000Z' },
  unread: 1,
});
const geminiChat = conversation({ id: 'c2', title: 'Gemini', participants: [VIEWER, 'house/gemini'] });
const detail = (summary = leoChat): ConversationDetail => ({ ...summary, members: [], shares: [], related: [], offers: [], grants: [] });

function App({ open }: { open: string | null }) {
  return <MessagesApp conversationId={open} onOpen={() => undefined} onOpenTab={() => undefined} />;
}

function Navigable() {
  const [route, setRoute] = useState<{ id: string | null; thread?: string }>({ id: null });
  return <MessagesApp conversationId={route.id} threadId={route.thread}
    onOpen={(id, thread) => setRoute({ id, thread })} onOpenTab={() => undefined} />;
}

beforeEach(() => {
  window.localStorage.clear();
  api.tenants.mockResolvedValue({ tenants: [HOUSE] });
  api.members.mockResolvedValue({
    members: [member(VIEWER, { name: 'Desk', kind: 'human' }), member('house/leo', { name: 'Leo-Bot' }), member('house/gemini', { name: 'Gemini' })],
  });
  api.conversations.mockResolvedValue({ conversations: [leoChat, geminiChat] });
  api.inbox.mockResolvedValue({ items: [], hasMore: false, total: 0 });
  api.claims.mockResolvedValue({ claims: [] });
  api.acknowledge.mockResolvedValue({ ok: true });
  api.conversation.mockResolvedValue({ conversation: detail() });
  api.messages.mockResolvedValue({ messages: [message({ id: 'm-1', seq: 1, sender: 'house/leo', text: 'ready when you are' })], hasMore: false });
  api.markRead.mockResolvedValue({ ok: true, seq: 1 });
  api.setTyping.mockResolvedValue({ ok: true });
});

describe('Messages', () => {
  it('lists the chats with their last line, and counts what is unread in the title', async () => {
    render(<App open={null} />);
    expect(await screen.findByText('ready when you are')).toBeInTheDocument();
    expect(screen.getByText('Gemini')).toBeInTheDocument();
    expect(screen.getByLabelText('1 unread')).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('(1) Messages — Connecture'));
  });

  it('opens a chat, shows its lines, and marks it read', async () => {
    render(<App open="c1" />);
    const thread = await screen.findByRole('region', { name: 'Conversation with Leo-Bot' });
    expect(await within(thread).findByText('ready when you are')).toBeInTheDocument();
    await waitFor(() => expect(api.markRead).toHaveBeenCalledWith('house', 'c1', 1));
  });

  it('shows a line the moment it is sent, then the server’s copy', async () => {
    const user = userEvent.setup();
    const confirmed = message({ id: 'm-2', seq: 2, sender: VIEWER, text: 'draft the plan' });
    let finish: (value: { message: typeof confirmed }) => void = () => undefined;
    api.send.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<App open="c1" />);
    const box = await screen.findByPlaceholderText('Message');
    await user.type(box, 'draft the plan{Enter}');

    const thread = screen.getByRole('region', { name: 'Conversation with Leo-Bot' });
    expect(await within(thread).findByText('draft the plan')).toBeInTheDocument();
    expect(within(thread).getByText('Sending…')).toBeInTheDocument();
    expect(api.send).toHaveBeenCalledWith('house', 'c1', { text: 'draft the plan', clientId: expect.any(String) });
    expect(box).toHaveValue('');

    await act(async () => finish({ message: confirmed }));
    expect(await within(thread).findByText('Delivered')).toBeInTheDocument();
    expect(within(thread).getAllByText('draft the plan')).toHaveLength(1);
  });

  it('puts the draft back when a send fails, and says why', async () => {
    const user = userEvent.setup();
    api.send.mockRejectedValue(new Error('there is nothing to send'));
    render(<App open="c1" />);
    const box = await screen.findByPlaceholderText('Message');
    await user.type(box, 'hello{Enter}');
    await waitFor(() => expect(box).toHaveValue('hello'));
    expect(screen.getByText('there is nothing to send')).toBeInTheDocument();
    const thread = screen.getByRole('region', { name: 'Conversation with Leo-Bot' });
    expect(within(thread).queryByText('Sending…')).not.toBeInTheDocument();
  });

  it('keeps Shift+Enter as a line break rather than a send', async () => {
    const user = userEvent.setup();
    render(<App open="c1" />);
    const box = await screen.findByPlaceholderText('Message');
    await user.type(box, 'one{Shift>}{Enter}{/Shift}two');
    expect(box).toHaveValue('one\ntwo');
    expect(api.send).not.toHaveBeenCalled();
  });

  it('sends a tapback for a line', async () => {
    const user = userEvent.setup();
    api.react.mockResolvedValue({ message: message({ id: 'm-1', seq: 1, sender: 'house/leo', text: 'ready when you are', reactions: [{ kind: 'love', by: [VIEWER] }] }) });
    render(<App open="c1" />);
    const thread = await screen.findByRole('region', { name: 'Conversation with Leo-Bot' });
    await within(thread).findByText('ready when you are');
    await user.click(within(thread).getByRole('button', { name: 'Tapback' }));
    await user.click(within(thread).getByRole('button', { name: 'Love' }));
    expect(api.react).toHaveBeenCalledWith('house', 'm-1', 'love');
    expect(await within(thread).findByLabelText('Love 1')).toBeInTheDocument();
  });

  it('shows a line that arrives in another chat as unread, with who is thinking in this one', async () => {
    render(<App open="c1" />);
    const thread = await screen.findByRole('region', { name: 'Conversation with Leo-Bot' });
    await within(thread).findByText('ready when you are');
    const incoming: StreamEvent = {
      type: 'message',
      conversationId: 'c2',
      message: message({ id: 'g-1', seq: 1, conversationId: 'c2', sender: 'house/gemini', text: 'numbers look right', createdAt: '2026-12-11T15:10:00.000Z' }),
    };
    act(() => stream.emit(incoming));
    expect(await screen.findByText('numbers look right')).toBeInTheDocument();

    act(() => stream.emit({ type: 'typing', conversationId: 'c1', member: 'house/leo', state: 'thinking' } satisfies StreamEvent));
    expect(await within(thread).findByText('Leo-Bot is thinking…')).toBeInTheDocument();
    act(() => stream.emit({ type: 'typing', conversationId: 'c1', member: 'house/leo', state: 'stopped' } satisfies StreamEvent));
    await waitFor(() => expect(within(thread).queryByText('Leo-Bot is thinking…')).not.toBeInTheDocument());
  });

  it('says so when the open chat is not one this tenant can see', async () => {
    api.conversation.mockRejectedValue(new Error('no such conversation'));
    api.messages.mockRejectedValue(new Error('no such conversation'));
    render(<App open="c-elsewhere" />);
    expect(await screen.findByText('That conversation is not in House.')).toBeInTheDocument();
  });
});

describe('bot collaboration', () => {
  const request = message({ id: 'request', seq: 1, text: '@desk please review the installer' });
  const reply = message({ id: 'response', seq: 5, replyTo: request.id, threadRoot: request.id, text: 'Checks passed' });
  const hit = { conversationId: 'c1', title: 'Leo-Bot', message: request };
  const room = conversation({ id: 'c3', kind: 'group', title: '#launch', channel: 'launch', participants: ['house/leo'] });

  it('searches inside history and opens a reply even when it is outside the loaded conversation page', async () => {
    const user = userEvent.setup();
    api.search.mockResolvedValue({ results: [{ ...hit, message: reply }] });
    api.thread.mockResolvedValue({ conversationId: 'c1', root: request, replies: [reply], hasMore: false });
    render(<Navigable />);
    await screen.findByText('ready when you are');
    await user.type(screen.getByRole('searchbox'), 'checks{Enter}');
    await user.click(await screen.findByRole('button', { name: /Checks passed/ }));
    const drawer = within(await screen.findByRole('complementary', { name: 'Reply thread' }));
    expect(await drawer.findByText(/review the installer/)).toBeVisible();
    expect(drawer.getByText('Checks passed')).toBeVisible();
    expect(api.thread).toHaveBeenCalledWith('house', reply.id, 0, 50);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: 'Reply thread' })).toBeNull();
    expect(api.markRead).not.toHaveBeenCalled();
  });

  it('filters and dismisses a single pending item without changing the conversation read marker', async () => {
    const user = userEvent.setup();
    api.inbox.mockResolvedValue({ total: 3, hasMore: true, items: [{ ...hit, reason: 'mention', cursor: 18 }] });
    render(<Navigable />);
    const inbox = within(await screen.findByRole('region', { name: 'Activity inbox' }));
    await user.click(inbox.getByRole('button', { name: 'Mentions' }));
    await user.click(await inbox.findByRole('button', { name: 'Older' }));
    expect(api.inbox).toHaveBeenCalledWith('house', { reason: 'mention', before: 18 });
    await user.click(await inbox.findByRole('button', { name: 'Dismiss mention from Leo-Bot' }));
    expect(api.acknowledge).toHaveBeenCalledWith('house', request.id);
    expect(api.markRead).not.toHaveBeenCalled();
    expect(api.acknowledge).toHaveBeenCalledTimes(1);
  });

  it('allows a claim, replies to the root, and shows the owner and completion without reading other activity', async () => {
    const user = userEvent.setup();
    const claimed = { ...request, claim: { owner: VIEWER, state: 'claimed' as const, updatedAt: request.createdAt } };
    const completed = { ...claimed, claim: { ...claimed.claim, state: 'done' as const } };
    let root = request;
    api.thread.mockImplementation(async () => ({ conversationId: 'c1', root, replies: [reply], hasMore: false }));
    api.inbox.mockResolvedValue({ total: 1, hasMore: false, items: [{ ...hit, reason: 'mention', cursor: 1 }] });
    api.claim.mockImplementation(async (_tenant, _id, action) => {
      root = action === 'complete' ? completed : claimed;
      return { message: root };
    });
    api.send.mockResolvedValue({ message: { ...reply, id: 'mine', sender: VIEWER, seq: 6 } });
    render(<Navigable />);
    await user.click(await screen.findByText(request.text));
    const drawer = within(await screen.findByRole('complementary', { name: 'Reply thread' }));
    await user.click(await drawer.findByRole('button', { name: 'Claim' }));
    expect(api.claim).toHaveBeenCalledWith('house', request.id, 'claim');
    expect(await drawer.findByText(/Claimed by/)).toBeVisible();
    await user.type(drawer.getByPlaceholderText('Reply in thread'), 'Ready{Enter}');
    expect(api.send).toHaveBeenCalledWith('house', 'c1', { replyTo: request.id, text: 'Ready', clientId: expect.any(String) });
    await user.click(drawer.getByRole('button', { name: 'Complete' }));
    expect(await drawer.findByText(/Done by/)).toBeVisible();
    expect(api.claim).toHaveBeenCalledWith('house', request.id, 'complete');
    expect(api.markRead).not.toHaveBeenCalled();
    await user.click(drawer.getByRole('button', { name: 'Close thread' }));
    expect(await screen.findByRole('region', { name: 'Activity inbox' })).toBeVisible();
  });

  it('refreshes open work when another bot claims a request', async () => {
    const user = userEvent.setup();
    const claimed = { ...request, claim: { owner: 'house/gemini', state: 'claimed' as const, updatedAt: request.createdAt } };
    api.thread.mockResolvedValue({ conversationId: 'c1', root: claimed, replies: [], hasMore: false });
    render(<Navigable />);
    const work = within(await screen.findByRole('region', { name: 'In progress' }));
    api.claims.mockResolvedValue({ claims: [{ ...hit, message: claimed }] });
    act(() => stream.emit({ type: 'message-updated', conversationId: 'c1', message: claimed } satisfies StreamEvent));
    await user.click(await work.findByText(request.text));
    const drawer = within(await screen.findByRole('complementary', { name: 'Reply thread' }));
    expect(await drawer.findByText('Gemini')).toBeVisible();
    expect(drawer.queryByRole('button', { name: 'Release' })).toBeNull();
    expect(drawer.queryByRole('button', { name: 'Complete' })).toBeNull();
  });

  it('creates a named channel without inviting a guest and can join or leave one', async () => {
    const user = userEvent.setup();
    const joined = detail({ ...room, participants: [...room.participants, VIEWER] });
    api.members.mockResolvedValue({ members: [
      member('house/leo', { name: 'Leo-Bot' }), member('studio/owner', { name: 'Guest', kind: 'human' }),
    ] });
    api.createChannel.mockResolvedValue({ conversation: joined });
    api.conversation.mockResolvedValue({ conversation: joined });
    api.removeParticipant.mockResolvedValue({ conversation: detail(room) });
    api.addParticipant.mockResolvedValue({ conversation: joined });
    render(<Navigable />);
    await user.click(await screen.findByRole('button', { name: 'New channel' }));
    const modal = within(await screen.findByRole('dialog', { name: 'New channel' }));
    expect(modal.queryByText('Guest')).toBeNull();
    await user.type(modal.getByLabelText('Channel name'), '#Launch');
    await user.click(modal.getByText('Leo-Bot'));
    await user.click(modal.getByRole('button', { name: 'Create channel' }));
    expect(api.createChannel).toHaveBeenCalledWith('house', 'launch', ['house/leo']);
    await user.click(await screen.findByRole('button', { name: 'Leave channel' }));
    expect(api.removeParticipant).toHaveBeenCalledWith('house', room.id, VIEWER);
    await user.click(await screen.findByRole('button', { name: 'Join channel' }));
    expect(api.addParticipant).toHaveBeenCalledWith('house', room.id, VIEWER);
  });

  it('uses the same retry key when the browser resubmits an unconfirmed draft', async () => {
    const user = userEvent.setup();
    api.send.mockRejectedValueOnce(new Error('Response lost')).mockResolvedValue({ message: reply });
    render(<App open="c1" />);
    const box = await screen.findByPlaceholderText('Message');
    await user.type(box, 'review{Enter}');
    await screen.findByText('Response lost');
    await user.type(box, '{Enter}');
    expect(api.send.mock.calls[0][2].clientId).toBeTruthy();
    expect(api.send.mock.calls[1][2]).toEqual(api.send.mock.calls[0][2]);
    await user.type(box, 'review{Enter}');
    expect(api.send.mock.calls[2][2].clientId).not.toBe(api.send.mock.calls[0][2].clientId);
  });

  it('preserves the parent and retry key when resending an inline reply', async () => {
    const user = userEvent.setup();
    api.send.mockRejectedValueOnce(new Error('No confirmation')).mockResolvedValue({ message: reply });
    render(<App open="c1" />);
    await user.click(await screen.findByRole('button', { name: 'Reply' }));
    const box = screen.getByPlaceholderText('Message');
    await user.type(box, 'take a look{Enter}');
    await screen.findByText('No confirmation');
    expect(box).toHaveValue('take a look');
    await user.type(box, '{Enter}');
    expect(api.send.mock.calls[0][2].replyTo).toBe('m-1');
    expect(api.send.mock.calls[1][2]).toEqual(api.send.mock.calls[0][2]);
    expect(screen.queryByRole('button', { name: 'Cancel reply' })).toBeNull();
  });
});

describe('direct bus alerts', () => {
  const notice = { type: 'bus-notice', conversationId: 'c1', sender: 'house/leo', busId: 31, seq: 2 } satisfies StreamEvent;

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('skips the visible chat and opens the addressed chat from the alert', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<MessagesApp conversationId="c1" onOpen={onOpen} onOpenTab={vi.fn()} />);
    await screen.findByRole('region', { name: 'Conversation with Leo-Bot' });
    act(() => stream.emit(notice));
    expect(screen.queryByText(/New bus message/)).not.toBeInTheDocument();
    act(() => stream.emit({ ...notice, conversationId: 'c2', sender: 'house/gemini' }));
    await user.click(screen.getByRole('button', { name: /Gemini.*Open chat/ }));
    expect(onOpen).toHaveBeenCalledWith('c2');
    expect(screen.queryByText(/New bus message/)).not.toBeInTheDocument();
  });

  it('clears an alert when dismissed or read, ignoring earlier read markers', async () => {
    const user = userEvent.setup();
    render(<App open={null} />);
    await screen.findByText('ready when you are');
    act(() => stream.emit(notice));
    await user.click(screen.getByRole('button', { name: 'Dismiss bus alert' }));
    expect(screen.queryByText(/New bus message/)).not.toBeInTheDocument();
    act(() => stream.emit({ ...notice, busId: 32, seq: 3 }));
    const read = { type: 'read', conversationId: 'c1', member: VIEWER, seq: 2 } satisfies StreamEvent;
    act(() => stream.emit(read));
    expect(screen.getByText(/New bus message/)).toBeInTheDocument();
    act(() => stream.emit({ ...read, seq: 3 }));
    expect(screen.queryByText(/New bus message/)).not.toBeInTheDocument();
  });

  it('asks on opt-in and shows just the sender on the desktop while hidden', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    const shown = vi.fn();
    const close = vi.fn();
    let desktop: Desktop;
    class Desktop {
      static permission = 'default';
      static requestPermission = vi.fn(async () => (Desktop.permission = 'granted'));
      constructor(title: string, options: NotificationOptions) {
        desktop = this;
        shown(title, options);
      }
      close = close;
      onclick?: () => void;
    }
    vi.stubGlobal('Notification', Desktop);
    vi.spyOn(window, 'focus').mockImplementation(() => undefined);
    render(<MessagesApp conversationId={null} onOpen={onOpen} onOpenTab={vi.fn()} />);
    await screen.findByText('ready when you are');
    await user.click(screen.getByRole('button', { name: /Messages.*House/ }));
    const toggle = screen.getByRole('menuitemcheckbox', { name: /Desktop alerts/ });
    expect(Desktop.requestPermission).not.toHaveBeenCalled();
    await user.click(toggle);
    expect(Desktop.requestPermission).toHaveBeenCalledOnce();
    expect(toggle).toBeChecked();
    act(() => stream.emit(notice));
    expect(shown).not.toHaveBeenCalled();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => stream.emit({ ...notice, busId: 32 }));
    expect(shown).toHaveBeenCalledExactlyOnceWith('Connecture', {
      body: 'New bus message from Leo-Bot', tag: `connecture-${VIEWER}-32`,
    });
    act(() => desktop.onclick?.());
    expect(window.focus).toHaveBeenCalledOnce();
    expect(onOpen).toHaveBeenCalledWith('c1');
    await user.click(toggle);
    act(() => stream.emit({ ...notice, busId: 33 }));
    expect(shown).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});
