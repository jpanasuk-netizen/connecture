import { describe, expect, it } from 'vitest';
import { conversation, member, message, VIEWER } from './fixtures';
import {
  deliveryLine,
  dropEcho,
  facesOf,
  insertMention,
  isMine,
  mentionOptions,
  mentionQuery,
  mentionResolver,
  mentionToken,
  mergeMessages,
  previewLine,
  textParts,
  threadRows,
  typingLine,
  unreadTotal,
} from './model';

const members = {
  [VIEWER]: member(VIEWER, { name: 'Desk', kind: 'human' }),
  'house/leo': member('house/leo', { name: 'Leo-Bot' }),
  'house/gemini': member('house/gemini', { name: 'Gemini' }),
  'house/vault': member('house/vault', { name: 'Vault', kind: 'service' }),
  'acme/owner': member('acme/owner', { name: 'Jane', kind: 'human' }),
};

describe('a thread as rows', () => {
  it('groups a run of lines from one sender, and gives the last one the tail', () => {
    const lines = [message({ sender: 'house/leo' }), message({ sender: 'house/leo' }), message({ sender: VIEWER })];
    const rows = threadRows(lines, [], VIEWER, true).filter((row) => row.type === 'bubble');
    expect(rows.map((row) => row.type === 'bubble' && [row.first, row.last])).toEqual([
      [true, false],
      [false, true],
      [true, true],
    ]);
  });

  it('puts the delivery line under the last outgoing bubble only', () => {
    const lines = [message({ sender: VIEWER }), message({ sender: VIEWER, readBy: ['house/leo'] }), message({ sender: 'house/leo' })];
    const rows = threadRows(lines, [], VIEWER, true).filter((row) => row.type === 'bubble');
    expect(rows.map((row) => row.type === 'bubble' && row.status)).toEqual([null, 'Read', null]);
  });

  it('keeps the line under a bubble that is queued, wherever it sits', () => {
    const lines = [message({ sender: VIEWER, status: 'queued' }), message({ sender: VIEWER })];
    const rows = threadRows(lines, [], VIEWER, true).filter((row) => row.type === 'bubble');
    expect(rows[0].type === 'bubble' && rows[0].status).toBe('Queued — leaves when the wire is back');
  });

  it('starts a new run for a pitch, and centres notices', () => {
    const lines = [message({ sender: 'house/vault' }), message({ sender: 'house/vault', kind: 'pitch' }), message({ kind: 'aware' })];
    const rows = threadRows(lines, [], VIEWER, false);
    const bubbles = rows.filter((row) => row.type === 'bubble');
    expect(bubbles.map((row) => row.type === 'bubble' && row.first)).toEqual([true, true]);
    expect(rows.at(-1)?.type).toBe('notice');
  });

  it('adds a time separator when the talk paused', () => {
    const lines = [message({ createdAt: '2026-12-11T15:00:00.000Z' }), message({ createdAt: '2026-12-11T15:40:00.000Z' })];
    expect(threadRows(lines, [], VIEWER, true).map((row) => row.type)).toEqual(['separator', 'bubble', 'separator', 'bubble']);
  });

  it('shows a line that is still sending after the confirmed ones', () => {
    const rows = threadRows([message()], [message({ id: 'tmp', sender: VIEWER, status: 'sending' })], VIEWER, true);
    const last = rows.at(-1);
    expect(last?.type === 'bubble' && [last.pending, last.status]).toEqual([true, 'Sending…']);
  });
});

describe('delivery, echoes and merging', () => {
  it('says read by how many in a group', () => {
    expect(deliveryLine(message({ readBy: ['a', 'b'] }), false)).toBe('Read by 2');
    expect(deliveryLine(message({ status: 'failed' }), true)).toBe('Not delivered');
  });

  it('drops exactly one optimistic copy when its echo arrives', () => {
    const pending = [message({ id: 't1', text: 'ok' }), message({ id: 't2', text: 'ok' })];
    expect(dropEcho(pending, message({ text: 'ok' })).map((item) => item.id)).toEqual(['t2']);
  });

  it('keeps one copy of each line, newest read winning, in sequence order', () => {
    const a = message({ id: 'a', seq: 1 });
    const b = message({ id: 'b', seq: 2 });
    const merged = mergeMessages([b, a], [{ ...a, readBy: ['house/leo'] }]);
    expect(merged.map((item) => [item.id, item.readBy.length])).toEqual([
      ['a', 1],
      ['b', 0],
    ]);
  });
});

describe('the list', () => {
  it('prefixes a preview with who said it, in a group and in a chat being watched', () => {
    const last = { id: 'x', seq: 1, sender: 'house/leo', kind: 'text' as const, text: 'on it', createdAt: '' };
    expect(previewLine(conversation({ lastMessage: last }), members, VIEWER)).toBe('on it');
    expect(previewLine(conversation({ kind: 'group', lastMessage: last }), members, VIEWER)).toBe('Leo-Bot: on it');
    expect(previewLine(conversation({ lastMessage: { ...last, sender: VIEWER } }), members, VIEWER)).toBe('You: on it');
    const watched = conversation({ participants: ['house/leo', 'house/gemini'], lastMessage: last });
    expect(isMine(watched, VIEWER)).toBe(false);
    expect(previewLine(watched, members, VIEWER)).toBe('Leo-Bot: on it');
  });

  it('shows everyone but the viewer as the face of a chat', () => {
    expect(facesOf(conversation({ participants: [VIEWER, 'house/leo', 'house/gemini'] }), VIEWER)).toEqual(['house/leo', 'house/gemini']);
    expect(facesOf(conversation({ participants: ['house/leo', 'house/gemini'] }), VIEWER)).toEqual(['house/leo', 'house/gemini']);
  });

  it('sums unread across chats', () => {
    expect(unreadTotal([conversation({ unread: 2 }), conversation({ id: 'c2', unread: 3 })])).toBe(5);
  });
});

describe('mentions', () => {
  it('finds the mention being typed at the caret', () => {
    expect(mentionQuery('hey @le', 7)).toEqual({ start: 4, query: 'le' });
    expect(mentionQuery('mail a@b', 8)).toBeNull();
    expect(mentionQuery('@', 1)).toEqual({ start: 0, query: '' });
  });

  it('writes a bare handle inside the tenant and a full address across one', () => {
    expect(mentionToken(members['house/leo'], 't_house')).toBe('@leo');
    expect(mentionToken(members['acme/owner'], 't_house')).toBe('@acme/owner');
  });

  it('replaces the half-typed mention and leaves the caret after it', () => {
    expect(insertMention('hey @le there', 7, 4, '@leo')).toEqual({ text: 'hey @leo there', caret: 9 });
  });

  it('offers the people in the chat first, then the rest of the tenant to bring in', () => {
    const options = mentionOptions(members, [VIEWER, 'house/leo'], 't_house', VIEWER, '');
    expect(options.inChat.map((item) => item.id)).toEqual(['house/leo']);
    expect(options.bringIn.map((item) => item.id).sort()).toEqual(['house/gemini', 'house/vault']);
    expect(mentionOptions(members, [VIEWER, 'house/leo'], 't_house', VIEWER, 'va').bringIn.map((item) => item.id)).toEqual(['house/vault']);
  });

  it('renders a line as text, mentions and links — never markup', () => {
    const line = message({ text: 'ask @vault. see https://example.com/a, <b>ok</b>', sender: VIEWER, mentions: ['house/vault'] });
    const parts = textParts(line.text, mentionResolver(members, line));
    expect(parts.map((part) => [part.type, part.text])).toEqual([
      ['text', 'ask '],
      ['mention', '@vault'],
      ['text', '. see '],
      ['link', 'https://example.com/a'],
      ['text', ', <b>ok</b>'],
    ]);
  });

  it('leaves an address nobody answers to as plain text', () => {
    const line = message({ text: 'mail me@example.com or @nobody', sender: VIEWER });
    expect(textParts(line.text, mentionResolver(members, line)).every((part) => part.type === 'text')).toBe(true);
  });
});

describe('typing', () => {
  it('names one, two, then counts', () => {
    expect(typingLine(['Gemini'], 'thinking')).toBe('Gemini is thinking…');
    expect(typingLine(['Leo', 'Hermes'], 'typing')).toBe('Leo and Hermes are typing…');
    expect(typingLine(['a', 'b', 'c'], 'typing')).toBe('3 people are typing…');
  });
});
