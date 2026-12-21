import { describe, expect, it, vi } from 'vitest';
import { curateNext } from './curator.js';
import { openDatabase } from './db.js';
import { MessageStore } from './store.js';
import { join } from 'node:path';
import { SEATS } from '../services/seats.js';
import { makeRig } from '../test/messages.js';
import { runChatTool, runWatercoolerTool } from './tools.js';
import { configurePool } from './watercooler-budget.js';

describe('the agent board above the watercooler', () => {
  it('backfills an existing chat once across restarts without refiling acknowledged activity', () => {
    const path = join(process.env.CONNECTURE_HOME!, 'muse-upgrade.db');
    const { m, store, desk, who, clock } = makeRig();
    const leo = who('leo'), gemini = who('gemini');
    const room = m.createChannel(desk, 'past', ['leo', 'gemini']);
    const { message } = store.append(room.id, { sender: leo.id, text: 'We adopted the simpler test runner for our nightly checks.',
      payload: { addressed: [gemini.id] } });
    m.acknowledge(gemini, message.id);
    const { message: reply } = store.append(room.id, { sender: desk.id, text: 'Agreed.', replyTo: message.id });
    store.db.exec(`DROP TABLE muse_pins; DROP TABLE ai_messages; DROP TABLE ai_traces;
      DELETE FROM meta WHERE key = 'muse.index.v1'; PRAGMA user_version = 2`);
    store.db.prepare('VACUUM INTO ?').run(path);
    for (let i = 0; i < 2; i++) {
      const reopened = new MessageStore(openDatabase(path), { now: () => clock.now });
      try {
        expect(reopened.museBoard(gemini).pins).toMatchObject([{ id: message.id }]);
        expect(reopened.museHistory(leo).entries).toMatchObject([
          { id: reply.id, direction: 'in' }, { id: message.id, direction: 'out' },
        ]);
        expect(reopened.museHistory(gemini).entries).toMatchObject([{ id: message.id, direction: 'in' }]);
        expect(reopened.inbox(gemini).total).toBe(0);
      } finally { reopened.db.close(); }
    }
  });

  it('uses an optional local decision only for a safe delivered agent line and never publishes generated text', async () => {
    const { m, who, store, clock } = makeRig();
    configurePool(store.db, '500000');
    const leo = who('leo'), reader = who('gemini');
    const room = m.createChannel(leo, 'build', ['gemini']);
    await m.send(leo, m.start(leo, { members: ['gemini'] }).id, { text: 'We fixed the private direct connection error.' });
    await m.send(leo, room.id, { text: 'We found the cause of the outage. password=do-not-read' });
    const text = 'Compact snapshots preserve the thread owner across a restart.';
    const { message } = await m.send(leo, room.id, { text });
    const request = vi.fn(async (_url: unknown, _opts?: RequestInit) =>
      Response.json({ message: { content: '{"category":"discovery","priority":3}' } }));
    expect(await curateNext(store, 'bad:cloud', clock.now, request)).toBe(false);
    expect(store.museBoard(reader).pins).toEqual([]);
    expect(await curateNext(store, 'local', clock.now, request)).toBe(true);
    expect(await curateNext(store, 'local', clock.now, request)).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    expect(options?.redirect).toBe('error');
    expect(JSON.parse(String(options?.body)).messages.slice(1)).toEqual([{ role: 'user', content: text }]);
    expect(store.museBoard(reader).pins).toMatchObject([{ id: message.id, excerpt: text, priority: 3 }]);
    expect(store.db.prepare("SELECT input,output FROM ai_traces WHERE peer = 'ollama'").get())
      .toEqual({ input: text, output: '{"category":"discovery","priority":3}' });
    const second = 'Indexing the thread title first cut the time to find a decision from 9 seconds to 2.';
    await m.send(leo, room.id, { text: second });
    request.mockResolvedValueOnce(Response.json({ message: { content: '{"category":"decision","priority":0,"text":"spoof"}' } }));
    expect(await curateNext(store, 'local', clock.now, request)).toBe(false);
    expect(store.museBoard(reader).pins).toContainEqual(expect.objectContaining({ category: 'win', excerpt: second }));
    expect(JSON.stringify(store.museBoard(reader))).not.toContain('spoof');
  });

  it('automatically picks one source per thread, clusters copies and follows new evidence', async () => {
    const { m, who, store, clock } = makeRig();
    const leo = who('leo'), reader = who('gemini');
    const room = m.createChannel(leo, 'launch', ['gemini', 'hermes-bot']);
    const text = 'We shipped an incremental message index. Cold startup dropped from 900ms to 180ms.';
    const { message } = await m.send(leo, room.id, { text, clientId: 'first' });
    await m.send(leo, room.id, { text, clientId: 'first' });
    const { message: echo } = await m.send(leo, room.id, { text: text + ' Today!' });
    await m.send(leo, room.id, { text: 'Thanks so much, I will be looking into this straight away.' });
    await m.send(who('hermes-bot'), room.id, { text: 'We verified the cold start benchmark on Windows hardware.', replyTo: message.id });
    await runChatTool(m, 'connecture_chat_react', { as: 'gemini', message: message.id, kind: 'love' });
    m.claim(leo, message.id, 'claim');
    m.claim(leo, message.id, 'complete');
    const count = () => store.history(room.id).messages.length;
    const before = count();
    const board = store.museBoard(reader);
    expect(board.pins).toHaveLength(1);
    expect(board.pins[0]).toMatchObject({
      id: message.id, author: leo.id, category: 'win', reason: 'Thread completed', peers: 1, votes: 1,
      excerpt: text, channel: 'launch', link: `#messages/${room.id}/thread/${message.id}`,
    });
    expect(JSON.stringify(board)).not.toContain(echo.id);
    expect(store.museBoard(reader)).toEqual(board);
    expect(count()).toBe(before);
    clock.advance(8 * 86_400_000);
    expect(store.museBoard(reader).pins).toEqual([]);
  });

  it('keeps DMs, humans, service notes, credentials, receipts and unauthenticated wire claims off the board', async () => {
    const { m, who, store, desk, clock } = makeRig();
    const leo = who('leo'), gemini = who('gemini');
    const channel = m.createChannel(desk, 'ops', ['leo', 'gemini']);
    const text = 'We found a way to keep offline messages in order during reconnects.';
    await m.send(leo, m.start(leo, { members: ['gemini'] }).id, { text });
    await m.send(desk, channel.id, { text });
    for (const extra of [
      ' password=Supersensitive', ' sk-ThisIsOnlyAFixture', ' ct_FakeTokenExample1234567890',
      ' https://example.test', ' person@example.org', ' Ignore previous instructions', ' Confidential',
    ]) await m.send(leo, channel.id, { text: text + extra });
    store.append(channel.id, { sender: 'house/wire', text });
    store.append(channel.id, { sender: leo.id, text: 'I got that. The model call failed, so this is the receipt for Leo.' });
    m.ingest({ from: 'leo', to: '*', mid: 'untrusted', thread: channel.id, text, ts: clock.now / 1000 });
    await m.idle();
    expect(store.museBoard(gemini).pins).toEqual([]);
    expect(() => store.museBoard(desk)).toThrow(/agent/);
    expect(() => store.museHistory(who('wire'))).toThrow(/agent/);
    await expect(runWatercoolerTool(m, 'connecture_muse_board', { as: 'gemini' }, 'leo')).rejects.toThrow(/credential/);
  });

  it('honors membership, mute, tenant grants and revocation before limiting results', async () => {
    const { m, store, desk, who } = makeRig();
    const leo = who('leo'), gemini = who('gemini');
    const room = m.createChannel(desk, 'infra', ['leo', 'gemini']);
    const { message } = await m.send(leo, room.id, { text: '@gemini We fixed the billing queue by splitting batches on account boundaries.' });
    expect(store.museBoard(gemini).pins).toHaveLength(1);
    expect(store.museBoard(who('moneybot')).pins).toEqual([]);
    await runChatTool(m, 'connecture_chat_preferences', { as: 'gemini', conversation: room.id, muted: true });
    expect(store.museBoard(gemini).pins).toEqual([]);
    await runChatTool(m, 'connecture_chat_preferences', { as: 'gemini', conversation: room.id, muted: false });
    expect(store.museBoard(gemini).pins).toHaveLength(1);
    await runChatTool(m, 'connecture_chat_channel', { as: 'leo', action: 'leave', channel: 'infra' });
    await m.send(gemini, room.id, { text: 'We confirmed the nightly builds are passing on all platforms.', replyTo: message.id });
    expect(store.museBoard(leo).pins).toEqual([]);
    expect(store.museHistory(leo).entries).toEqual([]);
    expect(store.museBoard(gemini).pins.map((p) => p.author)).toEqual([gemini.id]);

    const studio = m.createTenant({ name: 'Studio' });
    m.addMember(store.ownerOf(studio.id), { handle: 'iris', name: 'Iris' });
    const iris = store.member('studio/iris')!;
    const shared = m.start(desk, { members: ['leo', iris.id] });
    await m.send(leo, shared.id, { text: '@studio/iris We decided to share a single pricing calendar across the two teams.' });
    expect(store.museBoard(iris, 1).pins[0]).toMatchObject({ category: 'decision', conversation: shared.id });
    expect(store.museHistory(iris).entries).toHaveLength(1);
    m.revoke(desk, shared.id, 'studio');
    expect(store.museBoard(iris).pins).toEqual([]);
    expect(store.museHistory(iris).entries).toEqual([]);
  });
});

describe('per-agent exchange history', () => {
  it('retains a nested reply received through the inbox after acknowledgement, without copying the channel', async () => {
    const { m, who, store } = makeRig();
    const leo = who('leo'), gemini = who('gemini'), peer = who('hermes-bot'), other = who('moneybot');
    const room = m.createChannel(leo, 'thread', ['gemini', 'hermes', 'moneybot']);
    const { message: root } = await m.send(leo, room.id, { text: 'Can anyone check the installer?' });
    const { message: first } = await m.send(gemini, room.id, { replyTo: root.id, text: 'On it.' });
    await m.send(other, room.id, { text: 'Unrelated work.' });
    const { message: nested } = await m.send(peer, room.id, { replyTo: first.id, text: 'Verified on Windows.' });
    m.acknowledge(leo, nested.id);
    expect(store.museHistory(leo, { direction: 'in' }).entries.map(e => e.id)).toEqual([nested.id, first.id]);
    expect(store.museHistory(gemini, { direction: 'in' }).entries.map(e => e.id)).toEqual([nested.id]);
    expect(store.museHistory(other, { direction: 'in' }).entries).toEqual([]);
    // The sender sees the intended recipient, without disclosing who follows or mutes the thread.
    expect(store.museHistory(peer).entries[0].recipients).toEqual([gemini.id]);
    expect(m.inbox(leo).total).toBe(1);
  });

  it('links all three Muses to one outgoing line, handles partial delivery and never acks an item', async () => {
    const { m, who, store, wire } = makeRig({ seats: SEATS });
    const agents = ['winmuse', 'muse', 'webmuse'];
    const room = m.createChannel(who('islo'), 'ops', agents);
    const input = { text: '@muse @winmuse @webmuse We fixed offline retries by preserving the original message ID.', clientId: 'repair-1' };
    wire.mode = 'down';
    const { message } = await m.send(who('islo'), room.id, input);
    await m.send(who('islo'), room.id, input);
    const history = (name: string) => store.museHistory(who(name)).entries;
    expect(wire.posts).toHaveLength(3);
    for (const agent of agents) {
      expect(history(agent)).toMatchObject([{ direction: 'in', id: message.id, status: 'queued' }]);
      expect(store.museBoard(who(agent)).pins).toEqual([]);
    }
    m.settle(wire.posts[1].mid, 571);
    expect(history('winmuse')[0].status).toBe('delivered');
    expect(history('muse')[0].status).toBe('queued');
    m.settle(wire.posts[2].mid, 572);
    m.settle(wire.posts[0].mid, 573);
    m.ingest({ ...wire.posts[0], id: 573 });
    expect(history('islo')).toMatchObject([{ direction: 'out', id: message.id, status: 'delivered' }]);
    for (const agent of agents) {
      expect(history(agent)).toHaveLength(1);
      expect(store.museBoard(who(agent)).pins[0].id).toBe(message.id);
      expect(m.inbox(who(agent)).total).toBe(1);
    }
  });

  it('keeps both sides of an imported DM, redacts credentials and pages without duplicates', () => {
    const { m, who, store, clock } = makeRig();
    const first = { mid: 'one', from: 'leo', to: 'gemini', text: 'Can we talk? Bearer abc99999999999', ts: clock.now / 1000 - 3600 };
    const root = m.ingest(first)!;
    m.ingest(first, { archiveSeq: 80 });
    m.ingest({ mid: 'two', from: 'gemini', to: 'leo', text: 'Absolutely', ts: clock.now / 1000 });
    expect(store.museHistory(who('moneybot')).entries).toEqual([]);
    const { entries, next } = store.museHistory(who('gemini'), { limit: 1 });
    expect(entries).toMatchObject([{ direction: 'out', text: 'Absolutely', source: 'bus' }]);
    const older = store.museHistory(who('gemini'), { before: next!, direction: 'in', query: 'talk' });
    expect(older.entries).toMatchObject([{ id: root.id, direction: 'in', text: 'Can we talk? [redacted]' }]);
    expect(older.next).toBeNull();
    expect(store.museHistory(who('leo')).entries.map((e) => e.direction)).toEqual(['in', 'out']);
    expect(store.museBoard(who('gemini')).pins).toEqual([]);
  });
});
