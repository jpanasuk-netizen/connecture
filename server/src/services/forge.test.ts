import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../messages/db.js';
import { Missions } from './missions.js';
import { forge, sandbox } from './forge.js';
import { parseProposal } from './desktop-plan.js';

it('isolates git changes, refuses an unchecked merge, checks conflicts and rolls back a tested integration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-'));
  const db = openDatabase(':memory:').db;
  try {
    const root = join(dir, 'repo');
    mkdirSync(root);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Testing');
    git('config', 'user.email', 'test@localhost');
    writeFileSync(join(root, 'hello.txt'), 'before\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    const e = new Missions(db, vi.fn()),
      dispatch = forge(e, root, join(dir, 'jobs'));
    const act = (op: string, p: object = {}) => dispatch({ op, ...p }, new Map([['leo', 'Leo']]));
    const base = git('rev-parse', 'HEAD');
    const create = async () => {
      await act('create', { agent: 'leo', title: 'Draft' });
      return e.hq.forge!.jobs[0];
    };
    const a = await create(),
      b = await create();
    const patch = (id: string, text: string) =>
      act('patch', {
        id,
        head: base,
        patch: '--- a/hello.txt\n+++ b/hello.txt\n@@ -1 +1 @@\n-before\n+' + text + '\n',
      });
    await patch(a.id, 'one');
    await patch(b.id, 'two');
    await expect(patch(a.id, 'stale')).rejects.toThrow();
    const params = { id: a.id, head: a.tip, target: base, confirm: base };
    await expect(act('merge', params)).rejects.toThrow(/passing/);
    expect((await act('inspect', { id: a.id }))?.diff).toContain('+one');
    // Simulate the result receipt to exercise pure Git integration without a Docker daemon.
    a.run = { sha: a.tip, status: 'passed', command: 'test', at: 1, out: '' };
    await act('merge', params);
    expect(git('show', 'forge/integration:hello.txt')).toBe('one');
    expect((await act('inspect', { id: b.id }))?.clean).toBe(false);
    await expect(act('rollback', params)).rejects.toThrow();
    await act('rollback', { ...params, target: a.merged, confirm: a.merged });
    expect(git('show', 'forge/integration:hello.txt')).toBe('before');
    expect(git('rev-parse', 'HEAD')).toBe(base);
    expect(git('status', '--porcelain')).toBe('');
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('never gives a sandbox command to the host shell, mounts a host directory or pulls images', () => {
  const args = sandbox('node:22', 'test', 'echo done');
  expect(args).toEqual(
    expect.arrayContaining([
      '--pull=never',
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--user=65534:65534',
    ]),
  );
  expect(args.some((x) => x.startsWith('--mount') || x === '-v')).toBe(false);
  expect(args.at(-1)).toBe('echo done');
});
it('binds proposed steps to available seats and backward dependencies and strips extra instructions', () => {
  const parse = (x: unknown) => parseProposal(JSON.stringify(x), new Set(['leo']));
  const a = { agent: 'leo', task: 'Check', needs: [] };
  expect(parse([{ ...a, approved: true, condition: 'always' }])).toEqual([{ ...a, condition: 'approved' }]);
  expect(() => parse([{ ...a, agent: 'ghost' }])).toThrow();
  expect(() => parse([{ ...a, needs: [0] }])).toThrow();
});
