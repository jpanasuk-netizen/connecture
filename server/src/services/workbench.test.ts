import { expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { runTests } from './workbench.js';
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: vi.fn(),
}));
it('passes source only over stdin to a bounded non-networked disposable container', async () => {
  const stdin = { on: vi.fn(), end: vi.fn() };
  const exec = vi.mocked(execFile);
  exec.mockImplementation(((file: string, args: string[], opts: unknown, done: Function) => {
    done(null, 'ok', '');
    return { stdin };
  }) as unknown as typeof execFile);
  const source = 'console.log("test")';
  expect(await runTests(source)).toMatchObject({ ok: true });
  expect(exec).toHaveBeenCalledWith(
    '/usr/bin/docker',
    expect.arrayContaining([
      '--network=none',
      '--read-only',
      '--pull=never',
      '--cap-drop=ALL',
      '--user=65534:65534',
      '--host=unix:///var/run/docker.sock',
    ]),
    expect.objectContaining({ timeout: 15000 }),
    expect.any(Function),
  );
  expect(exec.mock.calls[0][1]).not.toContain(source);
  expect(stdin.end).toHaveBeenCalledWith(source);
});
