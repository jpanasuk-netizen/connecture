import { describe, expect, it } from 'vitest';
import { conversation, member, message, VIEWER } from './fixtures';
import { chatReducer, emptyChat, type ChatState } from './store';

const NOW = Date.parse('2026-12-11T15:00:00.000Z');

function seeded(): ChatState {
  let state = emptyChat(VIEWER);
  state = chatReducer(state, { type: 'members', members: [member(VIEWER, { kind: 'human' }), member('house/leo', { name: 'Leo-Bot' })] });
  state = chatReducer(state, { type: 'conversations', conversations: [conversation(), conversation({ id: 'c2', title: 'Gemini' })], now: NOW });
  return chatReducer(state, { type: 'page', conversationId: 'c1', messages: [], hasMore: false, older: false });
}

describe('sending', () => {
  it('holds an optimistic line until the server confirms it, then swaps it', () => {
    const temp = message({ id: 'tmp-1', sender: VIEWER, text: 'hello', status: 'sending' });
    let state = chatReducer(seeded(), { type: 'sending', message: temp });
    expect(state.pending.c1.map((item) => item.id)).toEqual(['tmp-1']);
    const real = message({ id: 'real-1', seq: 1, sender: VIEWER, text: 'hello' });
    state = chatReducer(state, { type: 'sent', tempId: 'tmp-1', message: real });
    expect(state.pending.c1).toEqual([]);
    expect(state.threads.c1.messages.map((item) => item.id)).toEqual(['real-1']);
  });

  it('does not double a line when the stream echo beats the POST', () => {
    const temp = message({ id: 'tmp-1', sender: VIEWER, text: 'hello', status: 'sending' });
    const real = message({ id: 'real-1', seq: 1, sender: VIEWER, text: 'hello' });
    let state = chatReducer(seeded(), { type: 'sending', message: temp });
    state = chatReducer(state, { type: 'stream', event: { type: 'message', conversationId: 'c1', message: real }, now: NOW, watching: 'c1' });
    expect(state.pending.c1).toEqual([]);
    state = chatReducer(state, { type: 'sent', tempId: 'tmp-1', message: real });
    expect(state.threads.c1.messages).toHaveLength(1);
  });

  it('takes the bubble back when the send fails', () => {
    const temp = message({ id: 'tmp-1', sender: VIEWER, status: 'sending' });
    let state = chatReducer(seeded(), { type: 'sending', message: temp });
    state = chatReducer(state, { type: 'unsent', conversationId: 'c1', tempId: 'tmp-1' });
    expect(state.pending.c1).toEqual([]);
  });
});

describe('the stream', () => {
  it('counts a line in a chat that is not on screen as unread, and moves the chat to the top', () => {
    const incoming = message({ conversationId: 'c2', sender: 'house/gemini', createdAt: '2026-12-11T15:05:00.000Z' });
    const state = chatReducer(seeded(), {
      type: 'stream',
      event: { type: 'message', conversationId: 'c2', message: incoming },
      now: NOW,
      watching: 'c1',
    });
    expect(state.conversations[0]).toMatchObject({ id: 'c2', unread: 1 });
  });

  it('does not count a line in the chat being watched', () => {
    const incoming = message({ sender: 'house/leo' });
    const state = chatReducer(seeded(), { type: 'stream', event: { type: 'message', conversationId: 'c1', message: incoming }, now: NOW, watching: 'c1' });
    expect(state.conversations.find((item) => item.id === 'c1')?.unread).toBe(0);
    expect(state.threads.c1.messages).toHaveLength(1);
  });

  it('never counts a notice from another chat as unread', () => {
    const notice = message({ conversationId: 'c2', kind: 'aware', sender: 'house/concierge' });
    const state = chatReducer(seeded(), { type: 'stream', event: { type: 'message', conversationId: 'c2', message: notice }, now: NOW, watching: null });
    expect(state.conversations.find((item) => item.id === 'c2')?.unread).toBe(0);
  });

  it('replaces a line when a newer copy of it arrives', () => {
    const line = message({ id: 'x', seq: 1, sender: VIEWER });
    let state = chatReducer(seeded(), { type: 'page', conversationId: 'c1', messages: [line], hasMore: false, older: false });
    state = chatReducer(state, {
      type: 'stream',
      event: { type: 'message-updated', conversationId: 'c1', message: { ...line, reactions: [{ kind: 'love', by: ['house/leo'] }] } },
      now: NOW,
      watching: 'c1',
    });
    expect(state.threads.c1.messages[0].reactions).toHaveLength(1);
  });

  it('drops a chat the tenant can no longer see', () => {
    const state = chatReducer(seeded(), { type: 'stream', event: { type: 'conversation-removed', conversationId: 'c2' }, now: NOW, watching: null });
    expect(state.conversations.map((item) => item.id)).toEqual(['c1']);
  });

  it('shows someone thinking, and stops when the stream says so or time runs out', () => {
    let state = chatReducer(seeded(), {
      type: 'stream',
      event: { type: 'typing', conversationId: 'c1', member: 'house/leo', state: 'thinking' },
      now: NOW,
      watching: 'c1',
    });
    expect(state.typing.c1['house/leo'].state).toBe('thinking');
    const expired = chatReducer(state, { type: 'sweep', now: NOW + 10 * 60_000 });
    expect(expired.typing.c1).toBeUndefined();
    state = chatReducer(state, { type: 'stream', event: { type: 'typing', conversationId: 'c1', member: 'house/leo', state: 'stopped' }, now: NOW, watching: 'c1' });
    expect(state.typing.c1?.['house/leo']).toBeUndefined();
  });

  it('keeps the wire state the stream reports', () => {
    const state = chatReducer(seeded(), { type: 'stream', event: { type: 'wire', state: 'down', queued: 3, lastError: 'refused' }, now: NOW, watching: null });
    expect(state.wire).toEqual({ state: 'down', queued: 3, lastError: 'refused' });
  });
});

describe('switching tenant', () => {
  it('forgets everything about the one before', () => {
    const state = chatReducer(seeded(), { type: 'reset', viewer: 'acme/owner' });
    expect(state).toEqual(emptyChat('acme/owner'));
  });
});
