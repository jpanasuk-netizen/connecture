import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The store is stubbed rather than written to: a test must never touch the
 * real `state.json` and its stored bus key.
 */
const state = vi.hoisted(() => ({
  credentials: {} as Record<string, string>,
}));

vi.mock('../store.js', () => ({
  store: { get: () => ({ credentials: state.credentials }) },
}));

const { busAgents, busConfig, busRead, busRegister, busSend } = await import('./aibus.js');

const KEY = `aibus_${'k'.repeat(40)}`;

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(handler(url, init));
  });
  return calls;
}

const jsonOk = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  state.credentials = { CONNECTURE_BUS_URL: 'http://bus.test:9999', CONNECTURE_BUS_KEY: KEY };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('busConfig', () => {
  it('reads the URL and key the Connecture Bus connector stores', () => {
    expect(busConfig()).toEqual({ url: 'http://bus.test:9999', key: KEY });
  });

  it('falls back to the documented local endpoint', () => {
    state.credentials = { CONNECTURE_BUS_KEY: KEY };
    expect(busConfig().url).toBe('http://127.0.0.1:8787');
  });

  it('strips a trailing slash so paths never double up', () => {
    state.credentials = { CONNECTURE_BUS_URL: 'http://bus.test:9999/', CONNECTURE_BUS_KEY: KEY };
    expect(busConfig().url).toBe('http://bus.test:9999');
  });
});

describe('missing credentials', () => {
  it('explains how to set the key rather than sending an unauthenticated request', async () => {
    state.credentials = { CONNECTURE_BUS_URL: 'http://bus.test:9999' };
    const calls = stubFetch(() => jsonOk({}));
    await expect(busAgents()).rejects.toThrow(/no bus key stored.*Connecture Bus/s);
    expect(calls).toHaveLength(0);
  });
});

describe('busAgents', () => {
  it('authenticates and reports the roster', async () => {
    const calls = stubFetch(() =>
      jsonOk({
        bus: 'hermes-aibus',
        endpoint: 'http://127.0.0.1:3300',
        agents: [{ agent: 'Muse', ts: 2, role: 'agent', model: 'mimo' }],
      }),
    );
    const roster = await busAgents();
    expect(roster.bus).toBe('hermes-aibus');
    expect(roster.agents[0].agent).toBe('Muse');
    expect(calls[0].url).toBe('http://bus.test:9999/v1/info');
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
  });
});

describe('busRead', () => {
  it('returns the tail of the history, oldest first', async () => {
    stubFetch(() =>
      jsonOk({ messages: [{ id: 1 }, { id: 2 }, { id: 3 }] }),
    );
    const messages = await busRead(2);
    expect(messages.map((m) => m.id)).toEqual([2, 3]);
  });

  it('clamps a silly limit instead of passing it through', async () => {
    stubFetch(() => jsonOk({ messages: Array.from({ length: 50 }, (_, i) => ({ id: i })) }));
    expect(await busRead(9999)).toHaveLength(50);
    expect(await busRead(0)).toHaveLength(1);
    expect(await busRead(Number.NaN)).toHaveLength(20);
  });

  it('tolerates a body with no messages key', async () => {
    stubFetch(() => jsonOk({}));
    expect(await busRead()).toEqual([]);
  });
});

describe('busSend', () => {
  it('posts the message and returns the bus id', async () => {
    const calls = stubFetch((_url, init) => {
      const sent = JSON.parse(String(init?.body));
      return jsonOk({ ok: true, id: 7, echo: sent });
    });
    const posted = await busSend({ from: 'Muse', text: 'handing off', topic: 'handoff' });
    expect(posted.id).toBe(7);
    const body = JSON.parse(String(calls[0].init?.body));
    expect(calls[0].init?.method).toBe('POST');
    expect(body).toMatchObject({ type: 'message', from: 'Muse', to: '*', topic: 'handoff', text: 'handing off' });
  });

  it('includes a payload only when one is given', async () => {
    const calls = stubFetch(() => jsonOk({ ok: true, id: 1 }));
    await busSend({ from: 'Muse', text: 'x' });
    expect(JSON.parse(String(calls[0].init?.body))).not.toHaveProperty('payload');

    await busSend({ from: 'Muse', text: 'x', payload: { status: 'blocked' } });
    expect(JSON.parse(String(calls[1].init?.body)).payload).toEqual({ status: 'blocked' });
  });

  it('honours an explicit recipient', async () => {
    const calls = stubFetch(() => jsonOk({ ok: true, id: 1 }));
    await busSend({ from: 'Muse', to: 'hermes', text: 'x' });
    expect(JSON.parse(String(calls[0].init?.body)).to).toBe('hermes');
  });
});

describe('busRegister', () => {
  it('announces the agent with its role', async () => {
    const calls = stubFetch(() => jsonOk({ ok: true, agent: 'Muse', endpoint: 'http://127.0.0.1:8787' }));
    const result = await busRegister({ name: 'Muse', model: 'mimo' });
    expect(result.agent).toBe('Muse');
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({ name: 'Muse', role: 'agent', model: 'mimo' });
  });

  it('omits empty optional fields', async () => {
    const calls = stubFetch(() => jsonOk({ ok: true, agent: 'Muse' }));
    await busRegister({ name: 'Muse' });
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body).not.toHaveProperty('model');
    expect(body).not.toHaveProperty('note');
  });
});

describe('failures are explained, not just reported', () => {
  it('names the fix when the bus is not running', async () => {
    stubFetch(() => {
      throw new TypeError('fetch failed');
    });
    await expect(busAgents()).rejects.toThrow(/no bus listening at http:\/\/bus\.test:9999.*hermes-aibus running/s);
  });

  it('names the fix when the key is rejected', async () => {
    stubFetch(() => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }));
    await expect(busRead()).rejects.toThrow(/rejected the stored key/);
  });

  it('carries the status for any other HTTP failure', async () => {
    stubFetch(() => new Response('boom', { status: 500 }));
    await expect(busRead()).rejects.toThrow(/HTTP 500: boom/);
  });

  it('rejects a non-JSON reply rather than returning it', async () => {
    stubFetch(() => new Response('<html>nope</html>', { status: 200 }));
    await expect(busRead()).rejects.toThrow(/not JSON/);
  });
});
