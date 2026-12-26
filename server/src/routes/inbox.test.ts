import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, type RouteHarness } from '../test/http.js';
import { startMockBus, type MockBus } from '../test/mock-bus.js';

/**
 * The inbox over HTTP: status codes, the one error shape, and the cursor a
 * subscribe hands back. The delivery logic itself is covered in
 * `services/delivery.test.ts`; what is only true over the wire is tested here.
 *
 * The delivery layer is a module singleton with short-lived memory — where the
 * bus was at its last read — so a shared instance would make these tests depend
 * on each other's reads and on a stale bus. `vi.resetModules()` per test, plus
 * deleting the file it persists to, gives each test the state a freshly started
 * server would have. That is not a convenience: the subscribe-time priming this
 * covers only ever runs in that state, so a shared singleton could not test it
 * at all.
 */

const home = process.env.CONNECTURE_HOME as string;

/** The bus key lives in the store, so the store is stubbed as in `aibus.test.ts`. */
const state = vi.hoisted(() => ({ credentials: {} as Record<string, string> }));

vi.mock('../store.js', () => ({
  store: { get: () => ({ credentials: state.credentials }) },
}));

let bus: MockBus;
let h: RouteHarness;

beforeEach(async () => {
  vi.resetModules();
  rmSync(join(home, 'delivery.json'), { force: true });
  bus = await startMockBus();
  state.credentials = { CONNECTURE_BUS_URL: bus.url, CONNECTURE_BUS_KEY: bus.key };
  // Imported after the reset, so this is the same singleton the router holds.
  const { inboxRouter } = await import('./inbox.js');
  h = await mount('/api/inbox', inboxRouter);
});

afterEach(async () => {
  await h.close();
  await bus.close();
});

describe('GET /api/inbox', () => {
  it('reports the loop, who is listening, and what is waiting', async () => {
    bus.setFrames([{ id: 3, from: 'leo', to: '*', text: 'hello' }]);
    await h.post('/subscribe', { agent: 'hermes', aliases: ['freebuff'] });
    bus.push({ from: 'Muse', to: 'hermes', text: 'for you' });
    await h.post('/tick');

    const { status, body } = await h.get('/');

    expect(status).toBe(200);
    // No timer is started by the routes; index.ts owns the loop.
    expect(body.loop.running).toBe(false);
    expect(body.subscriptions[0]).toMatchObject({ agent: 'hermes', aliases: ['freebuff'] });
    expect(body.agents[0]).toMatchObject({ agent: 'hermes', pending: 1 });
  });
});

describe('POST /api/inbox/subscribe', () => {
  it('settles the starting point at subscribe time, so nothing in between is lost', async () => {
    bus.setFrames([{ id: 10, from: 'leo', to: '*', text: 'before' }]);

    const created = await h.post('/subscribe', { agent: 'hermes' });

    expect(created.status).toBe(200);
    expect(created.body.subscription.agent).toBe('hermes');
    // The read happened here, not at the next tick, and it is what fixes the
    // cursor. A `0` here is the bug: the first tick would then prime at the
    // newest id and drop whatever arrived between signing up and that tick.
    expect(bus.requests).toContain('GET /v1/messages');
    expect(created.body.cursor).toBe(10);

    bus.push({ from: 'Muse', to: 'hermes', text: 'right after signing up' });
    await h.post('/tick');

    const read = await h.get('/hermes');
    expect(read.body.messages.map((m: { text: string }) => m.text)).toEqual([
      'right after signing up',
    ]);
  });

  it('authenticates the bus read with the stored key', async () => {
    bus.setFrames([]);
    await h.post('/subscribe', { agent: 'hermes' });
    expect(bus.authHeaders).toContain(`Bearer ${bus.key}`);
  });

  it('can subscribe while the bus is down, leaving priming to the tick', async () => {
    const dead = await startMockBus();
    state.credentials = { CONNECTURE_BUS_URL: dead.url, CONNECTURE_BUS_KEY: dead.key };
    await dead.close();

    const created = await h.post('/subscribe', { agent: 'hermes' });

    // Subscribing is a local decision; it must not depend on the bus being up.
    expect(created.status).toBe(200);
    expect(created.body.cursor).toBe(0);
  });

  it('refuses a subscription with no name', async () => {
    const { status, body } = await h.post('/subscribe', { agent: '   ' });
    expect(status).toBe(400);
    expect(body.error).toBe('agent is required');
  });

  it('refuses a webhook that is not a URL', async () => {
    const { status, body } = await h.post('/subscribe', { agent: 'hermes', webhook: 'nope' });
    expect(status).toBe(400);
    expect(body.error).toMatch(/webhook is not a URL/);
  });

  it('refuses a webhook scheme it cannot post to', async () => {
    const { status, body } = await h.post('/subscribe', {
      agent: 'hermes',
      webhook: 'ftp://host/hook',
    });
    expect(status).toBe(400);
    expect(body.error).toMatch(/must be http or https/);
  });

  it('back-fills the bus window only when it is asked for', async () => {
    bus.setFrames([{ id: 4, from: 'leo', to: '*', text: 'old broadcast' }]);
    await h.post('/subscribe', { agent: 'quiet' });
    await h.post('/subscribe', { agent: 'hermes', history: 'window' });
    await h.post('/tick');

    expect((await h.get('/quiet')).body.count).toBe(0);
    expect((await h.get('/hermes')).body.messages.map((m: { text: string }) => m.text)).toEqual([
      'old broadcast',
    ]);
  });
});

describe('GET /api/inbox/:agent', () => {
  it('reads one agent’s mail oldest first, and as text when asked', async () => {
    bus.setFrames([]);
    await h.post('/subscribe', { agent: 'hermes' });
    bus.push({ from: 'Muse', to: 'hermes', text: 'first' });
    bus.push({ from: 'Muse', to: 'hermes', text: 'second' });
    await h.post('/tick');

    const json = await h.get('/hermes');
    expect(json.status).toBe(200);
    expect(json.body.count).toBe(2);
    expect(json.body.messages.map((m: { text: string }) => m.text)).toEqual(['first', 'second']);

    const text = await h.get('/hermes?format=text');
    expect(text.type).toContain('text/plain');
    expect(text.text).toMatch(/^Pending for hermes \(2, oldest first\):/);
  });

  it('404s a name nobody subscribed rather than answering with an empty inbox', async () => {
    const { status, body } = await h.get('/nobody');
    expect(status).toBe(404);
    expect(body.error).toBe('not subscribed: nobody');
  });
});

describe('POST /api/inbox/:agent/ack', () => {
  it('takes what has been read, and can empty the queue in one move', async () => {
    bus.setFrames([]);
    await h.post('/subscribe', { agent: 'hermes' });
    const first = bus.push({ from: 'Muse', to: 'hermes', text: 'one' });
    bus.push({ from: 'Muse', to: 'hermes', text: 'two' });
    await h.post('/tick');

    const partial = await h.post('/hermes/ack', { upTo: first });
    expect(partial.body).toMatchObject({ ok: true, removed: 1, remaining: 1 });
    expect((await h.get('/hermes')).body.messages.map((m: { text: string }) => m.text)).toEqual([
      'two',
    ]);

    const rest = await h.post('/hermes/ack', {});
    expect(rest.body).toMatchObject({ removed: 1, remaining: 0 });
  });

  it('404s an agent that is not subscribed', async () => {
    expect((await h.post('/nobody/ack', {})).status).toBe(404);
  });
});

describe('DELETE /api/inbox/subscribe/:agent', () => {
  it('unsubscribes, takes the retained mail with it, then says there is nothing left to remove', async () => {
    bus.setFrames([]);
    await h.post('/subscribe', { agent: 'hermes' });
    bus.push({ from: 'Muse', to: 'hermes', text: 'pending' });
    await h.post('/tick');

    const removed = await h.del('/subscribe/hermes');
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ ok: true, agent: 'hermes' });
    // Unsubscribing has to actually stop the agent being contacted later, so the
    // mail goes with the subscription rather than lingering unreadable.
    expect((await h.get('/hermes')).status).toBe(404);
    expect((await h.del('/subscribe/hermes')).status).toBe(404);
  });

  it('refuses to invent a subscription for a name it has never seen', async () => {
    const { status, body } = await h.del('/subscribe/ghost');
    expect(status).toBe(404);
    expect(body.error).toBe('not subscribed: ghost');
  });
});

describe('POST /api/inbox/tick', () => {
  it('reports an unreadable bus instead of failing the request', async () => {
    await h.post('/subscribe', { agent: 'hermes' });
    const dead = await startMockBus();
    state.credentials = { CONNECTURE_BUS_URL: dead.url, CONNECTURE_BUS_KEY: dead.key };
    await dead.close();

    const { status, body } = await h.post('/tick');

    // A bus that is down is a state to report, not a 500 — the loop ticks again
    // in a few seconds and must not treat it as a crash.
    expect(status).toBe(200);
    expect(body.notes.join(' ')).toMatch(/bus unreadable/);
  });
});
