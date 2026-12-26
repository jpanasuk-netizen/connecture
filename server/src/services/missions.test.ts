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

it('accepts a reply on the unique work thread and rejects ACKs, unrelated prompts and conflicting ids', () => {
  const base = { from: 'openai', to: 'desk', thread: 'unique', text: 'Tuesday work' };
  expect(
    matchingReply(
      [
        { ...base, thread: 'time-zone' },
        { ...base, replyTo: 7 },
        { ...base, text: 'Automated receipt' },
        base,
      ],
      'openai',
      4,
      'unique',
      true,
    ),
  ).toBe(base);
  expect(matchingReply([base], 'openai', 4, 'unique')).toBeUndefined();
});

import * as grokWindow from './grok-file.js';
import { delivery } from './delivery.js';
it('uses the same Grok chat and unique request ID for send and read without posting a duplicate on the bus', async () => {
  vi.useFakeTimers();
  try {
    vi.spyOn(grokWindow, 'grokDesktopAvailable').mockReturnValue(true);
    vi.spyOn(delivery, 'get').mockReturnValue(null);
    const window = vi
      .spyOn(grokWindow, 'reportWindow')
      .mockResolvedValueOnce('FILED')
      .mockResolvedValueOnce('Dec 21 shipped');
    const send = vi.spyOn(busLink, 'send').mockRejectedValue(new Error('duplicate'));
    const result = missionWorker('leo', 'Work history request from Jeremy.', false, undefined, undefined, {
      valid: () => true,
      status: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(5001);
    expect((await result).text).toBe('Dec 21 shipped');
    const [bot, id, prompt] = window.mock.calls[0];
    expect(bot).toBe('Leo-Bot');
    expect(prompt).toContain('BEGIN-' + id);
    expect(window.mock.calls[1].slice(0, 3)).toEqual([bot, id, '']);
    expect(send).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('recovers a shared read failure without sending either request twice', async()=>{
 const replies:wire.BusMessage[]=[];
 const send=vi.spyOn(busLink,'send').mockImplementation(async post=>{
  const id=replies.length+1;
  replies.push({from:post.to,to:'desk',text:'Result '+id,thread:post.thread,replyTo:id});
  return {delivered:true,queued:false,id,mid:'mid-'+id,message:{...post,id}};
 });
 vi.spyOn(wire,'busRead').mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(replies);
 const results=await Promise.all(['kiro','openai'].map(a=>missionWorker(a,'question',false)));
 expect(results.map(x=>x.text)).toEqual(['Result 1','Result 2']);
 expect(send).toHaveBeenCalledTimes(2);
});
it('reports bus send rejection without disclosing the server response',async()=>{
 vi.spyOn(busLink,'send').mockRejectedValue(new Error('bus answered HTTP 503: secret'));
 await expect(missionWorker('kiro','question',false)).rejects.toThrow(/^Bus send failed · HTTP 503$/);
});
