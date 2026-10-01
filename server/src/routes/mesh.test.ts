import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type RouteHarness } from '../test/http.js';

const state = vi.hoisted(() => ({ credentials: {} as Record<string, string> }));

vi.mock('../store.js', () => ({
  store: { get: () => ({ credentials: state.credentials }) },
}));

let h: RouteHarness;

beforeEach(async () => {
  vi.resetModules();
  const { meshRouter } = await import('./mesh.js');
  h = await mount('/api/mesh', meshRouter);
});

afterEach(async () => {
  await h.close();
});

describe('POST /api/mesh/collect', () => {
  it('harvests a week card without DMing every seat', async () => {
    const { status, body } = await h.post('/collect', {
      since: '2026-09-22',
      until: '2026-09-28',
      ask: false,
      waitMs: 0,
    });
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.asked).toBe(false);
    expect(body.week).toEqual({ since: '2026-09-22', until: '2026-09-28', tz: 'America/Chicago' });
    expect(body.markdown).toMatch(/^# Desk week 2026-09-22/);
    expect(Array.isArray(body.seats)).toBe(true);
  });
});

describe('GET /api/mesh/collect', () => {
  it('returns the last harvest after one has run', async () => {
    await h.post('/collect', { since: '2026-09-22', until: '2026-09-28', ask: false, waitMs: 0 });
    const { status, body } = await h.get('/collect');
    expect(status).toBe(200);
    expect(body.markdown).toMatch(/Desk week 2026-09-22/);
  });
});
