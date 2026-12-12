import type { ConversationSummary, Member, Message } from './types';

/**
 * Builders for tests. Each returns a whole, valid value with the fields a test
 * does not care about filled in, so a test states only what it is about.
 */

export const VIEWER = 'house/desk';

export function member(id: string, patch: Partial<Member> = {}): Member {
  const [tenant, handle] = id.split('/');
  return {
    id,
    tenantId: `t_${tenant}`,
    tenant,
    handle,
    name: handle,
    kind: 'agent',
    role: 'Seat',
    harness: 'custom',
    color: '#888888',
    capabilities: [],
    presence: 'away',
    activity: null,
    lane: '',
    source: 'seats',
    ...patch,
  };
}

let seq = 0;

export function message(patch: Partial<Message> = {}): Message {
  seq += 1;
  return {
    id: `m${seq}`,
    seq,
    conversationId: 'c1',
    sender: 'house/leo',
    kind: 'text',
    text: `line ${seq}`,
    replyTo: null,
    mentions: [],
    reactions: [],
    status: 'delivered',
    readBy: [],
    createdAt: '2026-12-11T15:00:00.000Z',
    ...patch,
  };
}

export function conversation(patch: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    id: 'c1',
    tenantId: 't_house',
    kind: 'direct',
    title: 'Leo-Bot',
    participants: [VIEWER, 'house/leo'],
    tenants: ['t_house'],
    pinned: false,
    muted: false,
    autopitch: true,
    broadcast: false,
    lastMessage: null,
    unread: 0,
    typing: [],
    topics: [],
    createdAt: '2026-12-11T14:00:00.000Z',
    updatedAt: '2026-12-11T14:00:00.000Z',
    ...patch,
  };
}
