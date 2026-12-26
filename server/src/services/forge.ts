import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { mkdir, realpath } from 'node:fs/promises';
import { InputError, requireInput, type Missions } from './missions.js';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const home = join(process.env.CONNECTURE_HOME ?? join(homedir(), '.connecture'), 'forge');
type Run = { command: string; sha: string; at: number; out: string; status: 'running' | 'passed' | 'failed' };
type Job = {
  id: string;
  agent: string;
  title: string;
  base: string;
  tip: string;
  project: string;
  run?: Run;
  merged?: string;
  previous?: string;
  reverted?: string;
};
export type Forge = { jobs: Job[] };
const opts = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'user.name=Connecture Forge',
  '-c',
  'user.email=forge@localhost',
  '-c',
  'commit.gpgSign=false',
];
async function git(cwd: string, ...args: string[]) {
  try {
    return (
      await promisify(execFile)('git', [...opts, ...args], { cwd, maxBuffer: 1500000, timeout: 30000 })
    ).stdout.trimEnd();
  } catch {
    throw new InputError('Git operation failed. Check repository state, size and conflicts.');
  }
}
const branch = 'refs/heads/forge/integration';
async function integration(root: string) {
  const refs = await git(root, 'for-each-ref', '--format=%(objectname)', branch);
  return refs || (await git(root, 'rev-parse', 'HEAD'));
}
export function sandbox(image: string, id: string, command: string) {
  return [
    'run',
    '--rm',
    '-i',
    '--pull=never',
    '--name',
    'cq-' + id,
    '--network=none',
    '--read-only',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--pids-limit=128',
    '--memory=1g',
    '--cpus=2',
    '--user=65534:65534',
    '--tmpfs=/work:rw,exec,nosuid,nodev,size=512m,mode=1777',
    '--tmpfs=/tmp:rw,nosuid,nodev,size=128m,mode=1777',
    '--env=HOME=/tmp',
    '--workdir=/work',
    '--entrypoint=/bin/sh',
    image,
    '-c',
    'tar -xf - && exec /bin/sh -c "$1"',
    'forge',
    command,
  ];
}
export function forge(e: Missions, root = repo, dir = home) {
  const state = (e.hq.forge ??= { jobs: [] } as Forge);
  for (const j of state.jobs)
    if (j.run?.status === 'running') {
      j.run.status = 'failed';
      j.run.out += '\nInterrupted. Inspect Docker before retry.';
    }
  let locked = false;
  const image = process.env.CONNECTURE_FORGE_IMAGE || 'node:22-bookworm-slim';
  return async (b: Record<string, unknown>, known: Map<string, string>) => {
    requireInput(!locked, 'Another Forge change is in progress');
    locked = true;
    try {
      const { op, id } = b;
      if (op === 'create') {
        requireInput(
          typeof b.agent === 'string' &&
            known.has(b.agent) &&
            typeof b.title === 'string' &&
            b.title.trim() &&
            b.title.length <= 150,
          'Select a seat and title',
        );
        const project = typeof b.project === 'string' ? b.project : '';
        requireInput(!project || e.hq.projects.some((x) => x.id === project), 'Unknown project');
        await mkdir(dir, { mode: 0o700, recursive: true });
        const base = await integration(root),
          uid = randomUUID();
        await git(root, 'worktree', 'add', '-b', 'forge/' + uid, join(dir, uid), base);
        state.jobs.unshift({ id: uid, base, tip: base, agent: b.agent, title: b.title.trim(), project });
        e.save();
        return { id: uid };
      }
      const j = state.jobs.find((x) => x.id === id);
      requireInput(j && /^[a-f0-9-]{36}$/.test(j.id), 'Select a workspace');
      const cwd = join(dir, j.id);
      requireInput(
        (await realpath(cwd)) === join(await realpath(dir), j.id) &&
          (await git(cwd, 'branch', '--show-current')) === 'forge/' + j.id,
        'Unexpected workspace',
      );
      const head = await git(cwd, 'rev-parse', 'HEAD'),
        target = await integration(root);
      requireInput(
        head === j.tip && !(await git(cwd, 'status', '--porcelain')),
        'Workspace changed outside Forge. Inspect it locally.',
      );
      if (op === 'inspect') {
        const diff = await git(cwd, 'diff', '--no-ext-diff', '--no-textconv', j.base, head);
        const paths = (await git(cwd, 'diff', '--name-only', j.base, head)).split('\n').filter(Boolean);
        const preview = paths.find((p) => /\.html?$/i.test(p) && /^[\w./-]+$/.test(p));
        let clean = true;
        try {
          await git(root, 'merge-tree', '--write-tree', target, head);
        } catch {
          clean = false;
        }
        return {
          head,
          target,
          diff,
          paths,
          clean,
          image,
          preview: preview ? (await git(cwd, 'show', head + ':' + preview)).slice(0, 80000) : '',
        };
      }
      requireInput(
        b.head === head && j.run?.status !== 'running',
        'Refresh this revision or wait for the current run',
      );
      if (op === 'patch') {
        requireInput(
          !j.merged && typeof b.patch === 'string' && b.patch.length <= 200000 && b.patch.trim(),
          'Enter a unified diff for an open workspace',
        );
        const data = b.patch.replace(/\r\n/g, '\n').replace(/\n?$/, '\n');
        requireInput(
          !/^(?:new file mode|new mode|old mode|deleted file mode) (?:120000|160000)|^GIT binary patch/m.test(
            data,
          ),
          'Regular text changes only',
        );
        // Git applies the whole diff atomically, enforcing path and symlink protections.
        await new Promise<void>((resolve, reject) => {
          const child = execFile(
            'git',
            [...opts, 'apply', '--index', '--whitespace=nowarn', '-'],
            { cwd, timeout: 10000 },
            (err) =>
              err ? reject(new InputError('Patch did not apply. Check context and paths.')) : resolve(),
          );
          child.stdin?.on('error', () => {});
          child.stdin?.end(data);
        });
        await git(cwd, 'commit', '-m', 'Review changes for ' + j.title);
        j.tip = await git(cwd, 'rev-parse', 'HEAD');
      } else if (op === 'run') {
        requireInput(
          !e.hq.paused && typeof b.command === 'string' && b.command.trim() && b.command.length <= 1500,
          'Enter an approved sandbox command',
        );
        requireInput(/^[a-z0-9][a-z0-9./_:@-]+$/.test(image), 'Invalid local image');
        const run: Run = { at: Date.now(), command: b.command, sha: head, out: '', status: 'running' };
        j.run = run;
        const container = spawn('docker', sandbox(image, j.id, b.command), { cwd: root });
        const archive = spawn('git', [...opts, 'archive', head], { cwd });
        let valid = false,
          timedOut = false;
        archive.once('exit', (code) => {
          valid = code === 0;
        });
        archive.on('error', () => container.stdin.end());
        container.stdin.on('error', () => {});
        archive.stdout.pipe(container.stdin);
        const log = (chunk: Buffer | string) => {
          run.out = (run.out + chunk.toString()).slice(-24000);
        };
        container.stdout.on('data', log);
        container.stderr.on('data', log);
        container.on('error', () => log('Docker unavailable. No host fallback.'));
        const timeout = setTimeout(() => {
          timedOut = true;
          log('\nTime limit reached');
          execFile('docker', ['kill', 'cq-' + j.id], { timeout: 5000 }, () => container.kill());
        }, 120000);
        container.on('close', (code) => {
          clearTimeout(timeout);
          archive.kill();
          run.status = code === 0 && valid && !timedOut ? 'passed' : 'failed';
          e.save();
        });
      } else if (op === 'merge' || op === 'rollback') {
        requireInput(
          target === b.target && b.confirm === target,
          'Review and confirm the exact integration revision',
        );
        requireInput(
          !(await git(root, 'worktree', 'list', '--porcelain')).split('\n').includes('branch ' + branch),
          'Integration branch is checked out',
        );
        const exists = !!(await git(root, 'for-each-ref', '--format=%(objectname)', branch));
        let next: string;
        if (op === 'merge') {
          requireInput(
            !j.merged && head !== j.base && j.run?.status === 'passed' && j.run.sha === head,
            'Run a passing check on these changes first',
          );
          const tree = await git(root, 'merge-tree', '--write-tree', target, head);
          requireInput(/^[a-f0-9]{40}$/.test(tree), 'Resolve merge conflicts first');
          next = await git(root, 'commit-tree', tree, '-p', target, '-p', head, '-m', 'Integrate ' + j.title);
        } else {
          requireInput(
            j.merged === target && j.previous && !j.reverted,
            'Only the latest integration can be rolled back',
          );
          next = await git(
            root,
            'commit-tree',
            j.previous + '^{tree}',
            '-p',
            target,
            '-m',
            'Restore before ' + j.title,
          );
        }
        await git(root, 'update-ref', branch, next, exists ? target : '0'.repeat(40));
        if (op === 'merge') {
          j.previous = target;
          j.merged = next;
        } else j.reverted = next;
      } else throw new InputError('Unknown Forge command');
      e.event('Forge · ' + op + ' · ' + j.title);
      e.save();
      return { id: j.id };
    } finally {
      locked = false;
    }
  };
}
