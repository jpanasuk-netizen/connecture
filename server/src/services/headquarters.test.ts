import express from 'express';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, it, expect, vi } from 'vitest';
import { openDatabase } from '../messages/db.js';
import { Missions, type Worker } from './missions.js';
import { headquarters, similar } from './headquarters.js';
import * as fleet from './fleet.js';
import { missionRouter } from '../routes/missions.js';
import { stayple } from './stayple.js';
import * as oracle from './oracle.js';

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const f of cleanup.splice(0)) f();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
function rig() {
  const db = openDatabase(':memory:').db;
  const worker = vi.fn<Worker>(async (a) => ({ text: 'Evidence by ' + a }));
  const e = new Missions(db, worker);
  const root = mkdtempSync(join(tmpdir(), 'desktop-hq-'));
  vi.stubEnv('CONNECTURE_ORACLE_ROOT', root);
  const dir = join(root, '00-Shared/BRAIN');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'BRAIN.md'), 'House index');
  cleanup.push(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const hq = headquarters(db, e, () => [], vi.fn());
  return { db, e, worker, hq, dir };
}
async function api(router: express.Router) {
  const app = express();
  app.use(express.json(), router);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error();
  const base = 'http://127.0.0.1:' + addr.port;
  async function post(action: string, values: object = {}, status = 200) {
    const res = await fetch(base + '/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...values }),
    });
    const data = (await res.json()) as { result: unknown };
    expect(res.status, JSON.stringify(data)).toBe(status);
    return data.result;
  }
  return { base, post };
}
it('keeps HQ behind local mission headers', async () => {
  const { db } = rig();
  const { base } = await api(missionRouter(db, new Set()));
  expect((await fetch(base + '/hq')).status).toBe(403);
  expect((await fetch(base + '/hq/feed')).status).toBe(403);
  const feed = await fetch(base + '/hq/feed', { headers: { 'x-connecture-control': '1' } });
  expect(await feed.json()).toEqual({ posts: [], org: expect.any(Array), social: [] });
  expect(
    (await fetch(base + '/hq', { headers: { 'x-connecture-control': '1', origin: 'https://example.org' } }))
      .status,
  ).toBe(403);
  expect((await fetch(base + '/hq', { headers: { 'x-connecture-control': '1' } })).status).toBe(200);
});
it('isolates pending lessons and writes only one new approved note', async () => {
  const { e, hq, dir } = rig();
  const { post } = await api(hq.router);
  const m = e.start('Review test evidence', ['one', 'two'], false);
  await vi.waitFor(() => expect(m.state).toBe('review'));
  await post('rate', { id: m.id, accuracy: 4, evidence: 3, proof: 'test receipt' });
  await post('learn', { id: m.id });
  expect(readdirSync(dir)).toEqual(['BRAIN.md']);
  const id = e.hq.reviews[0].id;
  await post('accept', { id });
  await post('accept', { id }, 400);
  expect(readFileSync(join(dir, 'BRAIN.md'), 'utf8')).toBe('House index');
  expect(readdirSync(dir)).toHaveLength(2);
  expect(await post('find', { query: 'test evidence' })).toHaveLength(1);
});
it('indexes local text, guards duplicate work, validates revenue and persists projects', async () => {
  const { db, e, worker, hq } = rig();
  const { base, post } = await api(hq.router);
  await post('project', { title: 'Alpha', notes: 'Ship with receipts' });
  const project = e.hq.projects[0].id;
  const upload = () =>
    fetch(base + '/document?project=' + project + '&title=notes.txt', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: 'Some local project notes',
    });
  expect((await upload()).status).toBe(200);
  expect((await upload()).status).toBe(400);
  expect(await post('find', { query: 'local project' })).toHaveLength(1);
  const m = e.start('Finish alpha', ['one', 'two'], false, false, undefined, project);
  expect(() => e.start('Finish ALPHA!', ['one', 'two'], false)).toThrow(/already running/);
  await vi.waitFor(() => expect(m.state).toBe('review'));
  const payment = { id: m.id, cents: 500, receipt: 'invoice A' };
  await post('revenue', payment, 400);
  e.decide(m.id, 'approve');
  await post('revenue', payment);
  await post('revenue', payment, 400);
  const restored = new Missions(db, worker);
  expect(restored.hq.revenue).toHaveLength(1);
  expect(restored.hq.projects[0].id).toBe(project);
  expect(similar('find new projects in solar', 'find new projects in solar!')).toBe(true);
});
it('serializes GPU work and prioritizes interactive calls over benchmarks', async () => {
  const { e, worker } = rig();
  let release!: () => void;
  worker.mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = () => r({ text: 'first' });
      }),
  );
  const a = e.call('local:a', 'a', false);
  await vi.waitFor(() => expect(worker).toHaveBeenCalledTimes(1));
  const b = e.call('local:b', 'b', false, undefined, true),
    c = e.call('local:c', 'c', false);
  expect(e.queued).toBe(2);
  release();
  await Promise.all([a, b, c]);
  expect(worker.mock.calls.map((x) => x[0])).toEqual(['local:a', 'local:c', 'local:b']);
});
it('cancels queued work even after rapid resume', async () => {
  const { e, worker } = rig();
  let release!: () => void;
  worker.mockImplementationOnce(
    () =>
      new Promise((r) => {
        release = () => r({ text: 'first' });
      }),
  );
  const a = e.call('local:a', 'a', false);
  await vi.waitFor(() => expect(worker).toHaveBeenCalledTimes(1));
  const b = e.call('local:b', 'b', false);
  e.pause();
  e.hq.paused = false;
  release();
  await a;
  await expect(b).rejects.toThrow(/paused/);
  expect(worker).toHaveBeenCalledTimes(1);
});
it('defers scheduled work for games and GPU pressure, then runs once even over restart', async () => {
  const { e, db, hq, worker } = rig();
  vi.stubEnv('CONNECTURE_LOYAL', '1');
  const inspect = vi
    .spyOn(fleet, 'inspectHost')
    .mockResolvedValue({ devices: [], occupancy: null, processes: null, reason: 'busy' });
  const date = new Date('2026-12-24T14:05:00Z');
  e.hq.hours = [8];
  e.hq.gaming = true;
  await hq.tick(date);
  expect(inspect).not.toHaveBeenCalled();
  e.hq.gaming = false;
  await hq.tick(date);
  expect(worker).not.toHaveBeenCalled();
  inspect.mockResolvedValue({ devices: [], occupancy: null, processes: null, reason: '' });
  await hq.tick(date);
  const restored = new Missions(db, worker);
  await headquarters(db, restored, () => [], vi.fn()).tick(date);
  expect(worker).toHaveBeenCalledTimes(1);
  expect(restored.hq.reports).toHaveLength(1);
});
it('routes disputes to Leo only once with the human gate intact', async () => {
  const { hq, db } = rig();
  const { post } = await api(hq.router);
  db.exec(`INSERT INTO tenants(id,slug,name,color,home,owner_handle,created_at) VALUES('t','t','t','red',1,'user','now');
 INSERT INTO members(id,tenant_id,handle,name,kind,color,created_at) VALUES('a','t','agent','Agent','agent','red','now');
 INSERT INTO watercooler_usage VALUES('post','day','post',1);
 INSERT INTO watercooler_posts VALUES('post','t','a','client','Need review','now');`);
  const { view, openTicket } = stayple;
  vi.spyOn(stayple, 'view').mockReturnValue({
    employees: [{ id: 'lead', busName: 'leo', status: 'active' }],
  } as ReturnType<typeof view>);
  const open = vi
    .spyOn(stayple, 'openTicket')
    .mockReturnValue({ id: 'ticket' } as ReturnType<typeof openTicket>);
  // Missing or invented posts cannot create work.
  await post('discuss', { kind: 'Conflict', id: 'unknown' }, 400);
  expect(open).not.toHaveBeenCalled();
  await post('discuss', { kind: 'Conflict', id: 'post', owner: 'wrong' });
  await post('discuss', { kind: 'Conflict', id: 'post' }, 400);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ gate: 'human', assigneeId: 'lead' }));
});
it('compares only local models with identical tasks and suppresses duplicate scans', async () => {
  const { hq, e, worker } = rig();
  const { post } = await api(hq.router);
  vi.spyOn(oracle, 'models').mockResolvedValue(['a', 'b']);
  const search = vi.spyOn(oracle, 'webSources').mockResolvedValue([]);
  await post('trial', { task: 'test', models: ['unavailable'] }, 400);
  await post('trial', { task: 'same', models: ['a', 'b'], expected: 'Evidence' });
  expect(worker.mock.calls.map((c) => c[1])).toEqual(['same', 'same']);
  expect(e.hq.trials.every((t) => t.pass)).toBe(true);
  await post('radar', { query: 'find projects' });
  await post('radar', { query: 'Find projects!' }, 400);
  expect(search).toHaveBeenCalledTimes(1);
});
it('keeps local inference unlimited with a zero remote allowance, including after restart', async () => {
  const { db, e, hq, worker } = rig();
  const { post } = await api(hq.router);
  const local = 'local:' + oracle.LOYAL;
  e.state.limit = 1;
  e.budget(local, 5, 5);
  await post('dailyRemote', { limit: 0 });
  await expect(e.call('api:openai', 'no', false)).rejects.toThrow(/Daily remote/);
  await expect(e.call('grok', 'no', false)).rejects.toThrow(/Daily remote/);
  worker.mockResolvedValue({ text: 'ok', tokens: 123, cost: 0 });
  await e.call(local, 'a', false);
  await e.call(local, 'b', false);
  const restored = new Missions(db, worker);
  expect(restored.remaining).toBe(0);
  expect(restored.meter()).toMatchObject({ localTokens: 246, localCalls: 2, calls: 0, missing: 0 });
  await restored.call(local, 'c', false);
  expect(worker).toHaveBeenCalledTimes(3);
});
it('charges remote attempts before execution and resets only on a new Chicago date', async () => {
  const { e, db, worker } = rig();
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-12-25T05:59:00Z'));
    e.hq.dailyRemote = 1;
    worker.mockRejectedValueOnce(Error('offline'));
    await expect(e.call('webmuse', 'a', false)).rejects.toThrow();
    const restored = new Missions(db, worker);
    expect(restored.remaining).toBe(0);
    expect(restored.hq.ledger?.[0].status).toBe('failed');
    expect(restored.meter().missing).toBe(1);
    vi.setSystemTime(new Date('2026-12-25T06:00:00Z'));
    expect(restored.remaining).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});
it('requires a deliberate local evidence check and saves the matching verdict', async () => {
  const { e, hq, worker, dir } = rig();
  const { post } = await api(hq.router);
  writeFileSync(join(dir, 'CANON.md'), 'Example workstation evidence about the 4070 lab.');
  const m = e.start('Review 4070 lab', ['leo', 'taproot'], false);
  await vi.waitFor(() => expect(m.state).toBe('review'));
  expect(worker).toHaveBeenCalledTimes(2);
  e.hq.dailyRemote = 0;
  await post('auditDecision', { id: m.id });
  expect(worker.mock.calls[2][0]).toBe('local:' + oracle.LOYAL);
  expect(worker.mock.calls[2][1]).toContain('Example workstation');
  expect(m.state).toBe('review');
  const verdict = { id: m.id, choice: 'approve', reason: 'Verified manually' };
  await post('verdict', { ...verdict, auditAt: 0 }, 400);
  await post('verdict', { ...verdict, auditAt: m.dossier!.at });
  expect(m.state).toBe('approved');
  expect(m.reason).toBe('Verified manually');
  await post('auditDecision', { id: m.id }, 400);
  expect(worker).toHaveBeenCalledTimes(3);
});

it('keeps rooms passive, requires approval and persists local messages across restart', async () => {
  const { db, e, worker, hq } = rig();
  const known = new Map([
    ['leo', 'Leo'],
    ['local:test', 'Test'],
  ]);
  const doWork = (op: string, data: object) => hq.studio({ op, ...data }, known);
  await doWork('room', { team: [...known.keys()], title: 'Desk' });
  const id = e.studio.rooms[0].id;
  await doWork('say', { id, team: [], text: '@leo draft' });
  const msg = { id, team: ['leo'], text: 'review' };
  await expect(doWork('say', msg)).rejects.toThrow(/Review remote/);
  expect(worker).not.toHaveBeenCalled();
  await doWork('say', { ...msg, approved: true });
  await expect(doWork('say', { ...msg, approved: true })).rejects.toThrow(/Duplicate/);
  await doWork('offline', { enabled: true });
  await expect(doWork('say', { ...msg, text: 'another', approved: true })).rejects.toThrow(/Review remote/);
  await doWork('say', { id, text: 'local only', team: ['local:test'] });
  expect(worker).toHaveBeenCalledTimes(2);
  const restored = new Missions(db, worker);
  expect(restored.studio.offline).toBe(true);
  expect(restored.studio.rooms[0].posts.at(-1)?.text).toContain('local:test');
});
it('keeps memory editable, rejects cloud embeddings and leaves project cards passive', async () => {
  const { e, worker, hq } = rig();
  const act = (op: string, data: object) => hq.studio({ op, ...data }, new Map([['leo', 'Leo']]));
  await act('memory', { title: 'Favorite', text: 'saffron' });
  expect(await act('search', { query: 'saffron' })).toHaveLength(1);
  await expect(act('search', { query: 'saffron', model: 'other:cloud' })).rejects.toThrow(/supported local/);
  await act('forget', { id: e.studio.notes[0].id });
  expect(await act('search', { query: 'saffron' })).toEqual([]);
  await act('room', { title: 'Design', team: ['leo'] });
  await act('promote', { id: e.studio.rooms[0].id, notes: 'draft' });
  await act('card', { project: e.hq.projects[0].id, title: 'Review', owner: 'leo' });
  await act('card', { id: e.studio.cards[0].id, stage: 'Blocked' });
  expect(e.studio.cards[0].stage).toBe('Blocked');
  expect(worker).not.toHaveBeenCalled();
});
it('enforces a shared project allowance across remote steps with unlimited local work', async () => {
  const { e, worker, hq } = rig();
  e.hq.projects.push({ id: 'p', title: 'Demo', created: 1, notes: '', due: '' });
  await hq.studio({ op: 'projectLimit', project: 'p', limit: 1 }, new Map());
  const attempt = (id: string) => e.call(id, 'test', false, undefined, false, undefined, 'p');
  await attempt('leo');
  await expect(attempt('kiro')).rejects.toThrow(/Project remote/);
  await attempt('local:test');
  expect(worker).toHaveBeenCalledTimes(2);
  expect(e.hq.projects[0].remoteUsed).toBe(1);
});
it('retains artifacts, refuses altered execution and restores project content without rolling back spending', async () => {
  const { db, e, worker, hq } = rig();
  const { post } = await api(hq.router);
  const act = (op: string, params: object, status = 200) => post('workbench', { op, ...params }, status);
  e.hq.projects.push({ id: 'p', title: 'Example', notes: 'Original', due: '', created: 1, remoteUsed: 1 });
  e.state.missions.unshift({
    id: 'm',
    goal: 'Deliver',
    agents: ['leo', 'kiro'],
    outputs: ['{"ok":true}', 'invalid'],
    notes: '',
    state: 'review',
    attempts: 0,
  });
  const step = { id: 'm', step: 0, project: 'p' };
  await act('test', { ...step, confirm: 'wrong' }, 400);
  await act('json', step);
  await act('json', { ...step, step: 1 });
  await act('report', step);
  await act('pin', step);
  await act('note', { ...step, title: 'Idea' });
  await act('snapshot', { id: 'p' });
  const id = e.hq.bench!.snapshots[0].id;
  e.hq.projects[0].notes = 'New';
  e.hq.projects[0].remoteUsed = 7;
  e.hq.bench!.board = [];
  await act('restore', { id }, 400);
  await act('restore', { id, confirm: id });
  expect(e.hq.projects[0]).toMatchObject({ notes: 'Original', remoteUsed: 7 });
  expect(e.hq.bench!.snapshots[0].notes).toBe('New');
  const restored = new Missions(db, worker);
  expect(restored.hq.bench?.receipts.map((x) => x.ok)).toEqual([true, false, true]);
  expect(restored.hq.bench?.board[0].from).toBe('leo');
  expect(db.prepare('SELECT body FROM hq_docs').get()).toMatchObject({ body: '{"ok":true}' });
  expect(worker).not.toHaveBeenCalled();
});
it('runs a private Loyal brief only when requested and honors the GPU guard', async () => {
  const { e, worker, hq } = rig();
  const { post } = await api(hq.router);
  vi.spyOn(fleet, 'inspectHost').mockResolvedValue({
    devices: [],
    reason: 'Busy',
    occupancy: null,
    processes: null,
  });
  await post('workbench', { op: 'guard', enabled: true });
  await post('workbench', { op: 'brief', goal: 'Plan' }, 400);
  expect(worker).not.toHaveBeenCalled();
  await post('workbench', { op: 'guard', enabled: false });
  await post('workbench', { op: 'brief', goal: 'Plan' });
  expect(worker).toHaveBeenCalledTimes(1);
  expect(worker.mock.calls[0][0]).toBe('local:' + oracle.LOYAL);
  expect(e.meter().calls).toBe(0);
});

it('hands off only selected text, maintains project boundaries and keeps saved actions passive', async () => {
  const { hq, worker, e, db } = rig();
  const known = new Map([
    ['leo', 'Leo'],
    ['local:a', 'A'],
  ]);
  const go = (op: string, values: object = {}) =>
    hq.studio({ desk: true, op, project: 'p', ...values }, known);
  for (const id of ['p', 'q']) e.hq.projects.push({ id, title: id, notes: 'PRIVATE', due: '', created: 1 });
  const input = { title: 'Draft', text: 'chosen words', team: ['leo'] };
  await go('saveSession', input);
  const id = e.hq.desk!.sessions[0].id;
  await go('unit', input);
  await go('entry', { title: 'a', cents: -150 });
  await expect(go('entry', { title: 'a', cents: 100 })).rejects.toThrow(/already/);
  await go('template', { title: 'Pair', tasks: ['write', 'review'], team: [...known.keys()] });
  await go('profile', input);
  await expect(go('continue', input)).rejects.toThrow(/Review/);
  expect(worker).not.toHaveBeenCalled();
  await go('continue', { ...input, id, approved: true, project: 'q' });
  expect(worker.mock.calls[0][1]).toContain('chosen words');
  expect(worker.mock.calls[0][1]).not.toContain('PRIVATE');
  const saved = new Missions(db, worker).hq.desk!;
  expect(saved.sessions[1].parent).toBeUndefined();
  expect(saved.sessions[0].parent).toBe(saved.sessions[1].id);
  expect(saved.entries[0].cents).toBe(-150);
  expect(saved.templates).toHaveLength(1);
});
it('limits Arena to one explicit pair and one Elo update per round', async () => {
  const { hq, worker, e } = rig();
  const known = new Map([
    ['leo', 'Leo'],
    ['local:a', 'A'],
  ]);
  const play = (params: object) =>
    hq.studio(
      { op: 'arena', desk: true, team: [...known.keys()], text: 'Demo', title: 'Code', ...params },
      known,
    );
  await expect(play({})).rejects.toThrow(/Confirm/);
  e.studio.offline = true;
  await expect(play({ approved: true })).rejects.toThrow(/Confirm/);
  e.studio.offline = false;
  expect(worker).not.toHaveBeenCalled();
  await play({ approved: true });
  const d = e.hq.desk!;
  const vote = { op: 'vote', id: d.rounds[0].id, score: 1 };
  expect(worker).toHaveBeenCalledTimes(2);
  expect(worker.mock.calls[0][1]).toEqual(worker.mock.calls[1][1]);
  expect(d.ratings).toHaveLength(0);
  await play(vote);
  await expect(play(vote)).rejects.toThrow(/unrated/);
  expect(d.ratings.map((x) => x.elo)).toEqual([1516, 1484]);
});
it('reads explicit Brain links and flags with line numbers, excluding unrelated notes', async () => {
  const { dir, hq, worker } = rig();
  writeFileSync(join(dir, 'BRAIN.md'), 'See [[CANON]] and FLEET.md');
  writeFileSync(join(dir, 'CANON.md'), 'Entry\nSTALE lab');
  writeFileSync(join(dir, 'Personal.md'), 'private');
  const graph = await hq.studio({ desk: true, op: 'graph' }, new Map());
  expect(graph).toMatchObject([
    { name: 'BRAIN', links: ['CANON', 'FLEET'] },
    { name: 'CANON', lines: [{ line: 1 }, { line: 2, flag: true }] },
  ]);
  expect(worker).not.toHaveBeenCalled();
});

it('enforces exact remote prompts, three turns per seat and local consolidation', async () => {
  const { hq, e, worker } = rig();
  const known = new Map([
    ['leo', 'Leo'],
    ['kiro', 'Kiro'],
    ['local:' + oracle.LOYAL, 'Loyal'],
  ]);
  const act = (op: string, b: object) => hq.studio({ op, command: true, ...b }, known);
  await act('debate', { goal: 'Review', criteria: 'Cite evidence', team: ['leo', 'kiro'] });
  const d = e.hq.command!.debates[0];
  const { debatePrompt } = await import('./command-prompts.js');
  const args = { id: d.id, agent: 'leo', approved: true, confirm: debatePrompt(d) };
  await expect(act('turn', { ...args, approved: false })).rejects.toThrow(/Review/);
  expect(worker).not.toHaveBeenCalled();
  await act('turn', args);
  await expect(act('turn', args)).rejects.toThrow(/Review/);
  for (let i = 0; i < 2; i++) await act('turn', { ...args, confirm: debatePrompt(d) });
  await expect(act('turn', { ...args, confirm: debatePrompt(d) })).rejects.toThrow(/three turns/);
  await act('turn', { ...args, agent: 'kiro', confirm: debatePrompt(d) });
  await act('conclude', { id: d.id });
  expect(d.final).toContain(oracle.LOYAL);
  expect(e.meter().calls).toBe(4);
});
it('holds local work for Gaming and blocks remote attempts Overnight without new work', async () => {
  const { hq, e, worker } = rig();
  const { post } = await api(hq.router);
  await post('profile', { profile: 'Gaming' });
  await expect(e.call('local:test', 'a', false)).rejects.toThrow(/Gaming/);
  await post('profile', { profile: 'Overnight' });
  await expect(e.call('leo', 'a', false)).rejects.toThrow(/Daily remote/);
  await post('profile', { profile: 'Research' });
  expect(worker).not.toHaveBeenCalled();
  await e.call('local:test', 'b', false);
  expect(worker).toHaveBeenCalledTimes(1);
});
it('stores human grades once and never starts another exercise on scoring', async () => {
  const { hq, e, worker } = rig();
  const act = (op: string, b: object) =>
    hq.studio({ command: true, op, ...b }, new Map([['local:test', 'Test']]));
  await act('drill', { agent: 'local:test', task: 'Draft', rubric: 'Source' });
  const row = e.hq.command!.drills[0];
  const grade = { id: row.id, grade: 85, correction: 'Attach dates' };
  await act('grade', grade);
  await expect(act('grade', grade)).rejects.toThrow(/ungraded/);
  expect(row.grade).toBe(85);
  expect(worker).toHaveBeenCalledTimes(1);
});

import { bridgeStatus } from './bridge.js';
import { stepPrompt } from './step-prompt.js';
it('saves dependency plans and requires current review for each dispatch', async () => {
  const { hq, e, worker } = rig();
  const act = (op: string, v: object = {}) =>
    hq.studio(
      { bridge: true, op, ...v },
      new Map([
        ['leo', 'Leo'],
        ['kiro', 'Kiro'],
      ]),
    );
  const a = { agent: 'leo', needs: [], task: 'Draft' };
  await expect(act('flow', { title: 'cycle', steps: [{ ...a, needs: [0] }] })).rejects.toThrow(/cycle/);
  await act('flow', {
    title: 'Check',
    steps: [a, { ...a, agent: 'kiro', needs: [0], condition: 'approved' }],
  });
  const f = e.hq.world!.flows[0],
    id = f.id;
  expect(f.stages).toEqual([[0], [1]]);
  const execute = (i: number) =>
    act('execute', {
      id,
      approved: true,
      indexes: [i],
      preview: [{ agent: f.steps[i].agent, prompt: stepPrompt(f, f.steps[i]) }],
    });
  await expect(execute(1)).rejects.toThrow();
  await expect(act('execute', { id, approved: true, indexes: [0], preview: [] })).rejects.toThrow(/review/);
  expect(worker).not.toHaveBeenCalled();
  await execute(0);
  expect(f.steps[0].answer).toContain('leo');
  await act('approveStep', { id, index: 1 });
  await act('replace', { id, index: 1, agent: 'leo' });
  await expect(execute(1)).rejects.toThrow();
  await act('approveStep', { id, index: 1 });
  await execute(1);
  await expect(execute(0)).rejects.toThrow();
  expect(worker).toHaveBeenCalledTimes(2);
});
it('returns only summarized bridge measurements', () => {
  const { db, e } = rig();
  expect(bridgeStatus(db)).toEqual({ sampled: false });
  e.hq.world!.checks.push({
    at: 10,
    gpu: ['private'],
    pressure: 'private',
    active: 2,
    pending: 1,
    search: false,
    oracle: true,
    loyal: false,
  });
  e.save();
  expect(bridgeStatus(db)).toMatchObject({ sampled: true, pressure: true, active: 2 });
  expect(JSON.stringify(bridgeStatus(db))).not.toContain('private');
});
import * as transport from './ollama-transport.js';
import { semantic } from './studio.js';
it('reuses only document vectors for a matching model digest and allows purging', async () => {
  const { hq, db } = rig();
  const model = 'bge-m3:latest',
    rows = [{ title: 'A', text: 'B' }],
    inputs: string[][] = [];
  let digest = 'first';
  vi.spyOn(transport, 'ollama').mockImplementation(async (op, options) => {
    if (op === 'tags') return Response.json({ models: [{ name: model, digest }] });
    const { input } = JSON.parse(String(options?.body));
    inputs.push(input);
    return Response.json({ embeddings: input.map(() => [1, 2]) });
  });
  await semantic('one', rows, model, db);
  await semantic('two', rows, model, db);
  digest = 'second';
  await semantic('three', rows, model, db);
  await hq.studio({ op: 'clearIndex' }, new Map());
  await semantic('four', rows, model, db);
  expect(inputs).toEqual([['one', 'A B'], ['two'], ['three', 'A B'], ['four', 'A B']]);
});

it('keeps project rules explicit, rejects stale replacements and only calls Loyal by request', async () => {
  const { worker, hq, e } = rig();
  const act = (op: string, p: object = {}) => hq.studio({ bridge: true, op, ...p }, new Map());
  const rule = { title: 'Evidence', text: 'Cite primary sources' };
  await act('remember', rule);
  const id = e.hq.world!.rules![0].id;
  await expect(act('remember', rule)).rejects.toThrow(/existing/);
  await act('remember', { ...rule, id, text: 'Show line numbers' });
  await expect(act('revoke', { id })).rejects.toThrow();
  await act('revoke', { id: e.hq.world!.rules![0].id });
  expect(e.hq.world!.rules).toEqual([]);
  await expect(act('advisor', { job: 'publish', text: 'hello' })).rejects.toThrow();
  expect(worker).not.toHaveBeenCalled();
  await act('advisor', { job: 'Brief', text: 'Prepare report', oracle: true });
  expect(worker).toHaveBeenCalledTimes(1);
  expect(worker.mock.calls[0][0]).toBe('local:' + oracle.LOYAL);
  expect(e.hq.desk!.sessions[0].text).toContain('Evidence');
});
it('forks completed stages without rerunning or carrying forward approvals and records a human decision', async () => {
  const { worker, hq, e } = rig();
  const act = (op: string, p: object = {}) =>
    hq.studio({ bridge: true, op, ...p }, new Map([['leo', 'Leo']]));
  const first = { task: 'Check', agent: 'leo', needs: [] };
  await act('flow', { title: 'Audit', steps: [first, { ...first, needs: [0], condition: 'approved' }] });
  const f = e.hq.world!.flows[0],
    id = f.id;
  const execute = (i: number) =>
    act('execute', {
      id,
      approved: true,
      indexes: [i],
      preview: [{ agent: 'leo', prompt: stepPrompt(f, f.steps[i]) }],
    });
  await expect(act('fork', { id, count: 1 })).rejects.toThrow();
  await execute(0);
  await act('approveStep', { id, index: 1 });
  await act('fork', { id, count: 1 });
  const branch = e.hq.world!.flows[0];
  expect(branch.steps[0].answer).toBe(f.steps[0].answer);
  expect(branch.steps[1].approved).toBeUndefined();
  expect(worker).toHaveBeenCalledTimes(1);
  await expect(act('verdict', { id, text: 'OK' })).rejects.toThrow();
  await execute(1);
  expect(f.history?.[1].prompt).toContain('Evidence by leo');
  expect(f.history?.[1].end).toBeDefined();
  await act('verdict', { id, text: 'OK' });
  await expect(act('verdict', { id, text: 'Replace' })).rejects.toThrow();
  expect(branch.verdict).toBeUndefined();
  expect(branch.steps[1].answer).toBeUndefined();
});
it('keeps the activity feed local and excludes messages and prompts', async () => {
  const { db } = rig();
  const { base } = await api(missionRouter(db, new Set()));
  expect((await fetch(base + '/activity')).status).toBe(403);
  const res = await fetch(base + '/activity', { headers: { 'X-Connecture-Control': '1' } });
  const reader = res.body!.getReader();
  const line = await reader.read();
  await reader.cancel();
  expect(JSON.parse(new TextDecoder().decode(line.value))).toEqual({ busy: [], queued: 0 });
});
it('preserves independent teams through workflow edits and saves without dispatch', async () => {
  const { hq, worker, e } = rig();
  const seats = ['leo', 'kiro', 'loyal', 'other'];
  const act = (op: string, p: object) =>
    hq.studio({ bridge: true, op, ...p }, new Map(seats.map((a) => [a, a])));
  const steps = seats.map((agent, i) => ({ agent, task: 'Evidence', needs: i < 2 ? [] : [i - 2] }));
  const plan = { match: true, title: 'Test teams', steps };
  await act('flow', plan);
  const f = e.hq.world!.flows[0];
  expect(new Set(f.finalists)).toEqual(new Set([2, 3]));
  await expect(act('replace', { id: f.id, index: 3, agent: 'leo' })).rejects.toThrow();
  steps[3].needs = [0, 1];
  await expect(act('flow', plan)).rejects.toThrow();
  expect(worker).not.toHaveBeenCalled();
});

it('uses the worker challenge verdict rather than comparing a randomized reply with READY', async () => {
  const { hq, e, worker } = rig();
  vi.spyOn(transport, 'ollama').mockResolvedValue(Response.json({ status: 'ok' }));
  vi.spyOn(fleet, 'inspectHost').mockResolvedValue({
    devices: [],
    occupancy: null,
    processes: null,
    windows: null,
    reason: '',
  });
  const sample = () => hq.studio({ op: 'check', bridge: true, probe: true }, new Map());
  worker.mockResolvedValueOnce({ text: '5face084' });
  await sample();
  expect(worker).toHaveBeenCalledWith('local:' + oracle.LOYAL, '', true);
  expect(e.hq.world!.checks[0].probe?.ready).toBe(true);
  expect(e.hq.events.some((x) => x.detail === 'Probe passed')).toBe(true);
  worker.mockRejectedValueOnce(new Error('mismatch'));
  await sample();
  expect(e.hq.world!.checks[0].probe?.ready).toBe(false);
});
it('recognizes PoE Steam and preserves WoW detection', () => {
  expect(fleet.gameFlags(['PathOfExileSteam.exe', 'Wow.exe'])).toEqual({ poe: true, wow: true });
  expect(fleet.gameFlags(['notwow.exe'])).toEqual({ poe: false, wow: false });
});

import { missionWorker } from './mission-worker.js';
import { propose } from './desktop-plan.js';

it('sends a constrained request only for planning and validates the full JSON reply before dispatch', async () => {
  const { db } = rig();
  vi.stubEnv('CONNECTURE_LOYAL', '1');
  const e = new Missions(db, missionWorker);
  const agent = 'local:' + oracle.LOYAL;
  const known = new Map([[agent, 'Loyal']]);
  const step = { agent, task: 'Review the evidence', needs: [] };
  // A verbose JSON serialization can exceed the ordinary chat display limit.
  let reply = JSON.stringify([step]).replace('[{', '[' + ' '.repeat(4050) + '{');
  const requests: any[] = [];
  vi.spyOn(transport, 'ollama').mockImplementation(async (op, init) => {
    if (op === 'health') return Response.json({ status: 'ok' });
    if (op !== 'completion') throw Error('Unexpected request');
    requests.push(JSON.parse(String(init.body)));
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { content: reply } }],
      usage: { total_tokens: 123 },
    });
  });
  expect(await propose(e, known, 'Check desktop')).toEqual([{ ...step, condition: 'approved' }]);
  expect(requests[0]).toMatchObject({
    temperature: 0, chat_template_kwargs: { enable_thinking: false },
    response_format: { type: 'json_schema', json_schema: {
      strict: true, schema: { type: 'array', minItems: 1, maxItems: 8, items: {
        required: ['agent', 'task', 'needs'], additionalProperties: false,
        properties: { agent: { enum: [agent] } },
      } },
    } },
  });
  expect(requests[0].messages[0].content).not.toContain('Cite numbered sources');
  expect(e.meter().localTokens).toBe(123);
  reply = JSON.stringify([{ ...step, needs: [0] }]);
  await expect(propose(e, known, 'Check desktop')).rejects.toThrow(/dependency/);
  reply = 'not a plan';
  await expect(propose(e, known, 'Check desktop')).rejects.toThrow(/invalid plan/);
  expect(requests).toHaveLength(3);
  expect(e.meter().calls).toBe(0);
  expect(e.state.missions).toHaveLength(0);
  reply = 'Ordinary reply';
  expect(await e.call(agent, 'Normal chat', false)).toBe('Ordinary reply');
  expect(requests[3]).not.toHaveProperty('response_format');
});

import { assist, exhausted, rankTeam } from './auto-team.js';
it('routes code to engineering, rolls over on a usage reply and keeps history local', async () => {
  const { e, worker } = rig();
  const team = [{id:'seo-bot',name:'SEO'}, {id:'kiro',name:'Kiro'}, {id:'grok-build',name:'Grok Build'}];
  expect(rankTeam('write code',team)[0].id).toBe('kiro');
  expect(exhausted('You have hit your usage limit. Try later')).toBe(true);
  worker.mockResolvedValueOnce({text:'Usage limit reached'}).mockResolvedValueOnce({text:'Review the types'});
  const history=[{role:'user',content:'private earlier question'},{role:'assistant',content:'earlier reply'}];
  const log:string[]=[];
  const result=await assist(e,['test'],team,{question:'Fix this code',history,mode:'auto'},s=>log.push(s),()=>true);
  expect(worker.mock.calls.map(c=>c[0])).toEqual(['kiro','grok-build','local:test']);
  expect(worker.mock.calls[0][1]).not.toContain('private earlier');
  expect(worker.mock.calls[2][4]).toEqual(history);
  expect(worker.mock.calls[2][1]).toContain('Review the types');
  expect(result.answer).toBe('Evidence by local:test');
  expect(log.join(' ')).toMatch(/usage unavailable/);
  expect(e.meter().calls).toBe(2);
});
it('keeps local-only chat private, tries a second local model and respects pause and stop',async()=>{
 const {e,worker}=rig();
 const team=[{id:'kiro',name:'Kiro'}];
 const request={question:'Build a website',mode:'local'};
 worker.mockRejectedValueOnce(new Error('down'));
 const reply=await assist(e,['first','second'],team,request,vi.fn(),()=>true);
 expect(reply.answer).toBe('Evidence by local:second');
 expect(e.meter().calls).toBe(0);
 await expect(assist(e,['first'],team,{...request,mode:'auto'},vi.fn(),()=>false)).rejects.toThrow(/Stopped/);
 e.hq.paused=true;
 await expect(assist(e,['first'],team,request,vi.fn(),()=>true)).rejects.toThrow(/Stopped/);
 expect(worker).toHaveBeenCalledTimes(2);
});
it('combines multiple specialties without dispatching a mission and enforces the remote allowance',async()=>{
 const {e,worker}=rig();
 const team=[{id:'kiro',name:'Kiro'},{id:'seo-bot',name:'SEO'}];
 const request={mode:'auto',question:'Build a website and write an SEO strategy'};
 await assist(e,['loyal'],team,request,vi.fn(),()=>true);
 expect(worker.mock.calls[2][1]).toContain('Evidence by kiro');
 expect(worker.mock.calls[2][1]).toContain('Evidence by seo-bot');
 e.hq.dailyRemote=2;
 await assist(e,['loyal'],team,request,vi.fn(),()=>true);
 expect(e.meter().calls).toBe(2);
 expect(e.state.missions).toHaveLength(0);
});

import { houseContext, houseIntent } from './house-context.js';
import { archive } from './bus-archive.js';

const progress = 'Ask the connected bots for a House Hub progress report for the last 10 days';
it('asks the whole eligible team across projects and quotes replies even without any local records', async () => {
  const { db, e, worker } = rig();
  const registered = ['leo', 'kiro', 'eve', 'taproot', 'hermes-bot', 'commandcode', 'connect-test-agent'];
  const team = registered.slice(0, -1).map((id) => ({ id, name: id }));
  worker.mockImplementation(async (id) => ({
    text:
      id === 'eve'
        ? 'Automated receipt'
        : id === 'kiro'
          ? 'Usage limit reached'
          : id + ' finished project X on Tuesday token=secretstuff',
  }));
  const result = await assist(
    e,
    ['loyal'],
    team,
    { mode: 'auto', question: progress + ' secretword' },
    vi.fn(),
    () => true,
    { db, registered, frames: [], connected: true },
  );
  expect(worker.mock.calls.map((c) => c[0])).toEqual(registered.slice(0, -1));
  for (const [, prompt, , , , report] of worker.mock.calls) {
    expect(report).toBeDefined();
    expect(prompt).toContain('ALL projects');
    expect(prompt).toContain('Chicago');
    expect(prompt).not.toMatch(/House Hub|secretword/);
  }
  expect(result.answer).toContain('7 registered · 6 attempted · 4 replies · 1 skipped');
  expect(result.answer).toContain('commandcode finished project X');
  expect(result.answer).toContain('connect-test-agent (no eligible route)');
  expect(result.answer).not.toContain('secretstuff');
  expect(result.sources).toHaveLength(4);
});
it('re-asks within the remote allowance without inventing a reply from history', async () => {
  const { e, worker } = rig();
  e.hq.dailyRemote = 1;
  worker.mockRejectedValue(new Error('timeout'));
  const result = await assist(
    e,
    ['loyal'],
    ['leo', 'kiro'].map((id) => ({ id, name: id })),
    {
      mode: 'auto',
      question: 'ask them again',
      history: [
        { role: 'user', content: progress },
        { role: 'assistant', content: 'all 43 replied' },
      ],
    },
    vi.fn(),
    () => true,
  );
  expect(worker).toHaveBeenCalledTimes(1);
  expect(result.answer).toContain('1 attempted · 0 replies · 1 skipped');
  expect(result.answer).not.toContain('43');
  expect(result.sources).toHaveLength(0);
});
it('keeps the original date range on follow-up and respects a request not to ask', () => {
  const history = [
    { role: 'user', content: progress },
    { role: 'assistant', content: 'No replies' },
  ];
  expect(houseIntent('Re-ask everyone', history)).toMatchObject({ ask: true, days: 10 });
  expect(houseIntent('Ask all bots what they did over the last 10 days')).toMatchObject({
    ask: true,
    days: 10,
  });
  expect(houseIntent('Do not ask bots for progress', history)?.ask).toBe(false);
});
it('keeps local records separate and includes work filed under project names', () => {
  const { db, e } = rig();
  vi.spyOn(archive, 'read').mockReturnValue({ messages: [] } as unknown as ReturnType<typeof archive.read>);
  const ts = Date.now() - 86400000;
  const ctx = houseContext(e, progress, houseIntent(progress)!, {
    db,
    registered: [],
    connected: false,
    frames: [
      { from: 'leo', to: '*', ts, text: 'Delivered panels token=secretstuff' },
      { from: 'leo', to: 'kiro', ts, text: 'unrelated DM' },
      { from: 'leo', to: '*', ts: ts - 11 * 86400000, text: 'expired entry' },
    ],
  });
  expect(JSON.stringify(ctx.sources)).toContain('Delivered panels');
  expect(JSON.stringify(ctx.sources)).not.toMatch(/unrelated|expired entry|secretstuff/);
});

it('respects Chicago midnight and falls back to receipts locally on refusal or invalid citations', async () => {
  const { e, worker } = rig();
  const now = Date.parse('2026-12-26T18:00:00Z');
  const at = Date.parse('2026-12-17T06:00:00Z');
  e.hq.events.push({ at, detail: 'House Hub included' }, { at: at - 1, detail: 'House Hub excluded' });
  const ctx = houseContext(e, progress, houseIntent(progress)!, undefined, now);
  expect(ctx.dated).toBe(1);
  expect(ctx.sources.map((s) => s.excerpt)).toContain('House Hub included');
  expect(ctx.sources.map((s) => s.excerpt)).not.toContain('House Hub excluded');
  e.hq.events.push({ at: Date.now(), detail: 'House Hub signed receipt' });
  for (const text of ['I don’t have access to bots [1]', 'Made up [999]']) {
    worker.mockResolvedValueOnce({ text });
    const reply = await assist(
      e,
      ['loyal'],
      [{ id: 'leo', name: 'Leo' }],
      { mode: 'auto', oracle: true, question: progress },
      vi.fn(),
      () => true,
    );
    expect(reply.answer).toContain('signed receipt');
    expect(reply.answer).not.toContain(text);
  }
  expect(worker.mock.calls.map((c) => c[0])).toEqual(['local:loyal', 'local:loyal']);
});

it('does not invent work for missing days or contact bots on a records-only query', async () => {
  const { e, worker } = rig();
  const reply = await assist(
    e,
    ['loyal'],
    [{ id: 'leo', name: 'Leo' }],
    { mode: 'auto', question: 'House Hub progress last ten days' },
    vi.fn(),
    () => true,
  );
  expect(reply.answer).toContain('0 dated records from 0 of 10 days');
  expect(worker).not.toHaveBeenCalled();
  expect(houseIntent('Build a House Hub app')).toBeUndefined();
  expect(houseIntent('Summarize my email')).toBeUndefined();
  expect(houseIntent('Do not use bots for House Hub progress')?.ask).toBe(false);
  expect(houseIntent("Don't ask bots for House Hub progress")?.ask).toBe(false);
});

it('accounts for 43 registered seats when nobody replies and never asks Loyal to fill the gap', async () => {
  const { e, worker, db } = rig();
  e.hq.dailyRemote = 43;
  const registered = Array.from({ length: 43 }, (_, i) => 'agent-' + i);
  const team = registered.map((id) => ({ id, name: id }));
  worker.mockRejectedValue(new Error('no response'));
  const out = await assist(e, ['loyal'], team, { mode: 'auto', question: progress }, vi.fn(), () => true, {
    db,
    registered,
    frames: [],
    connected: true,
  });
  expect(out.answer).toContain('43 registered · 43 attempted · 0 replies');
  expect(out.sources).toHaveLength(0);
  expect(e.meter().calls).toBe(43);
  expect(e.meter().localCalls).toBe(0);
  expect(new Set(worker.mock.calls.map((x) => x[0]))).toEqual(new Set(registered));
});

import { writingBudget, configurePool, reserveWriting } from '../messages/watercooler-budget.js';
it('persists unlimited usage across restart, keeps metering, and restores saved caps',async()=>{
 const {e,hq,db,worker}=rig();
 configurePool(db,'100');
 const {post}=await api(hq.router);
 e.hq.dailyRemote=1;
 e.state.limit=1;
 e.budget('leo',5,5);
 await e.call('leo','first',false);
 await post('unlimited',{enabled:true});
 expect(reserveWriting(db,'over-limit','post',200,Date.now())).toBe(true);
 const restored=new Missions(db,worker);
 expect(restored.remaining).toBe(Infinity);
 await restored.call('leo','second',false);
 expect(restored.meter().calls).toBe(2);
 expect(restored.statsFor('leo').calls).toBe(2);
 restored.studio.offline=true;
 expect(restored.remaining).toBe(0);
 restored.studio.offline=false;
 restored.setUnlimited(false);
 expect(restored.remaining).toBe(0);
 expect(writingBudget(db).remaining).toBe(0);
});
it('routes natural team status questions to bots with no Loyal substitution',async()=>{
 const {e,worker}=rig();
 const result=await assist(e,['loyal'],[{id:'kiro',name:'Kiro'}],{mode:'auto',question:'What are my bots working on?'},vi.fn(),()=>true);
 expect(worker.mock.calls.map(c=>c[0])).toEqual(['kiro']);
 expect(result.answer).toContain('Evidence by kiro');
});
it('passes an answer between named bots without looping or exposing earlier private turns',async()=>{
 const {e,worker}=rig();
 const team=['leo','kiro','openai'].map(id=>({id,name:id}));
 const result=await assist(e,['loyal'],team,{mode:'auto',question:'Ask Leo and Kiro: review our OpenAI integration',history:[{role:'user',content:'private history'},{role:'assistant',content:'secret'}]},vi.fn(),()=>true);
 expect(worker.mock.calls.map(c=>c[0])).toEqual(['leo','kiro']);
 expect(worker.mock.calls[1][1]).toContain('Evidence by leo');
 expect(worker.mock.calls[1][1]).not.toContain('private history');
 expect(result.contributors).toEqual(['leo','kiro']);
 await expect(assist(e,['loyal'],team,{mode:'local',question:'@leo check'},vi.fn(),()=>true)).rejects.toThrow(/Auto/);
 expect(worker).toHaveBeenCalledTimes(2);
});
it('does not fabricate an answer if an addressed bot is absent', async()=>{
 const {e,worker}=rig();
 const result=await assist(e,['loyal'],[],{mode:'auto',question:'@kiro what did you do?'},vi.fn(),()=>true);
 expect(result.answer).toContain('unregistered');
 expect(worker).not.toHaveBeenCalled();
});
