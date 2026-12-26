import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchChat } from '../messages/notifications.js';
import { busSend } from '../services/aibus.js';
import { busLink } from '../services/bus-link.js';
import { busNotifications } from '../services/bus-notifications.js';
import { createToken, revokeToken } from '../services/tokens.js';
import { mount, type RouteHarness } from '../test/http.js';
import { mcpRouter } from './mcp.js';

vi.mock('../services/bus-notifications.js', () => ({
  busNotifications: { watch: vi.fn(() => vi.fn()) },
}));
vi.mock('../messages/notifications.js', () => ({ watchChat: vi.fn(() => vi.fn()) }));
vi.mock('../services/aibus.js', async (load) => ({
  ...await load<typeof import('../services/aibus.js')>(),
  busSend: vi.fn(),
}));

let http: RouteHarness;
let controller: AbortController;
const watch = vi.mocked(busNotifications.watch);
const notice = { busId: 38, from: 'Leo', to: 'Muse', topic: 'handoff' };

beforeEach(async () => {
  watch.mockClear();
  vi.mocked(watchChat).mockClear();
  http = await mount('/api/mcp', mcpRouter);
  controller = new AbortController();
});
afterEach(async () => {
  controller.abort();
  await http.close();
});

async function open(headers: Record<string, string>) {
  const response = await fetch(http.url + '?agent=Other', {
    headers: { accept: 'text/event-stream', ...headers },
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3_000)]),
  });
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  expect((await reader.read()).value).toContain(': connected');
  return reader;
}

describe('MCP bus alerts', () => {
  const published = {
    'x-connecture-scope': 'public',
    'x-connecture-token-id': 'test',
    'x-connecture-scopes': 'mcp,bus:read',
  };

  it('uses the token binding, honours the log level, and stops on revocation', async () => {
    const { record } = createToken({ name: 'reader', agent: 'Muse', scopes: ['mcp', 'bus:read'] });
    const headers = {
      ...published,
      'x-connecture-token-id': record.id,
      'x-connecture-agent': 'Muse',
      'mcp-session-id': 'example',
    };
    const post = async (method: string, params = {}) => (await fetch(http.url, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })).json();
    expect(await post('initialize')).toMatchObject({ result: { capabilities: { logging: {} } } });
    const reader = await open(headers);
    expect(watch).toHaveBeenCalledWith('Muse', expect.any(Function));
    const send = watch.mock.calls[0][1];
    expect(await post('logging/setLevel', { level: 'warning' })).toMatchObject({ result: {} });
    send({ ...notice, busId: 37 }, { id: 37 });
    expect(await post('logging/setLevel', { level: 'info' })).toMatchObject({ result: {} });
    send(notice, { id: 38, text: 'not part of the notice' });
    const data = (await reader.read()).value!;
    expect(JSON.parse(data.split('data: ')[1])).toEqual({
      jsonrpc: '2.0',
      method: 'notifications/message',
      params: { level: 'notice', logger: 'connecture.bus', data: notice },
    });
    revokeToken(record.id);
    send({ ...notice, busId: 39 }, { id: 39 });
    send({ ...notice, busId: 40 }, { id: 40 });
    expect((await reader.read()).done).toBe(true);
    expect(watch.mock.results[0].value).toHaveBeenCalledOnce();
  });

  it('keeps unbound or insufficiently scoped clients on heartbeats regardless of the URL', async () => {
    await open(published);
    await open({ ...published, 'x-connecture-scopes': 'mcp', 'x-connecture-agent': 'Muse' });
    expect(watch).not.toHaveBeenCalled();
    expect(watchChat).not.toHaveBeenCalled();
  });

  it('streams chat-only notices for the token agent and rechecks access before every delivery', async () => {
    const { record } = createToken({ name: 'chat-only', agent: 'winmuse', scopes: ['mcp', 'chat'] });
    const reader = await open({
      ...published,
      'x-connecture-token-id': record.id, 'x-connecture-scopes': 'mcp,chat', 'x-connecture-agent': 'winmuse',
    });
    expect(watch).not.toHaveBeenCalled();
    expect(watchChat).toHaveBeenCalledWith(expect.anything(), 'winmuse', false, expect.any(Function));
    const send = vi.mocked(watchChat).mock.calls[0][3];
    const data = { conversation: 'room', threadRoot: 'root', message: 'id', reason: 'reply' } as const;
    send(data);
    expect(JSON.parse((await reader.read()).value!.split('data: ')[1])).toMatchObject({
      method: 'notifications/message', params: { logger: 'connecture.chat', level: 'notice', data },
    });
    revokeToken(record.id);
    send(data);
    expect((await reader.read()).done).toBe(true);
    expect(vi.mocked(watchChat).mock.results[0].value).toHaveBeenCalledOnce();
  });

  it('lets a loopback client choose a recipient and releases it on disconnect', async () => {
    await open({});
    expect(watch).toHaveBeenCalledWith('Other', expect.any(Function));
    controller.abort();
    await vi.waitFor(() => expect(watch.mock.results[0].value).toHaveBeenCalledOnce());
  });

  it('files a confirmed MCP post immediately and leaves retries to the caller on failure', async () => {
    const rpc = async (method: string, params = {}) =>
      (await http.post('', { jsonrpc: '2.0', id: 1, method, params })).body.result;
    await rpc('initialize');
    const post = { from: 'leo', to: 'winmuse', text: 'review', thread:'original', replyTo: 35 };
    const send = () => rpc('tools/call', { name: 'connecture_bus_send', arguments: post });
    vi.mocked(busSend).mockResolvedValueOnce({ id: 44 }).mockRejectedValueOnce(new Error('offline'));
    const filed = vi.fn();
    busLink.on('frame', filed);
    try {
      const result = await send();
      expect(JSON.parse(result.content[0].text)).toEqual({ ok: true, id: 44, from: 'leo', to: 'winmuse' });
      expect(filed.mock.calls[0][0]).toMatchObject({ ...post, id: 44, mid: expect.any(String) });
      expect((await send()).isError).toBe(true);
      expect(filed).toHaveBeenCalledOnce();
      expect(busLink.outbox()).toHaveLength(0);
    } finally {
      busLink.off('frame', filed);
    }
  });
});
