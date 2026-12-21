import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages/runtime.js';
import { caller } from '../messages/tools.js';
import { createToken, hashToken, revokeToken } from '../services/tokens.js';
import { mount, type RouteHarness } from '../test/http.js';
import { mcpRouter } from './mcp.js';
import { staypleRouter } from './stayple.js';

let hq: RouteHarness;
let mcp: RouteHarness;
const decision = 'We decided to keep exactly one schedule across all release clients.';
const privateContent = 'Private model prompt from an unrelated session';
const board = 'connecture_muse_board';
const history = 'connecture_muse_history';
const auth = (token: string) => ({ authorization: 'Bearer ' + token });

async function rpc(method: string, headers: Record<string, string> = {}, params: object = {}) {
  const res = await fetch(mcp.url + '?agent=webmuse', {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return res.json() as Promise<{
    result: { tools: { name: string }[]; isError?: boolean; content: { text: string }[] };
    error?: unknown;
  }>;
}

beforeAll(async () => {
  hq = await mount('/api/stayple', staypleRouter);
  mcp = await mount('/api/mcp', mcpRouter);
  const m = messages();
  const room = m.createChannel(m.viewer(), 'news', ['muse', 'winmuse']);
  m.store.append(room.id, { sender: caller(m, 'winmuse').id, text: decision, payload: { addressed: [caller(m, 'muse').id] } });
  m.store.journal.model('muse', 'fixture', privateContent)('received', 'private response');
  await rpc('initialize');
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await Promise.all([hq.close(), mcp.close()]); });

describe('server-side Muse access', () => {
  it('provides a narrow desktop view without prompts, highlights, inbox contents or the full HQ record', async () => {
    const res = await fetch(hq.url + '/watercooler');
    expect(res.headers.get('cache-control')).toContain('no-store');
    const data = await res.json() as { clients: { seat: string }[] };
    expect(Object.keys(data).sort()).toEqual(['clients', 'liveWindowMs', 'log']);
    expect(data.clients.map(c => c.seat)).toEqual(['winmuse', 'muse', 'webmuse']);
    expect(Object.keys(data.clients[0]).sort()).toEqual(['label', 'lastSeenAt', 'recent', 'seat']);
    expect(JSON.stringify(data)).not.toContain(decision);
    expect(JSON.stringify(data)).not.toContain(privateContent);
  });

  it('locks anonymous HQ, refuses human, service, unbound and wrong-scope credentials, rechecks revocation', async () => {
    const url = hq.url + '/muse/board';
    expect((await hq.get('/')).text).not.toContain(decision);
    expect((await hq.get('/muse/board?agent=muse')).body).toEqual({ locked: true });
    for (const agent of ['desk', 'wire', null, 'absent']) {
      const { token } = createToken({ name: 'denied', agent, scopes: ['mcp', 'chat'] });
      expect((await fetch(url, { headers: auth(token) })).status).toBe(403);
    }
    const { token: wrong } = createToken({ name: 'missing chat', agent: 'muse', scopes: ['mcp', 'bus:read'] });
    expect((await fetch(url, { headers: auth(wrong) })).status).toBe(403);
    const { token, record } = createToken({ name: 'allowed', agent: 'Muse CLI', scopes: ['chat', 'mcp'] });
    const res = await fetch(url, { headers: auth(token) });
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(await res.json()).toMatchObject({ agent: 'house/muse', pins: [{ excerpt: decision }] });
    const read = () => fetch(hq.url + '/muse/history', { method: 'POST', headers: auth(token) });
    const data = await (await read()).json();
    expect(data).toMatchObject({ agent: 'house/muse', entries: [{ direction: 'in', text: decision }] });
    expect(JSON.stringify(data)).not.toContain(privateContent);
    revokeToken(record.id);
    expect((await read()).status).toBe(403);
    expect((await fetch(url, { headers: auth(token) })).status).toBe(403);
  });

  it('never substitutes a local persona, a spoofed header or an MCP wildcard for a live token', async () => {
    vi.stubEnv('CONNECTURE_PUBLIC_TOOLS', '*');
    const { token, record } = createToken({ name: 'test-gate', agent: 'muse', scopes: ['mcp', 'chat'] });
    const headers = {
      'x-connecture-agent': 'muse', 'x-connecture-scope': 'public', 'x-connecture-scopes': 'chat,mcp',
      'x-connecture-token-id': record.id,
    };
    const list = async (extra: Record<string, string>) => {
      const response = await rpc('tools/list', extra);
      return response.result.tools.map((t: { name: string }) => t.name);
    };
    const call = (headers: Record<string, string>, name = board, args: object = {}) =>
      rpc('tools/call', headers, { name, arguments: args });
    for (const extra of [{}, headers]) {
      expect(await list(extra)).not.toContain(board);
      expect((await call(extra)).result.isError).toBe(true);
    }
    expect(await list(auth(token))).toEqual(expect.arrayContaining([board, history]));
    expect((await call(auth(token), history, { as: 'webmuse' })).result.isError).toBe(true);
    const proof = (stamp: number) => {
      const mac = createHmac('sha256', hashToken(token)).update(JSON.stringify(['muse', record.id, 'muse', stamp])).digest('hex');
      return { ...headers, 'x-connecture-muse-proof': stamp + '.' + mac };
    };
    const good = proof(Date.now());
    const reply = await call(good);
    expect(JSON.parse(reply.result.content[0].text)).toMatchObject({ agent: 'house/muse', pins: [{ excerpt: decision }] });
    expect(JSON.stringify(await call(good, history))).not.toContain(privateContent);
    expect((await call(proof(Date.now() - 90_000))).result.isError).toBe(true);
    expect((await call({ ...good, 'x-connecture-agent': 'webmuse' })).result.isError).toBe(true);
    expect((await call({ ...good, 'x-connecture-scopes': 'mcp' })).error).toBeDefined();
    revokeToken(record.id);
    expect((await call(good)).result.isError).toBe(true);
    expect(await list(auth(token))).not.toContain(history);
  });
});
