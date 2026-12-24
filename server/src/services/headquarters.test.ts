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
