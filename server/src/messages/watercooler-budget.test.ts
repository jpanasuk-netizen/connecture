import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MspSessionState } from '../services/msp-state.js';
import { composeReply } from '../services/talk-reply.js';
import { makeRig } from '../test/messages.js';
import { curateNext } from './curator.js';
import { DATABASE_VERSION, openDatabase } from './db.js';
import { MessageStore } from './store.js';
import { runWatercoolerTool } from './tools.js';
import { configurePool, postTokens, reserveWriting, settleCuration, writingBudget } from './watercooler-budget.js';

afterEach(() => vi.unstubAllEnvs());

describe('one Watercooler allowance across agents and processes', () => {
  it('uses reported completions once across providers, with no credit for cumulative, repeated or unverified counts', async () => {
    vi.stubEnv('CONNECTURE_AI_HISTORY', 'metadata');
    const { store, clock, who } = makeRig();
    const balance = () => writingBudget(store.db, clock.now);
    expect(balance()).toMatchObject({ percent: 1, source: 'observed', limit: 0, remaining: 0 });
    const deps = {
      trace: { journal: store.journal },
      nvidiaKey: () => 'fixture', commandCodeKey: () => 'fixture', commandCodeModel: () => 'test',
      fetch: async () => Response.json({ choices: [{ message: { content: 'OK' } }], usage: { total_tokens: 49 } }),
    };
    await composeReply('cursor', 'First', deps);
    await composeReply('commandcode', 'Second', deps);
    expect(balance().limit).toBe(0);
    const usage = { sessionId: 'test', viewCursor: 'one', totalTokens: 102, cumulative: { totalTokens: 40000 } };
    const msp = new MspSessionState(() => store.journal);
    msp.apply('session/tokenUsage', usage);
    new MspSessionState(() => store.journal).apply('session/tokenUsage', usage);
    for (const invalid of [-500, 100.5, '300', NaN, Infinity, undefined]) {
      msp.apply('session/tokenUsage', { ...usage, viewCursor: 'bad', totalTokens: invalid });
    }
    store.journal.model('board-muse', 'ollama', 'curate')('received', 'ok', 5000);
    store.journal.model('leo', 'nvidia', 'fail')('failed', undefined, 5000);
    expect(balance()).toMatchObject({ limit: 2, used: 0, remaining: 2 });
    store.postWatercooler(who('gemini'), 'Hello', 'once');
    expect(balance()).toMatchObject({ limit: 2, used: 1, remaining: 1 });
    clock.advance(86_400_000);
    msp.apply('session/tokenUsage', usage);
    expect(balance()).toMatchObject({ limit: 0, used: 0, remaining: 0 });
  });

  it('upgrades a v3 database and charges only once across HTTP, stdio, retries and restarts', () => {
    const { store, who, clock } = makeRig();
    const file = join(process.env.CONNECTURE_HOME!, 'allowance.db');
    store.db.exec('DROP TABLE watercooler_posts; DROP TABLE watercooler_usage; PRAGMA user_version = 3;');
    store.db.prepare('VACUUM INTO ?').run(file);
    const open = () => new MessageStore(openDatabase(file), { now: () => clock.now });
    const http = open(), stdio = open();
    try {
      expect(http.db.prepare('PRAGMA user_version').get()).toEqual({ user_version: DATABASE_VERSION });
      configurePool(http.db, '299');
      const leo = who('leo'), gemini = who('gemini');
      const one = http.postWatercooler(leo, 'Ready', 'first');
      expect(stdio.postWatercooler(gemini, 'Done', 'first')).toMatchObject({ author: gemini.id, duplicate: false });
      expect(writingBudget(http.db, clock.now)).toMatchObject({ source: 'configured', used: 2, limit: 2, remaining: 0 });
      expect(() => stdio.postWatercooler(leo, 'Extra', 'second')).toThrow(/1%/);
      expect(() => stdio.postWatercooler(leo, 'Changed', 'first')).toThrow(/different/);
      expect(stdio.postWatercooler(leo, 'Ready', 'first')).toEqual({ ...one, duplicate: true });
      expect(http.museBoard(leo).posts).toHaveLength(2);
    } finally { http.db.close(); stdio.db.close(); }
    const next = open();
    try {
      expect(writingBudget(next.db, clock.now).remaining).toBe(0);
      clock.advance(86_400_000);
      expect(writingBudget(next.db, clock.now)).toMatchObject({ used: 0, remaining: 2 });
      expect(next.postWatercooler(who('leo'), 'Ready', 'first').duplicate).toBe(true);
      expect(writingBudget(next.db, clock.now).remaining).toBe(2);
    } finally { next.db.close(); }
  });

  it('counts actual published text locally and rolls back charges if saving fails', async () => {
    const { store, clock, who, m } = makeRig();
    const body = 'Deployment complete 🎉';
    const cost = postTokens(body);
    expect(cost).toBeGreaterThan(1);
    configurePool(store.db, String(cost * 100 - 1));
    const post = () => store.postWatercooler(who('hermes-bot'), body, 'retry');
    expect(() => post()).toThrow(/1%/);
    configurePool(store.db, String(cost * 100));
    const call = (extra: object) => runWatercoolerTool(m, 'connecture_watercooler_post', { text: body, clientId: 'retry', ...extra }, 'leo');
    for (const extra of [{ as: 'gemini' }, { agent: 'leo' }, { tokens: 0 }, { text: 'password=fixture' },
      { text: 'Automated receipt from bot' }, { text: 'a\u0000b' }, { text: '\uddee' },
      { clientId: '' }, { text: ' ' }, { text: 'z'.repeat(321) }]) await expect(call(extra)).rejects.toThrow();
    expect(() => store.postWatercooler(who('wire'), body, 'x')).toThrow(/agent/);
    store.db.exec("CREATE TRIGGER fail BEFORE INSERT ON watercooler_posts BEGIN SELECT raise(ABORT, 'failed'); END;");
    expect(post).toThrow(/failed/);
    expect(writingBudget(store.db, clock.now).used).toBe(0);
    store.db.exec('DROP TRIGGER fail');
    post();
    expect(writingBudget(store.db, clock.now)).toMatchObject({ used: cost, remaining: 0 });
    expect(store.museBoard(who('gemini')).posts).toMatchObject([{ author: 'house/hermes-bot', text: body }]);
    clock.advance(8 * 86_400_000);
    expect(store.museBoard(who('gemini')).posts).toEqual([]);
  });

  it('reserves the full local model call before dispatch, then refunds only unused tokens', async () => {
    const { m, store, who, clock } = makeRig();
    const leo = who('leo'), reader = who('gemini');
    const room = m.createChannel(leo, 'ops', ['gemini']);
    await m.send(leo, room.id, { text: 'We fixed the restart issue by persisting the message cursor.' });
    const balance = () => writingBudget(store.db, clock.now);
    const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const { num_ctx, num_predict } = JSON.parse(String(init?.body)).options;
      expect(balance().used).toBe(num_ctx + num_predict);
      expect(() => store.postWatercooler(reader, 'Hello', 'racing')).toThrow(/1%/);
      return Response.json({ prompt_eval_count: 300, eval_count: 15, message: { content: '{"category":"win","priority":2}' } });
    });
    const curate = () => curateNext(store, 'local', clock.now, request);
    configurePool(store.db, '211199');
    expect(await curate()).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(store.museBoard(reader).pins).toHaveLength(1);
    configurePool(store.db, '211200');
    expect(await curate()).toBe(true);
    expect(balance()).toMatchObject({ limit: 2112, used: 315, remaining: 1797 });
    expect(await curate()).toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
    store.postWatercooler(reader, 'Hello', 'racing');
    expect(balance().used).toBe(316);
  });

  it('keeps reservations on incomplete receipts and counts excess usage reported by a local runner', () => {
    const { store, clock } = makeRig();
    configurePool(store.db, '10000');
    const balance = () => writingBudget(store.db, clock.now);
    expect(reserveWriting(store.db, 'test', 'curation', 80, clock.now)).toBe(true);
    for (const invalid of [undefined, 0, -1, 0.5, Infinity, '4', Number.MAX_SAFE_INTEGER]) {
      settleCuration(store.db, 'test', 1, invalid);
      expect(balance().remaining).toBe(20);
    }
    settleCuration(store.db, 'test', 90, 12);
    expect(balance()).toMatchObject({ used: 102, limit: 100, remaining: 0 });
  });

  it('keeps an uncertain model charge and fails closed on bad configuration without stopping chat', async () => {
    const { m, store, who, clock } = makeRig();
    const room = m.createChannel(who('leo'), 'updates', ['gemini']);
    await m.send(who('leo'), room.id, { text: 'We fixed a crash on Windows by replacing the temporary file.' });
    configurePool(store.db, '211200');
    expect(await curateNext(store, 'local', clock.now, async () => { throw new Error('timeout'); })).toBe(false);
    expect(writingBudget(store.db, clock.now)).toMatchObject({ used: 2112, remaining: 0 });
    store.journal.model('gemini', 'nvidia', 'input')('received', 'output', 500000);
    expect(writingBudget(store.db, clock.now).remaining).toBe(0);
    configurePool(store.db, '100k');
    expect(writingBudget(store.db, clock.now)).toMatchObject({ source: 'invalid', remaining: 0 });
    expect((await m.send(who('gemini'), room.id, { text: 'Chat is still here.' })).message.status).toBe('delivered');
    expect(store.museBoard(who('gemini')).pins).toHaveLength(1);
  });
});
