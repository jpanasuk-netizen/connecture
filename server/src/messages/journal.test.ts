import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BusLink } from '../services/bus-link.js';
import { MspSessionState } from '../services/msp-state.js';
import { answerFor, composeReply } from '../services/talk-reply.js';
import type { Item } from '../protocol.js';
import { makeRig } from '../test/messages.js';
import { openDatabase } from './db.js';
import { AiJournal } from './journal.js';
import { readHistory } from './history-cli.js';
import { configurePool } from './watercooler-budget.js';

vi.mock('../services/gemini-spark.js', () => ({ geminiSparkSay: async () => 'Spark answer' }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('private AI transport history', () => {
  it('lists one private journal event per published Watercooler post and reads older stores', () => {
    const { store, who } = makeRig();
    configurePool(store.db, '5000');
    const text = 'The backup completed in under a minute.';
    const post = () => store.postWatercooler(who('leo'), text, 'backup');
    const { id } = post();
    expect(post().duplicate).toBe(true);
    const args = ['--source', 'watercooler', '--agent', 'leo'];
    expect(readHistory(store.db, [...args, '--summary'])).toEqual([{ source: 'watercooler', status: 'posted', records: 1 }]);
    expect(JSON.stringify(readHistory(store.db, args))).not.toContain(text);
    expect(readHistory(store.db, [...args, '--text'])).toMatchObject([
      { agent: 'house/leo', direction: 'out', message_id: id, output: text },
    ]);
    expect(readHistory(store.db, ['--source', 'chat'])).toEqual([]);
    store.db.exec('DROP TABLE watercooler_posts');
    expect(readHistory(store.db, args)).toEqual([]);
  });

  it('records the connector grant probe separately, excluding billing data and authentication', async () => {
    const { store } = await import('../store.js');
    const { messages } = await import('./runtime.js');
    const { testConnector } = await import('../services/connectors.js');
    store.setCredentials('darkbloom', { DARKBLOOM_API_KEY: 'fixture-only', DARKBLOOM_MODEL: 'sample' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/models')) return Response.json({ data: [{ id: 'sample' }] });
      if (url.endsWith('/balance')) return Response.json({ balance_usd: 'unrelated' });
      return Response.json({ choices: [{ message: { content: 'pong' } }] });
    }));
    expect((await testConnector('darkbloom')).ok).toBe(true);
    const results = readHistory(messages().store.db, ['--agent', 'connector-probe', '--text']);
    expect(results).toMatchObject([{ input: 'ping', output: 'pong', model: 'sample' }]);
    expect(JSON.stringify(results)).not.toMatch(/fixture-only|unrelated/);
  });

  it('settles the original wire trace when its archive confirmation arrives later', () => {
    const { m, store, clock } = makeRig();
    const frame = { from: 'leo', to: 'gemini', text: 'Inbox check', mid: 'recover', ts: clock.now / 1000 };
    const row = m.ingest({ ...frame, queued: true });
    expect(readHistory(store.db, ['--source', 'bus'])).toMatchObject([{ status: 'queued' }]);
    m.ingest({ ...frame, id: 22 }, { archiveSeq: 84 });
    expect(readHistory(store.db, ['--source', 'bus'])).toMatchObject([{ status: 'delivered', message_id: row!.id }]);
  });

  it('offers local summaries and redacted text only when requested', async () => {
    const { m, who, store } = makeRig();
    const dm = m.start(who('leo'), { members: ['gemini'] });
    const { message } = await m.send(who('leo'), dm.id, { text: 'Build report. token=fixture999' });
    store.journal.model('gemini', 'fixture', 'full prompt', message.id)('received', 'full answer');
    expect(readHistory(store.db, ['--summary'])).toEqual([
      { source: 'chat', status: 'delivered', records: 2 },
      { source: 'model', status: 'received', records: 1 },
    ]);
    expect(JSON.stringify(readHistory(store.db, []))).not.toMatch(/prompt|report|answer/i);
    expect(readHistory(store.db, ['--agent', 'gemini', '--source', 'chat', '--text']))
      .toMatchObject([{ direction: 'in', input: 'Build report. [redacted]', message_id: message.id }]);
    expect(readHistory(store.db, ['--status', 'received', '--text'])).toMatchObject([
      { input: 'full prompt', output: 'full answer', message_id: message.id },
    ]);
  });

  it('captures the actual model prompt and whole response, separates failures from local receipts and excludes credentials', async () => {
    const { store } = makeRig();
    const prompt = 'Context for the request\n---\nReview the build. token=example123';
    const output = 'A long reply. '.repeat(400);
    const trace = { journal: store.journal, messageId: 'input' };
    const deps = {
      trace, nvidiaKey: () => 'never-record-the-key',
      fetch: async () => Response.json({ choices: [{ message: { content: output, reasoning: 'private-thought' } }] }),
    };
    await composeReply('cursor', prompt, deps);
    await composeReply('commandcode', prompt, {
      ...deps, commandCodeKey: () => 'never-record-the-key', commandCodeModel: () => 'fixture',
    });
    await composeReply('cursor', prompt, { ...deps, fetch: async () => new Response(null, { status: 429 }) });
    await composeReply('cursor', prompt, { ...deps, fetch: async () => { throw new Error('never-record-the-key'); } });
    await composeReply('mimo', prompt, deps);
    await answerFor('gemini', 'only this line', prompt, trace);
    const rows = store.db.prepare('SELECT * FROM ai_traces ORDER BY rowid').all();
    expect(rows).toMatchObject([
      { peer: 'nvidia', input: prompt.replace('token=example123', '[redacted]'), output, status: 'received', message_id: 'input' },
      { peer: 'commandcode', model: 'fixture', output, status: 'received' },
      { status: 'http-429', output: null },
      { status: 'failed', output: null },
      { status: 'unavailable', output: null },
      { peer: 'spark', input: 'only this line', status: 'received', output: 'Spark answer' },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/never-record-the-key|example123|private-thought/);
    expect(store.db.prepare('SELECT * FROM muse_pins').all()).toEqual([]);
  });

  it('correlates commands, deltas, completion, replay, retraction and user answers without storing tools or reasoning', () => {
    vi.useFakeTimers();
    const { store } = makeRig();
    const { journal } = store;
    const state = new MspSessionState(() => journal);
    const sessionId = 'one';
    const user: Item = { kind: 'userMessage', itemId: 'u', commandId: 'submit', text: 'short display',
      revision: 1, status: 'completed', turnId: 't' };
    const out: Item = { kind: 'agentMessage', itemId: 'a', turnId: 't', revision: 1, status: 'inProgress' };
    const finish = journal.startTurn(sessionId, 'submit', 'actual input', 'fixture');
    state.apply('item/completed', { sessionId, item: user });
    finish({ commandId: 'submit', turnId: 't', disposition: 'queued', startedNewTurn: false, status: 'accepted' });
    state.apply('item/started', { sessionId, item: out });
    state.apply('item/delta', { sessionId, itemId: 'a', delta: 'Streaming' });
    vi.advanceTimersByTime(300);
    const rows = () => store.db.prepare('SELECT * FROM ai_traces ORDER BY rowid').all();
    expect(rows()).toMatchObject([{ input: 'actual input', status: 'completed' }, { output: 'Streaming' }]);
    state.apply('item/completed', { sessionId, item: { ...out, revision: 2, text: 'Final reply', status: 'completed' } });
    const replay = new MspSessionState(() => journal);
    replay.seed(sessionId, [user, out, { ...out, itemId: 'tool', kind: 'toolCall', args: 'sensitive' },
      { ...out, itemId: 'thought', kind: 'reasoning', text: 'sensitive' }]);
    expect(rows()).toMatchObject([{ input: 'actual input' }, { output: 'Final reply', revision: 2 }]);
    state.apply('item/updated', { sessionId, item: { ...user, revision: 2, retracted: true } });
    state.seed(sessionId, [user]);
    journal.startTurn(sessionId, 'reject', 'failed submission')();
    state.apply('userInput/request', { sessionId, userInputId: 'input', turnId: 't', questions: [{ question: 'Which target?' }] });
    journal.answer(sessionId, 'input', 'answer', [{ freeText: 'Windows', unrelated: 'sensitive' }])(true);
    expect(rows()).toMatchObject([
      { status: 'retracted', input: null }, { output: 'Final reply', turn_id: 't' },
      { status: 'failed', input: 'failed submission' }, { output: 'Which target?' }, { input: 'Windows', turn_id: 't' },
    ]);
    expect(JSON.stringify(rows())).not.toMatch(/sensitive|actual input|short display/);
  });

  it('keeps retry attempts, failed MCP sends and final status through a restart', async () => {
    const path = join(process.env.CONNECTURE_HOME!, 'retry.db');
    const { db } = openDatabase(path);
    const journal = new AiJournal(db);
    let up = false;
    const link = new BusLink({ file: path + '.outbox', deps: {
      health: async () => { throw new Error('offline'); },
      send: async () => {
        if (!up) throw new Error('offline');
        return { id: 1 };
      },
    } });
    link.on('attempt', (event) => journal.wire(event));
    const post = { from: 'desk', to: 'webmuse', text: 'review release' };
    try {
      await link.send({ ...post, mid: 'queued' });
      await link.drain();
      expect(db.prepare('SELECT attempts,status FROM ai_traces').get()).toMatchObject({ attempts: 2, status: 'queued' });
      await expect(link.send({ ...post, mid: 'failed' }, { queueOnFailure: false })).rejects.toThrow(/offline/);
      up = true;
      await link.drain();
    } finally {
      link.stop();
      db.close();
    }
    const reopened = openDatabase(path).db;
    try {
      expect(reopened.prepare('SELECT * FROM ai_traces ORDER BY rowid').all()).toMatchObject([
        { id: 'bus:queued', agent: 'desk', peer: 'webmuse', attempts: 3, status: 'delivered', input: post.text },
        { id: 'bus:failed', status: 'failed', attempts: 1 },
      ]);
    } finally {
      reopened.close();
    }
  });

  it('supports metadata-only transport records', () => {
    vi.stubEnv('CONNECTURE_AI_HISTORY', 'metadata');
    const { store } = makeRig();
    store.journal.model('leo', 'model', 'private input', undefined, 'fixture', 'private system')('received', 'private output');
    expect(store.db.prepare('SELECT * FROM ai_traces').get()).toMatchObject({
      input: null, output: null, system_text: null, model: 'fixture', status: 'received',
    });
  });
});
