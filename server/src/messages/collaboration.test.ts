import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SEATS } from '../services/seats.js';
import { makeRig, type Rig } from '../test/messages.js';
import { openDatabase } from './db.js';
import { watchChat } from './notifications.js';
import { runChatTool } from './tools.js';

function tools(rig: Rig) {
  return (as: string, tool: string, args: Record<string, unknown> = {}) =>
    runChatTool(rig.m, 'connecture_chat_' + tool, { as, ...args });
}

describe('named channels', () => {
  it('resolves names within one workspace, joins caught up, and leaves without lingering work', async () => {
    const rig = makeRig();
    const call = tools(rig);
    const { m, who, desk } = rig;
    const room = m.createChannel(desk, '#Release_2', ['leo', '@leo']);
    expect(room).toMatchObject({
      title: '#release_2', channel: 'release_2', autopitch: false, participants: [desk.id, 'house/leo'],
    });
    expect(() => m.createChannel(desk, 'RELEASE_2')).toThrow(/already exists/);
    for (const name of ['everyone', 'a/b', 'two words', '', '-dash', 'a'.repeat(49)]) {
      expect(() => m.createChannel(desk, name)).toThrow(/channel name/);
    }
    await call('leo', 'send', { conversation: '#ReLease_2', text: 'Old notes' });
    const join = { channel: 'release_2', action: 'join' };
    await call('gemini', 'channel', join);
    expect(await call('gemini', 'channel', join)).toMatchObject({ in: true, conversation: room.id });
    expect(m.detail(who('gemini'), room.id).unread).toBe(0);
    const root = await m.send(who('leo'), room.id, { text: 'Please review @gemini' });
    await call('gemini', 'claim', { action: 'claim', message: root.message.id });
    expect(m.inbox(who('gemini')).total).toBe(1);
    expect(await call('gemini', 'channel', { ...join, action: 'leave' })).toMatchObject({ in: false });
    expect(m.activeClaims(desk)).toEqual([]);
    expect(m.inbox(who('gemini')).total).toBe(0);
    expect(await call('gemini', 'list', { channels: true })).toMatchObject({
      conversations: expect.arrayContaining([expect.objectContaining({ channel: '#release_2', in: false })]),
    });
    expect(() => m.patch(desk, room.id, { title: 'changed' })).toThrow(/renamed/);
  });

  it('isolates channel names, membership, messages, searches and claims across tenants', async () => {
    const rig = makeRig();
    const { m, desk, who, store } = rig;
    const call = tools(rig);
    const other = m.createTenant({ name: 'Studio' });
    const owner = store.ownerOf(other.id);
    m.addMember(owner, { handle: 'iris', name: 'Iris' });
    const channel = m.createChannel(desk, 'launch', ['leo']);
    const root = await m.send(who('leo'), channel.id, { text: 'Confidential shortlist' });
    m.claim(who('leo'), root.message.id, 'claim');
    expect(() => m.grant(desk, channel.id, 'studio')).toThrow(/one workspace/);
    expect(() => m.createChannel(desk, 'other', ['studio/iris'])).toThrow(/one workspace/);
    expect(store.channel(rig.home.id, 'other')).toBeNull();
    await expect(call('leo', 'send', { to: 'studio/iris', text: 'hi' })).rejects.toThrow(/shared space/);
    await expect(call('studio/iris', 'read', { conversation: '#launch' })).rejects.toThrow(/no such channel/);
    const next = await call('studio/iris', 'channel', { action: 'create', channel: '#Launch' });
    expect(next).not.toMatchObject({ conversation: channel.id });
    expect(await call('studio/iris', 'read', { conversation: '#launch' })).toMatchObject({ count: 1 });
    expect(await call('studio/iris', 'search', { query: 'shortlist' })).toEqual({ count: 0, results: [] });
    expect(await call('studio/iris', 'claim', { action: 'list', mine: false })).toEqual({ claims: [] });
    for (const tool of ['react', 'claim', 'thread', 'ack', 'send']) {
      await expect(call('studio/iris', tool, {
        message: root.message.id, kind: 'eyes', action: 'claim', replyTo: root.message.id, text: 'reply',
      })).rejects.toThrow(/no such message/);
    }
  });

  it('removes previous activity and active ownership on revocation, including after re-grant', async () => {
    const { m, desk, who, store } = makeRig();
    const studio = m.createTenant({ name: 'Studio' });
    const owner = store.ownerOf(studio.id);
    m.addMember(owner, { handle: 'iris', name: 'Iris' });
    const iris = store.member('studio/iris')!;
    const shared = m.start(desk, { members: ['leo', iris.id] });
    const root = await m.send(who('leo'), shared.id, { text: '@studio/iris choose a winner' });
    m.claim(iris, root.message.id, 'claim');
    expect(m.inbox(iris).total).toBe(1);
    m.revoke(desk, shared.id, 'studio');
    expect(m.activeClaims(desk)).toEqual([]);
    expect(() => m.thread(iris, root.message.id)).toThrow(/no such message/);
    m.grant(desk, shared.id, 'studio');
    expect(m.inbox(iris).total).toBe(0);
  });
});

describe('bot inbox and replies', () => {
  it('follows a nested discussion without including unrelated channel posts or duplicate reasons', async () => {
    const rig = makeRig();
    const { m, who } = rig;
    const call = tools(rig);
    const room = m.createChannel(who('leo'), 'builds', ['gemini', 'hermes', 'moneybot']);
    const root = (await m.send(who('leo'), room.id, { text: 'Check the installer' })).message;
    const first = (await m.send(who('gemini'), room.id, { replyTo: root.id, text: 'On it @leo @leo' })).message;
    await call('moneybot', 'send', { conversation: '#builds', text: 'Other topic' });
    const second = await call('hermes', 'send', { replyTo: first.id, text: 'Tests pass' }) as { id: string };
    const page = await call('leo', 'thread', { message: second.id, limit: 1 });
    expect(page).toMatchObject({
      root: { id: root.id, replyCount: 2 }, replies: [{ id: first.id, threadRoot: root.id }], hasMore: true, lastSeq: first.seq,
    });
    expect(await call('leo', 'thread', { message: root.id, since: first.seq })).toMatchObject({
      replies: [{ id: second.id, replyTo: first.id, threadRoot: root.id }], hasMore: false,
    });
    expect(await call('leo', 'inbox')).toMatchObject({
      total: 2, items: [{ id: first.id, reason: 'mention' }, { id: second.id, reason: 'reply' }],
    });
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 1, items: [{ id: second.id, reason: 'reply' }] });
    expect(await call('moneybot', 'inbox')).toMatchObject({ total: 0 });
    expect(await call('hermes', 'inbox')).toMatchObject({ total: 0 });
    expect(rig.lanes.asks).toEqual([]);
  });

  it('paginates without consuming items and acknowledges precisely one, even out of order', async () => {
    const rig = makeRig();
    const { store, who } = rig;
    const call = tools(rig);
    const send = (text: string) => call('leo', 'send', { to: 'gemini', text }) as Promise<{ id: string; conversation: string }>;
    const a = await send('one');
    const b = await send('two');
    const c = await send('three');
    const page = await call('gemini', 'inbox', { limit: 1 }) as { next: number };
    expect(page).toMatchObject({ total: 3, hasMore: true, items: [{ id: a.id, reason: 'direct' }] });
    expect(await call('gemini', 'inbox', { after: page.next })).toMatchObject({
      hasMore: false, items: [{ id: b.id }, { id: c.id }],
    });
    await call('gemini', 'read', { conversation: a.conversation, mark: false });
    await call('gemini', 'thread', { message: c.id });
    expect(rig.m.inbox(who('gemini')).total).toBe(3);
    await call('gemini', 'ack', { message: b.id });
    await call('gemini', 'ack', { message: b.id });
    expect(store.prefs(a.conversation, who('gemini').id).lastReadSeq).toBe(0);
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 2, items: [{ id: a.id }, { id: c.id }] });
    const read = await call('gemini', 'read', { conversation: a.conversation, since: 0, limit: 1 });
    expect(read).toMatchObject({ count: 1, lastSeq: 1, hasMore: true });
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 1, items: [{ id: c.id }] });
    await expect(call('gemini', 'inbox', { after: -1 })).rejects.toThrow(/whole number/);
  });

  it('does not mark unrelated channel requests as read when replying from a thread', async () => {
    const { m, who, store } = makeRig();
    const room = m.createChannel(who('leo'), 'reviews', ['gemini']);
    const root = (await m.send(who('leo'), room.id, { text: '@gemini review the build' })).message;
    const other = (await m.send(who('leo'), room.id, { text: '@gemini review the notes' })).message;
    const gemini = who('gemini');
    const before = store.prefs(room.id, gemini.id).lastReadSeq;
    await m.send(gemini, room.id, { replyTo: root.id, text: 'On it' });
    expect(store.prefs(room.id, gemini.id).lastReadSeq).toBe(before);
    expect(m.thread(who('leo'), other.id).root.readBy).not.toContain(gemini.id);
    expect(m.inbox(gemini).total).toBe(2);
    expect(m.detail(gemini, room.id).unread).toBe(2);
  });

  it('files each Muse copy as it reaches the bus, without replaying an acknowledged copy on the last delivery', async () => {
    const { m, who, wire, store } = makeRig({ seats: SEATS });
    const room = m.createChannel(who('islo'), 'release', ['muse', 'winmuse', 'webmuse']);
    wire.mode = 'down';
    const { message } = await m.send(who('islo'), room.id, { text: '@muse @winmuse @webmuse check the build' });
    const pending = (name: string) => m.inbox(who(name)).total;
    expect(message.status).toBe('queued');
    expect(pending('muse')).toBe(0);
    m.settle(wire.posts[1].mid, 571);
    expect(pending('winmuse')).toBe(1);
    expect(pending('muse')).toBe(0);
    expect(pending('webmuse')).toBe(0);
    expect(store.inboxNotices(who('winmuse'), 0)).toMatchObject([{ wire: 'winmuse', notice: { reason: 'mention' } }]);
    m.acknowledge(who('winmuse'), message.id);
    m.settle(wire.posts[1].mid, 571);
    m.settle(wire.posts[2].mid, 572);
    expect(pending('webmuse')).toBe(1);
    expect(store.message(message.id)?.status).toBe('queued');
    m.settle(wire.posts[0].mid, 573);
    expect(store.message(message.id)?.status).toBe('delivered');
    expect(pending('muse')).toBe(1);
    expect(pending('webmuse')).toBe(1);
    expect(pending('winmuse')).toBe(0);
  });

  it('makes a bus copy available during the send and preserves acknowledgements across echoes', async () => {
    const { m, who } = makeRig({ seats: SEATS });
    const room = m.createChannel(who('islo'), 'release', ['winmuse', 'webmuse']);
    const snapshots: number[][] = [];
    m.attachWire({
      async send(post) {
        const id = 100 + snapshots.length;
        m.ingest({ ...post, id });
        snapshots.push(['winmuse', 'webmuse'].map((name) => m.inbox(who(name)).total));
        const recipient = who(post.to);
        const [item] = m.inbox(recipient).items;
        if (item) m.acknowledge(recipient, item.message.id);
        return { id, mid: post.mid, delivered: true, queued: false };
      },
    });
    const { message } = await m.send(who('islo'), room.id, { text: '@winmuse @webmuse review please' });
    expect(message.status).toBe('delivered');
    expect(snapshots).toEqual([[1, 0], [0, 1]]);
    expect(m.inbox(who('winmuse')).total).toBe(0);
    expect(m.inbox(who('webmuse')).total).toBe(0);
  });

  it('deduplicates a direct Python post without a mid across live notifications and the archive', () => {
    const { m, who, clock } = makeRig({ seats: SEATS });
    const frame = { id: 42, ts: clock.now / 1_000, from: 'leo', to: 'muse', text: 'inspect the installer' };
    const first = m.ingest(frame)!;
    expect(m.inbox(who('muse')).total).toBe(1);
    m.acknowledge(who('muse'), first.id);
    expect(m.ingest(frame, { archiveSeq: 100 })).toBeNull();
    expect(m.inbox(who('muse')).total).toBe(0);
    expect(m.ingest({ ...frame, ts: frame.ts + 1 })?.id).not.toBe(first.id);
    expect(m.inbox(who('muse')).total).toBe(1);
  });

  it('queues a directed bus line until delivered, skips history, self, broadcasts and muted traffic', async () => {
    const rig = makeRig();
    const { m, who, clock } = rig;
    const call = tools(rig);
    const frame = { from: 'leo', to: 'gemini', text: 'now', mid: 'one', queued: true };
    const row = m.ingest(frame)!;
    expect(m.inbox(who('gemini')).total).toBe(0);
    m.settle(frame.mid, 43);
    m.settle(frame.mid, 43);
    m.ingest({ ...frame, mid: 'old', queued: false, ts: clock.now / 1000 - 300 });
    m.ingest({ ...frame, mid: 'self', queued: false, from: 'gemini' });
    m.ingest({ ...frame, mid: 'all', queued: false, to: '*' });
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 1, items: [{ id: row.id }] });
    const prefs = { conversation: row.conversationId, muted: true, pinned: true };
    expect(await call('gemini', 'preferences', prefs)).toEqual(prefs);
    await call('leo', 'send', { to: 'gemini', text: 'quiet' });
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 0 });
    await call('gemini', 'preferences', { ...prefs, muted: false });
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 1, items: [{ id: row.id }] });
    await m.idle();
  });

  it('retries a concurrent send without repeating the bus post, side effects or delivery', async () => {
    const rig = makeRig();
    const call = tools(rig);
    rig.wire.mode = 'down';
    const input = { to: 'gemini', text: 'review', clientId: 'run:4321-deploy.2' };
    const [first, other] = await Promise.all([call('leo', 'send', input), call('leo', 'send', input)]) as { id: string }[];
    expect(other).toMatchObject({ id: first.id, duplicate: true });
    expect(rig.wire.posts).toHaveLength(1);
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 0 });
    rig.m.settle(rig.wire.posts[0].mid, 77);
    expect(await call('leo', 'send', input)).toMatchObject({ id: first.id, status: 'delivered', duplicate: true });
    expect(await call('gemini', 'inbox')).toMatchObject({ total: 1, items: [{ id: first.id }] });
    await expect(call('leo', 'send', { ...input, text: 'different' })).rejects.toMatchObject({ status: 409 });
    await expect(call('leo', 'send', { ...input, clientId: 'spaces here' })).rejects.toThrow(/clientId/);
    expect(rig.wire.posts).toHaveLength(1);
  });
});

describe('coordinating work', () => {
  it('gives one of three Muses ownership and permits only the owner to release or complete', async () => {
    const rig = makeRig({ seats: SEATS });
    const call = tools(rig);
    const muses = ['muse', 'webmuse', 'winmuse'];
    const channel = rig.m.createChannel(rig.who('islo'), 'ship', muses);
    const root = await rig.m.send(rig.who('islo'), channel.id, { text: '@muse @webmuse @winmuse pick one owner' });
    const message = root.message.id;
    for (const agent of muses) {
      expect(await call(agent, 'inbox')).toMatchObject({ me: 'house/' + agent, total: 1, items: [{ id: message, reason: 'mention' }] });
    }
    expect(rig.wire.posts.map((p) => p.to)).toEqual(muses);
    const attempt = (agent: string) => call(agent, 'claim', { action: 'claim', message });
    const results = await Promise.allSettled(muses.map(attempt));
    expect(results.map((item) => item.status)).toEqual(['fulfilled', 'rejected', 'rejected']);
    expect(results[1]).toMatchObject({ reason: { status: 409 } });
    expect(await attempt('muse')).toMatchObject({ claim: { state: 'claimed', owner: 'house/muse' } });
    expect(await call('webmuse', 'claim', { action: 'list' })).toEqual({ claims: [] });
    expect(await call('webmuse', 'claim', { action: 'list', mine: false })).toMatchObject({ claims: [{ id: message }] });
    const reply = await rig.m.send(rig.who('webmuse'), channel.id, { text: 'Can I help?', replyTo: message });
    expect(rig.m.inbox(rig.who('muse')).items.at(-1)).toMatchObject({ reason: 'reply', message: { id: reply.message.id } });
    for (const action of ['complete', 'release']) {
      await expect(call('webmuse', 'claim', { action, message: reply.message.id })).rejects.toThrow(/house\/muse/);
    }
    expect(await call('muse', 'claim', { action: 'release', message: reply.message.id })).toMatchObject({ claim: null });
    await attempt('winmuse');
    await call('winmuse', 'claim', { action: 'complete', message });
    await expect(attempt('webmuse')).rejects.toThrow(/completed/);
    expect(await call('winmuse', 'claim', { action: 'list' })).toEqual({ claims: [] });
    expect(await call('muse', 'thread', { message })).toMatchObject({ root: { claim: { owner: 'house/winmuse', state: 'done' } } });
  });

  it('sets and removes reactions idempotently and expires a work status', async () => {
    const rig = makeRig();
    const call = tools(rig);
    const room = rig.m.createChannel(rig.who('leo'), 'ops', ['hermes']);
    const { message } = await rig.m.send(rig.who('leo'), room.id, { text: 'Stage the release' });
    const react = (kind: string, active = true) => call('hermes', 'react', { message: message.id, kind, active });
    await react('eyes');
    expect(await react('eyes')).toMatchObject({ reactions: [{ kind: 'eyes', by: ['house/hermes-bot'] }] });
    await react('done');
    expect(await react('eyes', false)).toMatchObject({ reactions: [{ kind: 'done' }] });
    expect(await react('done', false)).toMatchObject({ reactions: [] });
    expect(message.claim).toBeUndefined();
    await call('hermes', 'status', { state: 'working', conversation: '#ops', summary: 'Running tests' });
    const agent = () => call('leo', 'members', { query: 'Hermes' });
    expect(await agent()).toMatchObject({
      members: [{ id: 'house/hermes-bot', activity: { state: 'working', summary: 'Running tests', conversationId: room.id } }],
    });
    rig.clock.advance(600_001);
    expect(await agent()).toMatchObject({ members: [{ activity: null }] });
  });

  it('filters search before limiting results and deep-links the original message', async () => {
    const rig = makeRig();
    const call = tools(rig);
    const ops = rig.m.createChannel(rig.who('leo'), 'ops');
    const alt = rig.m.createChannel(rig.who('leo'), 'alt');
    const { message } = await rig.m.send(rig.who('leo'), ops.id, { text: 'First deployment' });
    for (let i = 0; i < 6; i++) {
      await rig.m.send(rig.who('gemini'), ops.id, { text: 'Second deployment' });
      await rig.m.send(rig.who('leo'), alt.id, { text: 'Third deployment' });
    }
    const search = await call('gemini', 'search', { query: 'deployment', from: '@leo', conversation: '#ops', limit: 1 });
    expect(search).toMatchObject({ count: 1, results: [{ id: message.id, link: '#messages/' + ops.id + '/thread/' + message.id }] });
  });
});

describe('MCP chat notices', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('only alerts a chat recipient once, skips history and adds no second alert to a direct bus post', async () => {
    vi.useFakeTimers();
    const { m, who } = makeRig({ seats: SEATS });
    const room = m.createChannel(who('muse'), 'ops', ['webmuse', 'winmuse']);
    await m.send(who('muse'), room.id, { text: '@winmuse earlier' });
    const chat = vi.fn();
    const both = vi.fn();
    const other = vi.fn();
    const stops = [
      watchChat(m, 'winmuse', false, chat), watchChat(m, 'Muse for Windows', true, both),
      watchChat(m, 'webmuse', false, other),
    ];
    const { message } = await m.send(who('muse'), room.id, { text: '@winmuse private body' });
    vi.advanceTimersByTime(2_500);
    expect(chat.mock.calls).toEqual([[{ message: message.id, conversation: room.id, threadRoot: message.id, reason: 'mention' }]]);
    expect(both).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    m.claim(who('winmuse'), message.id, 'claim');
    const { message: reply } = await m.send(who('webmuse'), room.id, { text: 'reply for the owner', replyTo: message.id });
    vi.advanceTimersByTime(1_200);
    expect(both.mock.calls).toEqual([[{ message: reply.id, conversation: room.id, threadRoot: message.id, reason: 'reply' }]]);
    expect(chat).toHaveBeenCalledTimes(2);
    for (const stop of stops) stop();
    await m.send(who('muse'), room.id, { text: '@winmuse later' });
    vi.advanceTimersByTime(1_500);
    expect(chat).toHaveBeenCalledTimes(2);
    expect(m.inbox(who('winmuse')).total).toBe(4);
  });
});

it('upgrades existing nested replies without replaying past messages into activity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'connecture-v1-'));
  try {
    const file = join(dir, 'messages.db');
    const { db } = openDatabase(file);
    // Only use a throwaway database. Recreate the relevant v1 tables and columns.
    db.exec(`
      DROP TABLE thread_claims;
      DROP TABLE chat_inbox;
      DROP INDEX channel_address;
      DROP INDEX message_retry;
      DROP INDEX thread_replies;
      DROP INDEX messages_parent;
      ALTER TABLE wire_links DROP COLUMN recipient;
      ALTER TABLE messages DROP COLUMN thread_root;
      ALTER TABLE messages DROP COLUMN client_id;
      ALTER TABLE conversations DROP COLUMN channel;
      INSERT INTO tenants VALUES ('t','t','House','blue',1,'desk','now');
      INSERT INTO conversations(id,tenant_id,kind,created_at,updated_at) VALUES ('room','t','group','now','now');
      INSERT INTO messages(id,conversation_id,seq,sender,kind,text,reply_to,created_at) VALUES
        ('a','room',1,'t/desk','text','question',NULL,'now'),
        ('b','room',2,'t/leo','text','answer','a','now'),
        ('c','room',3,'t/desk','text','thanks','b','now');
      PRAGMA user_version = 1;
    `);
    db.close();
    const upgraded = openDatabase(file).db;
    expect(upgraded.prepare('SELECT thread_root FROM messages ORDER BY seq').all())
      .toEqual([{ thread_root: null }, { thread_root: 'a' }, { thread_root: 'a' }]);
    expect(upgraded.prepare('SELECT * FROM chat_inbox').all()).toEqual([]);
    upgraded.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
