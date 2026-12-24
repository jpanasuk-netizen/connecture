import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../messages/db.js';
import { Missions, type Worker } from './missions.js';
import { matchingReply, missionWorker } from './mission-worker.js';
import { busLink } from './bus-link.js';
import * as wire from './aibus.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
const database = () => openDatabase(':memory:').db;
describe('Mission Control', () => {
  it('hands a draft to a reviewer, asks for approval and survives a restart', async () => {
    const db = database();
    const worker = vi.fn<Worker>(async (agent) => ({ text: agent + ' draft', tokens: 17, cost: 0.02 }));
    const engine = new Missions(db, worker);
    engine.state.memory = 'team decision';
    engine.budget('one', 5, 50);
    const m = engine.start('goal', ['one', 'two'], true);
    expect(() => engine.decide(m.id, 'approve')).toThrow();
    await vi.waitFor(() => expect(m.state).toBe('review'));
    expect(worker.mock.calls[1][1]).toContain('one draft');
    expect(worker.mock.calls[1][1]).toContain('team decision');
    engine.decide(m.id, 'approve');
    const reloaded = new Missions(db, worker);
    expect(reloaded.state.missions[0].state).toBe('approved');
    expect(reloaded.state.stats.one).toMatchObject({ calls: 1, tokens: 17, reserved: 2, unpriced: 0 });
    expect(worker).toHaveBeenCalledTimes(2);
  });
  it('never silently sends team notes and bounds retries at the failed step', async () => {
    const worker = vi.fn<Worker>(async (a) => {
      if (a === 'two') throw Error('secret');
      return { text: 'draft' };
    });
    const engine = new Missions(database(), worker);
    engine.state.memory = 'private';
    const m = engine.start('plan', ['one', 'two'], false);
    await vi.waitFor(() => expect(m.state).toBe('failed'));
    expect(m.error).not.toContain('secret');
    expect(worker.mock.calls[0][1]).not.toContain('private');
    engine.decide(m.id, 'retry');
    await vi.waitFor(() => expect(m.state).toBe('failed'));
    expect(worker.mock.calls.map((c) => c[0])).toEqual(['one', 'two', 'two']);
    expect(() => engine.decide(m.id, 'retry')).toThrow();
  });
  it('reserves before dispatch and stops at the cap', async () => {
    const engine = new Missions(database(), async () => ({ text: 'test' }));
    engine.budget('one', 6, 10);
    await engine.call('one', '', true);
    await expect(engine.call('one', '', true)).rejects.toThrow(/budget/);
    engine.state.limit = 1;
    await engine.call('two', '', true);
    await expect(engine.call('two', '', true)).rejects.toThrow(/budget/);
  });
  it('does not replay interrupted work or continue after cancellation', async () => {
    const db = database(),
      worker = vi.fn<Worker>(async () => ({ text: 'one' }));
    const engine = new Missions(db, worker);
    const m = engine.start('plan', ['one', 'two'], false);
    expect(new Missions(db, worker).state.missions[0].state).toBe('failed');
    engine.decide(m.id, 'cancel');
    await new Promise((resolve) => setImmediate(resolve));
    expect(worker).toHaveBeenCalledTimes(1);
    expect(m.state).toBe('cancelled');
  });
  it('separates Muse seats and ignores wrong threads, recipients and reply ids', () => {
    const reply = { from: 'Muse CLI', to: 'desk', text: 'ok', replyTo: 4, thread: 'a' };
    expect(
      matchingReply(
        [
          { ...reply, from: 'Muse Windows' },
          { ...reply, replyTo: 5 },
          { ...reply, thread: 'b' },
          { ...reply, to: '*' },
          reply,
        ],
        'muse',
        4,
        'a',
      ),
    ).toBe(reply);
  });
  it('checks a full Command Code challenge with a session id and bus readback', async () => {
    vi.stubEnv('COMMANDCODE_API_KEY', 'fake');
    vi.stubEnv('COMMANDCODE_MODEL', 'model');
    const rows: wire.BusMessage[] = [];
    vi.spyOn(busLink, 'send').mockImplementation(async (post) => {
      const id = rows.push({ ...post });
      return { delivered: true, queued: false, id, mid: 'mid', message: { ...post, id } };
    });
    vi.spyOn(wire, 'busRead').mockResolvedValue(rows);
    const fetcher = vi.fn(async (_url: string, opts: RequestInit) => {
      const text = JSON.parse(String(opts.body)).messages[0].content.split(': ')[1];
      return Response.json({ choices: [{ message: { content: text } }], usage: { total_tokens: 9 } });
    });
    vi.stubGlobal('fetch', fetcher);
    expect((await missionWorker('commandcode', '', true)).tokens).toBe(9);
    expect(new Headers(fetcher.mock.calls[0][1].headers).get('CommandCode-Session-Id')).toBe(rows[0].thread);
    expect(rows[1].replyTo).toBe(1);
  });
  it('fails closed on a missing Command Code configuration', async () => {
    vi.stubEnv('COMMANDCODE_API_KEY', '');
    await expect(missionWorker('commandcode', '', true)).rejects.toThrow(/COMMANDCODE_API_KEY/);
  });
});
