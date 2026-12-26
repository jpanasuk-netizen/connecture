import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type RouteHarness } from '../test/http.js';
import { startMockBus, type MockBus } from '../test/mock-bus.js';

/**
 * The bus router over HTTP.
 *
 * The three things only true here: the *writes* connecture offers beyond posting
 * (retire/unretire), the archive read, and the one error shape everything uses.
 * The roster maths and the archive's internals have their own unit tests — this
 * covers what a caller actually gets back, status codes included.
 *
 * Module state is reset per test for the same reason as in `inbox.test.ts`: the
 * roster and the archive are singletons that read a file at construction, so a
 * shared instance would carry one test's retirements into the next.
 */

const home = process.env.CONNECTURE_HOME as string;

const state = vi.hoisted(() => ({ credentials: {} as Record<string, string> }));

vi.mock('../store.js', () => ({
  store: { get: () => ({ credentials: state.credentials }) },
}));

let bus: MockBus;
let h: RouteHarness;

beforeEach(async () => {
  vi.resetModules();
  rmSync(join(home, 'roster.json'), { force: true });
  rmSync(join(home, 'bus-log.jsonl'), { force: true });
  rmSync(join(home, 'outbox.json'), { force: true });
  rmSync(join(home, 'delivery.json'), { force: true });
  bus = await startMockBus({
    agents: [
      { agent: 'Muse', role: 'agent', ts: 1_000 },
      { agent: 'leo', role: 'agent', ts: 900 },
      // A duplicate registration: the bus keeps every record, so the roster has
      // to collapse the row without losing the count.
      { agent: 'leo', role: 'agent', ts: 800 },
    ],
  });
  state.credentials = { CONNECTURE_BUS_URL: bus.url, CONNECTURE_BUS_KEY: bus.key };
  const { busRouter } = await import('./bus.js');
  h = await mount('/api/bus', busRouter);
});

afterEach(async () => {
  await h.close();
  await bus.close();
});

describe('known seats in the published roster', () => {
  it('shows every non-Grok seat without inventing registration, and folds real alias traffic', async () => {
    bus.setFrames([
      { id: 1, from: 'Command Code', topic: 'watercooler', text: 'Hi', ts: Date.now() / 1000 },
      { id: 2, from: 'Muse Windows app', topic: 'status', text: 'Ready', ts: Date.now() / 1000 },
      { id: 3, from: 'Muse.ai', topic: 'status', text: 'Ready', ts: Date.now() / 1000 },
    ]);
    const { body } = await h.get('/agents');
    expect(body.agents).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: 'commandcode', label: 'Command Code', activity: 'live', registered: false }),
      expect.objectContaining({ agent: 'freebuff', activity: 'unseen', lastSeenAt: null, registered: false }),
      expect.objectContaining({ agent: 'muse', registered: true }),
      expect.objectContaining({ agent: 'winmuse', activity: 'live' }),
      expect.objectContaining({ agent: 'webmuse', activity: 'live' }),
    ]));
    expect(body.agents.filter((a: { agent: string }) => a.agent === 'muse')).toHaveLength(1);
    expect(body.events).toBe(3);
    const text = await h.get('/summary?format=text');
    expect(text.text).toContain('freebuff');
    expect(text.text).toContain('unseen');
  });
});

describe('POST /api/bus/agents/:name/retire', () => {
  it('holds a name back from the roster while still reporting that it is held back', async () => {
    const retired = await h.post('/agents/leo/retire', { note: 'tried and abandoned' });
    expect(retired.status).toBe(201);

    const { status, body } = await h.get('/agents');

    expect(status).toBe(200);
    // Gone from what is republished…
    expect(body.agents.map((a: { agent: string }) => a.agent)).not.toContain('leo');
    expect(body.agents).toContainEqual(expect.objectContaining({ agent: 'muse', registered: true }));
    // …but named, with its reason, so the roster never looks like the bus holds
    // fewer agents than it does.
    expect(body.retired).toEqual([
      { name: 'leo', note: 'tried and abandoned', retiredAt: expect.any(String) },
    ]);
    // Duplicate registrations collapse into one row; the count stays honest.
    expect(body.events).toBe(3);
  });

  it('persists the retirement to a private file, and keeps the record’s identity', async () => {
    const first = await h.post('/agents/Leo/retire', { note: 'abandoned' });
    expect(first.status).toBe(201);

    // Durable, not just in memory: the whole point over the environment variable.
    const file = join(home, 'roster.json');
    expect(existsSync(file)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(file, 'utf8')).retired.leo).toMatchObject({
      name: 'Leo',
      note: 'abandoned',
    });

    // Retiring something already retired keeps when it happened and how it was
    // written, and only takes a new reason.
    const again = await h.post('/agents/leo/retire', { note: 'still abandoned' });
    expect(again.body.retired.name).toBe('Leo');
    expect(again.body.retired.retiredAt).toBe(first.body.retired.retiredAt);
    expect(again.body.retired.note).toBe('still abandoned');
  });

  it('reports retired names in the text view too, rather than only in JSON', async () => {
    await h.post('/agents/leo/retire', { note: 'abandoned' });
    const text = await h.get('/summary?format=text');

    expect(text.type).toContain('text/plain');
    expect(text.text).toMatch(/Retired \(1\) — on the bus, not republished:/);
  });
});

describe('DELETE /api/bus/agents/:name/retire', () => {
  it('restores a name, then says there is nothing left to restore', async () => {
    await h.post('/agents/leo/retire', { note: 'abandoned' });

    const back = await h.del('/agents/leo/retire');
    expect(back.status).toBe(200);
    expect(back.body).toEqual({ ok: true, name: 'leo', roster: [] });

    const gone = await h.del('/agents/leo/retire');
    expect(gone.status).toBe(404);
    expect(gone.body.error).toBe('not retired: leo');
  });

  it('is not reachable by GET, so nothing can retire a name by navigation', async () => {
    // Only POST and DELETE exist on this path. A GET falling through to a 404 is
    // the point: there is no read that changes the roster.
    expect((await h.get('/agents/leo/retire')).status).toBe(404);
  });
});

describe('GET /api/bus/archive', () => {
  it('answers without touching the bus, because history is for when the bus is gone', async () => {
    const { status, body } = await h.get('/archive');

    expect(status).toBe(200);
    expect(body).toMatchObject({ kept: 0, capacity: 2000, messages: [], resets: 0, skipped: 0 });
    expect(body.archive.file).toContain('bus-log.jsonl');
    // No read loop runs in a test, and the archive still answers.
    expect(body.archive.running).toBe(false);
    expect(bus.requests).toEqual([]);
  });

  it('stores what a capture sees, and pages and filters on its own seq', async () => {
    bus.setFrames([
      { id: 1, from: 'Muse', to: '*', topic: 'default', text: 'one' },
      { id: 2, from: 'leo', to: 'hermes', topic: 'task/x', text: 'two' },
    ]);

    const captured = await h.post('/archive/capture');
    expect(captured.status).toBe(200);
    expect(captured.body.added).toBe(2);

    const all = await h.get('/archive');
    expect(all.body.messages.map((f: { text: string }) => f.text)).toEqual(['one', 'two']);
    // `seq` is the archive's own counter, and it is what the cursor means.
    expect(all.body.messages.map((f: { seq: number }) => f.seq)).toEqual([1, 2]);
    expect(all.body.kept).toBe(2);

    const filtered = await h.get('/archive?topic=task/x');
    expect(filtered.body.messages.map((f: { text: string }) => f.text)).toEqual(['two']);
  });
});

describe('POST /api/bus/messages collect intercept', () => {
  it('harvests a week card instead of posting the collect phrase as chatter', async () => {
    const posted = await h.post('/messages', {
      from: 'desk',
      text: 'go collect all this information from the bots',
      since: '2026-09-22',
      until: '2026-09-28',
      ask: false,
      waitMs: 0,
    });
    expect(posted.status).toBe(200);
    expect(posted.body.intercepted).toBe('collect');
    expect(posted.body.collect.markdown).toMatch(/Desk week 2026-09-22/);
  });
});

describe('GET /api/bus/messages', () => {
  it('filters over the widest window the bus will give, not over the caller’s limit', async () => {
    bus.setFrames([
      { id: 1, from: 'Muse', to: '*', topic: 'default', text: 'chatter' },
      { id: 2, from: 'Muse', to: '*', topic: 'task/x', text: 'the one' },
      { id: 3, from: 'leo', to: '*', topic: 'default', text: 'more chatter' },
    ]);

    const { status, body } = await h.get('/messages?topic=task/x&limit=1');

    expect(status).toBe(200);
    expect(body.messages.map((m: { text: string }) => m.text)).toEqual(['the one']);
    // The window asked of the bus is the widest it offers, so a narrow limit
    // cannot hide the match.
    expect(bus.requests).toContain('GET /v1/messages');
  });
});

describe('when the bus is unreachable', () => {
  it('falls back instead of 502 — history and the outbox stay readable', async () => {
    const dead = await startMockBus();
    state.credentials = { CONNECTURE_BUS_URL: dead.url, CONNECTURE_BUS_KEY: dead.key };
    await dead.close();

    const { status, body } = await h.get('/agents');

    expect(status).toBe(200);
    expect(body.degraded).toBe(true);
    expect(body.source).toBe('fallback');
    expect(body.error).toMatch(/no bus listening at .*is hermes-aibus running\?/);
    expect(body.agents).toContainEqual(expect.objectContaining({ agent: 'webmuse', activity: 'unseen', registered: false }));
  });

  it('accepts a send into the outbox so a DM is not lost', async () => {
    const dead = await startMockBus();
    state.credentials = { CONNECTURE_BUS_URL: dead.url, CONNECTURE_BUS_KEY: dead.key };
    await dead.close();

    const posted = await h.post('/messages', { from: 'leo', to: 'muse', text: 'still talking' });
    expect(posted.status).toBe(202);
    expect(posted.body.queued).toBe(true);
    expect(posted.body.delivered).toBe(false);
    expect(posted.body.mid).toMatch(/^m-/);
  });
});
