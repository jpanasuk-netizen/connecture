import { act, render, screen, waitFor, within } from '@testing-library/react';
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

beforeEach(() => {
  window.localStorage.clear();
  api.tenants.mockResolvedValue({ tenants: [HOUSE] });
  api.members.mockResolvedValue({
    members: [member(VIEWER, { name: 'Desk', kind: 'human' }), member('house/leo', { name: 'Leo-Bot' }), member('house/gemini', { name: 'Gemini' })],
  });
  api.conversations.mockResolvedValue({ conversations: [leoChat, geminiChat] });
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
    await waitFor(() => expect(api.markRead).toHaveBeenCalledWith('house', 'c1'));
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
    expect(api.send).toHaveBeenCalledWith('house', 'c1', { text: 'draft the plan' });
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
