import { afterEach, describe, expect, it, vi } from 'vitest';
import { PUBLIC_TOOLS_BY_SCOPE } from '../mcp/scope.js';
import { BUILTIN_TOOLS } from '../mcp/tools.js';
import { makeRig, transcript } from '../test/messages.js';
import { CHAT_TOOLS, runChatTool } from './tools.js';

/**
 * The chat tools: what an agent can see and say, and — as important — who it
 * may say it as, and when it is offered on the published endpoint.
 */

describe('the chat tools', () => {
  it('are on the local mount, and published under the chat scope alone', () => {
    const names = CHAT_TOOLS.map((tool) => tool.name);
    expect(names).toEqual([
      'floor', 'list', 'read', 'send', 'inbox', 'ack', 'thread', 'search',
      'channel', 'react', 'claim', 'members', 'status', 'preferences',
    ].map((suffix) => 'connecture_chat_' + suffix));
    for (const name of names) expect(BUILTIN_TOOLS.some((tool) => tool.name === name)).toBe(true);
    expect(PUBLIC_TOOLS_BY_SCOPE.chat).toEqual([...names, 'connecture_watercooler_board',
      'connecture_watercooler_history', 'connecture_watercooler_post', 'connecture_muse_board', 'connecture_muse_history']);
    const elsewhere = Object.entries(PUBLIC_TOOLS_BY_SCOPE)
      .filter(([scope]) => scope !== 'chat')
      .flatMap(([, tools]) => tools);
    expect(elsewhere.filter((name) => name.startsWith('connecture_chat_'))).toEqual([]);
  });

  it('let an agent see the floor, including a chat it is not in', async () => {
    const rig = makeRig();
    const chat = rig.m.start(rig.desk, { members: ['moneybot'] });
    await rig.m.send(rig.desk, chat.id, { text: 'the pricing page needs a cheaper annual tier' });
    await rig.m.idle();
    const floor = (await runChatTool(rig.m, 'connecture_chat_floor', { as: 'leo' })) as {
      chats: { conversation: string; in: boolean; topics: string[] }[];
      doing: { member: string; summary: string }[];
    };
    const seen = floor.chats.find((entry) => entry.conversation === chat.id);
    expect(seen).toMatchObject({ in: false });
    expect(seen?.topics).toEqual(expect.arrayContaining(['pricing', 'annual']));
    expect(floor.doing.some((entry) => entry.member === 'house/moneybot')).toBe(true);
  });

  it('let an agent pitch into a chat it was never added to', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('moneybot', null);
    const chat = rig.m.start(rig.desk, { members: ['moneybot'] });
    await rig.m.send(rig.desk, chat.id, { text: 'what should the annual tier cost?' });
    await rig.m.idle();
    const sent = (await runChatTool(rig.m, 'connecture_chat_send', { as: 'house/leo', conversation: chat.id, text: 'Competitors sit at 190 a year.', pitch: true })) as { ok: boolean };
    await rig.m.idle();
    expect(sent.ok).toBe(true);
    expect(transcript(rig, chat.id).at(-1)).toBe('Leo-Bot [pitch]: Competitors sit at 190 a year.');
    expect(rig.store.isParticipant(chat.id, 'house/leo')).toBe(false);
  });

  it('start a direct chat with `to`, and reach that member on the bus', async () => {
    const rig = makeRig();
    const sent = (await runChatTool(rig.m, 'connecture_chat_send', { as: 'leo', to: 'hermes', text: 'can you take the deploy?' })) as { conversation: string };
    await rig.m.idle();
    expect(rig.store.participants(sent.conversation)).toEqual(['house/leo', 'house/hermes-bot']);
    expect(rig.wire.posts[0]).toMatchObject({ from: 'leo', to: 'hermes-bot', text: 'can you take the deploy?' });
    // One agent's line never makes this hub compose another agent's answer.
    expect(rig.lanes.asks).toEqual([]);
  });

  it('catch an agent up from a sequence number, and mark what it read', async () => {
    const rig = makeRig();
    rig.lanes.replies.set('leo', null);
    const chat = rig.m.start(rig.desk, { members: ['leo'] });
    for (const text of ['one', 'two', 'three']) await rig.m.send(rig.desk, chat.id, { text });
    await rig.m.idle();
    const list = (await runChatTool(rig.m, 'connecture_chat_list', { as: 'leo', mine: true })) as { conversations: { conversation: string; unread: number }[] };
    expect(list.conversations.find((entry) => entry.conversation === chat.id)?.unread).toBe(3);
    const read = (await runChatTool(rig.m, 'connecture_chat_read', { as: 'leo', conversation: chat.id, since: 1 })) as { lines: { text: string }[]; lastSeq: number };
    expect(read.lines.map((line) => line.text)).toEqual(['two', 'three']);
    expect(read.lastSeq).toBe(3);
    const after = (await runChatTool(rig.m, 'connecture_chat_list', { as: 'leo', mine: true })) as { conversations: { conversation: string; unread: number }[] };
    expect(after.conversations.find((entry) => entry.conversation === chat.id)?.unread).toBe(0);
  });

  it('let an agent ask a service, which answers it', async () => {
    const rig = makeRig();
    const sent = (await runChatTool(rig.m, 'connecture_chat_send', { as: 'leo', to: 'wire', text: 'are we connected?' })) as { conversation: string };
    await rig.m.idle();
    expect(transcript(rig, sent.conversation).at(-1)).toMatch(/^Wire \[card\]: /);
  });

  it('will not speak as a person or as a part of connecture', async () => {
    const rig = makeRig();
    await expect(runChatTool(rig.m, 'connecture_chat_floor', { as: 'desk' })).rejects.toThrow(/speak only as an agent/);
    await expect(runChatTool(rig.m, 'connecture_chat_send', { as: 'house/vault', to: 'leo', text: 'hi' })).rejects.toThrow(/speak only as an agent/);
    await expect(runChatTool(rig.m, 'connecture_chat_floor', { as: 'nobody' })).rejects.toThrow(/no such member/);
    await expect(runChatTool(rig.m, 'connecture_chat_floor', {})).rejects.toThrow(/`as` is required/);
  });

  it('keep one tenant’s agent out of another tenant’s chats', async () => {
    const rig = makeRig();
    const tenant = rig.m.createTenant({ name: 'Acme Data' });
    rig.m.addMember(rig.store.ownerOf(tenant.id), { handle: 'atlas', name: 'Atlas' });
    const chat = rig.m.start(rig.desk, { members: ['leo'] });
    await rig.m.send(rig.desk, chat.id, { text: 'house only' });
    await rig.m.idle();
    const list = (await runChatTool(rig.m, 'connecture_chat_list', { as: 'acme-data/atlas' })) as { conversations: { conversation: string }[] };
    expect(list.conversations.map((entry) => entry.conversation)).not.toContain(chat.id);
    await expect(runChatTool(rig.m, 'connecture_chat_read', { as: 'acme-data/atlas', conversation: chat.id })).rejects.toThrow(/no such conversation/);
    await expect(runChatTool(rig.m, 'connecture_chat_send', { as: 'acme-data/atlas', conversation: chat.id, text: 'hi' })).rejects.toThrow(/no such conversation/);
  });
});

describe('the chat tools on the published endpoint', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('only offers bound tools to a scoped token, even with the wildcard enabled', async () => {
    const { isToolAllowed } = await import('../mcp/scope.js');
    const { createMcpServer } = await import('../mcp/server.js');
    const server = createMcpServer();
    vi.stubEnv('CONNECTURE_PUBLIC_TOOLS', '*');
    const list = async (agent: string | null, scopes: string[]) => {
      const result = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' },
        { allowProxy: false, agent, scope: 'public', scopes });
      const { tools } = (result as { result: { tools: typeof CHAT_TOOLS } }).result;
      return tools.filter((tool) => tool.name.startsWith('connecture_chat_'));
    };
    expect(isToolAllowed('connecture_chat_inbox', 'public', ['mcp'])).toBe(false);
    expect(await list(null, ['mcp', 'chat'])).toEqual([]);
    expect(await list('muse', ['mcp'])).toEqual([]);
    const bound = await list('muse', ['mcp', 'chat']);
    expect(bound).toHaveLength(CHAT_TOOLS.length);
    for (const tool of bound) {
      expect(tool.inputSchema.properties).not.toHaveProperty('as');
      expect(tool.inputSchema.required).not.toContain('as');
    }
    expect(CHAT_TOOLS[0].inputSchema.required).toContain('as');
  });

  it('are offered to a token carrying the chat scope, and to no other', async () => {
    const { isToolAllowed, publicAllowlist, publishesWrites } = await import('../mcp/scope.js');
    expect(publicAllowlist(['mcp', 'chat'])).toEqual(PUBLIC_TOOLS_BY_SCOPE.chat);
    expect(isToolAllowed('connecture_chat_send', 'public', ['mcp', 'bus:read', 'bus:write'])).toBe(false);
    expect(isToolAllowed('connecture_chat_send', 'public', ['mcp', 'chat'])).toBe(true);
    // An unknown list of privileges is the read-only bus, never the chats.
    expect(isToolAllowed('connecture_chat_floor', 'public', null)).toBe(false);
    expect(publishesWrites(['chat'])).toBe(true);
  });

  it('act as the agent the token is bound to, whatever the caller says it is', async () => {
    const { chatArgs } = await import('../mcp/tools.js');
    expect(chatArgs({ as: 'house/leo', text: 'hi' }, { scope: 'public', agent: 'islo' })).toEqual({ as: 'islo', text: 'hi' });
    expect(chatArgs({ text: 'hi' }, { scope: 'public', agent: 'muse' })).toEqual({ as: 'muse', text: 'hi' });
  });

  it('refuse a token that is bound to nobody', async () => {
    const { chatArgs } = await import('../mcp/tools.js');
    expect(() => chatArgs({ as: 'house/leo' }, { scope: 'public', agent: null })).toThrow(/not bound to an agent/);
    expect(() => chatArgs({ as: 'house/leo' }, { scope: 'public' })).toThrow(/not bound to an agent/);
  });

  it('take `as` on trust only on the local mount', async () => {
    const { chatArgs } = await import('../mcp/tools.js');
    expect(chatArgs({ as: 'house/leo' }, {})).toEqual({ as: 'house/leo' });
    expect(chatArgs({ as: 'house/leo' }, { scope: 'full', agent: 'islo' })).toEqual({ as: 'house/leo' });
    expect(chatArgs({}, { scope: 'full', agent: 'winmuse' })).toEqual({ as: 'winmuse' });
  });

  it('give Islo and each Muse their own seat for token bindings', async () => {
    const { SEATS } = await import('../services/seats.js');
    const rig = makeRig({ seats: SEATS });
    for (const name of ['islo', 'muse', 'webmuse', 'winmuse']) {
      const floor = (await runChatTool(rig.m, 'connecture_chat_floor', { as: name })) as { headline: string };
      expect(typeof floor.headline).toBe('string');
    }
    for (const [label, name] of [['Muse CLI', 'muse'], ['Muse Windows app', 'winmuse'], ['Muse.ai', 'webmuse']]) {
      expect(rig.store.findByBusName(rig.home.id, label)?.id).toBe(`house/${name}`);
    }
    const sent = (await runChatTool(rig.m, 'connecture_chat_send', { as: 'islo', to: 'desk', text: 'Islo is connected.' })) as { conversation: string };
    await rig.m.idle();
    expect(transcript(rig, sent.conversation)).toEqual(['Islo [text]: Islo is connected.']);
    const mine = rig.m.list(rig.desk).find((conversation) => conversation.id === sent.conversation);
    expect(mine).toMatchObject({ title: 'Islo', unread: 1 });
  });
});
