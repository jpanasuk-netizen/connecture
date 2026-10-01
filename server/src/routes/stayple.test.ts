import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mount, type RouteHarness } from '../test/http.js';

describe('stayple routes', () => {
  let dir: string;
  let harness: RouteHarness;
  let stayple: typeof import('../services/stayple.js').stayple;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'stayple-route-'));
    process.env.CONNECTURE_HOME = dir;
    vi.resetModules();
    ({ stayple } = await import('../services/stayple.js'));
    const { staypleRouter } = await import('./stayple.js');
    harness = await mount('/api/stayple', staypleRouter);
  });

  afterEach(async () => {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns goals, reporting lines, and a wire pulse that is live or silent', async () => {
    const res = await harness.get('/');
    expect(res.status).toBe(200);
    expect(res.body.company.mission.length).toBeGreaterThan(20);
    expect(res.body.goals.length).toBeGreaterThan(0);
    const leo = res.body.employees.find((e: { busName: string }) => e.busName === 'leo');
    const hermes = res.body.employees.find((e: { busName: string }) => e.busName === 'hermes-bot');
    expect(leo.reportsTo).toBeNull();
    expect(hermes.reportsTo).toBe(leo.id);
    expect(res.body.wire.source).toBe('archive');
    expect(res.body.wire.seats.length).toBe(res.body.employees.length);
    for (const seat of res.body.wire.seats) {
      expect(['live', 'silent']).toContain(seat.pulse);
    }
  });

  it('refuses a second checkout with 409', async () => {
    const a = stayple.hire({ name: 'Ada', harness: 'hermes', role: 'One', department: 'Engineering' });
    const b = stayple.hire({ name: 'Bea', harness: 'grok', role: 'Two', department: 'Engineering' });
    const opened = await harness.post('/tickets', { title: 'Lock me', brief: 'one seat' });
    expect(opened.status).toBe(201);
    const id = opened.body.ticket.id as string;
    const first = await harness.post(`/tickets/${id}/checkout`, { assigneeId: a.id });
    expect(first.status).toBe(200);
    expect(first.body.ticket.status).toBe('in_progress');
    expect(first.body.ticket.assigneeId).toBe(a.id);
    const second = await harness.post(`/tickets/${id}/checkout`, { assigneeId: b.id });
    expect(second.status).toBe(409);
    expect(second.body.error).toMatch(/already checked out by Ada/i);
  });
});
