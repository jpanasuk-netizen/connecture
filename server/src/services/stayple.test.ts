import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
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
});
