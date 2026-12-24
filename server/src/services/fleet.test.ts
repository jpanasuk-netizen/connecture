import { afterEach, expect, it, vi } from 'vitest';
import { openDatabase } from '../messages/db.js';
import { Missions, type Worker } from './missions.js';
import * as oracle from './oracle.js';
import { operations, topic } from './fleet.js';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it('isolates opinions until review and requires a human decision', async () => {
  const worker = vi.fn<Worker>(async (agent) => ({ text: 'draft-' + agent }));
  const e = new Missions(openDatabase(':memory:').db, worker);
  expect(() => e.start('goal', ['a', 'b'], false, true)).toThrow();
  const m = e.start('goal', ['a', 'b', 'c'], false, true);
  await vi.waitFor(() => expect(m.state).toBe('review'));
  expect(worker.mock.calls[1][1]).not.toContain('draft-a');
  expect(worker.mock.calls[2][1]).toContain('draft-a');
  expect(worker.mock.calls[2][1]).toContain('draft-b');
});
it('runs once per Chicago night after opt-in and keeps vault text out of web queries', async () => {
  vi.stubEnv('CONNECTURE_LOYAL', '1');
  vi.stubEnv('CONNECTURE_SEARXNG', '1');
  vi.spyOn(oracle, 'recall').mockReturnValue([{ title: 'CANON', excerpt: 'private' }]);
  const search = vi.spyOn(oracle, 'webSources').mockResolvedValue([{ title: 'web', excerpt: 'result' }]);
  const db = openDatabase(':memory:').db;
  const worker = vi.fn<Worker>(async () => ({ text: 'answer [1] [2]' }));
  const engine = new Missions(db, worker);
  const ops = operations(engine);
  const night = new Date('2026-12-24T09:15:00Z');
  ops.tick(night);
  expect(engine.state.checks).toBeUndefined();
  engine.state.nightly = true;
  ops.tick(new Date('2026-12-24T08:15:00Z'));
  expect(engine.state.checks).toBeUndefined();
  ops.tick(night);
  expect(() => ops.run()).toThrow();
  await vi.waitFor(() => expect(engine.state.checks?.[0].status).toBe('Answered with both source groups'));
  operations(new Missions(db, worker)).tick(night);
  expect(search.mock.calls).toEqual([[topic]]);
  expect(worker).toHaveBeenCalledTimes(1);
  expect(worker.mock.calls[0][0]).toBe('local:' + oracle.LOYAL);
  expect(worker.mock.calls[0][1]).toContain('private');
});
it('marks interrupted checks without reissuing them', () => {
  const e = new Missions(openDatabase(':memory:').db, async () => ({ text: 'unused' }));
  e.state.checks = [{ at: 1, oracle: 0, web: 0, status: 'Running' }];
  operations(e);
  expect(e.state.checks[0].status).toBe('Interrupted');
});
