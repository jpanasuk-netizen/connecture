import { createHmac } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { messages } from '../messages/runtime.js';
import { caller } from '../messages/tools.js';
import { configurePool, writingBudget } from '../messages/watercooler-budget.js';
import { SEATS } from '../services/seats.js';
import { createToken, hashToken, revokeToken } from '../services/tokens.js';
import { mount, type RouteHarness } from '../test/http.js';
import { mcpRouter } from './mcp.js';
import { staypleRouter } from './stayple.js';
import { tokensRouter } from './tokens.js';

let hq: RouteHarness;
let mcp: RouteHarness;
const decision = 'We decided to keep exactly one schedule across all release clients.';
const privateContent = 'Private model prompt from an unrelated session';
const board = 'connecture_muse_board';
const history = 'connecture_muse_history';
const [readBoard, readHistory, write] = ['connecture_watercooler_board', 'connecture_watercooler_history', 'connecture_watercooler_post'];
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

describe('agent Watercooler access', () => {
  it('provides a narrow desktop view without prompts, highlights, inbox contents or the full HQ record', async () => {
    const res = await fetch(hq.url + '/watercooler');
    expect(res.headers.get('cache-control')).toContain('no-store');
    const data = await res.json() as { clients: { seat: string }[] };
    expect(Object.keys(data).sort()).toEqual(['budget', 'clients', 'liveWindowMs', 'log']);
    expect(data.clients.map(c => c.seat).sort()).toEqual(SEATS.map(c => c.seat).sort());
    expect(Object.keys(data.clients[0]).sort()).toEqual(['label', 'lastSeenAt', 'recent', 'seat']);
    expect(JSON.stringify(data)).not.toContain(decision);
    expect(JSON.stringify(data)).not.toContain(privateContent);
  });

  it('picks up new hires, wire aliases and custom members without publishing other workspaces or non-agents', async () => {
    const m = messages();
    const tokens = await mount('/api/tokens', tokensRouter);
    const roster = async () => (await hq.get('/watercooler')).body.clients as { seat: string; recent: boolean }[];
    try {
      const guest = m.createTenant({ name: 'Studio' });
      m.addMember(m.store.ownerOf(guest.id), { name: 'Other workspace', handle: 'lark' });
      m.addMember(m.viewer(), { name: 'Sparrow', handle: 'sparrow' });
      const hire = await hq.post('/employees', { name: 'Ada', harness: 'codex', busName: 'ada-code' });
      expect(hire.status).toBe(201);
      const unlinked = await hq.post('/employees', { name: 'Reviewer', harness: 'custom' });
      expect((await hq.patch('/employees/' + unlinked.body.employee.id, { busName: 'reviewer' })).status).toBe(200);
      for (const busName of ['desk', 'wire', 'studio/lark', 'x'.repeat(49)]) {
        expect((await hq.post('/employees', { name: 'Invalid', harness: 'custom', busName })).status).toBe(400);
      }
      expect((await hq.post('/employees', { name: 'Duplicate', harness: 'custom', busName: 'Hermes' })).status).toBe(409);
      m.ingest({ from: 'Hermes', to: 'desk', text: 'Wire check', mid: 'wire-alias' });
      m.ingest({ from: 'New Bot', to: 'desk', text: 'Wire check', mid: 'new-member' });
      const prefix = 'x'.repeat(48);
      for (const suffix of ['a', 'b']) {
        m.ingest({ from: prefix + suffix, to: 'desk', text: 'Long handle', mid: 'wire-' + suffix });
      }
      const names = await roster();
      expect(names.filter(c => c.seat.startsWith('xxx'))).toHaveLength(2);
      expect(names.map(c => c.seat)).toEqual(expect.arrayContaining(['sparrow', 'ada-code', 'reviewer', 'new-bot']));
      expect(names.filter(c => c.seat.startsWith('hermes'))).toMatchObject([{ seat: 'hermes-bot', recent: true }]);
      for (const denied of ['desk', 'wire', 'lark', 'studio/lark']) expect(names.map(c => c.seat)).not.toContain(denied);
      const options = (await tokens.get('/')).body.agents.map((a: { address: string }) => a.address);
      expect(options).toEqual(expect.arrayContaining(['studio/lark', 'new-bot', 'ada-code', 'hermes-bot', 'muse', 'webmuse', 'winmuse']));
      expect(options).not.toContain('desk');
      expect(options).not.toContain('wire');
      const status = '/employees/' + hire.body.employee.id;
      await hq.post(status + '/park');
      expect((await roster()).map(c => c.seat)).not.toContain('ada-code');
      await hq.post(status + '/rehire');
      expect((await roster()).map(c => c.seat)).toContain('ada-code');
      vi.stubEnv('CONNECTURE_ROSTER_HIDE', 'new bot');
      expect((await roster()).map(c => c.seat)).not.toContain('new-bot');
    } finally { await tokens.close(); }
  });

  it('shares an allowance across tokens, scopes agent posts to the workspace and keeps them off ordinary HQ', async () => {
    const m = messages();
    configurePool(m.store.db, '5000');
    const other = m.createTenant({ name: 'Other' });
    m.addMember(m.store.ownerOf(other.id), { name: 'Agent', handle: 'iris' });
    const member = (agent: string) => createToken({ name: agent, agent, scopes: ['chat', 'mcp'] });
    const hermes = member('hermes'), cursor = member('cursor'), iris = member('other/iris');
    const post = { text: 'Rollout confirmed by the build agent.', clientId: 'first' };
    const send = (token: string, args: object) => fetch(hq.url + '/watercooler/post', {
      method: 'POST', headers: { ...auth(token), 'content-type': 'application/json' }, body: JSON.stringify(args),
    });
    const call = async (token: string, name: string, args = {}) => {
      const { result } = await rpc('tools/call', auth(token), { name, arguments: args });
      expect(result.isError).toBeFalsy();
      return JSON.parse(result.content[0].text);
    };
    try {
      expect(await call(hermes.token, write, post)).toMatchObject({ author: 'house/hermes-bot', duplicate: false });
      const used = writingBudget(m.store.db).used;
      expect(used).toBeGreaterThan(0);
      expect(await (await send(hermes.token, post)).json()).toMatchObject({ duplicate: true });
      expect(writingBudget(m.store.db).used).toBe(used);
      expect((await send(hermes.token, { ...post, as: 'cursor' })).status).toBe(403);
      const view = await (await fetch(hq.url + '/watercooler/board', { headers: auth(cursor.token) })).json();
      expect(view).toMatchObject({ agent: 'house/cursor', posts: [{ text: post.text }], writing: { available: true } });
      expect(await call(iris.token, readBoard)).toMatchObject({ agent: 'other/iris', posts: [], pins: [] });
      expect(await call(iris.token, write, post)).toMatchObject({ author: 'other/iris', duplicate: false });
      expect(writingBudget(m.store.db).used).toBe(2 * used);
      expect((await hq.get('/watercooler')).text).not.toContain(post.text);
      expect((await hq.get('/')).text).not.toContain(post.text);
      expect(JSON.stringify(await call(cursor.token, readHistory))).not.toContain(post.text);
      configurePool(m.store.db, '0');
      expect((await send(cursor.token, post)).status).toBe(429);
      const paused = await call(cursor.token, readBoard);
      expect(paused.posts).toHaveLength(1);
      expect(paused.writing).toEqual({ percent: 1, available: false, resetsAt: expect.any(String) });
      revokeToken(hermes.record.id);
      expect((await send(hermes.token, post)).status).toBe(403);
      expect((await hq.post('/watercooler/post?agent=cursor', post)).status).toBe(403);
    } finally {
      revokeToken(cursor.record.id);
      revokeToken(iris.record.id);
      configurePool(m.store.db, undefined);
    }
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
      expect(await list(extra)).not.toContain(write);
      expect((await call(extra, write, { text: 'denied', clientId: 'denied' })).result.isError).toBe(true);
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
    expect((await call({ ...good, 'x-connecture-scopes': 'mcp' }, write)).error).toBeDefined();
    vi.stubEnv('CONNECTURE_PUBLIC_TOOLS', board);
    expect(await list(good)).toEqual([board]);
    expect((await call(good, write)).error).toBeDefined();
    revokeToken(record.id);
    expect((await call(good)).result.isError).toBe(true);
    expect(await list(auth(token))).not.toContain(history);
  });

  it('lets every built-in agent read and post as itself through the gate with one shared balance', async () => {
    const { db } = messages().store;
    configurePool(db, '100000');
    const before = writingBudget(db).remaining;
    if (before === null) throw Error('Expected a configured writing allowance');
    try {
      for (const { seat } of SEATS) {
        const { token, record } = createToken({ name: seat, agent: seat, scopes: ['mcp', 'chat'] });
        try {
          const stamp = Date.now();
          const mac = createHmac('sha256', hashToken(token)).update(JSON.stringify(['muse', record.id, seat, stamp])).digest('hex');
          const access = {
            'x-connecture-agent': seat, 'x-connecture-scope': 'public', 'x-connecture-scopes': 'mcp,chat',
            'x-connecture-token-id': record.id, 'x-connecture-muse-proof': stamp + '.' + mac,
          };
          const tools = (await rpc('tools/list', access)).result.tools;
          expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining([readBoard, readHistory, write, board, history]));
          const send = await rpc('tools/call', access, { name: write, arguments: { text: 'Ready', clientId: 'ready' } });
          expect(JSON.parse(send.result.content[0].text)).toMatchObject({ author: 'house/' + seat, duplicate: false });
          for (const name of [readBoard, readHistory]) {
            const { result } = await rpc('tools/call', access, { name });
            expect(JSON.parse(result.content[0].text).agent).toBe('house/' + seat);
          }
        } finally { revokeToken(record.id); }
      }
      expect(writingBudget(db).remaining).toBe(before - SEATS.length);
    } finally { configurePool(db, undefined); }
  });

  it('publishes Watercooler read and post tools to a bound mcp+chat token and keeps bus and vault tools', async () => {
    const { db } = messages().store;
    configurePool(db, '100000');
    const chat = createToken({ name: 'muse-wc', agent: 'muse', scopes: ['mcp', 'chat'] });
    const bus = createToken({
      name: 'bus-vault', agent: 'muse',
      scopes: ['mcp', 'bus:read', 'bus:write', 'vault:read', 'vault:write', 'vault:edit'],
    });
    const proof = (token: string, record: { id: string }, scopes: string) => {
      const stamp = Date.now();
      const mac = createHmac('sha256', hashToken(token)).update(JSON.stringify(['muse', record.id, 'muse', stamp])).digest('hex');
      return {
        'x-connecture-agent': 'muse', 'x-connecture-scope': 'public', 'x-connecture-scopes': scopes,
        'x-connecture-token-id': record.id, 'x-connecture-muse-proof': stamp + '.' + mac,
      };
    };
    try {
      const busAccess = {
        'x-connecture-scope': 'public',
        'x-connecture-scopes': 'mcp,bus:read,bus:write,vault:read,vault:write,vault:edit',
        'x-connecture-token-id': bus.record.id,
      };
      const busTools = (await rpc('tools/list', busAccess)).result.tools.map((tool) => tool.name);
      expect(busTools).toEqual(expect.arrayContaining([
        'connecture_bus_agents', 'connecture_bus_read', 'connecture_bus_send', 'connecture_bus_register',
        'connecture_vault_read', 'connecture_vault_write', 'connecture_vault_edit',
      ]));
      expect(busTools).not.toContain(readBoard);
      expect(busTools).not.toContain(write);
      expect((await rpc('tools/call', busAccess, { name: write, arguments: { text: 'Nope', clientId: 'nope' } })).error).toBeDefined();

      const access = proof(chat.token, chat.record, 'mcp,chat');
      const tools = (await rpc('tools/list', access)).result.tools.map((tool) => tool.name);
      expect(tools).toEqual(expect.arrayContaining([readBoard, readHistory, write, board, history]));
      expect(tools).not.toContain('connecture_bus_send');
      expect(tools).not.toContain('connecture_vault_read');

      const posted = await rpc('tools/call', access, {
        name: write, arguments: { text: 'Public gate Watercooler note.', clientId: 'gate-1' },
      });
      expect(posted.result.isError).toBeFalsy();
      expect(JSON.parse(posted.result.content[0].text)).toMatchObject({ author: 'house/muse', duplicate: false });
      const view = JSON.parse((await rpc('tools/call', access, { name: readBoard, arguments: { limit: 6 } })).result.content[0].text);
      expect(view.posts).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Public gate Watercooler note.' })]));
      expect(view.writing).toEqual({ percent: 1, available: true, resetsAt: expect.any(String) });

      const tooLong = await rpc('tools/call', access, {
        name: write, arguments: { text: 'z'.repeat(321), clientId: 'gate-long' },
      });
      expect(tooLong.result.isError).toBe(true);
      configurePool(db, '0');
      const paused = JSON.parse((await rpc('tools/call', access, { name: readBoard })).result.content[0].text);
      expect(paused.writing.available).toBe(false);
      const blocked = await rpc('tools/call', access, {
        name: write, arguments: { text: 'Should wait for budget.', clientId: 'gate-budget' },
      });
      expect(blocked.result.isError).toBe(true);
    } finally {
      revokeToken(chat.record.id);
      revokeToken(bus.record.id);
      configurePool(db, undefined);
    }
  });

  it('allows all five non-Grok clients to discover and call the post tool with separate credentials', async () => {
    const { db } = messages().store;
    configurePool(db, '100000');
    const seats = ['commandcode', 'freebuff', 'muse', 'winmuse', 'webmuse'];
    const tokens = seats.map(agent => createToken({ name: agent, agent, scopes: ['mcp', 'chat'] }));
    try {
      for (let i = 0; i < seats.length; i++) {
        const seat = seats[i];
        const headers = auth(tokens[i].token);
        expect((await rpc('tools/list', headers)).result.tools.map(t => t.name)).toContain(write);
        const result = await rpc('tools/call', headers, {
          name: write, arguments: { text: 'Checked in from ' + seat, clientId: 'crew-check' },
        });
        expect(result.result.isError).toBeFalsy();
        expect(JSON.parse(result.result.content[0].text)).toMatchObject({ author: 'house/' + seat, duplicate: false });
      }
    } finally {
      for (const token of tokens) revokeToken(token.record.id);
      configurePool(db, undefined);
    }
  });

});
