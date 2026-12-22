import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Stayple's load-bearing rules: evidence before Done, human gates, and the
 * harness-as-badge model. These are the ones that must not regress.
 */

describe('stayple', () => {
  let dir: string;
  let stayple: typeof import('./stayple.js').stayple;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'stayple-'));
    process.env.CONNECTURE_HOME = dir;
    process.env.HOME = dir;
    process.env.USERPROFILE = dir;
    // Isolate the store path by pointing HOME at the temp dir for this module.
    process.env.HOME = dir;
    process.env.USERPROFILE = dir;
    vi.resetModules();
    ({ stayple } = await import('./stayple.js'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('seeds a working company on first boot so the org chart is not empty', () => {
    const v = stayple.view();
    expect(v.company.name).toBe('Stayple');
    expect(v.employees.length).toBeGreaterThanOrEqual(8);
    expect(v.employees.every((e) => e.harness.length > 0)).toBe(true);
    expect(v.employees.filter((e) => e.harness === 'muse').map((e) => e.busName).sort()).toEqual(['muse', 'webmuse', 'winmuse']);
  });

  it('upgrades the old Muse lineup once and preserves existing ids and custom names', () => {
    const { company, goals, employees, tickets, log } = stayple.view();
    const cli = employees.find((e) => e.busName === 'muse')!;
    cli.name = 'Muse';
    const web = employees.find((e) => e.busName === 'webmuse')!;
    web.name = 'Custom web';
    writeFileSync(stayple.file, JSON.stringify({
      company, goals, tickets, log, employees: employees.filter((e) => e.busName !== 'winmuse'),
    }));
    const next = stayple.view().employees;
    expect(next.find((e) => e.id === cli.id)).toMatchObject({ name: 'Muse CLI', busName: 'muse' });
    expect(next.find((e) => e.id === web.id)).toEqual(web);
    expect(next.filter((e) => e.busName === 'winmuse')).toHaveLength(1);
    expect(stayple.view().employees).toEqual(next);
  });

  it('reconciles missing non-Grok seats on any saved company, without replacing badges', () => {
    const { company, goals, employees, tickets, log } = stayple.view();
    const missing = ['commandcode', 'freebuff', 'winmuse', 'webmuse'];
    const cli = employees.find(e => e.busName === 'muse')!;
    cli.name = 'My CLI';
    cli.status = 'parked';
    cli.busName = 'Muse CLI';
    writeFileSync(stayple.file, JSON.stringify({
      company, goals, tickets, log, employees: employees.filter(e => !missing.includes(e.busName ?? '')),
    }));
    const next = stayple.view().employees;
    expect(next.find(e => e.id === cli.id)).toEqual(cli);
    for (const seat of missing) expect(next.filter(e => e.busName === seat)).toHaveLength(1);
    expect(next.find(e => e.busName === 'commandcode')?.harness).toBe('commandcode');
    expect(next.filter(e => e.harness === 'muse')).toHaveLength(3);
    expect(stayple.view().employees).toEqual(next);
  });

  it('treats harness as a badge — hermes, grok, and muse are all employees', () => {
    const v = stayple.view();
    const kinds = new Set(v.employees.map((e) => e.harness));
    expect(kinds.has('hermes')).toBe(true);
    expect(kinds.has('grok')).toBe(true);
    expect(kinds.has('muse')).toBe(true);
  });

  it('hires an employee from any harness', () => {
    const emp = stayple.hire({
      name: 'Codex Sam',
      harness: 'codex',
      role: 'Reviewer',
      department: 'Engineering',
      busName: 'codex-sam',
    });
    expect(emp.harness).toBe('codex');
    expect(emp.status).toBe('active');
  });

  it('refuses Done without evidence', () => {
    const t = stayple.openTicket({ title: 'Ship the thing', brief: 'do it' });
    expect(() => stayple.complete(t.id, '')).toThrow(/evidence/i);
    const done = stayple.complete(t.id, 'PR #12 merged + screenshot');
    expect(done.status).toBe('done');
    expect(done.evidence).toContain('PR #12');
  });

  it('keeps human-gated tickets blocked until a human approves', () => {
    const t = stayple.openTicket({
      title: 'Send the newsletter',
      brief: '500 recipients',
      gate: 'human',
    });
    expect(() => stayple.complete(t.id, 'sent log')).toThrow(/human/i);
    const after = stayple.complete(t.id, 'message id abc', { humanApproved: true });
    expect(after.status).toBe('done');
  });

  it('unblock is the human yes', () => {
    const t = stayple.openTicket({ title: 'Pay the bill', brief: 'the electric bill', gate: 'human' });
    const cleared = stayple.unblock(t.id, 'Jeremy');
    expect(cleared.gate).toBe('none');
  });

  it('assigns work to an employee and tracks status', () => {
    const emp = stayple.hire({ name: 'Eve', harness: 'hermes', role: 'Status', department: 'Ops' });
    const t = stayple.openTicket({ title: 'Refresh hunt board', brief: 'pull the latest hunt table' });
    const a = stayple.assign(t.id, emp.id);
    expect(a.status).toBe('assigned');
    expect(a.assigneeId).toBe(emp.id);
    const p = stayple.setStatus(t.id, 'in_progress');
    expect(p.status).toBe('in_progress');
    expect(() => stayple.setStatus(t.id, 'done')).toThrow(/evidence/i);
  });

  it('parks and rehires without losing the employee', () => {
    const emp = stayple.hire({ name: 'Headshot', harness: 'local', role: 'Photos', department: 'Growth' });
    const parked = stayple.park(emp.id, 'parked until photo work');
    expect(parked.status).toBe('parked');
    const back = stayple.rehire(emp.id);
    expect(back.status).toBe('active');
  });

  it('opens with a mission, a short goal list, and reporting lines', () => {
    const v = stayple.view();
    expect(v.company.mission.length).toBeGreaterThan(20);
    expect(v.goals.map((g) => g.id)).toEqual(['g-wire', 'g-receipt', 'g-week']);
    const byBus = (name: string) => v.employees.find((e) => e.busName === name);
    const leo = byBus('leo');
    const hermes = byBus('hermes-bot');
    const grok = byBus('grok-build');
    const cynthia = byBus('cynthia-res');
    const muse = byBus('muse');
    const annie = byBus('annie++');
    const taproot = byBus('taproot');
    const gaddesk = byBus('gaddesk');
    const cursor = byBus('cursor');
    const gemini = byBus('gemini');
    const webmuse = byBus('webmuse');
    expect(leo?.reportsTo).toBeNull();
    expect(hermes?.reportsTo).toBe(leo?.id);
    expect(grok?.reportsTo).toBe(hermes?.id);
    expect(muse?.reportsTo).toBe(cynthia?.id);
    expect(annie?.reportsTo).toBe(taproot?.id);
    expect(gaddesk?.reportsTo).toBe(leo?.id);
    expect(cursor?.reportsTo).toBeNull();
    expect(gemini?.reportsTo).toBeNull();
    expect(webmuse?.reportsTo).toBeNull();
  });

  it('lets a ticket point at a goal and refuses an unknown one', () => {
    const v = stayple.view();
    const goal = v.goals[0];
    const t = stayple.openTicket({ title: 'Sit on the wire', brief: 'listen', goalId: goal.id });
    expect(t.goalId).toBe(goal.id);
    expect(() => stayple.openTicket({ title: 'Nope', goalId: 'missing' })).toThrow(/no such goal/i);
    const cleared = stayple.pointAtGoal(t.id, null);
    expect(cleared.goalId).toBeNull();
    const again = stayple.pointAtGoal(t.id, v.goals[1].id);
    expect(again.goalId).toBe(v.goals[1].id);
  });

  it('refuses a second checkout while the ticket is in progress', () => {
    const a = stayple.hire({ name: 'Ada', harness: 'hermes', role: 'One', department: 'Engineering' });
    const b = stayple.hire({ name: 'Bea', harness: 'grok', role: 'Two', department: 'Engineering' });
    const t = stayple.openTicket({ title: 'Hold the lock', brief: 'one seat' });
    const held = stayple.checkout(t.id, a.id);
    expect(held.status).toBe('in_progress');
    expect(held.assigneeId).toBe(a.id);
    expect(stayple.checkout(t.id, a.id).assigneeId).toBe(a.id);
    expect(() => stayple.checkout(t.id, b.id)).toThrow(/already checked out by Ada/i);
    expect(() => stayple.assign(t.id, b.id)).toThrow(/already checked out by Ada/i);
    const still = stayple.view().tickets.find((x) => x.id === t.id);
    expect(still?.assigneeId).toBe(a.id);
    expect(still?.status).toBe('in_progress');
  });

  it('still requires evidence and a human gate after checkout', () => {
    const a = stayple.hire({ name: 'Ada', harness: 'hermes', role: 'One', department: 'Engineering' });
    const open = stayple.openTicket({ title: 'Ship quietly', brief: 'no receipt yet' });
    stayple.checkout(open.id, a.id);
    expect(() => stayple.complete(open.id, '')).toThrow(/evidence/i);
    const gated = stayple.openTicket({ title: 'Send it', brief: 'mail', gate: 'human' });
    stayple.checkout(gated.id, a.id);
    expect(() => stayple.complete(gated.id, 'smtp log')).toThrow(/human/i);
    const done = stayple.complete(gated.id, 'smtp log', { humanApproved: true });
    expect(done.status).toBe('done');
    expect(done.evidence).toBe('smtp log');
  });

  it('migrates an existing company without dropping employees or tickets', async () => {
    const prior = {
      company: {
        name: 'Stayple',
        motto: 'keep me',
        foundedAt: '2020-01-01T00:00:00.000Z',
        departments: ['Ops'],
      },
      employees: [
        {
          id: 'emp-leo',
          name: 'Leo-Bot',
          harness: 'hermes',
          role: 'Dispatch lead',
          department: 'Dispatch',
          busName: 'leo',
          status: 'active',
          hiredAt: '2020-01-01T00:00:00.000Z',
          notes: 'keep',
        },
        {
          id: 'emp-hermes',
          name: 'Hermes',
          harness: 'hermes',
          role: 'Coding partner',
          department: 'Engineering',
          busName: 'hermes-bot',
          status: 'active',
          hiredAt: '2020-01-01T00:00:00.000Z',
          notes: '',
        },
      ],
      tickets: [
        {
          id: 't-old',
          title: 'Old work',
          brief: 'do not drop',
          department: 'Ops',
          assigneeId: 'emp-leo',
          status: 'assigned',
          gate: 'none',
          evidence: null,
          createdAt: '2020-01-02T00:00:00.000Z',
          updatedAt: '2020-01-02T00:00:00.000Z',
        },
      ],
      log: [{ at: '2020-01-01T00:00:00.000Z', kind: 'founded', detail: 'company opened' }],
    };
    writeFileSync(join(dir, 'stayple.json'), JSON.stringify(prior));
    vi.resetModules();
    const mod = await import('./stayple.js');
    const v = mod.stayple.view();
    expect(v.employees.slice(0, 2).map((e) => e.id)).toEqual(['emp-leo', 'emp-hermes']);
    expect(v.employees[0].notes).toBe('keep');
    expect(v.employees[1].reportsTo).toBe('emp-leo');
    expect(v.employees[0].reportsTo).toBeNull();
    expect(v.tickets).toHaveLength(1);
    expect(v.tickets[0].id).toBe('t-old');
    expect(v.tickets[0].title).toBe('Old work');
    expect(v.tickets[0].goalId).toBeNull();
    expect(v.tickets[0].assigneeId).toBe('emp-leo');
    expect(v.company.motto).toBe('keep me');
    expect(v.company.mission.length).toBeGreaterThan(20);
    expect(v.goals.length).toBe(3);
    const disk = JSON.parse(readFileSync(join(dir, 'stayple.json'), 'utf-8')) as {
      employees: { id: string }[];
      tickets: { id: string; goalId: string | null }[];
    };
    expect(disk.employees.map((e) => e.id)).toEqual(v.employees.map(e => e.id));
    expect(disk.tickets[0].goalId).toBeNull();
  });
});
