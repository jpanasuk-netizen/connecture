import { it, expect, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brainRoles, forAgent, checkRoles } from './brain-roles.js';
import { registerEngineering } from './engineering-seats.js';
import { busNameKey } from './muse-seats.js';
import { LOYAL } from './oracle.js';
import { openDatabase } from '../messages/db.js';
import { Missions, type Worker } from './missions.js';
it('reads vault roles, preserves holds and rejects changed previews', () => {
  const root = mkdtempSync(join(tmpdir(), 'roles-'));
  try {
    const dir = join(root, '00-Shared/BRAIN');
    mkdirSync(join(dir, 'bots'), { recursive: true });
    writeFileSync(
      join(dir, 'FLEET.md'),
      '| **Hermes Bot** | `hermes-bot.md` | Coding | No deployment |\n| **Kiro** | `kiro.md` | QA | No changes |',
    );
    expect(brainRoles(root).size).toBe(0);
    writeFileSync(join(dir, 'BRAIN.md'), 'Index');
    writeFileSync(join(dir, 'SPECIALISTS.md'), '| **Hermes Bot** | brief | Safe edits |');
    writeFileSync(
      join(dir, 'bots/hermes-bot.md'),
      '- **Status:** ACTIVE\n## Never\nNo deletion\n## Links\nprivate',
    );
    writeFileSync(join(dir, 'bots/kiro.md'), '- **Status:** PARKED');
    const map = brainRoles(root);
    const role = map.get('hermes-bot')!;
    expect(role.specialty).toBe('Safe edits');
    expect(role.limits).toBe('No deletion');
    expect(map.get('kiro')?.available).toBe(false);
    expect(checkRoles(['hermes-bot'], [role], map)?.[0]).toContain('Coding');
    expect(() => checkRoles(['hermes-bot'], [{ ...role, never: '' }], map)).toThrow();
    expect(forAgent(map, 'local:' + LOYAL)?.owns).toContain('Priority review');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('only registers missing active engineering seats', async () => {
  const register = vi.fn(async (name: { name: string }) => ({ agent: name.name, endpoint: null }));
  await registerEngineering(
    ['Hermes', 'Command Code', 'kiro'],
    async () => ({ bus: 'bus', endpoint: null, agents: [{ agent: 'hermes-bot' }, { agent: 'commandcode' }] }),
    register,
  );
  expect(register).toHaveBeenCalledTimes(1);
  expect(register.mock.calls[0][0].name).toBe('kiro');
  expect(['Hermes', 'Command Code', 'Kiro CLI'].map(busNameKey)).toEqual([
    'hermes-bot',
    'commandcode',
    'kiro',
  ]);
});
it('keeps role briefs separate while fitting a boardroom review into the bus', async () => {
  const worker = vi.fn<Worker>(async () => ({ text: 'a'.repeat(3000) }));
  const engine = new Missions(openDatabase(':memory:').db, worker);
  const m = engine.start('goal', ['one', 'two', 'three', 'four'], false, true, [
    'first role',
    'second role',
    'third role',
    'review role',
  ]);
  await vi.waitFor(() => expect(m.state).toBe('review'));
  const last = worker.mock.calls[3][1];
  expect(last).toContain('review role');
  expect(last).not.toContain('first role');
  expect(last.length).toBeLessThanOrEqual(4000);
});
it('keeps Muse clients, OpenAI, ChatGPT, Grok and every Grok desk independent', async () => {
  const { managedSeats } = await import('./engineering-seats.js');
  const { SEATS, seatKey } = await import('./seats.js');
  const labels = [
    'Muse CLI',
    'Muse for Windows',
    'Muse.ai web',
    'OpenAI',
    'ChatGPT',
    'Grok',
    'Grok Build',
    'Grok Bot',
  ];
  expect(labels.map(seatKey)).toEqual([
    'muse',
    'winmuse',
    'webmuse',
    'openai',
    'chatgpt',
    'grok',
    'grok-build',
    'leo',
  ]);
  const employees = [
    ...SEATS.map((x) => ({ status: 'active', busName: x.seat, harness: 'custom' })),
    { status: 'active', busName: 'new-bot', harness: 'grok' },
    { status: 'retired', busName: 'old-bot', harness: 'grok' },
  ];
  const active = managedSeats(employees as Parameters<typeof managedSeats>[0]);
  expect(active).toContain('new-bot');
  expect(active).not.toContain('old-bot');
  for (const spec of SEATS.filter((x) => x.grokButton)) expect(active).toContain(spec.seat);
  const register = vi.fn(async ({ name }: { name: string }) => ({ agent: name, endpoint: null }));
  await registerEngineering(
    active,
    async () => ({ bus: 'bus', endpoint: null, agents: [{ agent: 'Muse CLI' }, { agent: 'Grok Build' }] }),
    register,
  );
  const names = register.mock.calls.map((c) => c[0].name);
  expect(names).not.toContain('muse');
  expect(names).not.toContain('grok-build');
  expect(names).toEqual(
    expect.arrayContaining(['winmuse', 'webmuse', 'grok', 'leo', 'openai', 'chatgpt', 'new-bot']),
  );
});
